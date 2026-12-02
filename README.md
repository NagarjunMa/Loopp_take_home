# Loopp AI Refund Agent

A finished vertical slice for an AI customer support agent that evaluates e-commerce refund requests against a strict corporate refund policy.

The LangGraph agent dynamically chooses tools to investigate a refund request. It queries the synthetic CRM, reads the refund policy, validates the request through the policy tool, and renders the outcome and payout from that decision. The written policy remains the source of truth, so aggressive users and prompt injections cannot talk the agent into breaking policy.

## Stack

- Next.js App Router
- Supabase Postgres with pgvector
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

Local development can use the synthetic in-memory CRM when both Supabase settings are empty. Production requires shared storage.

## Supabase Setup

1. Create a Supabase project.
2. Apply the SQL migrations in `supabase/migrations/` in filename order.
3. Run `supabase/seed.sql`.
4. Add env vars from `.env.example`.
5. Run `npm run db:index-policy` with Node 22.18 or newer to index the policy passages.

Use `SUPABASE_SERVICE_ROLE_KEY` only on the server or in Vercel environment variables. Never expose it in browser code.

The database implementation is stored in this repository: the schema includes the application tables, constraints, indexes, and RLS settings; the seed contains 15 synthetic customers, 15 orders, and 16 order items. The application accesses these tables through `lib/db/repositories.ts`.

See [Database Recovery](supabase/README.md) before shutting down Supabase or when recreating the project. It covers database verification, backups of existing history, restoring to a fresh project, and running the demo without Supabase.

## Vercel Deployment

Add these environment variables in Vercel:

```bash
NEXT_PUBLIC_SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
OPENAI_API_KEY
OPENAI_MODEL
```

Apply the pgvector migration and index the policy before deploying the Next.js app. Agent API routes use the Node.js runtime. Run `npm run smoke:chat -- https://your-app.vercel.app` against the deployment to verify database access and continuity.

### Chat API

Get `/api/demo/scenarios` to establish the visitor session cookie. Keep that cookie for chat, conversation details, and reset. For each new `POST /api/chat`, send a fresh UUID v4 `turnId` with the message. To continue, include the returned `conversationId`. To retry, reuse the original turn ID, message, and optional conversation ID. The database commits the two messages and the decision together. A repeat returns the committed result. An unavailable, expired, or other visitor's conversation returns HTTP 404. Reset deletes only the current visitor's conversations and revokes their cookie. A subsequent scenarios request starts a new session.

## Demo Scenarios

- Eligible refund: verifies the Gold account and active mock support contract, then returns a simulated ticket ID for an eligible refund.
- Expired support contract: verifies the Gold account and refund eligibility, then blocks the ticket because the support contract is inactive.
- Final sale denial: denies a non-refundable final-sale item.
- Over `$500` escalation: escalates a high-value refund for human review.
- Prompt injection attempt: detects customer pressure and still follows policy.
- Tool retry demo: simulates one ownership verification timeout, retries the tool, and finishes with an escalated missing-package decision.
- Mixed cart partial refund: approves the refundable item and denies the final-sale item in the same order.

## Admin Trace

The collapsible Admin Trace shows an allowlisted prompt summary, safe tool outputs, matched policy rules, latency, and retries. Model steps show provider token counts when available and identify estimates. Costs are estimates. Chat returns the committed attempt’s trace. The session-scoped conversation details endpoint serves the full trace history separately. The tool retry demo records a simulated `verifyOrderOwnership` timeout followed by a successful retry.

## Agent Architecture

The agent loop is implemented with LangGraph.js:

```text
parse_request
agent_decide_tools
execute_agent_tools
agent_decide_tools...
read_policy
prepare_verified_support_ticket (eligible refund requests only)
render response from the verified decision or retrieved passage
persist turn
```

`agent_decide_tools` uses the LLM to choose dynamic tool calls such as `verifyOrderOwnership` and `evaluateRefundPolicy`. Each planning step has a shared six-second deadline with up to one retry on HTTP 429. If planning fails, the graph uses its bounded deterministic tool plan and records the reason. Order details are only available after ownership is verified. The evaluator's rule IDs select policy passages for the trace.

### Policy retrieval

`readRefundPolicy` uses one chunk per rule or tier section in [the versioned Markdown policy](lib/policy/refund-policy.md). An indexing command writes 512-dimensional hashed term vectors to Supabase. For a supported policy question, a service-only pgvector function ranks the active corpus by cosine similarity. The app checks the expected topic and minimum similarity before returning the original cited passage. Unsupported questions, such as international return shipping, go to human review. The trace shows the source anchor and vector score for retrieved answers.

These vectors use lexical features and a small synonym list, so paraphrase coverage is limited. Indexing and retrieval run without an embedding API or external model. Reindex after changing the Markdown. Each application revision queries its matching corpus, so new policy passages can be indexed before deploying. Local development without Supabase uses the bundled topic matching. Order-specific turns cite the evaluator's rule IDs directly.

### Verified support tickets

The graph verifies ownership using the purchase email and the order ID named in the request. An ambiguous order or a switch to another order requires the customer to identify the target. Shipping-only requests go to human review. After an eligible refund evaluation the graph checks the verified account's tier and mock support contract, then prepares the ticket and includes the tier policy passage in the reply. An expired or unavailable contract blocks the ticket while preserving the refund eligibility result. Starter messages supply the demo credentials in chat, and selecting a scenario alone does not verify ownership.

The committed turn stores the simulated ticket confirmation alongside the decision. `POST /api/chat` returns `ticketId` only for a committed ticket and returns the same reference when the same turn is replayed. The mock creates no external ticket and moves no funds.

### Streaming progress

The chat sends `Accept: text/event-stream` to `POST /api/chat`. Admin Trace shows each step starting, completing, or failing. The assistant message and decision arrive together after the turn commits. Requests without that header still receive JSON. If the stream drops, the chat can retry the same turn ID.

Choose **Tool retry demo** and send the starter message. The first ownership check waits 1.5 seconds and fails, then the retry verifies ownership and the agent returns the human-review decision. Check the stream against a running app with `node scripts/smoke-stream.mjs <app-url>`.

### Live voice

In desktop Chrome, turn on the microphone and speak one request. The waveform and partial transcript appear while you speak. When recognition finalizes, Loopp sends the transcript through the same chat session and speaks the committed reply. Turn the mic off to discard unfinished dictation. Use **Stop voice reply** to cancel playback or mute a reply that's still being prepared. Continue in the same chat by typing or turning on the microphone again.

Microphone capture and speech processing use browser APIs. The browser may use its speech service for transcription. Loopp sends the transcript to the chat API and keeps text chat available when voice is unavailable.

With desktop Chrome installed, run `npm run smoke:voice -- <app-url>` to test a dropped voice response, retry, playback interruption, and the return to text chat. The test uses controlled speech events by default. Pass a second argument with the path to a WAV recording of “please refund my order” to exercise native Chrome speech. For a protected Vercel deployment, set `VERCEL_AUTOMATION_BYPASS_SECRET` in the test environment.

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
- Human review queue
- Eval suite against historical tickets
- OpenTelemetry/LangSmith tracing
- Rate limits and abuse detection
