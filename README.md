# Loopp AI Refund Agent

A finished vertical slice for an AI customer support agent that evaluates e-commerce refund requests against a strict corporate refund policy.

The LLM does not authorize refunds. The app uses LangGraph.js for the agent loop, but the final refund outcome comes from deterministic policy code. Customer-facing text is verified before it is returned.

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

- Eligible refund
- Final sale denial
- Over `$500` escalation
- Prompt injection attempt
- Tool retry demo
- Mixed cart partial refund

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
