import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const origin = process.argv[2];
assert(origin, "Pass the running app URL to npm run smoke:chat.");

async function request(path, options) {
  const response = await fetch(new URL(path, origin), {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  assert(response.ok, `${path} returned HTTP ${response.status}`);
  return response;
}

const session = await request("/api/demo/scenarios");
const cookie = session.headers.getSetCookie().find((value) => value.startsWith("loopp_session="))?.split(";")[0];
assert(cookie, "The app did not establish a visitor session.");

async function chat(body) {
  const response = await request("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ turnId: randomUUID(), ...body }),
  });
  return response.json();
}

const first = await chat({ message: "I need a refund for order ORD-1002." });
assert.equal(first.usingDemoMemoryStore, false, "The smoke test requires shared persistence.");
assert.equal(first.decision.status, "needs_info");
assert(first.conversationId, "The first turn must return a conversation ID.");

const second = await chat({
  conversationId: first.conversationId,
  message: "The purchase email is owen.final@example.com.",
});
assert.equal(second.conversationId, first.conversationId);
assert.equal(second.decision.status, "denied");
assert(second.decision.ruleIds.includes("R002"), "The follow-up must use the earlier final-sale order.");

const response = await request(`/api/conversations/${first.conversationId}`, { headers: { Cookie: cookie } });
const history = await response.json();
assert.deepEqual(history.messages.map(({ role }) => role), ["user", "assistant", "user", "assistant"]);
assert.equal(history.decision.status, "denied");
console.log("Chat smoke passed. The second turn used the first turn's order and persisted under the same conversation ID.");
