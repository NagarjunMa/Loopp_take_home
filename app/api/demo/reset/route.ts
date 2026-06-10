import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/repositories";

export const runtime = "nodejs";

export async function POST() {
  const repository = getRepository();
  await repository.resetDemo();
  return NextResponse.json({ ok: true });
}
