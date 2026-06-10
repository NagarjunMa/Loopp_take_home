"use client";

import type { ChatRole } from "@/lib/db/types";

export function MessageBubble({ role, content }: { role: ChatRole; content: string }) {
  const isUser = role === "user";

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[86%] rounded-lg px-4 py-3 text-sm leading-6 shadow-sm ${
          isUser
            ? "bg-teal-700 text-white"
            : "border border-zinc-200 bg-white text-zinc-800"
        }`}
      >
        {content}
      </div>
    </div>
  );
}
