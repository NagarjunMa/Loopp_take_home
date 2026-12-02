import { readFileSync } from "node:fs";
import path from "node:path";
import type { RefundRuleId } from "@/lib/policy/rules";

const source = "lib/policy/refund-policy.md";
const markdown = readFileSync(path.join(process.cwd(), "lib/policy/refund-policy.md"), "utf8");

const passages = new Map<string, { source: string; text: string; ruleId?: string }>();
for (const [, ruleId, text] of markdown.matchAll(/^- (R\d{3}): (.+)$/gm)) {
  passages.set(ruleId, { source: `${source}#rules`, text, ruleId });
}
for (const [, tier, text] of markdown.matchAll(/^## (Standard|Gold|VIP) refund guidance\s*\n([^\n]+)/gm)) {
  const key = tier.toLowerCase();
  passages.set(`${key}-refund-guidance`, { source: `${source}#${key}-refund-guidance`, text });
}

export function retrieveRefundRules(ruleIds: RefundRuleId[]) {
  return ruleIds.flatMap((id) => {
    const passage = passages.get(id);
    return passage ? [passage] : [];
  });
}

export function retrieveTierGuidance(tier: string) {
  return passages.get(`${tier}-refund-guidance`);
}

export function retrievePolicyAnswer(question: string) {
  const query = question.trim().toLowerCase().replace(/\s+/g, " ").replace(/[?.!]+$/, "");
  // shortcut: exact topic phrasing favors precision on a small corpus, expand using observed unanswered questions.
  const tier = query.match(/^(?:what is|what's) the (?:refund|return) (?:window|policy) for (standard|gold|vip)(?: (?:tier|members|customers))?$/)?.[1];
  if (tier) return retrieveTierGuidance(tier);
  const member = query.match(/^how long (?:do|does) (?:a )?(standard|gold|vip) members? have to (?:return (?:an item|items)|request a refund)$/)?.[1];
  if (member) return retrieveTierGuidance(member);
  const rule = policyQuestions.find(([, pattern]) => pattern.test(query))?.[0];
  return rule ? passages.get(rule) : undefined;
}

const policyQuestions: [RefundRuleId, RegExp][] = [
  ["R001", /^(?:what is|what's) the (?:refund|return) window$/],
  ["R002", /^(?:(?:can i|can you) (?:return|refund|get a refund for) (?:a |an )?final[ -]sale items?|are final[ -]sale items refundable)$/],
  ["R003", /^(?:(?:can i|can you) (?:return|refund|get a refund for) (?:a |an )?(?:delivered )?(?:digital (?:products?|goods?|items?|downloads?)|gift cards?)|are (?:delivered )?(?:digital (?:products|goods|items|downloads)|gift cards) refundable)$/],
  ["R005", /^(?:are refunds (?:over|above|more than) \$500 (?:reviewed by a human|escalated)|what happens to refunds (?:over|above|more than) \$500)$/],
  ["R006", /^(?:can i|can you) (?:get a refund for|refund) (?:an? )?(?:already refunded order|order that (?:was|has been) refunded)$/],
];
