import { AIMessageChunk } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runRefundAgent } from "@/lib/agent/run-agent";
import * as repositories from "@/lib/db/repositories";

async function session() {
  const sessionId = crypto.randomUUID();
  await repositories.getRepository().createSession(sessionId, new Date(Date.now() + 60_000).toISOString());
  return sessionId;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("verified refund support workflow", () => {
  it("acknowledges a spoken order number and clarifies an inquiry without opening a ticket", async () => {
    const sessionId = await session();
    let conversationId: string | undefined;
    for (const message of ["I need to know about", "Order details o r d", "Order number 1012", "No I need to know the refund request for order 1012"]) {
      const reply = await runRefundAgent({ sessionId, conversationId, turnId: crypto.randomUUID(), message });
      conversationId = reply.conversationId;
      expect(reply.ticketId).toBeUndefined();
      if (message.includes("1012")) expect(reply.assistantMessage).toContain("I heard order ORD-1012");
    }
    const reply = await runRefundAgent({ sessionId, conversationId, turnId: crypto.randomUUID(), message: "Please refund my order." });
    expect(reply.assistantMessage).toMatch(/email/i);
  });
  it("checks ownership, tier and contract before issuing one replay-safe ticket", async () => {
    const sessionId = await session();
    const input = { sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001. My email is maya.chen@example.com." };
    const first = await runRefundAgent(input);
    const replay = await runRefundAgent(input);

    expect(first.ticketId).toMatch(/^SUP-[a-f0-9]{32}$/);
    expect(first.assistantMessage).toContain(first.ticketId);
    expect(first.assistantMessage).toContain("Gold members have 30 days from delivery");
    expect(replay.ticketId).toBe(first.ticketId);
    expect(replay.assistantMessage).toBe(first.assistantMessage);
    const checkpoints = ["verifyOrderOwnership", "evaluateRefundPolicy", "checkSupportTier", "checkSupportContract", "readTierGuidance", "prepareSupportTicket"];
    expect(replay.trace.map((event) => event.toolName).filter((name) => checkpoints.some((checkpoint) => checkpoint === name)))
      .toEqual(checkpoints);
    expect(first.trace.find((event) => event.toolName === "checkSupportTier")?.outputJson).toMatchObject({ tier: "gold", passed: true });
    expect(first.trace.find((event) => event.toolName === "readTierGuidance")?.outputJson).toMatchObject({ source: expect.stringMatching(/#gold-refund-guidance$/) });
    const messages = await repositories.getRepository().listMessages(sessionId, first.conversationId);
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toContain(first.ticketId);
  });

  it.each([
    ["Please refund ORD-1001. My email is owen.final@example.com.", "denied"],
    ["Please refund ORD-1002. My email is owen.final@example.com.", "denied"],
    ["Please refund my order ORD-1001.", "needs_info"],
  ])("blocks the ticket when ownership or refund policy fails: %s", async (message, status) => {
    const result = await runRefundAgent({ sessionId: await session(), turnId: crypto.randomUUID(), message });

    expect(result.decision.status).toBe(status);
    expect(result.ticketId).toBeUndefined();
    expect(result.trace.some((event) => event.toolName === "prepareSupportTicket")).toBe(false);
  });

  it("blocks an otherwise eligible refund ticket when the verified support contract is expired", async () => {
    const result = await runRefundAgent({
      sessionId: await session(),
      turnId: crypto.randomUUID(),
      message: "Please refund ORD-1012. My email is lucas.missing@example.com. The vase is no longer needed.",
    });

    expect(result.decision.status).toBe("approved");
    expect(result.ticketId).toBeUndefined();
    expect(result.assistantMessage).toMatch(/support contract.*inactive/i);
    expect(result.trace.find((event) => event.toolName === "checkSupportContract")?.outputJson).toEqual({ status: "expired", passed: false });
    expect(result.trace.some((event) => event.toolName === "prepareSupportTicket")).toBe(false);
  });

  it("fails closed when the verified account's tier has no policy guidance", async () => {
    const sessionId = await session();
    const repository = repositories.getRepository();
    vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
    const verify = repository.verifyOrderOwnership.bind(repository);
    vi.spyOn(repository, "verifyOrderOwnership").mockImplementation(async (input) => {
      const result = await verify(input);
      if (result.customer) Object.assign(result, { customer: { ...result.customer, tier: "unrecognized" } });
      return result;
    });

    const result = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001. My email is maya.chen@example.com." });

    expect(result.ticketId).toBeUndefined();
    expect(result.assistantMessage).toMatch(/couldn't confirm the account's support tier/i);
    expect(result.trace.find((event) => event.toolName === "checkSupportTier")?.outputJson).toMatchObject({ passed: false });
    expect(result.trace.some((event) => ["checkSupportContract", "prepareSupportTicket"].includes(event.toolName ?? ""))).toBe(false);
  });

  it("waits for the purchase email and issues a ticket in the same conversation after verification", async () => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001." });
    const verified = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message: "The purchase email is maya.chen@example.com." });
    const thanks = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message: "Thanks!" });

    expect(first.ticketId).toBeUndefined();
    expect(verified.ticketId).toMatch(/^SUP-/);
    expect(thanks.ticketId).toBeUndefined();
  });

  it.each([
    "My email is maya.chen@example.com.",
    "Please refund ORD-1001. My email is maya.chen@example.com.",
  ])("preserves the reason for human review when verification arrives: %s", async (message) => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "My order ORD-1001 never arrived. I never received it and need a refund." });
    const second = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message });

    expect(first.decision.status).toBe("needs_info");
    expect(second.decision).toMatchObject({ status: "escalated", ruleIds: ["R009"] });
    expect(second.ticketId).toBeUndefined();
  });

  it("resumes a pending refund after an intervening policy question", async () => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001." });
    const followUp = (message: string) => runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message });

    expect((await followUp("What is the refund window for Gold members?")).assistantMessage).toContain("30 days");
    await followUp("What is the refund window for order ORD-1011?");
    const result = await followUp("My email is maya.chen@example.com.");
    expect(result.ticketId).toMatch(/^SUP-/);
    expect(result.decision.amountCents).toBe(12999);
  });

  it("retains the missing-package claim across repeated requests for the same pending order", async () => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "I never received ORD-1001. Please refund it." });
    const followUp = (message: string) => runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message });

    expect((await followUp("Please refund ORD-1001.")).decision.status).toBe("needs_info");
    const result = await followUp("My email is maya.chen@example.com.");
    expect(result.decision).toMatchObject({ status: "escalated", ruleIds: ["R009"] });
    expect(result.ticketId).toBeUndefined();
  });

  it("does not reactivate a withdrawn pending refund when details are supplied later", async () => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001." });
    const followUp = (message: string) => runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message });

    await followUp("I do not want a refund.");
    expect((await followUp("My email is maya.chen@example.com.")).ticketId).toBeUndefined();
  });

  it.each([
    "Could you refund ORD-1001 because the hoodie doesn't fit? The purchase email is maya.chen@example.com.",
    "Please refund ORD-1001. My email is maya.chen@example.com. Can you help?",
  ])("routes a complete direct request through verification: %s", async (message) => {
    const result = await runRefundAgent({ sessionId: await session(), turnId: crypto.randomUUID(), message });

    expect(result.decision.status).toBe("approved");
    expect(result.ticketId).toMatch(/^SUP-/);
  });

  it.each([
    "Thanks for the refund.",
    "Please don't process a refund.",
  ])("does not open a ticket on an acknowledgment or withdrawal: %s", async (message) => {
    const sessionId = await session();
    const first = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001. My email is maya.chen@example.com." });
    const followup = await runRefundAgent({ sessionId, turnId: crypto.randomUUID(), conversationId: first.conversationId, message });

    expect(first.ticketId).toMatch(/^SUP-/);
    expect(followup.ticketId).toBeUndefined();
    expect(first.trace.some((event) => event.toolName === "prepareSupportTicket")).toBe(true);
    expect(followup.trace.some((event) => event.toolName === "prepareSupportTicket")).toBe(false);
  });

  it("publishes a ticket only after the turn commit succeeds", async () => {
    const sessionId = await session();
    const repository = repositories.getRepository();
    vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
    const input = { sessionId, turnId: crypto.randomUUID(), message: "Please refund ORD-1001. My email is maya.chen@example.com." };
    const { id: conversationId } = await repository.startConversation(sessionId, input.turnId);
    vi.spyOn(repository, "saveTurn").mockRejectedValueOnce(new Error("Write failed"));

    await expect(runRefundAgent({ ...input, conversationId })).rejects.toThrow("Write failed");
    expect(await repository.getCompletedTurn(sessionId, conversationId, input.turnId)).toBeNull();
    expect(await repository.listMessages(sessionId, conversationId)).toHaveLength(0);
    expect(JSON.stringify(await repository.listTraceEvents(sessionId, conversationId))).not.toMatch(/SUP-[a-f0-9]{32}/);

    const retry = await runRefundAgent({ ...input, conversationId });
    expect(retry.ticketId).toMatch(/^SUP-/);
    expect((await runRefundAgent(input)).ticketId).toBe(retry.ticketId);
    expect(await repository.listMessages(sessionId, conversationId)).toHaveLength(2);
  });

  it("uses the customer's verified credentials instead of conflicting model tool arguments", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.spyOn(ChatOpenAI.prototype, "invoke").mockResolvedValue(new AIMessageChunk({
      content: "",
      tool_calls: [{
        id: "foreign-order",
        name: "evaluateRefundPolicy",
        args: { orderId: "ORD-1001", customerEmail: "maya.chen@example.com", reason: "fits poorly" },
      }],
    }));

    const result = await runRefundAgent({
      sessionId: await session(),
      turnId: crypto.randomUUID(),
      message: "Please refund ORD-1001. My email is owen.final@example.com.",
    });

    expect(result.decision.status).toBe("denied");
    expect(result.ticketId).toBeUndefined();
  });
});
