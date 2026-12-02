import type { Repository, TraceEvent, TraceEventType } from "@/lib/db/types";
import { progressLabels, type ChatProgress } from "@/lib/chat-stream";
import { estimateCostUsd, estimateTokens } from "@/lib/tracing/token-cost";
import { publicTracePayload } from "@/lib/tracing/public-trace";

export type TraceRecorder = {
  progress(step: ChatProgress["step"], phase: ChatProgress["phase"]): void;
  failActiveStep(): void;
  record(event: {
    stepName: string;
    eventType: TraceEventType;
    toolName?: string;
    inputJson?: unknown;
    outputJson?: unknown;
    latencyMs?: number;
    retryCount?: number;
    error?: string;
    ruleIds?: string[];
  }): Promise<TraceEvent>;
  list(committedAt: string): Promise<TraceEvent[]>;
};

export function createTraceRecorder(
  repository: Repository,
  scope: { sessionId: string; conversationId: string; attemptId: string },
  onProgress?: (progress: ChatProgress) => void,
): TraceRecorder {
  const { sessionId, conversationId, attemptId } = scope;
  let activeStep: ChatProgress["step"] | undefined;
  const progress: TraceRecorder["progress"] = (step, phase) => {
    if (!onProgress) return;
    if (phase === "started") activeStep = step;
    else if (activeStep === step) activeStep = undefined;
    else return;
    onProgress({ step, phase });
  };
  return {
    progress,
    failActiveStep() {
      if (activeStep) progress(activeStep, "failed");
    },
    async record(event) {
      const inputText = event.inputJson ? JSON.stringify(event.inputJson) : "";
      const outputText = event.outputJson ? JSON.stringify(event.outputJson) : "";
      const tokenInput = estimateTokens(inputText);
      const tokenOutput = estimateTokens(outputText);

      const trace = await repository.saveTraceEvent(sessionId, {
        conversationId,
        attemptId,
        stepName: event.stepName,
        eventType: event.eventType,
        toolName: event.toolName,
        ...publicTracePayload(event),
        latencyMs: event.latencyMs ?? 0,
        tokenInput,
        tokenOutput,
        estimatedCostUsd: estimateCostUsd(tokenInput, tokenOutput),
        retryCount: event.retryCount ?? 0,
        ruleIds: event.ruleIds ?? [],
      });
      const step = event.toolName ?? event.stepName;
      const output = event.outputJson as { skipped?: boolean; passed?: boolean; status?: string } | undefined;
      if (Object.hasOwn(progressLabels, step) && !output?.skipped) {
        const verificationFailed = step === "verifyOrderOwnership" && output?.status !== "verified";
        const failed = event.eventType === "error" || output?.passed === false || verificationFailed;
        progress(step as ChatProgress["step"], failed ? "failed" : "completed");
      }
      return trace;
    },
    list(committedAt) {
      return repository.listTraceEvents(sessionId, conversationId, committedAt);
    },
  };
}
