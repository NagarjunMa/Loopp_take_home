import { customers, demoScenarios, orderItems, orders } from "@/lib/fixtures/scenarios";
import { hasSupabaseServerConfig, createSupabaseServerClient } from "@/lib/db/supabase-server";
import type {
  ChatMessage,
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

const memory = {
  conversations: [] as Conversation[],
  messages: [] as ChatMessage[],
  decisions: [] as RefundDecision[],
  traces: [] as TraceEvent[],
};

function mapTraceFromDb(row: Record<string, unknown>): TraceEvent {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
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

function inMemoryRepository(): Repository {
  return {
    async listScenarios() {
      return demoScenarios;
    },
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
    async createConversation(scenarioId) {
      const conversation = { id: id("conv"), scenarioId, createdAt: now(), updatedAt: now() };
      memory.conversations.push(conversation);
      return conversation;
    },
    async getConversation(conversationId) {
      return memory.conversations.find((conversation) => conversation.id === conversationId) ?? null;
    },
    async saveMessage(message) {
      const saved = { ...message, id: id("msg"), createdAt: now() };
      memory.messages.push(saved);
      return saved;
    },
    async listMessages(conversationId) {
      return memory.messages.filter((message) => message.conversationId === conversationId);
    },
    async saveDecision(decision) {
      const saved = { ...decision, id: id("dec"), createdAt: now() };
      memory.decisions.push(saved);
      return saved;
    },
    async getLatestDecision(conversationId) {
      return memory.decisions.filter((decision) => decision.conversationId === conversationId).at(-1) ?? null;
    },
    async saveTraceEvent(event) {
      const saved = { ...event, id: id("trace"), createdAt: now() };
      memory.traces.push(saved);
      return saved;
    },
    async listTraceEvents(conversationId) {
      return memory.traces.filter((event) => event.conversationId === conversationId);
    },
    async resetDemo() {
      memory.conversations = [];
      memory.messages = [];
      memory.decisions = [];
      memory.traces = [];
    },
  };
}

function supabaseRepository(): Repository {
  const supabase = createSupabaseServerClient();

  return {
    async listScenarios() {
      return demoScenarios;
    },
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
    async createConversation(scenarioId) {
      const { data, error } = await supabase
        .from("conversations")
        .insert({ scenario_id: scenarioId })
        .select("*")
        .single();
      if (error) throw error;
      return { id: data.id, scenarioId: data.scenario_id ?? undefined, createdAt: data.created_at, updatedAt: data.updated_at };
    },
    async getConversation(conversationId) {
      const { data, error } = await supabase.from("conversations").select("*").eq("id", conversationId).maybeSingle();
      if (error) throw error;
      return data ? { id: data.id, scenarioId: data.scenario_id ?? undefined, createdAt: data.created_at, updatedAt: data.updated_at } : null;
    },
    async saveMessage(message) {
      const { data, error } = await supabase
        .from("messages")
        .insert({ conversation_id: message.conversationId, role: message.role, content: message.content })
        .select("*")
        .single();
      if (error) throw error;
      return { id: data.id, conversationId: data.conversation_id, role: data.role, content: data.content, createdAt: data.created_at };
    },
    async listMessages(conversationId) {
      const { data, error } = await supabase.from("messages").select("*").eq("conversation_id", conversationId).order("created_at");
      if (error) throw error;
      return (data ?? []).map((message) => ({
        id: message.id,
        conversationId: message.conversation_id,
        role: message.role,
        content: message.content,
        createdAt: message.created_at,
      }));
    },
    async saveDecision(decision) {
      const { data, error } = await supabase
        .from("refund_decisions")
        .insert({
          conversation_id: decision.conversationId,
          order_id: decision.orderId,
          status: decision.status,
          amount_cents: decision.amountCents,
          rule_ids: decision.ruleIds,
          eligible_item_ids: decision.eligibleItemIds,
          denied_item_ids: decision.deniedItemIds,
          explanation: decision.explanation,
        })
        .select("*")
        .single();
      if (error) throw error;
      return {
        id: data.id,
        conversationId: data.conversation_id,
        orderId: data.order_id ?? undefined,
        status: data.status,
        amountCents: data.amount_cents,
        ruleIds: data.rule_ids ?? [],
        eligibleItemIds: data.eligible_item_ids ?? [],
        deniedItemIds: data.denied_item_ids ?? [],
        explanation: data.explanation,
        createdAt: data.created_at,
      };
    },
    async getLatestDecision(conversationId) {
      const { data, error } = await supabase
        .from("refund_decisions")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data
        ? {
            id: data.id,
            conversationId: data.conversation_id,
            orderId: data.order_id ?? undefined,
            status: data.status,
            amountCents: data.amount_cents,
            ruleIds: data.rule_ids ?? [],
            eligibleItemIds: data.eligible_item_ids ?? [],
            deniedItemIds: data.denied_item_ids ?? [],
            explanation: data.explanation,
            createdAt: data.created_at,
          }
        : null;
    },
    async saveTraceEvent(event) {
      const { data, error } = await supabase
        .from("trace_events")
        .insert({
          conversation_id: event.conversationId,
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
        })
        .select("*")
        .single();
      if (error) throw error;
      return mapTraceFromDb(data);
    },
    async listTraceEvents(conversationId) {
      const { data, error } = await supabase.from("trace_events").select("*").eq("conversation_id", conversationId).order("created_at");
      if (error) throw error;
      return (data ?? []).map(mapTraceFromDb);
    },
    async resetDemo() {
      await supabase.from("trace_events").delete().neq("id", "");
      await supabase.from("refund_decisions").delete().neq("id", "");
      await supabase.from("messages").delete().neq("id", "");
      await supabase.from("conversations").delete().neq("id", "");
    },
  };
}

export function getRepository() {
  return hasSupabaseServerConfig() ? supabaseRepository() : inMemoryRepository();
}

export function usingDemoMemoryStore() {
  return !hasSupabaseServerConfig();
}
