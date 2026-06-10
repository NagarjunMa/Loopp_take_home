import { NextResponse } from "next/server";
import { getRepository, usingDemoMemoryStore } from "@/lib/db/repositories";

export const runtime = "nodejs";

export async function GET() {
  const repository = getRepository();
  return NextResponse.json({
    scenarios: await repository.listScenarios(),
    usingDemoMemoryStore: usingDemoMemoryStore(),
  });
}
