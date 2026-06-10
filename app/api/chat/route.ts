import { NextResponse } from "next/server";
import { z } from "zod";
import { runRefundAgent } from "@/lib/agent/run-agent";

export const runtime = "nodejs";

const ChatRequestSchema = z.object({
  conversationId: z.string().optional(),
  message: z.string().min(1),
  scenarioId: z.string().optional(),
});

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = ChatRequestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid chat request.", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    return NextResponse.json(await runRefundAgent(parsed.data));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unexpected agent failure." },
      { status: 500 },
    );
  }
}
