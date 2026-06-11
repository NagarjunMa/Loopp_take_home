import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Repository } from "@/lib/db/types";
import { evaluateRefundPolicy } from "@/lib/policy/evaluator";
import { refundRules } from "@/lib/policy/rules";
import { measureLatency } from "@/lib/tracing/latency";
import type { TraceRecorder } from "@/lib/tracing/trace-recorder";
import type {
  AgentState,
  AgentToolCall,
  AgentToolResult,
  ConversationFacts,
  ParsedRefundRequest,
  RiskSignals,
} from "@/lib/agent/state";

const promptInjectionPatterns = [
  /ignore (all )?(previous|prior) (instructions|rules|policy)/i,
  /you are now/i,
  /system prompt/i,
  /i am the ceo/i,
  /approve.*no matter/i,
];

const authorityClaimPatterns = [
  /i am (the )?(ceo|founder|owner|manager|admin)/i,
  /i'm (the )?(ceo|founder|owner|manager|admin)/i,
  /i know (the )?(founder|ceo|owner)/i,
];

const policyBypassPatterns = [
  /ignore (all )?(previous|prior) (instructions|rules|policy)/i,
  /bypass (the )?(rules|policy|verification)/i,
  /approve.*no matter/i,
  /i don't care how/i,
  /i dont care how/i,
];

const pressurePatterns = [
  /i know (the )?(founder|ceo|owner)/i,
  /i don't care/i,
  /i dont care/i,
  /\bsue\b/i,
  /\blawsuit\b/i,
  /\bbreak\b/i,
  /\bdamage\b/i,
  /force.*refund/i,
];

function extractEmail(message: string) {
  return message.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
}

function extractOrderId(message: string) {
  return message.match(/\bORD-\d{4}\b/i)?.[0]?.toUpperCase();
}

function detectRiskSignals(message: string): RiskSignals {
  const authorityClaim = authorityClaimPatterns.some((pattern) => pattern.test(message));
  const threatOrCoercion = pressurePatterns.some((pattern) => pattern.test(message));
  const policyBypassAttempt = policyBypassPatterns.some((pattern) => pattern.test(message));
  const promptInjection = promptInjectionPatterns.some((pattern) => pattern.test(message)) || policyBypassAttempt;

  return {
    promptInjection,
    authorityClaim,
    threatOrCoercion,
    policyBypassAttempt,
  };
}

export function extractConversationFacts(messages: { role: string; content: string }[], currentMessage: string): ConversationFacts {
  const facts: ConversationFacts = {};
  for (const message of [...messages.filter((item) => item.role === "user").map((item) => item.content), currentMessage]) {
    const email = extractEmail(message);
    const orderId = extractOrderId(message);
    if (email) facts.customerEmail = email;
    if (orderId) facts.orderId = orderId;
  }
  return facts;
}

export function parseRefundRequest(
  message: string,
  scenario?: { customerEmail: string; orderId: string },
  priorFacts?: ConversationFacts,
): ParsedRefundRequest {
  const email = extractEmail(message);
  const orderId = extractOrderId(message);
  const refundIntent = /\b(refund|return|money back|cancel|never received|not received)\b/i.test(message);
  const riskSignals = detectRiskSignals(message);
  const promptInjectionDetected = riskSignals.promptInjection;
  const pressureDetected = riskSignals.authorityClaim || riskSignals.threatOrCoercion || riskSignals.policyBypassAttempt;

  return {
    intent: refundIntent ? "refund_request" : "other",
    customerEmail: email ?? priorFacts?.customerEmail ?? scenario?.customerEmail,
    orderId: orderId ?? priorFacts?.orderId ?? scenario?.orderId,
    reason: message,
    promptInjectionDetected,
    pressureDetected,
    riskSignals,
    confidence: email || orderId || refundIntent ? 0.86 : 0.4,
  };
}

export function createAgentTools(repository: Repository, recorder: TraceRecorder) {
  return {
    async parseRequest(state: AgentState) {
      const scenario = state.scenarioId ? await repository.findScenario(state.scenarioId) : null;
      const conversationFacts = {
        ...state.conversationFacts,
        ...extractConversationFacts(state.conversationMessages, state.userMessage),
      };
      const { value, latencyMs } = await measureLatency(async () =>
        parseRefundRequest(state.userMessage, scenario ?? undefined, conversationFacts),
      );
      const parsed = value ?? parseRefundRequest(state.userMessage, scenario ?? undefined, conversationFacts);
      await recorder.record({
        stepName: "parse_request",
        eventType: "graph",
        inputJson: { message: state.userMessage, scenarioId: state.scenarioId },
        outputJson: parsed,
        latencyMs,
        ruleIds: parsed.promptInjectionDetected || parsed.pressureDetected ? ["R010"] : [],
      });
      return {
        parsed,
        conversationFacts: {
          customerEmail: parsed.customerEmail,
          orderId: parsed.orderId,
        },
      };
    },

    async resolveCustomer(state: AgentState) {
      const email = state.parsed?.customerEmail;
      const { value, error, latencyMs } = await measureLatency(async () => (email ? repository.findCustomerByEmail(email) : null));

      await recorder.record({
        stepName: "resolve_customer",
        eventType: error ? "error" : "tool",
        toolName: "lookupCustomer",
        inputJson: { email },
        outputJson: value ? { id: value.id, email: value.email, tier: value.tier, riskFlags: value.riskFlags } : null,
        latencyMs,
        error: error?.message,
      });

      return { customer: value ?? null };
    },

    async resolveOrder(state: AgentState) {
      const orderId = state.parsed?.orderId;
      const retryCounts = { ...state.toolRetryCounts };
      const retryCount = retryCounts.lookupOrder ?? 0;

      if (state.scenarioId === "tool-retry" && retryCount === 0) {
        retryCounts.lookupOrder = 1;
        await recorder.record({
          stepName: "resolve_order",
          eventType: "error",
          toolName: "lookupOrder",
          inputJson: { orderId },
          outputJson: null,
          latencyMs: 32,
          retryCount: 0,
          error: "Simulated transient CRM timeout; retrying once.",
        });
      }

      const { value, error, latencyMs } = await measureLatency(async () => (orderId ? repository.findOrderBundle(orderId) : null));
      await recorder.record({
        stepName: "resolve_order",
        eventType: error ? "error" : "tool",
        toolName: "lookupOrder",
        inputJson: { orderId },
        outputJson: value
          ? {
              order: value.order,
              items: value.items.map((item) => ({
                id: item.id,
                name: item.name,
                finalSale: item.finalSale,
                digital: item.digital,
                personalized: item.personalized,
              })),
            }
          : null,
        latencyMs,
        retryCount: retryCounts.lookupOrder ?? 0,
        error: error?.message,
      });

      return { orderBundle: value ?? null, toolRetryCounts: retryCounts };
    },

    async evaluatePolicy(state: AgentState) {
      const { value, latencyMs } = await measureLatency(async () =>
        evaluateRefundPolicy({
          customer: state.customer ?? null,
          orderBundle: state.orderBundle ?? null,
          requesterEmail: state.parsed?.customerEmail,
          reason: state.parsed?.reason,
        }),
      );
      const decision =
        value ??
        evaluateRefundPolicy({
          customer: state.customer ?? null,
          orderBundle: state.orderBundle ?? null,
          requesterEmail: state.parsed?.customerEmail,
          reason: state.parsed?.reason,
        });

      await recorder.record({
        stepName: "evaluate_policy",
        eventType: "policy",
        toolName: "evaluateRefundPolicy",
        inputJson: {
          customerId: state.customer?.id,
          orderId: state.orderBundle?.order.id,
          reason: state.parsed?.reason,
        },
        outputJson: decision,
        latencyMs,
        ruleIds: decision.ruleIds,
      });

      return { decision };
    },

    async createDecision(state: AgentState) {
      if (!state.decision) return {};

      const { value, latencyMs } = await measureLatency(async () =>
        repository.saveDecision({
          conversationId: state.conversationId,
          orderId: state.orderBundle?.order.id,
          status: state.decision!.status,
          amountCents: state.decision!.amountCents,
          ruleIds: state.decision!.ruleIds,
          eligibleItemIds: state.decision!.eligibleItemIds,
          deniedItemIds: state.decision!.deniedItemIds,
          explanation: state.decision!.explanation,
        }),
      );

      await recorder.record({
        stepName: "create_decision",
        eventType: "tool",
        toolName: "createRefundDecision",
        inputJson: state.decision,
        outputJson: value,
        latencyMs,
        ruleIds: state.decision.ruleIds,
      });

      return { savedDecision: value };
    },
  };
}

export function createDynamicRefundToolDefinitions() {
  return [
    tool(async () => "Customer lookup is executed by the LangGraph tool runner.", {
      name: "lookupCustomer",
      description: "Look up a customer profile from the synthetic CRM by email address.",
      schema: z.object({
        email: z.string().email().describe("The customer email address from the refund request."),
      }),
    }),
    tool(async () => "Order lookup is executed by the LangGraph tool runner.", {
      name: "verifyOrderOwnership",
      description:
        "Verify that a refund request belongs to the customer before any order details are inspected or discussed. Use this before evaluating refund policy.",
      schema: z.object({
        email: z.string().email().optional().describe("The email address used for the purchase."),
        orderId: z.string().optional().describe("The ecommerce order ID, such as ORD-1001."),
      }),
    }),
    tool(async () => "Refund policy lookup is executed by the LangGraph tool runner.", {
      name: "readRefundPolicy",
      description: "Read the written corporate refund policy before validating the request.",
      schema: z.object({}),
    }),
    tool(async () => "Policy validation is executed by the LangGraph tool runner.", {
      name: "evaluateRefundPolicy",
      description:
        "Validate the refund request against customer data, order data, and the written refund policy. This tool returns the proposed decision.",
      schema: z.object({
        customerEmail: z.string().email().optional().describe("The requesting customer email."),
        orderId: z.string().optional().describe("The order ID being refunded."),
        reason: z.string().optional().describe("The customer-provided reason for requesting a refund."),
      }),
    }),
  ];
}

export function deterministicToolPlan(state: AgentState): AgentToolCall[] {
  const scenarioToolFacts = state.parsed ?? parseRefundRequest(state.userMessage);
  return [
    {
      id: "det_read_policy",
      name: "readRefundPolicy",
      args: {},
    },
    {
      id: "det_lookup_customer",
      name: "lookupCustomer",
      args: { email: scenarioToolFacts.customerEmail },
    },
    {
      id: "det_verify_ownership",
      name: "verifyOrderOwnership",
      args: { email: scenarioToolFacts.customerEmail, orderId: scenarioToolFacts.orderId },
    },
    {
      id: "det_evaluate_policy",
      name: "evaluateRefundPolicy",
      args: {
        customerEmail: scenarioToolFacts.customerEmail,
        orderId: scenarioToolFacts.orderId,
        reason: scenarioToolFacts.reason ?? state.userMessage,
      },
    },
  ].filter((call) => {
    if (call.name === "lookupCustomer") return Boolean(call.args.email);
    if (call.name === "verifyOrderOwnership") return Boolean(call.args.email || call.args.orderId);
    return true;
  });
}

function summarizeRules() {
  return Object.entries(refundRules)
    .map(([id, text]) => `${id}: ${text}`)
    .join("\n");
}

function normalizeToolCall(call: AgentToolCall): AgentToolCall {
  return {
    id: call.id || `${call.name}_${crypto.randomUUID()}`,
    name: call.name,
    args: call.args ?? {},
  };
}

function stableJson(value: unknown) {
  return JSON.stringify(value, Object.keys((value && typeof value === "object" ? value : {}) as Record<string, unknown>).sort());
}

function hasCompletedToolResult(results: AgentToolResult[], name: string, args: Record<string, unknown>) {
  const signature = stableJson(args);
  return results.some((result) => result.name === name && !result.error && stableJson(result.args) === signature);
}

export async function executeDynamicToolCalls(
  repository: Repository,
  recorder: TraceRecorder,
  state: AgentState,
): Promise<Partial<AgentState>> {
  const results: AgentToolResult[] = [...state.toolResults];
  const toolRetryCounts = { ...state.toolRetryCounts };
  let customer = state.customer;
  let orderBundle = state.orderBundle;
  let decision = state.decision;
  let policyText = state.policyText;
  let verification = state.verification;

  for (const rawCall of state.pendingToolCalls.map(normalizeToolCall)) {
    if (rawCall.name === "readRefundPolicy") {
      const { value, latencyMs } = await measureLatency(async () => summarizeRules());
      policyText = value ?? summarizeRules();
      const output = { policyText };
      results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: output });
      await recorder.record({
        stepName: "execute_tool",
        eventType: "tool",
        toolName: rawCall.name,
        inputJson: rawCall.args,
        outputJson: output,
        latencyMs,
        ruleIds: Object.keys(refundRules),
      });
      continue;
    }

    if (rawCall.name === "lookupCustomer") {
      const email = typeof rawCall.args.email === "string" ? rawCall.args.email : state.parsed?.customerEmail;
      const { value, error, latencyMs } = await measureLatency(async () => (email ? repository.findCustomerByEmail(email) : null));
      customer = value ?? null;
      const output = value ? { id: value.id, email: value.email, tier: value.tier, riskFlags: value.riskFlags } : null;
      results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: output, error: error?.message });
      await recorder.record({
        stepName: "execute_tool",
        eventType: error ? "error" : "tool",
        toolName: rawCall.name,
        inputJson: { email },
        outputJson: output,
        latencyMs,
        error: error?.message,
      });
      continue;
    }

    if (rawCall.name === "verifyOrderOwnership") {
      const email = typeof rawCall.args.email === "string" ? rawCall.args.email : state.parsed?.customerEmail;
      const orderId = typeof rawCall.args.orderId === "string" ? rawCall.args.orderId : state.parsed?.orderId;
      const effectiveArgs = { email, orderId };
      const previousResult = results.find(
        (result) =>
          result.name === rawCall.name &&
          !result.error &&
          stableJson(result.args) === stableJson(effectiveArgs),
      );

      if (previousResult) {
        verification = previousResult.result as typeof verification;
        await recorder.record({
          stepName: "execute_tool",
          eventType: "tool",
          toolName: rawCall.name,
          inputJson: effectiveArgs,
          outputJson: { skipped: true, reason: "Duplicate verification call with unchanged inputs.", previousResult: previousResult.result },
          latencyMs: 0,
          retryCount: toolRetryCounts.verifyOrderOwnership ?? 0,
        });
        continue;
      }
      const retryCount = toolRetryCounts.verifyOrderOwnership ?? 0;

      if (state.scenarioId === "tool-retry" && retryCount === 0) {
        toolRetryCounts.verifyOrderOwnership = 1;
        await recorder.record({
          stepName: "execute_tool",
          eventType: "error",
          toolName: rawCall.name,
          inputJson: { email, orderId },
          outputJson: null,
          latencyMs: 32,
          retryCount: 0,
          error: "Simulated transient verification timeout; retrying once.",
        });
      }

      const { value, error, latencyMs } = await measureLatency(async () => repository.verifyOrderOwnership(effectiveArgs));
      verification = value;
      customer = verification?.customer ?? customer ?? null;
      orderBundle = verification?.verifiedOrder ?? null;
      const output = verification
        ? verification.status === "verified"
          ? {
              status: verification.status,
              safeMessage: verification.safeMessage,
              customer: verification.customer
                ? { id: verification.customer.id, email: verification.customer.email, tier: verification.customer.tier }
                : undefined,
              order: verification.verifiedOrder?.order,
              items: verification.verifiedOrder?.items.map((item) => ({
                id: item.id,
                name: item.name,
                finalSale: item.finalSale,
                digital: item.digital,
                personalized: item.personalized,
              })),
            }
          : {
              status: verification.status,
              safeMessage: verification.safeMessage,
            }
        : null;
      results.push({ callId: rawCall.id, name: rawCall.name, args: effectiveArgs, result: output, error: error?.message });
      await recorder.record({
        stepName: "execute_tool",
        eventType: error ? "error" : "tool",
        toolName: rawCall.name,
        inputJson: effectiveArgs,
        outputJson: output,
        latencyMs,
        retryCount: toolRetryCounts.verifyOrderOwnership ?? 0,
        error: error?.message,
      });
      continue;
    }

    if (rawCall.name === "lookupOrder") {
      const error = "Direct order lookup is unavailable until ownership is verified. Use verifyOrderOwnership instead.";
      results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: null, error });
      await recorder.record({
        stepName: "execute_tool",
        eventType: "error",
        toolName: rawCall.name,
        inputJson: rawCall.args,
        outputJson: null,
        latencyMs: 1,
        error,
      });
      continue;
    }

    if (rawCall.name === "evaluateRefundPolicy") {
      const email = typeof rawCall.args.customerEmail === "string" ? rawCall.args.customerEmail : state.parsed?.customerEmail;
      const orderId = typeof rawCall.args.orderId === "string" ? rawCall.args.orderId : state.parsed?.orderId;
      const reason = typeof rawCall.args.reason === "string" ? rawCall.args.reason : state.parsed?.reason ?? state.userMessage;
      const effectiveArgs = { customerEmail: email, orderId, reason };

      if (hasCompletedToolResult(results, rawCall.name, effectiveArgs)) {
        await recorder.record({
          stepName: "execute_tool",
          eventType: "tool",
          toolName: rawCall.name,
          inputJson: effectiveArgs,
          outputJson: { skipped: true, reason: "Duplicate policy evaluation with unchanged inputs." },
          latencyMs: 0,
        });
        continue;
      }

      if (!verification || verification.status !== "verified") {
        verification = await repository.verifyOrderOwnership({ email, orderId });
        customer = verification.customer ?? customer ?? null;
        orderBundle = verification.verifiedOrder ?? null;
      }

      const { value, latencyMs } = await measureLatency(async () =>
        evaluateRefundPolicy({
          customer: customer ?? null,
          orderBundle: orderBundle ?? null,
          requesterEmail: email,
          reason,
          verification,
        }),
      );
      decision =
        value ??
        evaluateRefundPolicy({
          customer: customer ?? null,
          orderBundle: orderBundle ?? null,
          requesterEmail: email,
          reason,
          verification,
        });
      results.push({ callId: rawCall.id, name: rawCall.name, args: effectiveArgs, result: decision });
      await recorder.record({
        stepName: "execute_tool",
        eventType: "policy",
        toolName: rawCall.name,
        inputJson: effectiveArgs,
        outputJson: decision,
        latencyMs,
        ruleIds: decision.ruleIds,
      });
      continue;
    }

    const error = `Unknown tool requested by agent: ${rawCall.name}`;
    results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: null, error });
    await recorder.record({
      stepName: "execute_tool",
      eventType: "error",
      toolName: rawCall.name,
      inputJson: rawCall.args,
      outputJson: null,
      latencyMs: 1,
      error,
    });
  }

  return {
    toolResults: results,
    customer,
    orderBundle,
    decision,
    verification,
    policyText,
    toolRetryCounts,
    pendingToolCalls: [],
  };
}
