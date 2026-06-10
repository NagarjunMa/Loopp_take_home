"use client";

import { Clock3, RefreshCw, Wrench } from "lucide-react";
import type { TraceEvent } from "@/lib/db/types";
import { ToolIOCard } from "@/components/trace/ToolIOCard";

export function TraceTimeline({ trace }: { trace: TraceEvent[] }) {
  if (trace.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-5 text-sm leading-6 text-zinc-600">
        Trace events will appear after the agent runs.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {trace.map((event) => (
        <div key={event.id} className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-zinc-100 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                  {event.eventType}
                </span>
                <h3 className="text-sm font-semibold text-zinc-950">{event.stepName}</h3>
              </div>
              {event.toolName ? (
                <div className="mt-2 flex items-center gap-1 text-xs text-zinc-600">
                  <Wrench className="h-3.5 w-3.5" />
                  {event.toolName}
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
              <span className="inline-flex items-center gap-1">
                <Clock3 className="h-3.5 w-3.5" />
                {event.latencyMs}ms
              </span>
              {event.retryCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 font-medium text-amber-800">
                  <RefreshCw className="h-3.5 w-3.5" />
                  retry {event.retryCount}
                </span>
              ) : null}
              <span>${event.estimatedCostUsd.toFixed(6)}</span>
            </div>
          </div>
          {event.error ? <div className="mt-3 rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-800">{event.error}</div> : null}
          {event.ruleIds.length ? <div className="mt-3 text-xs font-medium text-zinc-600">Rules: {event.ruleIds.join(", ")}</div> : null}
          <div className="mt-3 grid gap-2">
            <ToolIOCard label="Input" value={event.inputJson ?? null} />
            <ToolIOCard label="Output" value={event.outputJson ?? null} />
          </div>
        </div>
      ))}
    </div>
  );
}
