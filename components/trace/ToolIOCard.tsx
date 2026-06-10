"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

export function ToolIOCard({ label, value }: { label: string; value: unknown }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-zinc-700"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {label}
      </button>
      {open ? (
        <pre className="max-h-48 overflow-auto border-t border-zinc-200 p-3 text-xs leading-5 text-zinc-700">
          {JSON.stringify(value, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}
