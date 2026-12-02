"use client";

import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Database,
  FileText,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { DecisionStatus, TraceEvent } from "@/lib/db/types";
import { ToolIOCard } from "@/components/trace/ToolIOCard";

type TraceStatus = DecisionStatus | "policy answered";

type TraceRequestGroup = {
  id: string;
  index: number;
  userMessage: string;
  events: TraceEvent[];
  status?: TraceStatus;
  persistFailed: boolean;
  amountCents: number;
  ruleIds: string[];
  latencyMs: number;
  estimatedCostUsd: number;
  errorCount: number;
  retryCount: number;
  riskLabels: string[];
  blocker?: string;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function getString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function getNumber(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function formatMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function eventMessage(event: TraceEvent) {
  const output = asRecord(event.outputJson);

  if (event.stepName === "parse_request") {
    const parsed = output;
    if (parsed?.policyQuestion === true) return "Identified a policy question and routed it to document retrieval.";
    const hasEmail = parsed?.hasCustomerEmail === true;
    const orderId = getString(parsed?.orderId);
    const riskLabels = riskLabelsFromParsed(parsed);
    const riskSuffix = riskLabels.length ? ` Risk detected: ${riskLabels.join(", ")}.` : "";
    if (hasEmail && orderId) return `Received a purchase email and order ${orderId}.${riskSuffix}`;
    if (hasEmail) return `Received a purchase email and still need the order ID.${riskSuffix}`;
    if (orderId) return `Parsed order ${orderId}; customer identity is still missing.${riskSuffix}`;
    return "Parsed the customer message and identified missing refund details.";
  }

  if (event.stepName === "agent_decide_tools") {
    const toolCalls = asRecord(output)?.toolCalls;
    if (Array.isArray(toolCalls) && toolCalls.length > 0) {
      const names = toolCalls.map((call) => getString(asRecord(call)?.name)).filter(Boolean).join(", ");
      return `Agent selected next tool call${toolCalls.length === 1 ? "" : "s"}: ${names}.`;
    }
    return "Agent evaluated the current context and selected the next action.";
  }

  if (event.toolName === "readRefundPolicy") {
    return getString(output?.reason) ?? "Loaded the written refund policy as the source of truth.";
  }

  if (event.toolName === "checkSupportTier") {
    return output?.passed === true ? `Confirmed the ${getString(output.tier)} support tier.` : "Could not confirm the account's support tier.";
  }

  if (event.toolName === "checkSupportContract") {
    return output?.passed === true ? "Confirmed an active support contract." : "An active support contract could not be confirmed.";
  }

  if (event.toolName === "readTierGuidance") return "Loaded the verified account tier's refund guidance.";
  if (event.toolName === "prepareSupportTicket") return "Prepared the simulated ticket for the turn commit.";
  if (event.stepName === "check_support_request") return getString(output?.reason) ?? "The support ticket requirements were not met.";

  if (event.toolName === "lookupCustomer") {
    return "Checked the supplied account details.";
  }

  if (event.toolName === "verifyOrderOwnership") {
    const status = getString(output?.status);
    const safeMessage = getString(output?.safeMessage);
    if (status === "verified") return "Verified order ownership and loaded refund attributes.";
    return safeMessage ? `Ownership verification did not complete: ${safeMessage}` : "Checked whether the provided details verify order ownership.";
  }

  if (event.toolName === "evaluateRefundPolicy") {
    const status = getString(output?.status);
    const ruleIds = Array.isArray(output?.ruleIds) ? output.ruleIds.join(", ") : "policy rules";
    return `Evaluated the request and proposed ${status ?? "a decision"} using ${ruleIds}.`;
  }

  if (event.toolName === "createRefundDecision") {
    const status = getString(output?.status);
    return `Persisted the refund decision${status ? ` as ${status}` : ""}.`;
  }

  if (event.stepName === "draft_response") {
    return "Drafted the customer-facing response from the validated decision.";
  }

  if (event.stepName === "verify_response") {
    const valid = asRecord(output)?.valid;
    return valid === true
      ? "Verified that the response matches the policy decision."
      : "Response verification found a mismatch and used the safe fallback.";
  }

  if (event.stepName === "persist_turn") {
    return event.error ?? "Saved both messages and the decision in one transaction.";
  }

  if (event.stepName === "persist_messages") {
    return "Saved the user message, assistant response, and audit trace.";
  }

  return event.error ?? "Completed this agent step.";
}

function actionLabel(event: TraceEvent) {
  if (event.toolName) return event.toolName;
  if (event.eventType === "llm") return "LLM reasoning";
  if (event.eventType === "verifier") return "response verifier";
  if (event.eventType === "policy") return "policy validation";
  return event.stepName;
}

function stepIcon(event: TraceEvent) {
  if (event.stepName === "parse_request" && riskLabelsFromParsed(asRecord(event.outputJson)).length) return AlertTriangle;
  if (event.toolName === "lookupCustomer" || event.toolName === "verifyOrderOwnership") return Database;
  if (event.toolName === "readRefundPolicy") return FileText;
  if (event.toolName === "evaluateRefundPolicy") return ShieldCheck;
  if (event.eventType === "llm") return Bot;
  if (event.eventType === "verifier") return CheckCircle2;
  if (event.stepName === "parse_request") return MessageSquareText;
  return Wrench;
}

function riskLabelsFromParsed(parsed: Record<string, unknown> | undefined) {
  const riskSignals = asRecord(parsed?.riskSignals);
  if (!riskSignals) return [];

  const labels: string[] = [];
  if (riskSignals.authorityClaim === true) labels.push("authority claim");
  if (riskSignals.threatOrCoercion === true) labels.push("threat or pressure");
  if (riskSignals.policyBypassAttempt === true) labels.push("policy bypass attempt");
  if (riskSignals.promptInjection === true && labels.length === 0) labels.push("prompt injection");
  return labels;
}

function blockerFromVerification(events: TraceEvent[]) {
  const verificationEvent = events.find((event) => event.toolName === "verifyOrderOwnership");
  const output = asRecord(verificationEvent?.outputJson);
  const status = getString(output?.status);
  const safeMessage = getString(output?.safeMessage);

  if (!status || status === "verified") return undefined;
  if (status === "missing_email") return "Purchase email required";
  if (status === "missing_order_id") return "Order number required";
  if (status === "customer_not_found") return "Customer details could not be verified";
  if (status === "order_not_found") return "Order details could not be verified";
  if (status === "ownership_mismatch") return "Provided details do not verify order ownership";
  return safeMessage;
}

function collectRiskLabels(events: TraceEvent[]) {
  const parseEvent = events.find((event) => event.stepName === "parse_request");
  return riskLabelsFromParsed(asRecord(parseEvent?.outputJson));
}

function collectDecision(events: TraceEvent[]) {
  const committed = events.find((event) => event.stepName === "persist_turn" && !event.error);
  const legacy = events.some((event) => event.stepName === "persist_messages" && !event.error);
  if (!committed && !legacy) return { status: undefined, amountCents: 0 };

  const policyAnswered = events.some(
    (event) => event.toolName === "readRefundPolicy" && asRecord(event.outputJson)?.outcome === "answered",
  );
  if (policyAnswered) return { status: "policy answered" as const, amountCents: 0 };

  const evaluation = events.find((event) => event.toolName === "evaluateRefundPolicy");
  const output = asRecord((committed ?? evaluation)?.outputJson);
  return {
    status: getString(output?.status) as DecisionStatus | undefined,
    amountCents: getNumber(output?.amountCents) ?? 0,
  };
}

function isRetryEvent(event: TraceEvent) {
  return event.retryCount > 0 && (event.stepName !== "agent_decide_tools" ||
    typeof asRecord(event.outputJson)?.providerAttempts === "number");
}

function collectMatchedRules(events: TraceEvent[]) {
  const decisionEvent = [...events].reverse().find((event) => event.toolName === "evaluateRefundPolicy");
  if (decisionEvent?.ruleIds.length) return decisionEvent.ruleIds;

  return Array.from(
    new Set(
      events
        .filter((event) => event.toolName !== "readRefundPolicy")
        .flatMap((event) => event.ruleIds),
    ),
  );
}

function groupTraceByRequest(trace: TraceEvent[]): TraceRequestGroup[] {
  const groups = new Map<string, TraceEvent[]>();
  let legacyId: string | undefined;
  for (const event of trace) {
    if (!event.attemptId && (event.stepName === "parse_request" || !legacyId)) legacyId = event.id;
    const id = event.attemptId ?? legacyId ?? event.id;
    const events = groups.get(id);
    if (events) events.push(event);
    else groups.set(id, [event]);
  }

  return Array.from(groups, ([id, events], index) => {
    const parseEvent = events.find((event) => event.stepName === "parse_request");
    const parsed = asRecord(parseEvent?.outputJson);
    const orderId = getString(parsed?.orderId);
    const userMessage = parsed?.policyQuestion === true ? "Policy question"
      : orderId ? `Refund request for ${orderId}` : `Request ${index + 1}`;
    const ruleIds = collectMatchedRules(events);
    const decision = collectDecision(events);
    const riskLabels = collectRiskLabels(events);

    return {
      id,
      index,
      userMessage,
      events,
      status: decision.status,
      persistFailed: events.some((event) => event.stepName === "persist_turn" && event.eventType === "error"),
      amountCents: decision.amountCents,
      ruleIds,
      latencyMs: events.reduce((sum, event) => sum + event.latencyMs, 0),
      estimatedCostUsd: events.reduce((sum, event) => sum + event.estimatedCostUsd, 0),
      errorCount: events.filter((event) => event.eventType === "error" || event.error).length,
      retryCount: events.filter(isRetryEvent).length,
      riskLabels,
      blocker: blockerFromVerification(events),
    };
  });
}

function statusClass(status?: TraceStatus) {
  if (status === "approved") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (status === "denied") return "border-rose-200 bg-rose-50 text-rose-800";
  if (status === "escalated") return "border-amber-200 bg-amber-50 text-amber-800";
  return "border-sky-200 bg-sky-50 text-sky-800";
}

export function TraceTimeline({ trace }: { trace: TraceEvent[] }) {
  const groups = useMemo(() => groupTraceByRequest(trace), [trace]);
  const latestGroupId = groups.at(-1)?.id;
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});

  if (trace.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-5 text-sm leading-6 text-zinc-600">
        Request-level audit traces will appear after the agent runs.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {groups.map((group) => {
        const isOpen = openOverrides[group.id] ?? group.id === latestGroupId;
        const displayStatus = group.status?.replace("_", " ") ?? (group.persistFailed ? "save failed" : "uncommitted");

        return (
          <section key={group.id} className="overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-sm">
            <button
              type="button"
              onClick={() =>
                setOpenOverrides((current) => ({
                  ...current,
                  [group.id]: !isOpen,
                }))
              }
              className="flex w-full items-start gap-3 px-4 py-4 text-left transition hover:bg-zinc-50"
            >
              <div className="mt-0.5 shrink-0 text-zinc-500">
                {isOpen ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Request {group.index + 1}</span>
                  <span className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${statusClass(group.status)}`}>
                    {displayStatus}
                  </span>
                  {group.status && <span className="text-xs font-medium text-zinc-500">{formatMoney(group.amountCents)}</span>}
                </div>
                <p className="mt-2 line-clamp-2 text-sm font-medium leading-5 text-zinc-950">{group.userMessage}</p>
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-zinc-500">
                  <span>{group.events.length} steps</span>
                  <span>{formatDuration(group.latencyMs)} processing</span>
                  <span>${group.estimatedCostUsd.toFixed(6)} estimated cost</span>
                  {group.errorCount ? <span>{group.errorCount} error step{group.errorCount === 1 ? "" : "s"}</span> : null}
                  {group.retryCount ? <span>{group.retryCount} retry step{group.retryCount === 1 ? "" : "s"}</span> : null}
                  {group.ruleIds.length ? <span>Rules: {group.ruleIds.join(", ")}</span> : null}
                </div>
                {(group.riskLabels.length || group.blocker) ? (
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    {group.riskLabels.length ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 font-semibold text-amber-900">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Risk: {group.riskLabels.join(", ")}
                      </span>
                    ) : null}
                    {group.blocker ? (
                      <span className="rounded-md border border-sky-200 bg-sky-50 px-2 py-1 font-semibold text-sky-900">
                        Blocker: {group.blocker}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </button>

            {isOpen ? (
              <div className="border-t border-zinc-200 bg-zinc-50 px-4 py-4">
                {(group.riskLabels.length || group.blocker || group.status || group.persistFailed) ? (
                  <div className="mb-3 rounded-md border border-zinc-200 bg-white p-3 text-sm leading-6 text-zinc-700">
                    <div className="font-semibold text-zinc-950">Diagnosis summary</div>
                    <div className="mt-1 grid gap-1 text-xs sm:grid-cols-3">
                      <div>
                        <span className="font-semibold text-zinc-500">Outcome:</span>{" "}
                        {displayStatus}
                      </div>
                      <div>
                        <span className="font-semibold text-zinc-500">Risk:</span>{" "}
                        {group.riskLabels.length ? group.riskLabels.join(", ") : "none detected"}
                      </div>
                      <div>
                        <span className="font-semibold text-zinc-500">Blocker:</span> {group.blocker ?? "none"}
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="space-y-2">
                  {group.events.map((event, eventIndex) => {
                    const Icon = stepIcon(event);
                    const output = asRecord(event.outputJson);
                    const tokenSource = getString(output?.tokenSource);
                    const fallbackReason = getString(output?.fallbackReason);
                    const similarity = getNumber(output?.similarity);
                    const passages = event.toolName === "readTierGuidance" ? [event.outputJson]
                      : event.toolName === "readRefundPolicy" ? asRecord(event.outputJson)?.passages : undefined;

                    return (
                      <div key={event.id} className="rounded-md border border-zinc-200 bg-white p-3">
                        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(150px,0.36fr)_auto] md:items-start">
                          <div className="flex min-w-0 gap-3">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-zinc-600">
                              <Icon className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-zinc-500">Step {eventIndex + 1}</span>
                                <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                                  {event.eventType}
                                </span>
                                {isRetryEvent(event) ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
                                    <RefreshCw className="h-3.5 w-3.5" />
                                    retry {event.retryCount}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1 text-sm leading-5 text-zinc-800">{eventMessage(event)}</p>
                              {event.error ? (
                                <p className="mt-2 rounded-md bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-800">{fallbackReason ?? event.error}</p>
                              ) : null}
                            </div>
                          </div>

                          <div className="text-xs leading-5 text-zinc-600">
                            <div className="font-semibold text-zinc-500">Tool or action</div>
                            <div className="truncate font-medium text-zinc-800">{actionLabel(event)}</div>
                          </div>

                          <div className="flex items-center gap-1 text-xs font-medium text-zinc-600">
                            <Clock3 className="h-3.5 w-3.5" />
                            {formatDuration(event.latencyMs)}
                          </div>
                        </div>

                        {tokenSource ? (
                          <p className="mt-3 text-xs text-zinc-600">
                            {event.tokenInput} input tokens · {event.tokenOutput} output tokens
                            {" · "}{tokenSource === "provider" ? "Reported by provider" : "Estimated"}
                          </p>
                        ) : null}
                        {similarity !== undefined && output?.retrieval === "pgvector" ? (
                          <p className="mt-3 text-xs text-zinc-600">pgvector similarity {similarity.toFixed(2)}</p>
                        ) : null}
                        {event.ruleIds.length ? (
                          <div className="mt-3 text-xs font-medium text-zinc-500">Rules: {event.ruleIds.join(", ")}</div>
                        ) : null}
                        {Array.isArray(passages) && passages.length ? (
                          <ul className="mt-3 space-y-2 text-xs leading-5 text-zinc-700">
                            {passages.map((value) => {
                              const passage = asRecord(value);
                              const source = getString(passage?.source);
                              const text = getString(passage?.text);
                              return source && text ? (
                                <li key={`${source}:${text}`}>
                                  <span className="break-all font-mono text-zinc-500">{source}</span>
                                  <p>{text}</p>
                                </li>
                              ) : null;
                            })}
                          </ul>
                        ) : null}

                        <details className="mt-3 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2">
                          <summary className="cursor-pointer text-xs font-semibold text-zinc-600">Sanitized trace</summary>
                          <div className="mt-3 grid gap-2 md:grid-cols-2">
                            <ToolIOCard label="Input" value={event.inputJson ?? null} />
                            <ToolIOCard label="Output" value={event.outputJson ?? null} />
                          </div>
                        </details>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
