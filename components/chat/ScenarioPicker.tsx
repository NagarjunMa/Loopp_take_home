"use client";

import { RefreshCcw } from "lucide-react";
import type { DemoScenario } from "@/lib/db/types";

export function ScenarioPicker({
  scenarios,
  activeScenarioId,
  disabled,
  onSelect,
  onReset,
}: {
  scenarios: DemoScenario[];
  activeScenarioId?: string;
  disabled: boolean;
  onSelect: (scenario: DemoScenario) => void;
  onReset: () => void;
}) {
  return (
    <div className="border-b border-zinc-200 bg-white px-4 py-3">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-lg font-semibold text-zinc-950">Loopp Refund Agent</h1>
          <p className="text-sm text-zinc-600">Policy-grounded customer support automation with an inspectable agent trace.</p>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={disabled}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-zinc-300 px-3 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
          title="Reset demo conversations"
        >
          <RefreshCcw className="h-4 w-4" />
          Reset
        </button>
      </div>
      <div className="mx-auto mt-3 flex max-w-7xl gap-2 overflow-x-auto pb-1">
        {scenarios.map((scenario) => (
          <button
            key={scenario.id}
            type="button"
            onClick={() => onSelect(scenario)}
            disabled={disabled}
            className={`h-10 shrink-0 rounded-md border px-3 text-sm font-medium transition ${
              activeScenarioId === scenario.id
                ? "border-teal-700 bg-teal-50 text-teal-900"
                : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
            }`}
            title={scenario.description}
          >
            {scenario.label}
          </button>
        ))}
      </div>
    </div>
  );
}
