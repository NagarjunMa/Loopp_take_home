import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const origin = process.argv[2];
assert(origin, "Pass the running app URL to scripts/smoke-stream.mjs.");
const signal = AbortSignal.timeout(60_000);
const session = await fetch(new URL("/api/demo/scenarios", origin), { signal });
assert(session.ok, `Session bootstrap returned HTTP ${session.status}.`);
const cookie = session.headers.getSetCookie().find((value) => value.startsWith("loopp_session="))?.split(";")[0];
assert(cookie, "The deployment did not issue a visitor session cookie.");
const { scenarios } = await session.json();
const scenario = scenarios.find(({ id }) => id === "tool-retry");
assert(scenario, "The tool retry scenario is missing.");

const response = await fetch(new URL("/api/chat", origin), {
  method: "POST",
  signal,
  headers: { Accept: "text/event-stream", Cookie: cookie, "Content-Type": "application/json" },
  body: JSON.stringify({ turnId: randomUUID(), scenarioId: scenario.id, message: scenario.starterMessage }),
});
assert(response.ok, `Chat returned HTTP ${response.status}.`);
assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream\b/);
assert(response.body, "The response has no stream.");

const observed = [];
let buffer = "";
let final;
for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
  buffer += chunk;
  const frames = buffer.split("\n\n");
  buffer = frames.pop();
  for (const frame of frames) {
    if (!frame.startsWith("data: ")) continue;
    const event = JSON.parse(frame.slice(6));
    if (event.type === "error") throw new Error(event.message);
    if (event.type === "progress" && event.progress.step === "verifyOrderOwnership") {
      observed.push({ phase: event.progress.phase, receivedAt: performance.now() });
    }
    if (event.type === "final") final = { result: event.result, receivedAt: performance.now() };
  }
}

assert.deepEqual(observed.map(({ phase }) => phase), ["started", "failed", "started", "completed"]);
assert(final, "The stream ended without a verified reply.");
const beforeFinalMs = final.receivedAt - observed[0].receivedAt;
const beforeFailureMs = observed[1].receivedAt - observed[0].receivedAt;
assert(beforeFailureMs >= 750, `The verification start arrived only ${Math.round(beforeFailureMs)} ms before the simulated failure.`);
assert.equal(final.result.decision.status, "escalated");
assert.match(final.result.assistantMessage, /requires human review/i);
assert.equal(final.result.ticketId, undefined);
console.log(`Verification start arrived ${Math.round(beforeFailureMs)} ms before the failure and ${Math.round(beforeFinalMs)} ms before the committed reply. The stream showed retry and completion.`);
