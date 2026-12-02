import { createHash } from "node:crypto";

export type PolicyPassage = { source: string; text: string; ruleId?: string };

export function parsePolicyPassages(markdown: string) {
  const source = "lib/policy/refund-policy.md";
  const passages = new Map<string, PolicyPassage>();
  for (const [, ruleId, text] of markdown.matchAll(/^- (R\d{3}): (.+)$/gm)) {
    passages.set(ruleId, { source: `${source}#rules`, text, ruleId });
  }
  for (const [, tier, text] of markdown.matchAll(/^## (Standard|Gold|VIP) refund guidance\s*\n([^\n]+)/gm)) {
    const key = tier.toLowerCase();
    passages.set(`${key}-refund-guidance`, { source: `${source}#${key}-refund-guidance`, text });
  }
  return passages;
}

export function policyRevision(markdown: string) {
  return createHash("sha256").update("policy-vector-v1\n").update(markdown).digest("hex");
}

export function embedPolicyPassage(key: string, passage: PolicyPassage) {
  const headings: Record<string, string> = {
    R001: "refund window deadline",
    R003: "digital download product item gift card",
    R005: "refund over above more 500 human escalation",
  };
  return policyEmbedding(`${headings[key] ?? key.replaceAll("-", " ")} ${passage.text}`);
}

const stopWords = new Set("a an are can do does for i is item that the to was what when with you".split(" "));

export function policyEmbedding(text: string) {
  const vector = Array<number>(512).fill(0);
  const terms = new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((term) =>
    term.replace(/(?:ed|s)$/, "")).filter((term) => !stopWords.has(term)).map((term) => {
    if (term === "return" || term === "refundable") return "refund";
    if (term === "customer") return "member";
    if (term === "escalat") return "escalation";
    return term;
  }));
  for (const term of terms) {
    let hash = 2166136261;
    for (const char of term) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    vector[(hash >>> 0) % vector.length] += hash >>> 31 ? -1 : 1;
  }
  return vector;
}
