import type { runRefundAgent } from "@/lib/agent/run-agent";

export const progressLabels = {
  parse_request: "Read request",
  agent_decide_tools: "Plan next step",
  lookupCustomer: "Find customer account",
  verifyOrderOwnership: "Verify order ownership",
  evaluateRefundPolicy: "Check refund eligibility",
  readRefundPolicy: "Retrieve refund policy",
  check_support_request: "Check ticket requirements",
  checkSupportTier: "Check support tier",
  checkSupportContract: "Check support contract",
  readTierGuidance: "Retrieve tier guidance",
  prepareSupportTicket: "Prepare simulated ticket",
  persist_turn: "Save verified reply",
} as const;

export type ChatProgress = {
  step: keyof typeof progressLabels;
  phase: "started" | "completed" | "failed";
};

type ChatResult = Awaited<ReturnType<typeof runRefundAgent>>;

export type ChatStreamEvent =
  | { type: "progress"; progress: ChatProgress }
  | { type: "final"; result: ChatResult }
  | { type: "error"; message: string; status: number };

export async function readChatStream(response: Response, onProgress: (event: ChatProgress) => void) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === "string" ? body.error : "Chat streaming is unavailable. Retry the message.");
  }

  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error("Chat streaming is unavailable. Retry the message.");

  try {
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Chat stream ended before the verified reply. Retry the message.");
      buffer += value;

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (frame.startsWith("data: ")) {
          const event: ChatStreamEvent = JSON.parse(frame.slice(6));
          if (event.type === "progress") onProgress(event.progress);
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "final") return event.result;
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
