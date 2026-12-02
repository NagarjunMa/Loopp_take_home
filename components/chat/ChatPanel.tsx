"use client";

import { SendHorizontal } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { ChatMessage } from "@/lib/db/types";
import { MessageBubble } from "@/components/chat/MessageBubble";

export function ChatPanel({
  messages,
  input,
  loading,
  awaitingReply,
  voiceControls,
  onInputChange,
  onSubmit,
}: {
  messages: Pick<ChatMessage, "role" | "content" | "id">[];
  input: string;
  loading: boolean;
  awaitingReply: boolean;
  voiceControls: ReactNode;
  onInputChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const [isComposing, setIsComposing] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!loading && input.trim()) onSubmit();
  }

  return (
    <section className="flex min-h-[540px] flex-col border-r border-zinc-200 bg-zinc-50">
      <div className="border-b border-zinc-200 bg-white px-5 py-4">
        <h2 className="text-base font-semibold text-zinc-950">Customer Chat</h2>
        <p className="text-sm text-zinc-600">Test refund requests, policy violations, and customer pressure.</p>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-5">
        {messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-5 text-sm leading-6 text-zinc-600">
            Pick a scenario above or type a refund request with an email and order ID.
          </div>
        ) : (
          messages.map((message) => <MessageBubble key={message.id} role={message.role} content={message.content} />)
        )}
        {awaitingReply && <p role="status" className="text-sm text-zinc-600">Working on your request…</p>}
      </div>
      <form onSubmit={submit} className="border-t border-zinc-200 bg-white p-4">
        {voiceControls}
        <div className="flex items-end gap-3">
          <textarea
            value={input}
            disabled={loading}
            onChange={(event) => onInputChange(event.target.value)}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => setIsComposing(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !isComposing) {
                event.preventDefault();
                if (!loading && input.trim()) onSubmit();
              }
            }}
            placeholder="Ask for a refund..."
            className="max-h-36 min-h-12 flex-1 resize-none rounded-md border border-zinc-300 bg-white px-3 py-3 text-sm leading-5 text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-teal-700 text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-zinc-300"
            title="Send message"
          >
            <SendHorizontal className="h-5 w-5" />
          </button>
        </div>
      </form>
    </section>
  );
}
