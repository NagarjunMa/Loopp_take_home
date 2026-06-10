import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/repositories";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await context.params;
  const repository = getRepository();
  const conversation = await repository.getConversation(conversationId);

  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const [messages, trace, decision] = await Promise.all([
    repository.listMessages(conversationId),
    repository.listTraceEvents(conversationId),
    repository.getLatestDecision(conversationId),
  ]);

  return NextResponse.json({ conversation, messages, trace, decision });
}
