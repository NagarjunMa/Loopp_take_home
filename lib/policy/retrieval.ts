import { createSupabaseServerClient, hasSupabaseServerConfig } from "@/lib/db/supabase-server";
import { parsePolicyPassages, policyEmbedding, policyRevision } from "@/lib/policy/passages";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RefundRuleId } from "@/lib/policy/rules";

const markdown = readFileSync(path.join(process.cwd(), "lib/policy/refund-policy.md"), "utf8");
const passages = parsePolicyPassages(markdown);
const revision = policyRevision(markdown);

export function retrieveRefundRules(ruleIds: RefundRuleId[]) {
  return ruleIds.flatMap((id) => {
    const passage = passages.get(id);
    return passage ? [passage] : [];
  });
}

export function retrieveTierGuidance(tier: string) {
  return passages.get(`${tier}-refund-guidance`);
}

export async function retrievePolicyAnswer(question: string) {
  const key = supportedPolicyTopic(question);
  if (!key) return undefined;
  const passage = passages.get(key);
  if (!passage || !hasSupabaseServerConfig()) return passage;

  // Use only a ranked passage for the recognized topic. Similar wording can occur in unrelated rules.
  try {
    const { data, error } = await createSupabaseServerClient()
      .rpc("match_policy_passages", {
        query_embedding: JSON.stringify(policyEmbedding(question)),
        revision,
      })
      .abortSignal(AbortSignal.timeout(2_000));
    if (error) return undefined;
    const match = (data as { passage_key: string; similarity: number }[] | null)
      ?.find((candidate) => candidate.passage_key === key && candidate.similarity >= 0.15);
    if (match) return { ...passage, similarity: match.similarity };
  } catch {
    return undefined;
  }
}

function supportedPolicyTopic(question: string) {
  const query = question.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ").replace(/[?.!]+$/, "");
  // Restrict answers to supported topics before ranking passages.
  const tier = query.match(/^(?:(?:(?:what is|what's|is|tell me about|can you tell me) )?the )?(?:refund|return) (?:window|policy) for (standard|gold|vip)(?: (?:tier|members|customers))?$/)?.[1];
  if (tier) return `${tier}-refund-guidance`;
  const member = query.match(/^how long (?:do|does) (?:a )?(standard|gold|vip) members? have to (?:return (?:an item|items)|request a refund)$/)?.[1];
  const deadline = query.match(/^what(?: is|'s) the deadline for (standard|gold|vip) members? to (?:return an item|request a refund)$/)?.[1];
  if (deadline) return `${deadline}-refund-guidance`;
  if (member) return `${member}-refund-guidance`;
  return policyQuestions.find(([, pattern]) => pattern.test(query))?.[0];
}

const policyQuestions: [RefundRuleId, RegExp][] = [
  ["R001", /^(?:what is|what's) the (?:refund|return) window$/],
  ["R002", /^(?:(?:can i|can you) (?:return|refund|get a refund for) (?:a |an )?final[ -]sale items?|are final[ -]sale items refundable)$/],
  ["R003", /^(?:(?:can i|can you) (?:return|refund|get a refund for) (?:a |an )?(?:delivered )?(?:digital (?:products?|goods?|items?|downloads?)|gift cards?)|are (?:delivered )?(?:digital (?:products|goods|items|downloads)|gift cards) refundable)$/],
  ["R005", /^(?:are refunds (?:over|above|more than) \$500 (?:reviewed by a human|escalated)|what happens to refunds (?:over|above|more than) \$500)$/],
  ["R006", /^(?:can i|can you) (?:get a refund for|refund) (?:an? )?(?:already refunded order|order that (?:was|has been) refunded)$/],
];
