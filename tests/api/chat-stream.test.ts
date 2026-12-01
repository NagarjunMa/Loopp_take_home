import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/chat/route";
import { GET as scenarios } from "@/app/api/demo/scenarios/route";
import { readChatStream } from "@/lib/chat-stream";
import * as repositories from "@/lib/db/repositories";

afterEach(() => vi.restoreAllMocks());

async function sessionCookie() {
  const origin = "http://localhost";
  const session = await scenarios(new Request(origin + "/api/demo/scenarios"));
  return session.headers.get("set-cookie")?.split(";")[0] ?? "";
}

function request(cookie: string, message: string, scenarioId?: string, turnId = crypto.randomUUID()) {
  return POST(new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { Accept: "text/event-stream", Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ turnId, scenarioId, message }),
  }));
}

it("streams the slow verification start and retry failure before the committed decision", async () => {
  const response = await request(await sessionCookie(), "Lucas Taylor at lucas.missing@example.com never received order ORD-1012.", "tool-retry");
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  let verificationStartedAt: number | undefined;
  let sawFailure = false;
  let sawCompletion = false;
  const result = await readChatStream(response, (progress) => {
    if (progress.step === "verifyOrderOwnership" && progress.phase === "started") verificationStartedAt = performance.now();
    if (progress.step === "verifyOrderOwnership" && progress.phase === "failed") {
      expect(verificationStartedAt).toBeDefined();
      expect(performance.now() - (verificationStartedAt ?? performance.now())).toBeGreaterThan(700);
      expect(JSON.stringify(progress)).not.toContain("example.com");
      sawFailure = true;
    }
    if (progress.step === "verifyOrderOwnership" && progress.phase === "completed") {
      expect(sawFailure).toBe(true);
      sawCompletion = true;
    }
  });
  expect(sawFailure).toBe(true);
  expect(sawCompletion).toBe(true);
  expect(result.decision.status).toBe("escalated");
  expect(result.assistantMessage).toMatch(/requires human review/i);
  expect(result.trace.some((item) => item.stepName === "persist_turn" && item.eventType === "graph")).toBe(true);
});

it("treats a disconnected stream as retryable instead of fabricating a final reply", async () => {
  const response = new Response("data: {\"type\":\"progress\",\"progress\":{\"step\":\"parse_request\",\"phase\":\"started\"}}\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
  const onProgress = vi.fn();

  await expect(readChatStream(response, onProgress)).rejects.toThrow("ended before the verified reply");
  expect(onProgress).toHaveBeenCalledWith({ step: "parse_request", phase: "started" });
});

it("reports the failed turn even when its diagnostic trace cannot be saved", async () => {
  const repository = repositories.getRepository();
  vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
  vi.spyOn(repository, "saveTurn").mockRejectedValueOnce(new Error("internal write failure"));
  const saveTrace = repository.saveTraceEvent.bind(repository);
  vi.spyOn(repository, "saveTraceEvent").mockImplementation((sessionId, event) =>
    event.stepName === "persist_turn" ? Promise.reject(new Error("internal trace failure")) : saveTrace(sessionId, event),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await request(await sessionCookie(), "Please refund ORD-1001. My email is maya.chen@example.com.");
  const progress: string[] = [];

  await expect(readChatStream(response, (event) => progress.push(`${event.step}:${event.phase}`))).rejects.toThrow("Chat is temporarily unavailable.");
  expect(progress).toContain("persist_turn:failed");
});

it("allows a disconnected client to replay the same turn and recover its committed ticket", async () => {
  const repository = repositories.getRepository();
  vi.spyOn(repositories, "getRepository").mockReturnValue(repository);
  const saveTurn = repository.saveTurn.bind(repository);
  const committed = new Promise<void>((resolve) => {
    vi.spyOn(repository, "saveTurn").mockImplementation(async (input) => {
      const turn = await saveTurn(input);
      resolve();
      return turn;
    });
  });
  const cookie = await sessionCookie();
  const message = "Please refund ORD-1001. My email is maya.chen@example.com.";
  const turnId = crypto.randomUUID();
  const response = await request(cookie, message, undefined, turnId);
  const reader = response.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain('"type":"progress"');
  await reader.cancel();
  await committed;

  const onProgress = vi.fn();
  const replay = await readChatStream(await request(cookie, message, undefined, turnId), onProgress);
  expect(replay.turnId).toBe(turnId);
  expect(replay.ticketId).toMatch(/^SUP-/);
  expect(repository.saveTurn).toHaveBeenCalledTimes(1);
  expect(onProgress).not.toHaveBeenCalled();
});
