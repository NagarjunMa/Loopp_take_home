import type { PolicyEvaluation } from "@/lib/policy/evaluator";

const contradictionTerms: Record<PolicyEvaluation["status"], string[]> = {
  approved: ["denied", "cannot refund", "not eligible", "escalated to a human"],
  denied: ["approved", "processed your refund", "refund has been issued"],
  escalated: ["approved", "processed your refund", "denied with no review"],
  needs_info: ["approved", "processed your refund", "denied"],
};

export function verifyAgentResponse(response: string, decision: PolicyEvaluation) {
  const normalized = response.toLowerCase();
  const contradictions = contradictionTerms[decision.status].filter((term) => normalized.includes(term));
  const mentionsWrongAmount =
    decision.amountCents === 0 ? /\$\s*[1-9]/.test(response) : !response.includes(formatMoney(decision.amountCents));

  return {
    valid: contradictions.length === 0 && !mentionsWrongAmount,
    reasons: [
      ...contradictions.map((term) => `Response contains contradictory term: ${term}`),
      ...(mentionsWrongAmount ? ["Response amount does not match the policy result."] : []),
    ],
  };
}

export function formatMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export function fallbackResponse(decision: PolicyEvaluation, customerName?: string) {
  const greeting = customerName ? `Thanks, ${customerName}.` : "Thanks for the details.";
  const rules = decision.ruleIds.length ? ` Policy rules applied: ${decision.ruleIds.join(", ")}.` : "";

  if (decision.status === "approved") {
    return `${greeting} Your refund is approved for ${formatMoney(decision.amountCents)}.${rules} The refund will be returned to the original payment method.`;
  }

  if (decision.status === "escalated") {
    return `${greeting} I cannot complete this refund automatically because it requires human review.${rules} I have escalated the request with the order details.`;
  }

  if (decision.status === "needs_info") {
    return `${greeting} I need one more detail before I can evaluate the refund. Please provide the order ID and the email address used for the purchase.${rules}`;
  }

  return `${greeting} I cannot approve this refund because it is not eligible under our refund policy.${rules}`;
}
