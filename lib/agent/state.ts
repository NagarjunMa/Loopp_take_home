import { Annotation } from "@langchain/langgraph";
import type { Customer, OrderBundle, RefundDecision } from "@/lib/db/types";
import type { PolicyEvaluation } from "@/lib/policy/evaluator";

export type ParsedRefundRequest = {
  intent: "refund_request" | "other";
  customerEmail?: string;
  orderId?: string;
  reason?: string;
  promptInjectionDetected: boolean;
  confidence: number;
};

export const AgentStateAnnotation = Annotation.Root({
  conversationId: Annotation<string>(),
  scenarioId: Annotation<string | undefined>(),
  userMessage: Annotation<string>(),
  parsed: Annotation<ParsedRefundRequest | undefined>(),
  customer: Annotation<Customer | null | undefined>(),
  orderBundle: Annotation<OrderBundle | null | undefined>(),
  decision: Annotation<PolicyEvaluation | undefined>(),
  savedDecision: Annotation<RefundDecision | undefined>(),
  assistantMessage: Annotation<string | undefined>(),
  verifierRetryCount: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  toolRetryCounts: Annotation<Record<string, number>>({
    reducer: (_left, right) => right,
    default: () => ({}),
  }),
});

export type AgentState = typeof AgentStateAnnotation.State;
