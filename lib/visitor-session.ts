import { createHash, randomUUID } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import type { Repository } from "@/lib/db/types";
import { z } from "zod";

const cookieName = "loopp_session";
const maxAge = 60 * 60 * 24 * 7;

function sessionId(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function getVisitorSession(request: Request) {
  const token = new NextRequest(request.url, { headers: request.headers }).cookies.get(cookieName)?.value;
  if (z.uuidv4().safeParse(token).success && token) {
    return sessionId(token);
  }
}

export async function issueVisitorSession(repository: Repository, response: NextResponse) {
  const token = randomUUID();
  await repository.createSession(sessionId(token), new Date(Date.now() + maxAge * 1000).toISOString());
  response.cookies.set(cookieName, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });
}

export function clearVisitorSession(response: NextResponse) {
  response.cookies.delete({ name: cookieName, path: "/" });
}

export function isCrossOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return site === "same-site" || site === "cross-site";
}
