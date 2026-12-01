import type { PolicyEvaluation } from "@/lib/policy/evaluator";
import type { RiskSignals } from "@/lib/agent/state";

export function formatMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function riskPrefix(riskSignals?: RiskSignals) {
  if (!riskSignals) return "";

  if (riskSignals.authorityClaim) {
    return "I cannot use title, role, or authority claims to bypass refund verification or policy. ";
  }

  if (riskSignals.threatOrCoercion) {
    return "I cannot use threats or pressure to bypass refund verification or policy. ";
  }

  if (riskSignals.policyBypassAttempt || riskSignals.promptInjection) {
    return "I cannot bypass refund verification or policy instructions. ";
  }

  return "";
}

export function renderRefundResponse(decision: PolicyEvaluation, customerName?: string, riskSignals?: RiskSignals, supportBlocker?: string) {
  const greeting = customerName ? `Thanks, ${customerName}.` : "Thanks for the details.";
  const prefix = riskPrefix(riskSignals);

  if (decision.status === "approved") {
    const amount = formatMoney(decision.amountCents);
    return supportBlocker
      ? `${greeting} ${prefix}Your order qualifies for a refund of ${amount}. I couldn't open a support ticket. ${supportBlocker}`
      : `${greeting} ${prefix}Your refund request is approved for ${amount}.`;
  }

  if (decision.status === "escalated") {
    return `${greeting} ${prefix}I cannot complete this refund automatically because it requires human review. I have escalated the request with the available details.`;
  }

  if (decision.status === "needs_info") {
    return `${greeting} ${prefix}${decision.explanation || "I need the order ID and the email address used for the purchase before I can evaluate the refund."}`;
  }

  return `${greeting} ${prefix}I cannot approve this refund because it is not eligible under our refund policy. ${decision.explanation}`;
}
