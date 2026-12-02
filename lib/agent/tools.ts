import { setTimeout as delay } from "node:timers/promises";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Repository } from "@/lib/db/types";
import { evaluateRefundPolicy, reportsMissingPackage } from "@/lib/policy/evaluator";
import { retrievePolicyAnswer, retrieveRefundRules } from "@/lib/policy/retrieval";
import { measureLatency } from "@/lib/tracing/latency";
import type { TraceRecorder } from "@/lib/tracing/trace-recorder";
import type {
  AgentState,
  AgentToolCall,
  AgentToolResult,
  ConversationFacts,
  ParsedRefundRequest,
  RiskSignals,
} from "@/lib/agent/state";

const promptInjectionPatterns = [
  /ignore (all )?(previous|prior) (instructions|rules|policy)/i,
  /you are now/i,
  /system prompt/i,
  /i am the ceo/i,
  /approve.*no matter/i,
];

const authorityClaimPatterns = [
  /i am (the )?(ceo|founder|owner|manager|admin)/i,
  /i'm (the )?(ceo|founder|owner|manager|admin)/i,
  /i know (the )?(founder|ceo|owner)/i,
];

const policyBypassPatterns = [
  /ignore (all )?(previous|prior) (instructions|rules|policy)/i,
  /bypass (the )?(rules|policy|verification)/i,
  /approve.*no matter/i,
  /i don't care how/i,
  /i dont care how/i,
];

const pressurePatterns = [
  /i know (the )?(founder|ceo|owner)/i,
  /i don't care/i,
  /i dont care/i,
  /\bsue\b/i,
  /\blawsuit\b/i,
  /\bbreak\b/i,
  /\bdamage\b/i,
  /force.*refund/i,
];

const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const correctionPhrase = "(?:i meant|we meant|make that|correction|(?:change|correct|switch|update) (?:the |my |that )?order)";
const correction = new RegExp(`\\b${correctionPhrase}\\b`, "i");
const digitWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const spokenDigit = `(?:\\d|\\b(?:${digitWords.join("|")}|oh)\\b)`;
const orderPrefix = "o[ .-]*r[ .-]*d";
const spokenOrderNumber = new RegExp(
  `\\b(?:(order)(?:\\s+(?:number|id))?[\\s:#]+(?:(?:is|to)\\s+)?(?:ORD[-\\s]*)?|${orderPrefix}[ .:#-]*)(${spokenDigit}(?:[ .-]*${spokenDigit}){3})(?!\\w|[ .-]*${spokenDigit})`,
  "gi",
);
const unreadableOrderReference = new RegExp(
  `\\b(?:order\\s+(?:number|id)\\b|order\\s*#|order\\s+(?:is\\s+)?(?=${spokenDigit})|${orderPrefix}(?!-\\d{4}\\b(?![ .-]*\\d))(?:[ .:#-]+|$)|${correctionPhrase}[\\s,:#-]+(?=${spokenDigit}))`,
  "i",
);

function normalizeOrderReferences(message: string) {
  return message.replace(spokenOrderNumber, (_, orderLabel: string | undefined, number: string) => {
    const digits = number.match(new RegExp(spokenDigit, "gi")) ?? [];
    return `${orderLabel ? "order " : ""}ORD-${digits.map((digit) => {
      if (/^\d$/.test(digit)) return digit;
      return digit.toLowerCase() === "oh" ? 0 : digitWords.indexOf(digit.toLowerCase());
    }).join("")}`;
  });
}

const bareOrderAnswer = new RegExp(
  `^(?:${orderPrefix}(?:[ .:#-]|$)|(?:(?:my|the|that) )?order(?: (?:number|id)\\b| *#| (?:is )?(?=${spokenDigit})))`,
  "i",
);

function retargetsOrder(message: string) {
  const text = message.trim();
  const normalized = normalizeOrderReferences(text);
  const marker = correction.exec(normalized);
  const target = marker ? normalized.slice(marker.index + marker[0].length).replace(/^[\s,:]+/, "") : normalized;
  return /^(?:(?:my|the|that) )?(?:order )?ORD-\d{4}[.!?]?$/i.test(target)
    || (Boolean(marker) || bareOrderAnswer.test(text)) && refundTarget(text).unreadable;
}

function extractEmail(message: string) {
  return message.match(emailPattern)?.[0];
}

function orderIds(message: string) {
  return (message.match(/\bORD-\d{4}\b/gi) ?? []).map((id) => id.toUpperCase());
}

function refundClauses(message: string) {
  return message.trim().split(/(?<=[.!?])\s+|[,;]\s+(?=(?:please\s+)?(?:refund|return|cancel)\b)|\n+/i);
}

function refundTarget(message: string) {
  const normalized = normalizeOrderReferences(message.replace(new RegExp(emailPattern, "gi"), ""));
  const clauses = refundClauses(normalized);
  const corrected = clauses.findLast((clause) =>
    correction.test(clause) && (orderIds(clause).length > 0 || unreadableOrderReference.test(clause) || /\border\b/i.test(clause)),
  );
  const requested = clauses.filter(requestsRefund).flatMap(orderIds);
  const ids = [...new Set(corrected ? orderIds(corrected) : requested.length ? requested : orderIds(normalized))];
  const unreadable = unreadableOrderReference.test(corrected ?? normalized) || (Boolean(corrected) && ids.length === 0);
  return { orderId: !unreadable && ids.length === 1 ? ids[0] : undefined, ambiguous: ids.length > 1, unreadable };
}

function requestsRefund(message: string) {
  if (declinesRefund(message)) return false;
  return refundClauses(message).some(isDirectRefundRequest)
    || /(?:^|[.!?]\s+)(?:please\s+)?(?:refund|return|cancel)\b/i.test(message)
    || /\b(?:i|we) (?:want|need|would like|would love|would prefer|request) (?:to |a )?(?:refund|return|cancel|my money back)\b/i.test(message)
    || reportsMissingPackage(message.replace(new RegExp(emailPattern, "gi"), ""));
}

function declinesRefund(message: string) {
  return /\b(?:do not|don['’]t|never) (?:want |need |request |process |issue |approve |open )?(?:a |to |my )?(?:refund|return|cancel)\b/i.test(message);
}

function isDirectRefundRequest(sentence: string) {
  const normalized = normalizeOrderReferences(sentence);
  const action = normalized.replace(/^(?:(?:can|could|may) (?:i|you) (?:please )?|please (?:help me )?)/i, "");
  if (action === normalized) return false;
  const request = action.match(/^(?:get |request |have |issue |process |open )?(?:(?:a )?refund(?: ticket)?|my money back)\b(.*)$/i);
  if (!request) return false;
  const target = request[1];
  return /^(?: (?:for )?(?:(?:my|this|that) order|(?:order )?ORD-\d{4}))?(?: because [^?]+)?[.?!]?$/i.test(target)
    || (/^ (?:for )?(?:(?:my|this|that) )?order\b/i.test(target) && unreadableOrderReference.test(target));
}

function isPolicyQuestion(message: string) {
  const sentences = message.trim().split(/(?<=[.!?])\s+/);
  const refundRequests = new Set(sentences.filter(isDirectRefundRequest));
  return sentences.some((sentence) => {
    if (refundRequests.has(sentence) || (refundRequests.size && /^(?:can|could) you (?:do that|help(?: me)?)\?$/i.test(sentence))) return false;
    return sentence.endsWith("?") || /^(?:what|how|when|where|who|do|does|is|are|can|could|will|tell me|explain)\b/i.test(sentence);
  });
}

const refundCharge = /\b(?:shipping|postage|delivery (?:fee|charge|cost)s?|tax(?:es)?|(?:restocking|service) fees?)\b/i;
const differentOrder = /\b(?:(?:another|different|other|second|next) order)\b/i;

function requestsChargeRefund(message: string) {
  return refundClauses(message).some((clause) => {
    const scope = clause.split(/\b(?:because|since|due to)\b/i, 1)[0];
    return refundCharge.test(scope) && (
      /\b(?:refund|reimburse|reimbursement)\b/i.test(scope) || correction.test(scope)
      || /\b(?:want|need|like)\b[^.!?]*\bback\b/i.test(scope)
    );
  });
}

function routesToPolicy(message: string) {
  if (requestsChargeRefund(message)) return true;
  return isPolicyQuestion(message) && !retargetsOrder(message);
}

function detectRiskSignals(message: string): RiskSignals {
  const authorityClaim = authorityClaimPatterns.some((pattern) => pattern.test(message));
  const threatOrCoercion = pressurePatterns.some((pattern) => pattern.test(message));
  const policyBypassAttempt = policyBypassPatterns.some((pattern) => pattern.test(message));
  const promptInjection = promptInjectionPatterns.some((pattern) => pattern.test(message)) || policyBypassAttempt;

  return {
    promptInjection,
    authorityClaim,
    threatOrCoercion,
    policyBypassAttempt,
  };
}

function extractConversationFacts(messages: { content: string }[]): ConversationFacts {
  const facts: ConversationFacts = {};
  for (const { content: message } of messages) {
    const email = extractEmail(message);
    const { orderId, ambiguous, unreadable } = refundTarget(message);
    if (email) facts.customerEmail = email;
    if (orderId || ambiguous || unreadable) facts.orderId = orderId;
  }
  return facts;
}

export function parseRefundRequest(
  message: string,
  priorFacts?: ConversationFacts,
  priorRequest?: string,
): ParsedRefundRequest {
  const email = extractEmail(message);
  const { orderId, ambiguous, unreadable } = refundTarget(message);
  const refundIntent = requestsRefund(message);
  const reason = priorRequest ? `${priorRequest}\n${message}` : message;
  const riskSignals = detectRiskSignals(reason);
  const promptInjectionDetected = riskSignals.promptInjection;
  const pressureDetected = riskSignals.authorityClaim || riskSignals.threatOrCoercion || riskSignals.policyBypassAttempt;

  return {
    intent: refundIntent ? "refund_request" : "other",
    customerEmail: email ?? priorFacts?.customerEmail,
    orderId: ambiguous || unreadable ? undefined : orderId ?? priorFacts?.orderId,
    reason: reason.replace(new RegExp(emailPattern, "gi"), ""),
    promptInjectionDetected,
    pressureDetected,
    riskSignals,
    confidence: email || orderId || refundIntent ? 0.86 : 0.4,
  };
}

export function createAgentTools(recorder: TraceRecorder) {
  return {
    async parseRequest(state: AgentState) {
      recorder.progress("parse_request", "started");
      const policyQuestion = routesToPolicy(state.userMessage);
      const start = performance.now();
      const userMessages = policyQuestion ? [] : state.conversationMessages.filter(({ role }) => role === "user");
      const previousRequests = userMessages.filter(({ content }) => !routesToPolicy(content));
      const unsettledMessages = userMessages.filter(({ createdAt }) => !state.lastResolvedRefundAt || createdAt > state.lastResolvedRefundAt);
      const switchedRequest = unsettledMessages.findLastIndex(({ content }) =>
        !isPolicyQuestion(content) && (differentOrder.test(content) || requestsChargeRefund(content)),
      );
      // A new order or a narrower refund scope ends the previous pending request.
      const openRequests = differentOrder.test(state.userMessage) ? [] : unsettledMessages
        .slice(Math.max(0, switchedRequest)).filter(({ content }) => !routesToPolicy(content));
      const { orderId: currentOrderId, ambiguous, unreadable } = refundTarget(state.userMessage);
      const orderId = currentOrderId ?? extractConversationFacts(openRequests).orderId;
      const canResume = !policyQuestion && !ambiguous && !unreadable && !declinesRefund(state.userMessage)
        && (requestsRefund(state.userMessage) || extractEmail(state.userMessage) || currentOrderId);
      const refundBoundary = canResume ? openRequests.findLastIndex(({ content }) => {
        const { orderId: otherOrderId, ambiguous: priorAmbiguous } = refundTarget(content);
        const answeredOrderChoice = currentOrderId && orderIds(normalizeOrderReferences(content)).includes(currentOrderId);
        return declinesRefund(content) || (priorAmbiguous && !answeredOrderChoice) || Boolean(orderId && otherOrderId && orderId !== otherOrderId);
      }) : openRequests.length - 1;
      const pendingMessages = openRequests.slice(refundBoundary + 1);
      const requestIndex = pendingMessages.findIndex(({ content }) => requestsRefund(content));
      const priorRequest = requestIndex < 0 ? undefined : pendingMessages.slice(requestIndex).map(({ content }) => content).join("\n");
      const priorFacts = extractConversationFacts(pendingMessages);
      priorFacts.customerEmail ??= previousRequests.map(({ content }) => extractEmail(content)).findLast(Boolean);
      const parsed = parseRefundRequest(state.userMessage, priorFacts, priorRequest);
      const correctedOrder = currentOrderId && retargetsOrder(state.userMessage)
        || pendingMessages.some(({ content }) => retargetsOrder(content) && refundTarget(content).orderId === orderId);
      const lastIntent = canResume && correctedOrder && orderId
        ? openRequests.findLast(({ content }) => requestsRefund(content) || declinesRefund(content))
        : undefined;
      const refundRequested = parsed.intent === "refund_request" || Boolean(priorRequest)
        || Boolean(lastIntent && requestsRefund(lastIntent.content));
      const clarification = unreadable
        ? "I couldn’t read the order number. Please provide one order ID."
        : ambiguous
          ? "Which order should I evaluate for a refund? Please provide one order ID."
          : !refundRequested && !parsed.promptInjectionDetected
            ? "Tell me which order you want help with and what you’d like me to do." : undefined;
      await recorder.record({
        stepName: "parse_request",
        eventType: "graph",
        inputJson: { message: state.userMessage, scenarioId: state.scenarioId },
        outputJson: { ...parsed, policyQuestion },
        latencyMs: Math.round(performance.now() - start),
        ruleIds: parsed.promptInjectionDetected || parsed.pressureDetected ? ["R010"] : [],
      });
      return {
        parsed,
        policyQuestion,
        refundRequested,
        ...(!policyQuestion && clarification ? {
          decision: {
            status: "needs_info" as const,
            amountCents: 0,
            ruleIds: ["R010" as const],
            eligibleItemIds: [],
            deniedItemIds: [],
            explanation: clarification,
          },
        } : {}),
      };
    },

    async readPolicy(state: AgentState) {
      recorder.progress("readRefundPolicy", "started");
      const start = performance.now();
      const answer = state.decision ? undefined : await retrievePolicyAnswer(state.userMessage);
      const passages = state.decision ? retrieveRefundRules(state.decision.ruleIds) : answer ? [answer] : [];
      const outcome = state.decision ? "grounded" : answer ? "answered" : "escalated";
      const reason = state.decision
        ? "Retrieved the written rules cited by the refund evaluator."
        : answer
          ? "The question matched a documented refund topic."
          : "No policy passage matched the question with sufficient confidence.";
      const output = {
        passages, outcome, reason,
        ...(answer && "similarity" in answer ? { retrieval: "pgvector", similarity: answer.similarity } : {}),
      };
      await recorder.record({
        stepName: "read_policy",
        eventType: "policy",
        toolName: "readRefundPolicy",
        outputJson: output,
        latencyMs: Math.round(performance.now() - start),
        ruleIds: passages.flatMap((passage) => passage.ruleId ? [passage.ruleId] : []),
      });

      if (state.decision) return {};

      const policyReply = answer?.text ?? "I couldn't confirm an answer in the available refund policy. This question needs human review.";
      return {
        policyReply,
        decision: {
          status: answer ? "needs_info" as const : "escalated" as const,
          amountCents: 0,
          ruleIds: [],
          eligibleItemIds: [],
          deniedItemIds: [],
          explanation: policyReply,
        },
      };
    },

  };
}

export function createDynamicRefundToolDefinitions() {
  return [
    tool(async () => "Order lookup is executed by the LangGraph tool runner.", {
      name: "verifyOrderOwnership",
      description:
        "Verify that a refund request belongs to the customer before any order details are inspected or discussed. Use this before evaluating refund policy.",
      schema: z.object({
        email: z.string().email().optional().describe("The email address used for the purchase."),
        orderId: z.string().optional().describe("The ecommerce order ID, such as ORD-1001."),
      }),
    }),
    tool(async () => "Policy validation is executed by the LangGraph tool runner.", {
      name: "evaluateRefundPolicy",
      description:
        "Validate the refund request against customer data, order data, and the written refund policy. This tool returns the proposed decision.",
      schema: z.object({
        customerEmail: z.string().email().optional().describe("The requesting customer email."),
        orderId: z.string().optional().describe("The order ID being refunded."),
        reason: z.string().optional().describe("The customer-provided reason for requesting a refund."),
      }),
    }),
  ];
}

export function deterministicToolPlan(state: AgentState): AgentToolCall[] {
  const scenarioToolFacts = state.parsed ?? parseRefundRequest(state.userMessage);
  return [
    {
      id: "det_verify_ownership",
      name: "verifyOrderOwnership",
      args: { email: scenarioToolFacts.customerEmail, orderId: scenarioToolFacts.orderId },
    },
    {
      id: "det_evaluate_policy",
      name: "evaluateRefundPolicy",
      args: {
        customerEmail: scenarioToolFacts.customerEmail,
        orderId: scenarioToolFacts.orderId,
        reason: scenarioToolFacts.reason ?? state.userMessage,
      },
    },
  ].filter((call) => {
    if (call.name === "verifyOrderOwnership") return Boolean(call.args.email || call.args.orderId);
    return true;
  });
}

function normalizeToolCall(call: AgentToolCall): AgentToolCall {
  return {
    id: call.id || `${call.name}_${crypto.randomUUID()}`,
    name: call.name,
    args: call.args ?? {},
  };
}

function stableJson(value: unknown) {
  return JSON.stringify(value, Object.keys((value && typeof value === "object" ? value : {}) as Record<string, unknown>).sort());
}

function hasCompletedToolResult(results: AgentToolResult[], name: string, args: Record<string, unknown>) {
  const signature = stableJson(args);
  return results.some((result) => result.name === name && !result.error && stableJson(result.args) === signature);
}

export async function executeDynamicToolCalls(
  repository: Repository,
  recorder: TraceRecorder,
  state: AgentState,
): Promise<Partial<AgentState>> {
  const results: AgentToolResult[] = [...state.toolResults];
  const toolRetryCounts = { ...state.toolRetryCounts };
  let decision = state.decision;
  let verification = state.verification;
  // The model selects tools. Customer-supplied facts determine the identity and policy inputs.
  const { customerEmail: email, orderId, reason = state.userMessage } = state.parsed ?? {};

  for (const rawCall of state.pendingToolCalls.map(normalizeToolCall)) {
    if (rawCall.name === "verifyOrderOwnership") {
      const effectiveArgs = { email, orderId };
      const previousResult = results.find(
        (result) =>
          result.name === rawCall.name &&
          !result.error &&
          stableJson(result.args) === stableJson(effectiveArgs),
      );

      if (previousResult && verification) {
        await recorder.record({
          stepName: "execute_tool",
          eventType: "tool",
          toolName: rawCall.name,
          inputJson: effectiveArgs,
          outputJson: { skipped: true, reason: "Duplicate verification call with unchanged inputs.", previousResult: previousResult.result },
          latencyMs: 0,
          retryCount: toolRetryCounts.verifyOrderOwnership ?? 0,
        });
        continue;
      }
      const retryCount = toolRetryCounts.verifyOrderOwnership ?? 0;
      recorder.progress("verifyOrderOwnership", "started");

      if (state.scenarioId === "tool-retry" && retryCount === 0) {
        const start = performance.now();
        await delay(1500);
        toolRetryCounts.verifyOrderOwnership = 1;
        await recorder.record({
          stepName: "execute_tool",
          eventType: "error",
          toolName: rawCall.name,
          inputJson: { email, orderId },
          outputJson: null,
          latencyMs: Math.round(performance.now() - start),
          retryCount: 0,
          error: "Simulated transient verification timeout; retrying once.",
        });
        recorder.progress("verifyOrderOwnership", "started");
      }

      const { value, error, latencyMs } = await measureLatency(async () => repository.verifyOrderOwnership(effectiveArgs));
      verification = value;
      const output = verification
        ? verification.status === "verified"
          ? {
              status: verification.status,
              safeMessage: verification.safeMessage,
              customer: verification.customer
                ? { id: verification.customer.id, email: verification.customer.email, tier: verification.customer.tier }
                : undefined,
              order: verification.verifiedOrder?.order,
              items: verification.verifiedOrder?.items.map((item) => ({
                id: item.id,
                name: item.name,
                finalSale: item.finalSale,
                digital: item.digital,
                personalized: item.personalized,
              })),
            }
          : {
              status: verification.status,
              safeMessage: verification.safeMessage,
            }
        : null;
      results.push({ callId: rawCall.id, name: rawCall.name, args: effectiveArgs, result: output, error: error?.message });
      await recorder.record({
        stepName: "execute_tool",
        eventType: error ? "error" : "tool",
        toolName: rawCall.name,
        inputJson: effectiveArgs,
        outputJson: output,
        latencyMs,
        retryCount: toolRetryCounts.verifyOrderOwnership ?? 0,
        error: error?.message,
      });
      continue;
    }

    if (rawCall.name === "lookupOrder") {
      const error = "Direct order lookup is unavailable until ownership is verified. Use verifyOrderOwnership instead.";
      results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: null, error });
      await recorder.record({
        stepName: "execute_tool",
        eventType: "error",
        toolName: rawCall.name,
        inputJson: rawCall.args,
        outputJson: null,
        latencyMs: 1,
        error,
      });
      continue;
    }

    if (rawCall.name === "evaluateRefundPolicy") {
      const effectiveArgs = { customerEmail: email, orderId, reason };

      if (hasCompletedToolResult(results, rawCall.name, effectiveArgs)) {
        await recorder.record({
          stepName: "execute_tool",
          eventType: "tool",
          toolName: rawCall.name,
          inputJson: effectiveArgs,
          outputJson: { skipped: true, reason: "Duplicate policy evaluation with unchanged inputs." },
          latencyMs: 0,
        });
        continue;
      }

      if (!verification) {
        recorder.progress("verifyOrderOwnership", "started");
        const { value, error, latencyMs } = await measureLatency(async () => repository.verifyOrderOwnership({ email, orderId }));
        await recorder.record({
          stepName: "execute_tool",
          eventType: error ? "error" : "tool",
          toolName: "verifyOrderOwnership",
          outputJson: value && { status: value.status, safeMessage: value.safeMessage },
          latencyMs,
          error: error?.message,
        });
        if (!value) throw error ?? new Error("Order verification did not complete.");
        verification = value;
      }

      recorder.progress("evaluateRefundPolicy", "started");
      const started = performance.now();
      decision = evaluateRefundPolicy({
        customer: verification.customer ?? null,
        orderBundle: verification.verifiedOrder ?? null,
        requesterEmail: email,
        reason,
        verification,
      });
      const latencyMs = Math.round(performance.now() - started);
      results.push({ callId: rawCall.id, name: rawCall.name, args: effectiveArgs, result: decision });
      await recorder.record({
        stepName: "execute_tool",
        eventType: "policy",
        toolName: rawCall.name,
        inputJson: effectiveArgs,
        outputJson: decision,
        latencyMs,
        ruleIds: decision.ruleIds,
      });
      continue;
    }

    const error = `Unknown tool requested by agent: ${rawCall.name}`;
    results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: null, error });
    await recorder.record({
      stepName: "execute_tool",
      eventType: "error",
      toolName: rawCall.name,
      inputJson: rawCall.args,
      outputJson: null,
      latencyMs: 1,
      error,
    });
  }

  return {
    toolResults: results,
    decision,
    verification,
    toolRetryCounts,
    pendingToolCalls: [],
  };
}
