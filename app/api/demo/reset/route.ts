import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/repositories";
import { clearVisitorSession, getVisitorSession, isCrossOrigin } from "@/lib/visitor-session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (isCrossOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin requests are unavailable." }, { status: 403 });
  }
  const sessionId = getVisitorSession(request);
  if (!sessionId) {
    return NextResponse.json({ error: "Session expired. Reload to start a new conversation." }, { status: 401 });
  }
  try {
    const repository = getRepository();
    await repository.resetDemo(sessionId);
    const response = NextResponse.json({ ok: true });
    clearVisitorSession(response);
    return response;
  } catch (error) {
    console.error("Demo reset failed", error);
    return NextResponse.json({ error: "Reset failed. Try again later." }, { status: 503 });
  }
}
