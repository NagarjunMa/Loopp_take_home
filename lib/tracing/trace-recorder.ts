import type { Repository, TraceEvent, TraceEventType } from "@/lib/db/types";
import { estimateCostUsd, estimateTokens } from "@/lib/tracing/token-cost";

export type TraceRecorder = {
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
  list(): Promise<TraceEvent[]>;
};

export function createTraceRecorder(repository: Repository, conversationId: string): TraceRecorder {
  return {
    async record(event) {
      const inputText = event.inputJson ? JSON.stringify(event.inputJson) : "";
      const outputText = event.outputJson ? JSON.stringify(event.outputJson) : "";
      const tokenInput = estimateTokens(inputText);
      const tokenOutput = estimateTokens(outputText);

      return repository.saveTraceEvent({
        conversationId,
        stepName: event.stepName,
        eventType: event.eventType,
        toolName: event.toolName,
        inputJson: event.inputJson,
        outputJson: event.outputJson,
        latencyMs: event.latencyMs ?? 0,
        tokenInput,
        tokenOutput,
        estimatedCostUsd: estimateCostUsd(tokenInput, tokenOutput),
        retryCount: event.retryCount ?? 0,
        error: event.error,
        ruleIds: event.ruleIds ?? [],
      });
    },
    list() {
      return repository.listTraceEvents(conversationId);
    },
  };
}
