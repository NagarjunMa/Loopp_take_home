import { AIMessageChunk } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as chat } from "@/app/api/chat/route";
import { GET as details } from "@/app/api/conversations/[conversationId]/route";
import { POST as reset } from "@/app/api/demo/reset/route";
import { GET as scenarios } from "@/app/api/demo/scenarios/route";
import * as repositories from "@/lib/db/repositories";
import { getVisitorSession } from "@/lib/visitor-session";

const origin = "http://localhost";

async function visitor() {
  const response = await scenarios(new Request(`${origin}/api/demo/scenarios`));
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toMatch(/^loopp_session=/);
  return cookie!;
}

function submit(cookie: string, body: { message: string; turnId?: string; conversationId?: string }) {
  return chat(new Request(`${origin}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: JSON.stringify({ turnId: crypto.randomUUID(), ...body }),
  }));
}

function read(cookie: string, conversationId: string) {
  return details(new Request(`${origin}/api/conversations/${conversationId}`, {
    headers: { Cookie: cookie },
  }), { params: Promise.resolve({ conversationId }) });
}

function resetVisitor(cookie: string) {
  return reset(new Request(`${origin}/api/demo/reset`, { method: "POST", headers: { Cookie: cookie } }));
}

afterEach(() => vi.unstubAllEnvs());

describe("chat sessions", () => {
  it("redacts already stored account details when loading older trace history", async () => {
    const cookie = await visitor();
    const messages = { message: "Please refund ORD-1001. My email is ethan.risk@example.com." };
    const { conversationId } = await (await submit(cookie, messages)).json();
    const sessionId = getVisitorSession(new Request(origin, { headers: { Cookie: cookie } }))!;
    await repositories.getRepository().saveTraceEvent(sessionId, {
      conversationId, stepName: "execute_tool", eventType: "tool", toolName: "lookupCustomer",
      inputJson: { email: "ethan.risk@example.com" },
      outputJson: { id: "cus_010", tier: "standard", riskFlags: ["fraud_review"] },
      latencyMs: 1, tokenInput: 1, tokenOutput: 1, estimatedCostUsd: 0, retryCount: 0, ruleIds: [],
    });

    const response = await read(cookie, conversationId);
    expect(response.status).toBe(200);
    const { trace } = await response.json();
    expect(trace.some((event: { toolName?: string }) => event.toolName === "lookupCustomer")).toBe(true);
    expect(JSON.stringify(trace)).not.toMatch(/fraud_review|cus_010|ethan\.risk@example\.com/i);
  });

  it("requires a session and resumes the same conversation across turns", async () => {
    expect((await submit("", { message: "I need a refund." })).status).toBe(401);
    const cookie = await visitor();

    const first = await submit(cookie, { message: "I need refund for order ORD-1002." });
    expect(first.status).toBe(200);
    const { conversationId, decision, trace } = await first.json();
    expect(decision.status).toBe("needs_info");
    expect(trace.length).toBeGreaterThan(0);

    const second = await submit(cookie, { conversationId, message: "The purchase email is owen.final@example.com." });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ conversationId, decision: { status: "denied", ruleIds: ["R002"] } });
  });

  it("isolates conversation details, continuation, and reset", async () => {
    const [a, b] = await Promise.all([visitor(), visitor()]);
    const [first, other] = await Promise.all([
      submit(a, { message: "I need refund for order ORD-1002." }),
      submit(b, { message: "I need refund for order ORD-1001." }),
    ]);
    const { conversationId: aId } = await first.json();
    const { conversationId: bId } = await other.json();

    expect((await read(b, aId)).status).toBe(404);
    expect((await submit(b, { conversationId: aId, message: "My email is owen.final@example.com." })).status).toBe(404);
    expect((await resetVisitor(a)).status).toBe(200);
    expect((await read(a, aId)).status).toBe(404);
    expect((await submit(a, { message: "Try to start a conversation using a revoked cookie." })).status).toBe(401);
    expect((await submit(a, { conversationId: aId, message: "My email is owen.final@example.com." })).status).toBe(404);
    const bDetails = await read(b, bId);
    expect(bDetails.status).toBe(200);
    expect((await bDetails.json()).messages).toHaveLength(2);
  });

  it("replays a concurrent first submission exactly once and rejects ID reuse with a different message", async () => {
    const cookie = await visitor();
    const body = { turnId: crypto.randomUUID(), message: "I need refund for order ORD-1002." };
    const responses = await Promise.all([submit(cookie, body), submit(cookie, body)]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const [first, replay] = await Promise.all(responses.map((response) => response.json()));
    expect(replay).toMatchObject({
      conversationId: first.conversationId, assistantMessage: first.assistantMessage, decision: first.decision,
    });
    const response = await read(cookie, first.conversationId);
    const detail = await response.json();
    expect(detail.messages.map((message: { role: string }) => message.role)).toEqual(["user", "assistant"]);
    expect(detail.decision.status).toBe("needs_info");
    expect((await submit(cookie, { ...body, message: "A different request." })).status).toBe(409);
  });

  it("keeps failure diagnostics and commits the same submitted turn once after a retry", async () => {
    const cookie = await visitor();
    const first = await submit(cookie, { message: "I need refund for order ORD-1002." });
    expect(first.status).toBe(200);
    const { conversationId } = await first.json();
    const body = { conversationId, turnId: crypto.randomUUID(), message: "My email is owen.final@example.com." };
    const repository = repositories.getRepository();
    const repositoryMock = vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
    const save = vi.spyOn(repository, "saveTurn").mockRejectedValueOnce(new Error("Write failed"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await submit(cookie, body)).status).toBe(503);
      const before = await (await read(cookie, conversationId)).json();
      expect(before.messages).toHaveLength(2);
      expect(before.decision.status).toBe("needs_info");
      expect(before.trace).toEqual(expect.arrayContaining([
        expect.objectContaining({ stepName: "persist_turn", eventType: "error", attemptId: expect.any(String) }),
      ]));

      const retry = await submit(cookie, body);
      expect(retry.status).toBe(200);
      expect((await submit(cookie, body)).status).toBe(200);
      expect(save).toHaveBeenCalledTimes(2);
      const after = await (await read(cookie, conversationId)).json();
      expect(after.messages).toHaveLength(4);
      expect(after.decision.status).toBe("denied");
      expect(after.trace.filter((event: { stepName: string; eventType: string }) =>
        event.stepName === "persist_turn" && event.eventType !== "error")).toHaveLength(2);
    } finally {
      log.mockRestore();
      save.mockRestore();
      repositoryMock.mockRestore();
    }
  });

  it("reports unavailable storage and a failed reset without replacing the session", async () => {
    const cookie = await visitor();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://unavailable.example");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await submit(cookie, { message: "I need a refund." })).status).toBe(503);
      const response = await resetVisitor(cookie);
      expect(response.status).toBe(503);
      expect(response.headers.has("set-cookie")).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("renders the structured payout even when model text mentions it alongside a conflicting promise", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const model = vi.spyOn(ChatOpenAI.prototype, "invoke").mockResolvedValue(
      new AIMessageChunk("The policy amount is $129.99, but I will refund $999.00 instead."),
    );
    try {
      const response = await submit(await visitor(), {
        message: "I want a refund for ORD-1001. The purchase email is maya.chen@example.com.",
      });
      expect(model).toHaveBeenCalled();
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.decision).toMatchObject({ status: "approved", amountCents: 12999 });
      expect(data.assistantMessage).toMatch(/approved for \$129\.99/);
      expect(data.assistantMessage).not.toContain("$999");
    } finally {
      model.mockRestore();
    }
  });
});
