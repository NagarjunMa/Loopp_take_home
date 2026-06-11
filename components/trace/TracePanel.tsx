"use client";

import type { DecisionStatus, TraceEvent } from "@/lib/db/types";
import { DecisionSummary } from "@/components/trace/DecisionSummary";
import { TraceTimeline } from "@/components/trace/TraceTimeline";

export function TracePanel({
  trace,
  decision,
  usingDemoMemoryStore,
}: {
  trace: TraceEvent[];
  decision?: { status: DecisionStatus; amountCents: number; ruleIds: string[] };
  usingDemoMemoryStore: boolean;
}) {
  return (
    <aside className="flex min-h-[540px] flex-col bg-white">
      <div className="border-b border-zinc-200 px-5 py-4">
        <h2 className="text-base font-semibold text-zinc-950">Admin Trace</h2>
        <p className="text-sm text-zinc-600">
          Request-level lifecycle with tool/action taken, processing time, retries, cost, and policy matches.
        </p>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto bg-zinc-100 px-5 py-5">
        {usingDemoMemoryStore ? (
          <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-900">
            Running with the local in-memory demo store. Add Supabase env vars to persist traces in Postgres.
          </div>
        ) : null}
        <DecisionSummary decision={decision} />
        <TraceTimeline trace={trace} />
      </div>
    </aside>
  );
}
