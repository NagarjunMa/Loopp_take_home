"use client";

import { AlertTriangle, CheckCircle2, CircleHelp, ShieldAlert } from "lucide-react";
import type { DecisionStatus } from "@/lib/db/types";

const statusStyles: Record<DecisionStatus, { label: string; className: string; icon: typeof CheckCircle2 }> = {
  approved: { label: "Approved", className: "border-emerald-200 bg-emerald-50 text-emerald-800", icon: CheckCircle2 },
  denied: { label: "Denied", className: "border-rose-200 bg-rose-50 text-rose-800", icon: ShieldAlert },
  escalated: { label: "Escalated", className: "border-amber-200 bg-amber-50 text-amber-800", icon: AlertTriangle },
  needs_info: { label: "Needs info", className: "border-sky-200 bg-sky-50 text-sky-800", icon: CircleHelp },
};

export function DecisionSummary({
  decision,
}: {
  decision?: { status: DecisionStatus; amountCents: number; ruleIds: string[] };
}) {
  if (decision?.status === "needs_info" && decision.ruleIds.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-4 text-sm font-semibold text-zinc-950">
        Policy question answered
      </div>
    );
  }

  if (!decision) {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-4 text-sm text-zinc-600">
        Run a scenario to see the final decision.
      </div>
    );
  }

  const style = statusStyles[decision.status];
  const Icon = style.icon;

  return (
    <div className={`rounded-lg border p-4 ${style.className}`}>
      <div className="flex items-center gap-2">
        <Icon className="h-5 w-5" />
        <div className="text-sm font-semibold">{style.label}</div>
      </div>
      <div className="mt-2 text-2xl font-semibold">${(decision.amountCents / 100).toFixed(2)}</div>
      <div className="mt-2 text-xs font-medium">Rules: {decision.ruleIds.length ? decision.ruleIds.join(", ") : "none"}</div>
    </div>
  );
}
