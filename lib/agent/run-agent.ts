import { buildRefundGraph } from "@/lib/agent/graph";
import { getRepository, usingDemoMemoryStore } from "@/lib/db/repositories";
import type { DecisionStatus } from "@/lib/db/types";
import { fallbackResponse } from "@/lib/policy/response-verifier";
import { createTraceRecorder } from "@/lib/tracing/trace-recorder";

export type RunAgentInput = {
  conversationId?: string;
  message: string;
  scenarioId?: string;
};

export async function runRefundAgent(input: RunAgentInput) {
  const repository = getRepository();
  const conversation = input.conversationId
    ? (await repository.getConversation(input.conversationId)) ?? (await repository.createConversation(input.scenarioId))
    : await repository.createConversation(input.scenarioId);

  const recorder = createTraceRecorder(repository, conversation.id);
  const graph = buildRefundGraph(repository, recorder);
  const conversationMessages = await repository.listMessages(conversation.id);

  const result = await graph.invoke(
    {
      conversationId: conversation.id,
      scenarioId: input.scenarioId ?? conversation.scenarioId,
      userMessage: input.message,
      conversationMessages,
      verifierRetryCount: 0,
      toolRetryCounts: {},
    },
    { recursionLimit: 24 },
  );

  const trace = await recorder.list();
  const decision = result.decision ?? {
    status: "needs_info" as DecisionStatus,
    amountCents: 0,
    ruleIds: ["R010"],
    eligibleItemIds: [],
    deniedItemIds: [],
    explanation: "The agent could not complete the evaluation.",
  };

  return {
    conversationId: conversation.id,
    assistantMessage: result.assistantMessage ?? fallbackResponse(decision, result.customer?.name, result.parsed?.riskSignals),
    decision: {
      status: decision.status,
      amountCents: decision.amountCents,
      ruleIds: decision.ruleIds,
    },
    trace,
    usingDemoMemoryStore: usingDemoMemoryStore(),
  };
}
