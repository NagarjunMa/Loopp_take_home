import { afterEach, expect, it, vi } from "vitest";
import { runRefundAgent } from "@/lib/agent/run-agent";
import * as repositories from "@/lib/db/repositories";

afterEach(() => vi.restoreAllMocks());

async function chatSession() {
  const sessionId = crypto.randomUUID();
  await repositories.getRepository().createSession(sessionId, new Date(Date.now() + 60_000).toISOString());
  return (message: string, conversationId?: string, turnId = crypto.randomUUID()) =>
    runRefundAgent({ sessionId, turnId, message, conversationId });
}

it.each([".", ","])("uses the requested order rather than another order mentioned earlier with %s", async (separator) => {
  const chat = await chatSession();
  const result = await chat(`ORD-1011 was fine${separator} please refund ORD-1001. My email is maya.chen@example.com.`);
  expect(result.decision).toMatchObject({ status: "approved", amountCents: 12999 });
  expect(result.ticketId).toMatch(/^SUP-/);
});

it("asks which order to refund when the request names two targets", async () => {
  const chat = await chatSession();
  const result = await chat("Please refund ORD-1001 or ORD-1011. My email is maya.chen@example.com.");
  expect(result.decision.status).toBe("needs_info");
  expect(result.ticketId).toBeUndefined();
  expect(result.assistantMessage).toMatch(/which order/i);
  const followUp = await chat("My purchase email is maya.chen@example.com.", result.conversationId);
  expect(followUp.ticketId).toBeUndefined();
  const selected = await chat("ORD-1011", result.conversationId);
  expect(selected.decision.amountCents).toBe(6400);
  expect(selected.ticketId).toMatch(/^SUP-/);
});

it.each(["the return shipping", "the cost of return shipping", "what I paid for return shipping", "my order's shipping fee"])("does not turn a shipping-only command into a merchandise refund: %s", async (shipping) => {
  const chat = await chatSession();
  const result = await chat(`Please refund ${shipping} for ORD-1001. My email is maya.chen@example.com.`);
  expect(result.decision).toMatchObject({ status: "escalated", amountCents: 0 });
  expect(result.ticketId).toBeUndefined();
  expect(result.trace.some((event) => event.toolName === "verifyOrderOwnership")).toBe(false);
});

it("respects an order ID correction in the same request", async () => {
  const chat = await chatSession();
  const result = await chat("Please refund ORD-1001. Sorry, I meant ORD-1011. My email is maya.chen@example.com.");
  expect(result.decision.amountCents).toBe(6400);
  expect(result.ticketId).toMatch(/^SUP-/);
});

it("asks for a new order ID after resolving the last refund", async () => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1011. My email is maya.chen@example.com.");
  const result = await chat("I want a refund on my other order.", first.conversationId);
  expect(result.decision.status).toBe("needs_info");
  expect(result.ticketId).toBeUndefined();
  expect(result.assistantMessage).toMatch(/order number/i);
});

it("asks for a new order when the customer changes targets before verification", async () => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1001.");
  const switched = await chat("I want a refund on my other order. My email is maya.chen@example.com.", first.conversationId);
  expect(switched.decision.status).toBe("needs_info");
  expect(switched.ticketId).toBeUndefined();
  const selected = await chat("ORD-1011", first.conversationId);
  expect(selected.decision.amountCents).toBe(6400);
  expect(selected.ticketId).toMatch(/^SUP-/);
});

it.each([
  "order number 1002",
  "order #1 0 0 2",
  "order number one zero zero two",
  "O. R. D. one oh oh two",
])(
  "switches the pending refund to a dictated %s",
  async (reference) => {
    const chat = await chatSession();
    const first = await chat("I need a refund for order ORD-1001.");
    const switched = await chat(`I want to refund ${reference}`, first.conversationId);
    expect(switched.decision.status).toBe("needs_info");
    expect(switched.trace.find((event) => event.stepName === "parse_request")?.outputJson)
      .toMatchObject({ orderId: "ORD-1002" });

    const result = await chat("The purchase email is owen.final@example.com.", first.conversationId);
    expect(result.decision).toMatchObject({ status: "denied", ruleIds: ["R002"] });
    expect(result.ticketId).toBeUndefined();
  },
);

it.each([
  "Sorry, I meant order number 100.",
  "Sorry, I meant order number 100?",
  "Sorry, I meant the order ending in 100.",
  "Can you change the order number to 100?",
  "Order number 100?",
  "My order is 100?",
  "Sorry, I meant O. R. D. 10023.",
  "Sorry, I meant 100.",
  "Can you refund order number 100?",
])("clears the pending order when a dictated correction is unreadable: %s", async (correction) => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1001.");
  const switched = await chat(correction, first.conversationId);
  expect(switched.decision.status).toBe("needs_info");
  expect(switched.assistantMessage).toMatch(/order number/i);

  const followUp = await chat("My purchase email is maya.chen@example.com.", first.conversationId);
  expect(followUp.decision.status).toBe("needs_info");
  expect(followUp.ticketId).toBeUndefined();
});

it.each([
  "Sorry, I meant order number 1002?",
  "Order number 1002?",
  "Order number 1002",
  "My order is 1002?",
])("keeps a spoken correction on the pending refund: %s", async (correction) => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1001.");
  const switched = await chat(correction, first.conversationId);
  expect(switched.decision.status).toBe("needs_info");
  expect(switched.assistantMessage).toMatch(/purchase email|email address/i);

  const result = await chat("The purchase email is maya.chen@example.com.", first.conversationId);
  expect(result.decision).toMatchObject({ status: "denied", ruleIds: ["R008"] });
  expect(result.trace.find((event) => event.stepName === "parse_request")?.outputJson)
    .toMatchObject({ orderId: "ORD-1002" });
  expect(result.ticketId).toBeUndefined();
});

it("does not treat an order-specific policy question as a correction", async () => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1001.");
  const question = await chat("ORD-1002 is final sale?", first.conversationId);
  expect(question.trace.find((event) => event.stepName === "parse_request")?.outputJson)
    .toMatchObject({ policyQuestion: true });
  expect(question.ticketId).toBeUndefined();
});

it("does not use the first order in a message with an unreadable correction", async () => {
  const chat = await chatSession();
  const result = await chat("Please refund ORD-1001. I meant order number 100. My email is maya.chen@example.com.");
  expect(result.decision.status).toBe("needs_info");
  expect(result.ticketId).toBeUndefined();
});

it("does not resume a merchandise ticket after switching to shipping only", async () => {
  const chat = await chatSession();
  const first = await chat("Please refund ORD-1001.");
  const switched = await chat("Actually, I only want the shipping fee back. My email is maya.chen@example.com.", first.conversationId);
  expect(switched.decision.status).toBe("escalated");
  expect(switched.ticketId).toBeUndefined();
  const emailOnly = await chat("My email is maya.chen@example.com.", first.conversationId);
  expect(emailOnly.ticketId).toBeUndefined();
});

it("allows a merchandise refund when shipping is the reason for returning it", async () => {
  const chat = await chatSession();
  const result = await chat("Please refund ORD-1001 because shipping was late. My email is maya.chen@example.com.");
  expect(result.decision.amountCents).toBe(12999);
  expect(result.ticketId).toMatch(/^SUP-/);
});

it.each([
  "I didn't receive my order ORD-1001.",
  "I did not receive my order ORD-1001.",
  "I didn’t receive my order ORD-1001.",
  "I haven't received my order ORD-1001.",
  "My order ORD-1001 didn’t arrive.",
])("escalates missing delivered packages phrased as %s", async (claim) => {
  const chat = await chatSession();
  const result = await chat(`${claim} My email is maya.chen@example.com.`);
  expect(result.decision).toMatchObject({ status: "escalated", ruleIds: ["R009"] });
  expect(result.ticketId).toBeUndefined();
});

it("does not disclose account details when ownership fails", async () => {
  const chat = await chatSession();
  const result = await chat("Please refund ORD-1001. My email is ethan.risk@example.com.");
  expect(result.decision.status).toBe("denied");
  expect(result.assistantMessage).not.toContain("Ethan");
  expect(JSON.stringify(result.trace)).not.toMatch(/fraud_review|cus_010|ethan\.risk@example\.com/i);
});

it.each([
  ["Can I return a final sale item?", "R002"],
  ["Can I get a refund for a delivered digital product?", "R003"],
  ["Can I get a refund for a digital download?", "R003"],
  ["Are refunds over $500 reviewed by a human?", "R005"],
  ["What happens to refunds over $500?", "R005"],
])("answers a documented policy question: %s", async (question, ruleId) => {
  const chat = await chatSession();
  const result = await chat(question);
  const retrieval = result.trace.find((event) => event.toolName === "readRefundPolicy");
  expect(retrieval?.outputJson).toMatchObject({ outcome: "answered", passages: [{ ruleId }] });
  expect(result.ticketId).toBeUndefined();
});

it("returns the committed reply when reading its diagnostic trace fails", async () => {
  const chat = await chatSession();
  const repository = repositories.getRepository();
  vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
  vi.spyOn(repository, "listTraceEvents").mockRejectedValueOnce(new Error("Trace data unavailable"));
  const turnId = crypto.randomUUID();
  const message = "Please refund ORD-1001. My email is maya.chen@example.com.";
  const result = await chat(message, undefined, turnId);
  expect(result.ticketId).toMatch(/^SUP-/);
  expect((await chat(message, undefined, turnId)).ticketId).toBe(result.ticketId);
});

it("returns only the current committed attempt, including when an older turn is replayed", async () => {
  const chat = await chatSession();
  const turnId = crypto.randomUUID();
  const message = "Please refund ORD-1001. My email is maya.chen@example.com.";
  const first = await chat(message, undefined, turnId);
  const second = await chat("Can I return a final sale item?", first.conversationId);
  const replay = await chat(message, undefined, turnId);

  expect(second.trace.filter((event) => event.stepName === "parse_request")).toHaveLength(1);
  expect(second.trace.some((event) => event.toolName === "verifyOrderOwnership")).toBe(false);
  expect(second.trace.every((event) => event.attemptId !== first.trace[0].attemptId)).toBe(true);
  expect(replay.trace.map(({ id }) => id)).toEqual(first.trace.map(({ id }) => id));
});
