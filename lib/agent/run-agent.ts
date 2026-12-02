import { createHash } from "node:crypto";
import { buildRefundGraph } from "@/lib/agent/graph";
import { ConversationError } from "@/lib/db/conversation-error";
import { getRepository, usingDemoMemoryStore } from "@/lib/db/repositories";
import { renderRefundResponse } from "@/lib/policy/refund-response";
import { createTraceRecorder } from "@/lib/tracing/trace-recorder";
import type { ChatProgress } from "@/lib/chat-stream";
import { publicTrace } from "@/lib/tracing/public-trace";

export type RunAgentInput = {
  sessionId: string;
  turnId: string;
  conversationId?: string;
  message: string;
  scenarioId?: string;
};

export async function runRefundAgent(input: RunAgentInput, onProgress?: (event: ChatProgress) => void) {
  const repository = getRepository();
  const { sessionId, turnId, message } = input;
  const conversation = input.conversationId
    ? await repository.getConversation(sessionId, input.conversationId)
    : await repository.startConversation(sessionId, turnId, input.scenarioId);
  if (!conversation) throw new ConversationError(404, "Conversation unavailable. Start a new conversation.");

  const ticketId = `SUP-${createHash("sha256").update(`${conversation.id}:${turnId}`).digest("hex").slice(0, 32)}`;
  const ticketConfirmation = ` Simulated support ticket ${ticketId} was opened.`;
  const attemptId = crypto.randomUUID();
  const recorder = createTraceRecorder(repository, { sessionId, conversationId: conversation.id, attemptId }, onProgress);
  let turn = await repository.getCompletedTurn(sessionId, conversation.id, turnId);
  if (turn && turn.userMessage !== message) {
    throw new ConversationError(409, "This turn ID was already used for a different message.");
  }
  if (!turn) {
    const graph = buildRefundGraph(repository, recorder);
    const [conversationMessages, lastResolvedRefund] = input.conversationId
      ? await Promise.all([
        repository.listMessages(sessionId, conversation.id),
        repository.getLatestDecision(sessionId, conversation.id, { resolvedRefundOnly: true }),
      ])
      : [[], null];
    const result = await graph.invoke(
      {
        conversationId: conversation.id,
        scenarioId: conversation.scenarioId,
        userMessage: message,
        conversationMessages,
        lastResolvedRefundAt: lastResolvedRefund?.createdAt,
      },
      { recursionLimit: 24 },
    ).catch((error) => {
      recorder.failActiveStep();
      throw error;
    });
    const decision = result.decision ?? {
      status: "needs_info" as const,
      amountCents: 0,
      ruleIds: ["R010"],
      eligibleItemIds: [],
      deniedItemIds: [],
      explanation: "The agent could not complete the evaluation.",
    };
    const verifiedName = result.verification?.status === "verified" ? result.verification.customer?.name : undefined;
    const response = result.policyReply ?? renderRefundResponse(decision, verifiedName, result.parsed?.riskSignals, result.supportBlocker);

    recorder.progress("persist_turn", "started");
    try {
      turn = await repository.saveTurn({
        sessionId,
        conversationId: conversation.id,
        turnId,
        attemptId,
        previousUpdatedAt: conversation.updatedAt,
        userMessage: message,
        assistantMessage: result.supportGuidance ? `${response} ${result.supportGuidance}${ticketConfirmation}` : response,
        decision: { ...decision, conversationId: conversation.id, orderId: result.verification?.verifiedOrder?.order.id },
      });
      recorder.progress("persist_turn", "completed");
    } catch (error) {
      recorder.failActiveStep();
      await recorder.record({
        stepName: "persist_turn",
        eventType: "error",
        inputJson: { turnId },
        latencyMs: 0,
        error: error instanceof ConversationError ? error.message : "The turn could not be committed.",
      }).catch(() => undefined);
      throw error;
    }
  }

  const { status, amountCents, ruleIds } = turn.decision;
  const trace = await recorder.list(turn.decision.createdAt).catch(() => []);
  return {
    conversationId: conversation.id,
    turnId,
    assistantMessage: turn.assistantMessage,
    // shortcut: the committed turn is the simulated ticket record, use a dedicated action record when integrating a ticket service.
    ...(status === "approved" && turn.assistantMessage.endsWith(ticketConfirmation) ? { ticketId } : {}),
    decision: { status, amountCents, ruleIds },
    trace: trace.map(publicTrace),
    usingDemoMemoryStore: usingDemoMemoryStore(),
  };
}
