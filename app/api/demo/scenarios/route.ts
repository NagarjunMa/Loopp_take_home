import { NextResponse } from "next/server";
import { getRepository, usingDemoMemoryStore } from "@/lib/db/repositories";
import { demoScenarios } from "@/lib/fixtures/scenarios";
import { getVisitorSession, isCrossOrigin, issueVisitorSession } from "@/lib/visitor-session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const response = NextResponse.json({
    scenarios: demoScenarios,
    usingDemoMemoryStore: usingDemoMemoryStore(),
  }, { headers: { "Cache-Control": "private, no-store" } });
  if (isCrossOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin requests are unavailable." }, { status: 403 });
  }
  try {
    const repository = getRepository();
    const sessionId = getVisitorSession(request);
    if (!sessionId || !await repository.hasSession(sessionId)) await issueVisitorSession(repository, response);
    return response;
  } catch (error) {
    console.error("Session setup failed", error);
    return NextResponse.json({ error: "Session storage is unavailable. Try again later." }, { status: 503 });
  }
}
