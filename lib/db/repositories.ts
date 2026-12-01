import { customers, demoScenarios, orderItems, orders } from "@/lib/fixtures/scenarios";
import { hasSupabaseServerConfig, createSupabaseServerClient } from "@/lib/db/supabase-server";
import { ConversationError } from "@/lib/db/conversation-error";
import type {
  ChatMessage,
  CompletedTurn,
  Conversation,
  Customer,
  OrderBundle,
  OrderOwnershipVerification,
  RefundDecision,
  Repository,
  TraceEvent,
} from "@/lib/db/types";

function id(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function now() {
  return new Date().toISOString();
}

function verificationMessage(status: OrderOwnershipVerification["status"]) {
  switch (status) {
    case "missing_email":
      return "I need the email address used for the purchase before I can verify this order or evaluate the refund.";
    case "missing_order_id":
      return "I need the order ID before I can verify the purchase and evaluate the refund.";
    case "customer_not_found":
      return "I could not verify an account with the details provided. Please check the purchase email or provide the order ID.";
    case "order_not_found":
      return "I could not verify an order with the details provided. Please check the order ID and purchase email.";
    case "ownership_mismatch":
      return "I could not verify that the provided email matches this order, so I cannot proceed with this refund request.";
    case "verified":
      return "The order ownership is verified.";
  }
}

async function verifyOwnershipFromLookups(
  input: { email?: string; orderId?: string },
  lookups: {
    findCustomerByEmail(email: string): Promise<Customer | null>;
    findOrderBundle(orderId: string): Promise<OrderBundle | null>;
  },
): Promise<OrderOwnershipVerification> {
  const email = input.email?.trim();
  const orderId = input.orderId?.trim().toUpperCase();

  if (!email) {
    return { status: "missing_email", orderId, safeMessage: verificationMessage("missing_email") };
  }

  const customer = await lookups.findCustomerByEmail(email);
  if (!customer) {
    return { status: "customer_not_found", orderId, safeMessage: verificationMessage("customer_not_found") };
  }

  if (!orderId) {
    return { status: "missing_order_id", customer, safeMessage: verificationMessage("missing_order_id") };
  }

  const verifiedOrder = await lookups.findOrderBundle(orderId);
  if (!verifiedOrder) {
    return { status: "order_not_found", customer, orderId, safeMessage: verificationMessage("order_not_found") };
  }

  if (verifiedOrder.order.customerId !== customer.id) {
    return { status: "ownership_mismatch", customer, orderId, safeMessage: verificationMessage("ownership_mismatch") };
  }

  return {
    status: "verified",
    customer,
    orderId,
    verifiedOrder,
    safeMessage: verificationMessage("verified"),
  };
}

const emptyMemory = {
  sessions: new Map<string, string>(),
  conversations: [] as {
    sessionId: string;
    initialTurnId: string;
    conversation: Conversation;
    turns: Map<string, CompletedTurn>;
  }[],
  messages: [] as ChatMessage[],
  decisions: [] as RefundDecision[],
  traces: [] as TraceEvent[],
};

// Next.js can reload the demo routes independently while keeping the Node process alive.
const demoProcess = globalThis as typeof globalThis & { looppDemoMemory?: typeof emptyMemory };
const memory = demoProcess.looppDemoMemory ??= emptyMemory;

function mapTraceFromDb(row: Record<string, unknown>): TraceEvent {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    attemptId: row.attempt_id ? String(row.attempt_id) : undefined,
    stepName: String(row.step_name),
    eventType: row.event_type as TraceEvent["eventType"],
    toolName: row.tool_name ? String(row.tool_name) : undefined,
    inputJson: row.input_json,
    outputJson: row.output_json,
    latencyMs: Number(row.latency_ms ?? 0),
    tokenInput: Number(row.token_input ?? 0),
    tokenOutput: Number(row.token_output ?? 0),
    estimatedCostUsd: Number(row.estimated_cost_usd ?? 0),
    retryCount: Number(row.retry_count ?? 0),
    error: row.error ? String(row.error) : undefined,
    ruleIds: Array.isArray(row.rule_ids) ? row.rule_ids.map(String) : [],
    createdAt: String(row.created_at),
  };
}

function verifyReplay(turn: CompletedTurn, userMessage: string) {
  if (turn.userMessage !== userMessage) {
    throw new ConversationError(409, "This turn ID was already used for a different message.");
  }
  return turn;
}

function mapConversation(row: { id: string; scenario_id?: string; created_at: string; updated_at: string }): Conversation {
  return { id: row.id, scenarioId: row.scenario_id ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
}

function mapDecision(row: {
  id: string;
  conversation_id: string;
  order_id: string | null;
  status: RefundDecision["status"];
  amount_cents: number;
  rule_ids: string[];
  eligible_item_ids: string[];
  denied_item_ids: string[];
  explanation: string;
  created_at: string;
}): RefundDecision {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    orderId: row.order_id ?? undefined,
    status: row.status,
    amountCents: row.amount_cents,
    ruleIds: row.rule_ids,
    eligibleItemIds: row.eligible_item_ids,
    deniedItemIds: row.denied_item_ids,
    explanation: row.explanation,
    createdAt: row.created_at,
  };
}

function inMemoryRepository(): Repository {
  return {
    async findScenario(scenarioId) {
      return demoScenarios.find((scenario) => scenario.id === scenarioId) ?? null;
    },
    async listCustomers() {
      return customers;
    },
    async findCustomerByEmail(email) {
      return customers.find((customer) => customer.email.toLowerCase() === email.toLowerCase()) ?? null;
    },
    async findCustomerById(customerId) {
      return customers.find((customer) => customer.id === customerId) ?? null;
    },
    async findOrderBundle(orderId) {
      const order = orders.find((candidate) => candidate.id.toLowerCase() === orderId.toLowerCase());
      if (!order) return null;
      return {
        order,
        items: orderItems.filter((item) => item.orderId === order.id),
      };
    },
    async verifyOrderOwnership(input) {
      return verifyOwnershipFromLookups(input, {
        findCustomerByEmail: this.findCustomerByEmail,
        findOrderBundle: this.findOrderBundle,
      });
    },
    async createSession(sessionId, expiresAt) {
      memory.sessions.set(sessionId, expiresAt);
    },
    async hasSession(sessionId) {
      return (memory.sessions.get(sessionId) ?? "") > now();
    },
    async startConversation(sessionId, turnId, scenarioId) {
      if ((memory.sessions.get(sessionId) ?? "") <= now()) throw new ConversationError(401, "Session expired. Reload to start a new conversation.");
      const existing = memory.conversations.find((entry) => entry.sessionId === sessionId && entry.initialTurnId === turnId);
      if (existing) return existing.conversation;
      const conversation = { id: crypto.randomUUID(), scenarioId, createdAt: now(), updatedAt: now() };
      memory.conversations.push({ sessionId, initialTurnId: turnId, conversation, turns: new Map() });
      return conversation;
    },
    async getConversation(sessionId, conversationId) {
      if (!await this.hasSession(sessionId)) return null;
      return memory.conversations.find(
        (entry) => entry.sessionId === sessionId && entry.conversation.id === conversationId,
      )?.conversation ?? null;
    },
    async getCompletedTurn(sessionId, conversationId, turnId) {
      if ((memory.sessions.get(sessionId) ?? "") <= now()) return null;
      return memory.conversations.find(
        (entry) => entry.sessionId === sessionId && entry.conversation.id === conversationId,
      )?.turns.get(turnId) ?? null;
    },
    async saveTurn(input) {
      const { sessionId, conversationId, turnId, previousUpdatedAt, userMessage, assistantMessage } = input;
      const entry = memory.conversations.find(
        (candidate) => candidate.sessionId === sessionId && candidate.conversation.id === conversationId,
      );
      if (!entry || (memory.sessions.get(sessionId) ?? "") <= now()) throw new ConversationError(404, "Conversation unavailable. Start a new conversation.");
      const completed = entry.turns.get(turnId);
      if (completed) return verifyReplay(completed, userMessage);
      if (entry.conversation.updatedAt !== previousUpdatedAt) {
        throw new ConversationError(409, "Conversation changed while this turn was running. Retry the message.");
      }
      const createdAt = new Date(Math.max(Date.now(), Date.parse(previousUpdatedAt) + 1)).toISOString();
      const decision = { ...input.decision, id: id("dec"), createdAt };
      memory.messages.push(
        { id: id("msg"), conversationId, role: "user", content: userMessage, createdAt },
        { id: id("msg"), conversationId, role: "assistant", content: assistantMessage, createdAt },
      );
      memory.decisions.push(decision);
      const turn = { decision, userMessage, assistantMessage };
      entry.turns.set(turnId, turn);
      memory.traces.push({
        id: id("trace"), conversationId, attemptId: input.attemptId,
        stepName: "persist_turn", eventType: "graph", outputJson: {
          status: decision.status, amountCents: decision.amountCents,
        },
        latencyMs: 0, tokenInput: 0, tokenOutput: 0, estimatedCostUsd: 0, retryCount: 0,
        ruleIds: decision.ruleIds, createdAt,
      });
      entry.conversation = { ...entry.conversation, updatedAt: createdAt };
      return turn;
    },
    async listMessages(sessionId, conversationId) {
      if (!await this.getConversation(sessionId, conversationId)) return [];
      return memory.messages.filter((message) => message.conversationId === conversationId);
    },
    async getLatestDecision(sessionId, conversationId, options) {
      if (!await this.getConversation(sessionId, conversationId)) return null;
      return memory.decisions.findLast((decision) =>
        decision.conversationId === conversationId
        && (!options?.resolvedRefundOnly || (decision.status !== "needs_info" && decision.ruleIds.length > 0)),
      ) ?? null;
    },
    async saveTraceEvent(sessionId, event) {
      const owned = memory.conversations.some((entry) =>
        entry.sessionId === sessionId && entry.conversation.id === event.conversationId,
      );
      if (!owned || (memory.sessions.get(sessionId) ?? "") <= now()) {
        throw new ConversationError(404, "Conversation unavailable. Start a new conversation.");
      }
      const saved = { ...event, id: id("trace"), createdAt: now() };
      memory.traces.push(saved);
      return saved;
    },
    async listTraceEvents(sessionId, conversationId) {
      if (!await this.getConversation(sessionId, conversationId)) return [];
      return memory.traces.filter((event) => event.conversationId === conversationId);
    },
    async resetDemo(sessionId) {
      memory.sessions.delete(sessionId);
      const conversationIds = new Set(
        memory.conversations.filter((entry) => entry.sessionId === sessionId).map((entry) => entry.conversation.id),
      );
      memory.conversations = memory.conversations.filter((entry) => entry.sessionId !== sessionId);
      memory.messages = memory.messages.filter((message) => !conversationIds.has(message.conversationId));
      memory.decisions = memory.decisions.filter((decision) => !conversationIds.has(decision.conversationId));
      memory.traces = memory.traces.filter((event) => !conversationIds.has(event.conversationId));
    },
  };
}

function supabaseRepository(): Repository {
  const supabase = createSupabaseServerClient();

  return {
    async findScenario(scenarioId) {
      return demoScenarios.find((scenario) => scenario.id === scenarioId) ?? null;
    },
    async listCustomers() {
      const { data, error } = await supabase.from("customers").select("*").order("id");
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        email: row.email,
        name: row.name,
        tier: row.tier,
        riskFlags: row.risk_flags ?? [],
        createdAt: row.created_at,
      }));
    },
    async findCustomerByEmail(email) {
      const { data, error } = await supabase.from("customers").select("*").ilike("email", email).maybeSingle();
      if (error) throw error;
      return data
        ? { id: data.id, email: data.email, name: data.name, tier: data.tier, riskFlags: data.risk_flags ?? [], createdAt: data.created_at }
        : null;
    },
    async findCustomerById(customerId) {
      const { data, error } = await supabase.from("customers").select("*").eq("id", customerId).maybeSingle();
      if (error) throw error;
      return data
        ? { id: data.id, email: data.email, name: data.name, tier: data.tier, riskFlags: data.risk_flags ?? [], createdAt: data.created_at }
        : null;
    },
    async findOrderBundle(orderId) {
      const { data: order, error } = await supabase.from("orders").select("*").ilike("id", orderId).maybeSingle();
      if (error) throw error;
      if (!order) return null;
      const { data: items, error: itemError } = await supabase.from("order_items").select("*").eq("order_id", order.id);
      if (itemError) throw itemError;
      return {
        order: {
          id: order.id,
          customerId: order.customer_id,
          status: order.status,
          orderDate: order.order_date,
          deliveredAt: order.delivered_at,
          totalCents: order.total_cents,
          paymentMethod: order.payment_method,
          refundStatus: order.refund_status,
        },
        items: (items ?? []).map((item) => ({
          id: item.id,
          orderId: item.order_id,
          sku: item.sku,
          name: item.name,
          category: item.category,
          quantity: item.quantity,
          unitPriceCents: item.unit_price_cents,
          finalSale: item.final_sale,
          digital: item.digital,
          personalized: item.personalized,
        })),
      };
    },
    async verifyOrderOwnership(input) {
      return verifyOwnershipFromLookups(input, {
        findCustomerByEmail: this.findCustomerByEmail,
        findOrderBundle: this.findOrderBundle,
      });
    },
    async createSession(sessionId, expiresAt) {
      const { error } = await supabase.from("visitor_sessions").insert({ id: sessionId, expires_at: expiresAt });
      if (error) throw error;
    },
    async hasSession(sessionId) {
      const { data, error } = await supabase.from("visitor_sessions").select("id")
        .eq("id", sessionId).gt("expires_at", now()).maybeSingle();
      if (error) throw error;
      return data !== null;
    },
    async startConversation(sessionId, turnId, scenarioId) {
      if (!await this.hasSession(sessionId)) throw new ConversationError(401, "Session expired. Reload to start a new conversation.");
      const { error: insertError } = await supabase.from("conversations").upsert(
        { session_id: sessionId, initial_turn_id: turnId, scenario_id: scenarioId },
        { onConflict: "session_id,initial_turn_id", ignoreDuplicates: true },
      );
      if (insertError?.code === "23503") {
        throw new ConversationError(401, "Session expired. Reload to start a new conversation.");
      }
      if (insertError) throw insertError;
      const { data, error } = await supabase.from("conversations").select("id,scenario_id,created_at,updated_at")
        .eq("session_id", sessionId).eq("initial_turn_id", turnId).maybeSingle();
      if (error) throw error;
      if (!data) throw new ConversationError(404, "Conversation unavailable. Start a new conversation.");
      return mapConversation(data);
    },
    async getConversation(sessionId, conversationId) {
      const { data, error } = await supabase.from("conversations")
        .select("id,scenario_id,created_at,updated_at,visitor_sessions!inner()")
        .eq("session_id", sessionId).eq("id", conversationId)
        .gt("visitor_sessions.expires_at", now()).maybeSingle();
      if (error) throw error;
      return data ? mapConversation(data) : null;
    },
    async getCompletedTurn(sessionId, conversationId, turnId) {
      const { data, error } = await supabase.rpc("get_completed_turn", {
        p_session_id: sessionId, p_conversation_id: conversationId, p_turn_id: turnId,
      }).maybeSingle();
      if (error) throw error;
      const row = data as { user_message: string; assistant_message: string; decision: Parameters<typeof mapDecision>[0] } | null;
      return row && {
        userMessage: row.user_message,
        assistantMessage: row.assistant_message,
        decision: mapDecision(row.decision),
      };
    },
    async saveTurn(input) {
      const { data, error } = await supabase.rpc("save_completed_turn", {
        p_session_id: input.sessionId,
        p_conversation_id: input.conversationId,
        p_turn_id: input.turnId,
        p_attempt_id: input.attemptId,
        p_previous_updated_at: input.previousUpdatedAt,
        p_user_message: input.userMessage,
        p_assistant_message: input.assistantMessage,
        p_decision: input.decision,
      }).single();
      if (error?.code === "P0002") throw new ConversationError(404, "Conversation unavailable. Start a new conversation.");
      if (error?.code === "40001") {
        throw new ConversationError(409, "Conversation changed while this turn was running. Retry the message.");
      }
      if (error) throw error;
      const row = data as { user_message: string; assistant_message: string; decision: Parameters<typeof mapDecision>[0] };
      return verifyReplay({
        userMessage: row.user_message,
        assistantMessage: row.assistant_message,
        decision: mapDecision(row.decision),
      }, input.userMessage);
    },
    async listMessages(sessionId, conversationId) {
      const { data, error } = await supabase.from("messages").select("*,conversations!inner(visitor_sessions!inner())")
        .eq("conversations.session_id", sessionId).eq("conversation_id", conversationId)
        .gt("conversations.visitor_sessions.expires_at", now())
        .order("created_at").order("role", { ascending: false }).order("id");
      if (error) throw error;
      return data.map((message) => ({
        id: message.id,
        conversationId: message.conversation_id,
        role: message.role,
        content: message.content,
        createdAt: message.created_at,
      }));
    },
    async getLatestDecision(sessionId, conversationId, options) {
      const query = supabase.from("refund_decisions").select("*,conversations!inner(visitor_sessions!inner())")
        .eq("conversations.session_id", sessionId).eq("conversation_id", conversationId)
        .gt("conversations.visitor_sessions.expires_at", now());
      if (options?.resolvedRefundOnly) query.neq("rule_ids", "{}").neq("status", "needs_info");
      const { data, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data ? mapDecision(data) : null;
    },
    async saveTraceEvent(sessionId, event) {
      const { data, error } = await supabase
        .rpc("record_conversation_trace", { p_session_id: sessionId, p_event: {
          conversation_id: event.conversationId,
          attempt_id: event.attemptId,
          step_name: event.stepName,
          event_type: event.eventType,
          tool_name: event.toolName,
          input_json: event.inputJson,
          output_json: event.outputJson,
          latency_ms: event.latencyMs,
          token_input: event.tokenInput,
          token_output: event.tokenOutput,
          estimated_cost_usd: event.estimatedCostUsd,
          retry_count: event.retryCount,
          error: event.error,
          rule_ids: event.ruleIds,
        } }).single();
      if (error) throw error;
      return mapTraceFromDb(data as Record<string, unknown>);
    },
    async listTraceEvents(sessionId, conversationId) {
      const { data, error } = await supabase.from("trace_events").select("*,conversations!inner(visitor_sessions!inner())")
        .eq("conversations.session_id", sessionId).eq("conversation_id", conversationId)
        .gt("conversations.visitor_sessions.expires_at", now()).order("created_at");
      if (error) throw error;
      return (data ?? []).map(mapTraceFromDb);
    },
    async resetDemo(sessionId) {
      const { error } = await supabase.from("visitor_sessions").delete().eq("id", sessionId);
      if (error) throw error;
    },
  };
}

export function getRepository() {
  if (hasSupabaseServerConfig()) return supabaseRepository();
  if (usingDemoMemoryStore()) return inMemoryRepository();
  throw new ConversationError(503, "Conversation storage is unavailable. Try again later.");
}

export function usingDemoMemoryStore() {
  return process.env.NODE_ENV !== "production"
    && !process.env.NEXT_PUBLIC_SUPABASE_URL
    && !process.env.SUPABASE_SERVICE_ROLE_KEY;
}
