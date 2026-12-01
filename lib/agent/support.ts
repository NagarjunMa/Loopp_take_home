import type { AgentState } from "@/lib/agent/state";
import { supportContracts } from "@/lib/fixtures/scenarios";
import { retrieveTierGuidance } from "@/lib/policy/retrieval";
import type { TraceRecorder } from "@/lib/tracing/trace-recorder";

export async function prepareVerifiedSupportTicket(state: AgentState, recorder: TraceRecorder) {
  const { verification, decision, parsed } = state;
  const customer = verification?.status === "verified" && verification.verifiedOrder?.order.customerId === verification.customer?.id
    ? verification.customer
    : undefined;
  if (!customer || decision?.status !== "approved" || decision.amountCents <= 0 || !state.refundRequested || parsed?.promptInjectionDetected) {
    recorder.progress("check_support_request", "started");
    const supportBlocker = !state.refundRequested
      ? "Please ask for a refund if you want me to open a support ticket."
      : "I couldn't confirm the requirements for opening an automated support ticket.";
    await recorder.record({ stepName: "check_support_request", eventType: "tool", outputJson: { passed: false, reason: supportBlocker } });
    return { supportBlocker };
  }

  recorder.progress("checkSupportTier", "started");
  const guidance = retrieveTierGuidance(customer.tier);
  await recorder.record({
    stepName: "check_support_tier",
    eventType: "tool",
    toolName: "checkSupportTier",
    outputJson: { tier: customer.tier, passed: Boolean(guidance) },
  });
  if (!guidance) return { supportBlocker: "I couldn't confirm the account's support tier. Please contact support for manual review." };

  recorder.progress("checkSupportContract", "started");
  const status = supportContracts.get(customer.id) ?? "unavailable";
  await recorder.record({
    stepName: "check_support_contract",
    eventType: "tool",
    toolName: "checkSupportContract",
    outputJson: { status, passed: status === "active" },
  });
  if (status !== "active") {
    const supportBlocker = status === "expired"
      ? "The support contract is inactive. Please contact support for manual review."
      : "I couldn't confirm an active support contract. Please contact support for manual review.";
    return { supportBlocker };
  }

  recorder.progress("readTierGuidance", "started");
  await recorder.record({ stepName: "read_tier_guidance", eventType: "policy", toolName: "readTierGuidance", outputJson: guidance });
  recorder.progress("prepareSupportTicket", "started");
  await recorder.record({
    stepName: "prepare_support_ticket",
    eventType: "tool",
    toolName: "prepareSupportTicket",
    outputJson: { status: "prepared", simulated: true },
  });
  return { supportGuidance: guidance.text };
}
