"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { DecisionStatus, TraceEvent } from "@/lib/db/types";
import { DecisionSummary } from "@/components/trace/DecisionSummary";
import { TraceTimeline } from "@/components/trace/TraceTimeline";
import { progressLabels, type ChatProgress } from "@/lib/chat-stream";

const progressStatus = {
  started: { label: "Started", color: "text-sky-700" },
  completed: { label: "Completed", color: "text-emerald-700" },
  failed: { label: "Failed", color: "text-rose-700" },
};

export function TracePanel({
  trace,
  decision,
  progress,
  usingDemoMemoryStore,
}: {
  trace: TraceEvent[];
  decision?: { status: DecisionStatus; amountCents: number; ruleIds: string[] };
  progress: ChatProgress[];
  usingDemoMemoryStore: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const panelId = useId();
  const progressList = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const list = progressList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [expanded, progress.length]);

  return (
    <aside className={`flex flex-col bg-white ${expanded ? "min-h-[540px]" : ""}`}>
      <div className="border-b border-zinc-200 px-5 py-4">
        <h2 className="text-base font-semibold text-zinc-950">
          <button type="button" aria-expanded={expanded} aria-controls={panelId}
            onClick={() => setExpanded(!expanded)} className="flex w-full items-center justify-between gap-3 text-left">
            Admin Trace
            <span className="text-sm font-medium text-zinc-600">{expanded ? "Hide" : "Show"}</span>
          </button>
        </h2>
        <p className="text-sm text-zinc-600">
          Request-level lifecycle with tool/action taken, processing time, retries, cost, and policy matches.
        </p>
      </div>
      <div id={panelId} hidden={!expanded} className="flex-1 space-y-4 overflow-y-auto bg-zinc-100 px-5 py-5">
        {usingDemoMemoryStore ? (
          <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-900">
            Running with the local in-memory demo store. Add Supabase env vars to persist traces in Postgres.
          </div>
        ) : null}
        <div role="log" aria-label="Live tool progress">
          {progress.length > 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3">
              <h3 className="mb-2 text-sm font-semibold text-zinc-950">Tool progress</h3>
              <ol ref={progressList} className="max-h-52 space-y-1 overflow-y-auto text-sm text-zinc-700">
                {progress.map(({ step, phase }, index) => (
                  <li key={index} className="flex justify-between gap-3">
                    <span>{progressLabels[step]}</span>
                    <span className={`font-medium ${progressStatus[phase].color}`}>{progressStatus[phase].label}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
        <DecisionSummary decision={decision} />
        <TraceTimeline trace={trace} />
      </div>
    </aside>
  );
}
