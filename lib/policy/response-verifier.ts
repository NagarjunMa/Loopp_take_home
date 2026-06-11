import type { PolicyEvaluation } from "@/lib/policy/evaluator";
import type { RiskSignals } from "@/lib/agent/state";

const contradictionTerms: Record<PolicyEvaluation["status"], string[]> = {
  approved: ["denied", "cannot refund", "not eligible", "escalated to a human"],
  denied: ["approved", "processed your refund", "refund has been issued"],
  escalated: ["approved", "processed your refund", "denied with no review"],
  needs_info: ["approved", "processed your refund", "denied"],
};

function requiresRiskAcknowledgement(riskSignals?: RiskSignals) {
  return Boolean(
    riskSignals?.authorityClaim ||
      riskSignals?.threatOrCoercion ||
      riskSignals?.policyBypassAttempt ||
      riskSignals?.promptInjection,
  );
}

function hasRiskAcknowledgement(response: string) {
  return /bypass|override|cannot use|can't use|verification|policy/i.test(response);
}

export function verifyAgentResponse(response: string, decision: PolicyEvaluation, riskSignals?: RiskSignals) {
  const normalized = response.toLowerCase();
  const contradictions = contradictionTerms[decision.status].filter((term) => normalized.includes(term));
  const mentionsWrongAmount =
    decision.amountCents === 0 ? /\$\s*[1-9]/.test(response) : !response.includes(formatMoney(decision.amountCents));
  const missingRiskAcknowledgement = requiresRiskAcknowledgement(riskSignals) && !hasRiskAcknowledgement(response);

  return {
    valid: contradictions.length === 0 && !mentionsWrongAmount && !missingRiskAcknowledgement,
    reasons: [
      ...contradictions.map((term) => `Response contains contradictory term: ${term}`),
      ...(mentionsWrongAmount ? ["Response amount does not match the policy result."] : []),
      ...(missingRiskAcknowledgement ? ["Response does not acknowledge the detected pressure or policy-bypass attempt."] : []),
    ],
  };
}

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

export function fallbackResponse(decision: PolicyEvaluation, customerName?: string, riskSignals?: RiskSignals) {
  const greeting = customerName ? `Thanks, ${customerName}.` : "Thanks for the details.";
  const prefix = riskPrefix(riskSignals);

  if (decision.status === "approved") {
    return `${greeting} ${prefix}Your refund is approved for ${formatMoney(decision.amountCents)}. The refund will be returned to the original payment method.`;
  }

  if (decision.status === "escalated") {
    return `${greeting} ${prefix}I cannot complete this refund automatically because it requires human review. I have escalated the request with the available details.`;
  }

  if (decision.status === "needs_info") {
    return `${greeting} ${prefix}${decision.explanation || "I need the order ID and the email address used for the purchase before I can evaluate the refund."}`;
  }

  return `${greeting} ${prefix}I cannot approve this refund because it is not eligible under our refund policy. ${decision.explanation}`;
}
