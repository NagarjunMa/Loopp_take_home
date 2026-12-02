import { afterEach, describe, expect, it, vi } from "vitest";
import { runRefundAgent } from "@/lib/agent/run-agent";
import { getRepository } from "@/lib/db/repositories";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const message = "Please refund ORD-1001. My email is maya.chen@example.com.";

async function runTurn() {
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  const sessionId = crypto.randomUUID();
  await getRepository().createSession(sessionId, new Date(Date.now() + 60_000).toISOString());
  return runRefundAgent({ sessionId, turnId: crypto.randomUUID(), message });
}

describe("model planner resilience", () => {
  it("retries one rate-limit failure and falls back after a second 429", async () => {
    const fetch = vi.fn(async () => Response.json({ error: { message: "rate limited" } }, { status: 429 }));
    vi.stubGlobal("fetch", fetch);

    const result = await runTurn();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.decision.status).toBe("approved");
    expect(result.trace.find((event) => event.stepName === "agent_decide_tools")).toMatchObject({
      eventType: "error",
      retryCount: 1,
      outputJson: { providerAttempts: 2, fallbackReason: "The model provider rate-limited both attempts." },
    });
  });

  it("aborts a stalled request and completes the turn", async () => {
    const fetch = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetch);

    const result = await runTurn();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(result.decision.status).toBe("approved");
    expect(result.trace.find((event) => event.stepName === "agent_decide_tools")).toMatchObject({
      eventType: "error",
      retryCount: 0,
      outputJson: { providerAttempts: 1, fallbackReason: "The model deadline expired." },
    });
  }, 10_000);

  it.each([true, false])("labels the model token source correctly when provider usage is present: %s", async (hasUsage) => {
    const toolCalls = ["verifyOrderOwnership", "evaluateRefundPolicy"].map((name) => ({
      id: `call_${name}`, type: "function", function: { name, arguments: "{}" },
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      id: "completion-test",
      model: "gpt-4.1-mini",
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", tool_calls: toolCalls } }],
      ...(hasUsage ? { usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } } : {}),
    })));

    const result = await runTurn();
    expect(result.decision.status).toBe("approved");
    expect(JSON.stringify(result.trace)).not.toContain("maya.chen@example.com");
    const planner = result.trace.find((event) => event.stepName === "agent_decide_tools");
    expect(planner).toMatchObject({
      inputJson: { hasPurchaseEmail: true, hasOrderId: true },
      outputJson: { tokenSource: hasUsage ? "provider" : "estimated", providerAttempts: 1 },
    });
    if (hasUsage) {
      expect(planner).toMatchObject({ tokenInput: 120, tokenOutput: 30 });
    } else {
      expect(planner?.tokenInput).toBeGreaterThan(0);
      expect(planner?.tokenOutput).toBeGreaterThan(0);
    }
  });
});
