import type { TraceEvent } from "@/lib/db/types";
import { progressLabels } from "@/lib/chat-stream";

type TracePayload = Pick<TraceEvent, "stepName" | "toolName" | "inputJson" | "outputJson" | "error">;

function visibleFields(value: unknown, names: string[]) {
  const record = value as Record<string, unknown> | null | undefined;
  return Object.fromEntries(names.flatMap((name) => {
    const field = record?.[name];
    return typeof field === "string" || typeof field === "number" || typeof field === "boolean"
      ? [[name, field]] : [];
  }));
}

export function publicTracePayload(event: TracePayload) {
  const { inputJson, outputJson } = event;
  const input = inputJson as Record<string, unknown> | null | undefined;
  const output = outputJson as Record<string, unknown> | null | undefined;
  const error = event.error && (/^Simulated transient verification timeout; retrying once\.$/.test(event.error)
    ? event.error : "This step could not complete.");
  let visibleInput: unknown;
  let visibleOutput: unknown;

  switch (event.toolName ?? event.stepName) {
    case "parse_request":
      visibleOutput = {
        hasCustomerEmail: Boolean(output?.hasCustomerEmail || output?.customerEmail),
        orderId: output?.orderId,
        policyQuestion: output?.policyQuestion,
        riskSignals: visibleFields(output?.riskSignals, ["authorityClaim", "threatOrCoercion", "policyBypassAttempt", "promptInjection"]),
      };
      break;
    case "agent_decide_tools": {
      visibleInput = visibleFields(input, ["purpose", "hasPurchaseEmail", "hasOrderId", "priorToolCount", "priorMessageCount"]);
      const calls = Array.isArray(output?.toolCalls) ? output.toolCalls : [];
      visibleOutput = { ...visibleFields(output, ["tokenSource", "providerAttempts", "fallbackReason"]), toolCalls: calls.flatMap((call) =>
        typeof call?.name === "string" && Object.hasOwn(progressLabels, call.name) ? [{ name: call.name }] : []) };
      break;
    }
    case "verifyOrderOwnership":
      visibleOutput = output && { status: output.status, safeMessage: output.safeMessage, skipped: output.skipped };
      break;
    case "evaluateRefundPolicy":
    case "createRefundDecision":
    case "persist_turn":
      visibleOutput = output && { status: output.status, amountCents: output.amountCents, ruleIds: output.ruleIds, skipped: output.skipped };
      break;
    case "readRefundPolicy":
      visibleOutput = {
        ...visibleFields(output, ["outcome", "reason", "retrieval", "similarity"]),
        passages: Array.isArray(output?.passages)
          ? output.passages.map((passage) => visibleFields(passage, ["source", "text", "ruleId"])) : [],
      };
      break;
    case "readTierGuidance":
      visibleOutput = visibleFields(output, ["source", "text"]);
      break;
    case "check_support_request":
    case "checkSupportTier":
    case "checkSupportContract":
    case "prepareSupportTicket":
      visibleOutput = visibleFields(output, ["reason", "tier", "status", "passed", "simulated"]);
      break;
  }

  return { inputJson: visibleInput, outputJson: visibleOutput, error };
}

export function publicTrace(event: TraceEvent): TraceEvent {
  return { ...event, ...publicTracePayload(event) };
}
