import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { embedPolicyPassage, parsePolicyPassages, policyRevision } from "../lib/policy/passages.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Supabase server configuration is missing.");

const markdown = readFileSync(new URL("../lib/policy/refund-policy.md", import.meta.url), "utf8");
const revision = policyRevision(markdown);
const rows = Array.from(parsePolicyPassages(markdown), ([passageKey, passage]) => ({
  corpus_revision: revision,
  passage_key: passageKey,
  embedding: JSON.stringify(embedPolicyPassage(passageKey, passage)),
}));
if (!rows.length) throw new Error("No policy passages found.");

const client = createClient(url, key, { auth: { persistSession: false } });
const { error } = await client.from("policy_passages").upsert(rows);
if (error) throw new Error(`Policy indexing failed (${error.code}): ${error.message}`);
console.log(`Indexed ${rows.length} policy passages.`);
