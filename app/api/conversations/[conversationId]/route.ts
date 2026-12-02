import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepository } from "@/lib/db/repositories";
import { getVisitorSession } from "@/lib/visitor-session";
import { publicTrace } from "@/lib/tracing/public-trace";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ conversationId: string }> }) {
  const notFound = () => NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  const { conversationId } = await context.params;
  const sessionId = getVisitorSession(request);
  if (!sessionId || !z.uuid().safeParse(conversationId).success) return notFound();

  try {
    const repository = getRepository();
    const conversation = await repository.getConversation(sessionId, conversationId);
    if (!conversation) return notFound();

    const [messages, trace, decision] = await Promise.all([
      repository.listMessages(sessionId, conversationId),
      repository.listTraceEvents(sessionId, conversationId),
      repository.getLatestDecision(sessionId, conversationId),
    ]);
    const current = await repository.getConversation(sessionId, conversationId);
    if (!current) return notFound();
    if (current.updatedAt !== conversation.updatedAt) {
      return NextResponse.json({ error: "Conversation changed. Reload to try again." }, { status: 409 });
    }
    return NextResponse.json({ conversation, messages, trace: trace.map(publicTrace), decision }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("Conversation lookup failed", error);
    return NextResponse.json({ error: "Conversation storage is unavailable. Try again later." }, { status: 503 });
  }
}
