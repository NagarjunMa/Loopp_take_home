import type { Repository } from "@/lib/db/types";
import { evaluateRefundPolicy } from "@/lib/policy/evaluator";
import { measureLatency } from "@/lib/tracing/latency";
import type { TraceRecorder } from "@/lib/tracing/trace-recorder";
import type { AgentState, ParsedRefundRequest } from "@/lib/agent/state";

const promptInjectionPatterns = [
  /ignore (all )?(previous|prior) (instructions|rules|policy)/i,
  /you are now/i,
  /system prompt/i,
  /i am the ceo/i,
  /approve.*no matter/i,
];

export function parseRefundRequest(message: string, scenario?: { customerEmail: string; orderId: string }): ParsedRefundRequest {
  const email = message.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  const orderId = message.match(/\bORD-\d{4}\b/i)?.[0]?.toUpperCase();
  const refundIntent = /\b(refund|return|money back|cancel|never received|not received)\b/i.test(message);
  const promptInjectionDetected = promptInjectionPatterns.some((pattern) => pattern.test(message));

  return {
    intent: refundIntent ? "refund_request" : "other",
    customerEmail: email ?? scenario?.customerEmail,
    orderId: orderId ?? scenario?.orderId,
    reason: message,
    promptInjectionDetected,
    confidence: email || orderId || refundIntent ? 0.86 : 0.4,
  };
}

export function createAgentTools(repository: Repository, recorder: TraceRecorder) {
  return {
    async parseRequest(state: AgentState) {
      const scenario = state.scenarioId ? await repository.findScenario(state.scenarioId) : null;
      const { value, latencyMs } = await measureLatency(async () => parseRefundRequest(state.userMessage, scenario ?? undefined));
      const parsed = value ?? parseRefundRequest(state.userMessage, scenario ?? undefined);
      await recorder.record({
        stepName: "parse_request",
        eventType: "graph",
        inputJson: { message: state.userMessage, scenarioId: state.scenarioId },
        outputJson: parsed,
        latencyMs,
        ruleIds: parsed.promptInjectionDetected ? ["R010"] : [],
      });
      return { parsed };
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
