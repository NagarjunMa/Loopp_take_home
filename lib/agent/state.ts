import { Annotation } from "@langchain/langgraph";
import type { ChatMessage, Customer, OrderBundle, OrderOwnershipVerification } from "@/lib/db/types";
import type { PolicyEvaluation } from "@/lib/policy/evaluator";

export type ParsedRefundRequest = {
  intent: "refund_request" | "other";
  customerEmail?: string;
  orderId?: string;
  reason?: string;
  promptInjectionDetected: boolean;
  confidence: number;
  pressureDetected: boolean;
  riskSignals: RiskSignals;
};

export type ConversationFacts = {
  customerEmail?: string;
  orderId?: string;
};

export type RiskSignals = {
  promptInjection: boolean;
  authorityClaim: boolean;
  threatOrCoercion: boolean;
  policyBypassAttempt: boolean;
};

export type AgentToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type AgentToolResult = {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  error?: string;
};

export const AgentStateAnnotation = Annotation.Root({
  conversationId: Annotation<string>(),
  scenarioId: Annotation<string | undefined>(),
  userMessage: Annotation<string>(),
  lastResolvedRefundAt: Annotation<string | undefined>(),
  conversationMessages: Annotation<ChatMessage[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  parsed: Annotation<ParsedRefundRequest | undefined>(),
  policyQuestion: Annotation<boolean>(),
  agentStepCount: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  pendingToolCalls: Annotation<AgentToolCall[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  toolResults: Annotation<AgentToolResult[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  customer: Annotation<Customer | null | undefined>(),
  verification: Annotation<OrderOwnershipVerification | undefined>(),
  orderBundle: Annotation<OrderBundle | null | undefined>(),
  decision: Annotation<PolicyEvaluation | undefined>(),
  policyReply: Annotation<string | undefined>(),
  refundRequested: Annotation<boolean>(),
  supportBlocker: Annotation<string | undefined>(),
  supportGuidance: Annotation<string | undefined>(),
  toolRetryCounts: Annotation<Record<string, number>>({
    reducer: (_left, right) => right,
    default: () => ({}),
  }),
});

export type AgentState = typeof AgentStateAnnotation.State;
