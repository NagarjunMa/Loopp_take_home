import { NextResponse } from "next/server";
import { z } from "zod";
import { runRefundAgent } from "@/lib/agent/run-agent";
import { ConversationError } from "@/lib/db/conversation-error";
import { getVisitorSession, isCrossOrigin } from "@/lib/visitor-session";
import type { ChatStreamEvent } from "@/lib/chat-stream";

export const runtime = "nodejs";

const ChatRequestSchema = z.object({
  conversationId: z.uuid().optional(),
  turnId: z.uuidv4(),
  message: z.string().trim().min(1),
  scenarioId: z.string().optional(),
});

function chatFailure(error: unknown) {
  if (error instanceof ConversationError) return { message: error.message, status: error.status };
  console.error("Chat request failed", error);
  return { message: "Chat is temporarily unavailable. Retry the message.", status: 503 };
}

export async function POST(request: Request) {
  if (isCrossOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin requests are unavailable." }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid chat request.", issues: parsed.error.issues }, { status: 400 });
  }

  const sessionId = getVisitorSession(request);
  if (!sessionId) {
    return NextResponse.json({ error: "Session expired. Reload to start a new conversation." }, { status: 401 });
  }

  if (request.headers.get("accept")?.split(",").some((value) => value.trim() === "text/event-stream")) {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: ChatStreamEvent) => {
          if (!cancelled) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };
        // A disconnected client can replay the same turn to recover the committed result.
        void runRefundAgent({ ...parsed.data, sessionId }, (progress) => send({ type: "progress", progress }))
          .then((result) => send({ type: "final", result }))
          .catch((error) => send({ type: "error", ...chatFailure(error) }))
          .finally(() => { if (!cancelled) controller.close(); });
      },
      cancel() { cancelled = true; },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        Vary: "Accept",
      },
    });
  }

  try {
    return NextResponse.json(await runRefundAgent({ ...parsed.data, sessionId }), { headers: { Vary: "Accept" } });
  } catch (error) {
    const { message, status } = chatFailure(error);
    return NextResponse.json({ error: message }, { status, headers: { Vary: "Accept" } });
  }
}
