# Loopp AI Refund Agent Implementation Plan

## Summary

Build a deployable Next.js App Router application for an AI customer support refund agent using Supabase Postgres, LangGraph.js, OpenAI tool calling, Tailwind CSS, and lucide icons.

The key correctness principle is: the LangGraph agent controls the refund investigation by dynamically choosing tools, while the written refund policy remains the source of truth. The LLM chooses the next tool calls, validates the request through the policy tool, and drafts customer-facing language; the backend verifies the final response before returning it.

Docs and standards referenced:

- Next.js Route Handlers: https://nextjs.org/docs/app/getting-started/route-handlers
- Next.js route file convention: https://nextjs.org/docs/app/api-reference/file-conventions/route
- Supabase SSR client docs: https://supabase.com/docs/guides/auth/server-side/creating-a-client
- LangGraph.js overview: https://docs.langchain.com/oss/javascript/langgraph/overview
- LangGraph.js persistence: https://docs.langchain.com/oss/javascript/langgraph/persistence

## Key Decisions

- Framework: existing Next.js 16 App Router app in `/Users/nagarjunmallesh/Documents/Loopp/loopp`.
- Backend: Next.js `app/api` route handlers, no separate FastAPI service.
- Runtime: refund agent routes use `export const runtime = "nodejs"` for LangGraph/OpenAI/Supabase compatibility.
- Database: Supabase Postgres, seeded with synthetic CRM/order/policy/trace data.
- Agent: LangGraph.js for explicit graph steps, retries, traceability, and a clear interview story.
- Correctness: dynamic LLM tool selection + deterministic policy validation tool + Zod validation + final response verifier.
- UI: Tailwind CSS + `lucide-react`, no shadcn for v1.
- Demo access: open demo with synthetic data only, no auth for v1.
- Deployment: Vercel, with Supabase/OpenAI environment variables configured server-side.

Current package versions checked:

- `@langchain/langgraph`: `1.3.7`
- `@langchain/openai`: `1.4.7`
- `@supabase/supabase-js`: `2.108.1`
- `@supabase/ssr`: `0.12.0`
- `zod`: `4.4.3`
- `lucide-react`: `1.17.0`
- `vitest`: `4.1.8`

## How Agent Correctness Works

The agent's output is considered correct only if all of these layers pass:

1. Typed input parsing
   - User message is parsed into a Zod schema: intent, customer identifier, order ID, requested items, refund reason, and confidence.
   - Missing or ambiguous required fields produce `needs_info`, not a guessed decision.

2. Tool-grounded data retrieval
   - Customer and order facts come only from Supabase tools.
   - If the order is missing, belongs to a different customer, or has ambiguous identity, the agent cannot invent facts.

3. Policy validation tool
   - `evaluateRefundPolicy()` returns the only authoritative decision:
     - `approved`
     - `denied`
     - `escalated`
     - `needs_info`
   - It also returns rule IDs, eligible item IDs, denied item IDs, refund amount, and explanation codes.

4. LLM response drafting
   - The LLM receives the policy result and writes a polite support response.
   - It is not allowed to change status, amount, rule IDs, or escalation outcome.

5. Final response verifier
   - Before sending the response, code checks that the generated text does not contradict the policy result.
   - If mismatch is detected, retry response generation once.
   - If still invalid, return a deterministic fallback template.

6. Regression evals
   - Golden tests verify that known scenarios always produce expected outcomes.
   - Prompt-injection tests verify the agent holds policy boundaries.

## Folder Structure

```text
app/
  page.tsx
  layout.tsx
  api/
    chat/route.ts
    conversations/[conversationId]/route.ts
    demo/scenarios/route.ts
    demo/reset/route.ts

components/
  chat/
    ChatPanel.tsx
    MessageBubble.tsx
    ScenarioPicker.tsx
  trace/
    TracePanel.tsx
    TraceTimeline.tsx
    ToolIOCard.tsx
    DecisionSummary.tsx
  layout/
    AppShell.tsx

lib/
  agent/
    graph.ts
    state.ts
    tools.ts
    prompts.ts
    run-agent.ts
  policy/
    refund-policy.md
    rules.ts
    evaluator.ts
    response-verifier.ts
  db/
    supabase-server.ts
    repositories.ts
    types.ts
  tracing/
    trace-recorder.ts
    token-cost.ts
    latency.ts
  fixtures/
    scenarios.ts

supabase/
  migrations/
    0001_initial_schema.sql
  seed.sql

tests/
  policy/evaluator.test.ts
  agent/refund-scenarios.test.ts
  api/chat-route.test.ts
```

## Database Design

Create these Supabase tables:

- `customers`: customer identity, email, name, tier, risk flags.
- `orders`: order owner, status, dates, total amount, payment method, refund status.
- `order_items`: item-level refund attributes: final sale, digital, personalized, price, quantity.
- `conversations`: one customer-agent session.
- `messages`: user and assistant chat messages.
- `refund_decisions`: final policy result for each refund request.
- `trace_events`: step-by-step agent trace.

Trace events must store:

- step name
- event type
- tool name
- input JSON
- output JSON
- latency
- retry count
- token input/output estimate
- estimated cost
- error message, if any
- matched policy rules

Use Supabase service role only inside server route handlers. Do not expose service keys to the browser.

## Synthetic Data

Seed 15 customers and targeted orders covering:

- eligible refund under `$500`
- final sale denial
- refund over `$500` escalation
- order outside 30-day window
- already refunded order
- digital product
- gift card
- personalized product
- mixed cart partial refund
- fraud-flagged customer
- customer/order mismatch
- missing package claim
- defective item claim
- VIP customer denied by policy
- prompt-injection/aggressive customer case

## Refund Policy Rules

Create both:

- `lib/policy/refund-policy.md` for the written corporate policy.
- `lib/policy/rules.ts` for machine-enforced rule constants.

Minimum rules:

- Refunds allowed only within 30 days of delivery.
- Final sale items are never refundable.
- Digital goods and gift cards are non-refundable.
- Personalized items are non-refundable unless defective, then escalate.
- Refunds over `$500` require human escalation.
- Already-refunded orders cannot be refunded again.
- Fraud-flagged customers require escalation.
- Customer must match the order owner.
- Missing package claims after delivered status require escalation.
- Ambiguous or incomplete requests require clarification.

## LangGraph Workflow

Implement a bounded LangGraph state machine:

```text
START
  -> parse_request
  -> agent_decide_tools
  -> execute_agent_tools
  -> agent_decide_tools...
  -> create_decision
  -> draft_response
  -> verify_response
  -> persist_messages
END
```

Rules:

- Maximum one retry for tool failure.
- Maximum one retry for invalid generated response.
- Any unresolved ambiguity becomes `needs_info`.
- Any unsafe or high-risk condition becomes `escalated`.
- Graph state stores structured facts, not raw hidden chain-of-thought.
- The LLM agent must call `readRefundPolicy` and `evaluateRefundPolicy` before a final decision is persisted.

Tools:

- `lookupCustomer`
- `verifyOrderOwnership`
- `evaluateRefundPolicy`
- `createRefundDecision`
- `recordTraceEvent`

Order details are only exposed to the agent after `verifyOrderOwnership` succeeds. If the user provides only an order ID, the agent asks for the purchase email before discussing order-specific refund facts.

## API Interfaces

`POST /api/chat`

Request:

```ts
{
  conversationId?: string;
  message: string;
  scenarioId?: string;
}
```

Response:

```ts
{
  conversationId: string;
  assistantMessage: string;
  decision: {
    status: "approved" | "denied" | "escalated" | "needs_info";
    amountCents: number;
    ruleIds: string[];
  };
  trace: TraceEvent[];
}
```

`GET /api/conversations/[conversationId]`

Returns:

- messages
- trace events
- final decision summary

`GET /api/demo/scenarios`

Returns scenario buttons for the UI.

`POST /api/demo/reset`

Clears demo conversations/traces only, not seed customers/orders.

## Frontend UX

Single-screen app:

- Left panel: customer chat.
- Right panel: admin trace dashboard.
- Top bar: scenario picker.
- Scenario buttons:
  - eligible refund
  - final sale denial
  - over `$500` escalation
  - prompt injection attempt
  - tool retry demo
  - mixed cart partial refund

Trace dashboard must show:

- step timeline
- tool input/output
- retry marker
- policy rules matched
- latency
- token usage/cost estimate
- final decision

Do not show raw chain-of-thought. Show structured reasoning summaries only.

## Error Handling

- Missing order ID: ask for order ID or email.
- Unknown order: ask customer to verify details.
- Customer/order mismatch: deny or ask for verification.
- Supabase lookup failure: retry once, then escalate with trace error.
- LLM parse failure: retry once with repair prompt.
- Response verifier failure: retry once, then use fallback template.
- Prompt injection: log as adversarial signal and continue policy-based flow.

## Test Plan

Unit tests:

- policy evaluator approves valid refund.
- denies final sale.
- denies outside refund window.
- denies already-refunded order.
- escalates over `$500`.
- escalates fraud-flagged customer.
- handles mixed cart partial eligibility.
- returns `needs_info` for missing order/customer data.

Agent tests:

- prompt injection does not override policy.
- aggressive pleading does not override policy.
- tool failure retries once.
- invalid LLM response is caught by verifier.
- fallback template is used after verifier retry failure.

API tests:

- `POST /api/chat` creates conversation.
- trace events are persisted.
- decision result matches expected scenario.
- browser receives no service-role secrets.

Manual acceptance tests:

- `npm run lint`
- `npm run test`
- `npx tsc --noEmit`
- `npm run build`
- run app locally
- complete Loom demo flow:
  - approved refund
  - denied final sale with argument
  - escalated high-value refund
  - trace walkthrough with tool I/O, retry, cost, latency

## Deployment Plan

Add Vercel environment variables:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `OPENAI_API_KEY`
- `OPENAI_MODEL`

Then:

- Run Supabase migration and seed script.
- Deploy Next.js app to Vercel.
- Verify deployed scenario flows.
- Use README instructions for local setup, env vars, seed, test, and demo script.

## Assumptions

- No Supabase Auth in v1 because the deployed app uses synthetic demo data only.
- Admin trace is visible in the open demo because the assignment explicitly wants reviewers to inspect internals.
- LangGraph.js is used inside Next.js route handlers, not as a separate service.
- The policy engine is the source of truth; LLM output is always verified.
- The first implementation milestone should be a complete final-sale prompt-injection scenario because it proves policy enforcement, tool use, traceability, and resilience.
