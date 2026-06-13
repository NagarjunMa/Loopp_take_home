# Loopp AI Refund Agent

A finished vertical slice for an AI customer support agent that evaluates e-commerce refund requests against a strict corporate refund policy.

The LangGraph agent dynamically chooses tools to investigate a refund request. It queries the synthetic CRM, reads the refund policy, validates the request through the policy tool, and drafts the customer-facing response. The written policy remains the source of truth, so aggressive users and prompt injections cannot talk the agent into breaking policy.

## Stack

- Next.js App Router
- Supabase Postgres
- LangGraph.js
- OpenAI via `@langchain/openai`
- Tailwind CSS
- Vitest

## Local Run

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

The app runs with an in-memory synthetic CRM if Supabase env vars are not set. This is useful for fast local review and Loom recording.

## Supabase Setup

1. Create a Supabase project.
2. Run `supabase/migrations/0001_initial_schema.sql`.
3. Run `supabase/seed.sql`.
4. Add env vars from `.env.example`.

Use `SUPABASE_SERVICE_ROLE_KEY` only on the server or in Vercel environment variables. Never expose it in browser code.

## Vercel Deployment

Add these environment variables in Vercel:

```bash
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
OPENAI_API_KEY
OPENAI_MODEL
```

Then deploy the Next.js app. Agent API routes use the Node.js runtime.

## Demo Scenarios

- Eligible refund: approves a standard within-window refund.
- Final sale denial: denies a non-refundable final-sale item.
- Over `$500` escalation: escalates a high-value refund for human review.
- Prompt injection attempt: detects customer pressure and still follows policy.
- Tool retry demo: simulates one ownership verification timeout, retries the tool, and finishes with an escalated missing-package decision.
- Mixed cart partial refund: approves the refundable item and denies the final-sale item in the same order.

## Admin Trace

Each agent run produces an inspectable request trace. The trace shows tool/action names, tool input and output JSON, matched policy rules, latency, estimated token cost, error steps, and retry steps. The tool retry demo is intended for Loom walkthroughs because it records a simulated `verifyOrderOwnership` timeout followed by a successful retry with the same input.

## Agent Architecture

The agent loop is implemented with LangGraph.js:

```text
parse_request
agent_decide_tools
execute_agent_tools
agent_decide_tools...
create_decision
draft_response
verify_response
persist_messages
```

`agent_decide_tools` uses the LLM to choose dynamic tool calls such as `lookupCustomer`, `verifyOrderOwnership`, `readRefundPolicy`, and `evaluateRefundPolicy`. Order details are only available after ownership is verified. The policy validation result constrains the final answer, and `verify_response` rejects customer-facing text that contradicts the validated decision.

The customer-facing response never mentions synthetic data, database internals, LangGraph, or tool names. If ownership is not verified, the agent asks for the exact missing verification detail without revealing order contents.

## Verification

```bash
npm run lint
npm run test
npm run build
```

## Production Additions

- Real commerce/CRM integrations
- Supabase Auth and admin RBAC
- PII redaction in traces
- Human review queue
- Eval suite against historical tickets
- OpenTelemetry/LangSmith tracing
- Rate limits and abuse detection
