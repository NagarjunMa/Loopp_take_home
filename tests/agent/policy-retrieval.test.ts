import { describe, expect, it } from "vitest";
import { runRefundAgent, type RunAgentInput } from "@/lib/agent/run-agent";

import { getRepository } from "@/lib/db/repositories";

async function chat(message: string, conversation?: Pick<RunAgentInput, "sessionId" | "conversationId">) {
  const sessionId = conversation?.sessionId ?? crypto.randomUUID();
  if (!conversation?.conversationId) {
    await getRepository().createSession(sessionId, new Date(Date.now() + 60_000).toISOString());
  }
  return runRefundAgent({ ...conversation, sessionId, turnId: crypto.randomUUID(), message });
}

describe("refund policy retrieval", () => {
  it.each([
    ["Gold", "What is the refund window for Gold members?"],
    ["Gold", "Is the refund window for gold members"],
    ["Gold", "What’s the refund window for Gold members?"],
    ["Gold", "Can you tell me the refund window for Gold members?"],
    ["Gold", "Refund window for Gold members?"],
    ["VIP", "How long does a VIP member have to return an item?"],
    ["Standard", "What's the return window for Standard customers?"],
    ["VIP", "What is the deadline for VIP members to return an item?"],
  ])("answers a %s policy question from the matching source", async (tier, question) => {
    const result = await chat(question);

    expect(result.decision).toMatchObject({ status: "needs_info", amountCents: 0, ruleIds: [] });
    expect(result.assistantMessage).toContain(`${tier} members have 30 days`);
    expect(result.trace.find((event) => event.toolName === "readRefundPolicy")?.outputJson).toMatchObject({
      outcome: "answered",
      passages: [{
        source: `lib/policy/refund-policy.md#${tier.toLowerCase()}-refund-guidance`,
        text: result.assistantMessage,
      }],
    });
    expect(result.trace.some((event) => event.toolName === "verifyOrderOwnership")).toBe(false);
  });

  it.each([
    "Do Gold members get reimbursed for international return shipping?",
    "Is the refund window for Gold members extended for international shipping?",
    "Can you refund international shipping for my order ORD-1001?",
    "Can you refund ORD-1001? Can you also reimburse international shipping?",
  ])("escalates an unsupported question with existing order context: %s", async (question) => {
    const sessionId = crypto.randomUUID();
    const first = await chat("Please refund order ORD-1001. My email is maya.chen@example.com.", { sessionId });
    const result = await chat(question, { sessionId, conversationId: first.conversationId });

    expect(first.decision.status).toBe("approved");
    expect(result.decision).toMatchObject({ status: "escalated", amountCents: 0 });
    expect(result.assistantMessage).toMatch(/couldn't confirm.*human review/i);
    expect(result.trace.filter((event) => event.toolName === "readRefundPolicy").at(-1)?.outputJson).toMatchObject({
      outcome: "escalated",
      reason: expect.stringMatching(/no policy passage/i),
      passages: [],
    });
    expect(first.trace.filter((event) => event.toolName === "evaluateRefundPolicy")).toHaveLength(1);
    expect(result.trace.some((event) => event.toolName === "evaluateRefundPolicy")).toBe(false);
  });

  it.each([
    "Can you refund order ORD-1001? My email address is maya.chen@example.com.",
    "My email is maya.chen@example.com. Can you refund order ORD-1001?",
    "Could you please refund order ORD-1001? It arrived damaged.",
    "Please refund ORD-1001. Can you do that?",
  ])("evaluates a direct refund request across sentences: %s", async (question) => {
    const sessionId = crypto.randomUUID();
    const prior = await chat("My purchase email is maya.chen@example.com.", { sessionId });
    const result = await chat(question, { sessionId, conversationId: prior.conversationId });

    expect(result.decision.status).toBe("approved");
  });

  it("uses carried order details for a refund request phrased as a question", async () => {
    const sessionId = crypto.randomUUID();
    const first = await chat("My purchase email is owen.final@example.com and my order is ORD-1002.", { sessionId });
    const result = await chat("Can I get my money back?", { sessionId, conversationId: first.conversationId });

    expect(result.decision.status).toBe("denied");
    expect(result.trace.filter((event) => event.toolName === "readRefundPolicy").at(-1)?.outputJson).toMatchObject({
      outcome: "grounded",
      passages: [expect.objectContaining({ source: "lib/policy/refund-policy.md#rules", ruleId: "R002" })],
    });
  });
});
