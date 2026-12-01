import { setTimeout as delay } from "node:timers/promises";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Repository } from "@/lib/db/types";
import { evaluateRefundPolicy } from "@/lib/policy/evaluator";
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

function extractEmail(message: string) {
  return message.match(emailPattern)?.[0];
}

function extractOrderId(message: string) {
  return message.match(/\bORD-\d{4}\b/i)?.[0]?.toUpperCase();
}

function requestsRefund(message: string) {
  if (declinesRefund(message)) return false;
  return message.trim().split(/(?<=[.!?])\s+/).some(isDirectRefundRequest)
    || /(?:^|[.!?]\s+)(?:please\s+)?(?:refund|return|cancel)\b/i.test(message)
    || /\b(?:i|we) (?:want|need|would like|would love|would prefer|request) (?:to |a )?(?:refund|return|cancel|my money back)\b/i.test(message)
    || /\b(?:never|not) received\b/i.test(message);
}

function declinesRefund(message: string) {
  return /\b(?:do not|don['’]t|never) (?:want |need |request |process |issue |approve |open )?(?:a |to |my )?(?:refund|return|cancel)\b/i.test(message);
}

function isDirectRefundRequest(sentence: string) {
  const action = sentence.replace(/^(?:(?:can|could|may) (?:i|you) (?:please )?|please (?:help me )?)/i, "");
  return action !== sentence && /^(?:get |request |have |issue |process |open )?(?:(?:a )?refund(?: ticket)?|my money back)(?: (?:for )?(?:(?:my|this|that) order|(?:order )?ORD-\d{4}))?(?: because [^?]+)?[.?!]?$/i.test(action);
}

function isPolicyQuestion(message: string) {
  const sentences = message.trim().split(/(?<=[.!?])\s+/);
  const refundRequests = new Set(sentences.filter(isDirectRefundRequest));
  return sentences.some((sentence) => {
    if (refundRequests.has(sentence) || (refundRequests.size && /^(?:can|could) you (?:do that|help(?: me)?)\?$/i.test(sentence))) return false;
    return sentence.endsWith("?") || /^(?:what|how|when|where|who|do|does|is|are|can|could|will|tell me|explain)\b/i.test(sentence);
  });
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

export function extractConversationFacts(messages: { role: string; content: string }[], currentMessage: string): ConversationFacts {
  const facts: ConversationFacts = {};
  for (const message of [...messages.filter((item) => item.role === "user").map((item) => item.content), currentMessage]) {
    const email = extractEmail(message);
    const orderId = extractOrderId(message);
    if (email) facts.customerEmail = email;
    if (orderId) facts.orderId = orderId;
  }
  return facts;
}

export function parseRefundRequest(
  message: string,
  priorFacts?: ConversationFacts,
  priorRequest?: string,
): ParsedRefundRequest {
  const email = extractEmail(message);
  const orderId = extractOrderId(message);
  const refundIntent = requestsRefund(message);
  const reason = priorRequest ? `${priorRequest}\n${message}` : message;
  const riskSignals = detectRiskSignals(reason);
  const promptInjectionDetected = riskSignals.promptInjection;
  const pressureDetected = riskSignals.authorityClaim || riskSignals.threatOrCoercion || riskSignals.policyBypassAttempt;

  return {
    intent: refundIntent ? "refund_request" : "other",
    customerEmail: email ?? priorFacts?.customerEmail,
    orderId: orderId ?? priorFacts?.orderId,
    reason: reason.replace(new RegExp(emailPattern, "gi"), ""),
    promptInjectionDetected,
    pressureDetected,
    riskSignals,
    confidence: email || orderId || refundIntent ? 0.86 : 0.4,
  };
}

export function createAgentTools(repository: Repository, recorder: TraceRecorder) {
  return {
    async parseRequest(state: AgentState) {
      recorder.progress("parse_request", "started");
      const policyQuestion = isPolicyQuestion(state.userMessage);
      const start = performance.now();
      const previousRequests = policyQuestion ? [] : state.conversationMessages.filter((entry) => entry.role === "user" && !isPolicyQuestion(entry.content));
      const priorFacts = extractConversationFacts(previousRequests, "");
      const currentOrderId = extractOrderId(state.userMessage);
      const orderId = currentOrderId ?? priorFacts.orderId;
      const canResume = !policyQuestion && !declinesRefund(state.userMessage)
        && (requestsRefund(state.userMessage) || extractEmail(state.userMessage) || currentOrderId);
      const refundBoundary = canResume ? previousRequests.findLastIndex(({ content, createdAt }) => {
        const otherOrderId = extractOrderId(content);
        return Boolean(state.lastResolvedRefundAt && createdAt <= state.lastResolvedRefundAt)
          || declinesRefund(content) || Boolean(orderId && otherOrderId && orderId !== otherOrderId);
      }) : previousRequests.length - 1;
      const pendingMessages = previousRequests.slice(refundBoundary + 1);
      const requestIndex = pendingMessages.findIndex(({ content }) => requestsRefund(content));
      const priorRequest = requestIndex < 0 ? undefined : pendingMessages.slice(requestIndex).map(({ content }) => content).join("\n");
      const parsed = parseRefundRequest(state.userMessage, priorFacts, priorRequest);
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
        refundRequested: parsed.intent === "refund_request" || Boolean(priorRequest),
      };
    },

    async readPolicy(state: AgentState) {
      recorder.progress("readRefundPolicy", "started");
      const start = performance.now();
      const answer = state.decision ? undefined : retrievePolicyAnswer(state.userMessage);
      const passages = state.decision ? retrieveRefundRules(state.decision.ruleIds) : answer ? [answer] : [];
      const outcome = state.decision ? "grounded" : answer ? "answered" : "escalated";
      const reason = state.decision
        ? "Retrieved the written rules cited by the refund evaluator."
        : answer
          ? "The question matched a documented refund topic."
          : "No policy passage matched the question with sufficient confidence.";
      const output = { passages, outcome, reason };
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

    async resolveCustomer(state: AgentState) {
      const email = state.parsed?.customerEmail;
      const { value, error, latencyMs } = await measureLatency(async () => (email ? repository.findCustomerByEmail(email) : null));

      await recorder.record({
        stepName: "resolve_customer",
        eventType: error ? "error" : "tool",
        toolName: "lookupCustomer",
        inputJson: { email },
        outputJson: value ? { id: value.id, email: value.email, tier: value.tier, riskFlags: value.riskFlags } : null,
        latencyMs,
        error: error?.message,
      });

      return { customer: value ?? null };
    },

    async resolveOrder(state: AgentState) {
      const orderId = state.parsed?.orderId;
      const retryCounts = { ...state.toolRetryCounts };
      const retryCount = retryCounts.lookupOrder ?? 0;

      if (state.scenarioId === "tool-retry" && retryCount === 0) {
        retryCounts.lookupOrder = 1;
        await recorder.record({
          stepName: "resolve_order",
          eventType: "error",
          toolName: "lookupOrder",
          inputJson: { orderId },
          outputJson: null,
          latencyMs: 32,
          retryCount: 0,
          error: "Simulated transient CRM timeout; retrying once.",
        });
      }

      const { value, error, latencyMs } = await measureLatency(async () => (orderId ? repository.findOrderBundle(orderId) : null));
      await recorder.record({
        stepName: "resolve_order",
        eventType: error ? "error" : "tool",
        toolName: "lookupOrder",
        inputJson: { orderId },
        outputJson: value
          ? {
              order: value.order,
              items: value.items.map((item) => ({
                id: item.id,
                name: item.name,
                finalSale: item.finalSale,
                digital: item.digital,
                personalized: item.personalized,
              })),
            }
          : null,
        latencyMs,
        retryCount: retryCounts.lookupOrder ?? 0,
        error: error?.message,
      });

      return { orderBundle: value ?? null, toolRetryCounts: retryCounts };
    },

    async evaluatePolicy(state: AgentState) {
      const { value, latencyMs } = await measureLatency(async () =>
        evaluateRefundPolicy({
          customer: state.customer ?? null,
          orderBundle: state.orderBundle ?? null,
          requesterEmail: state.parsed?.customerEmail,
          reason: state.parsed?.reason,
        }),
      );
      const decision =
        value ??
        evaluateRefundPolicy({
          customer: state.customer ?? null,
          orderBundle: state.orderBundle ?? null,
          requesterEmail: state.parsed?.customerEmail,
          reason: state.parsed?.reason,
        });

      await recorder.record({
        stepName: "evaluate_policy",
        eventType: "policy",
        toolName: "evaluateRefundPolicy",
        inputJson: {
          customerId: state.customer?.id,
          orderId: state.orderBundle?.order.id,
          reason: state.parsed?.reason,
        },
        outputJson: decision,
        latencyMs,
        ruleIds: decision.ruleIds,
      });

      return { decision };
    },

  };
}

export function createDynamicRefundToolDefinitions() {
  return [
    tool(async () => "Customer lookup is executed by the LangGraph tool runner.", {
      name: "lookupCustomer",
      description: "Look up a customer profile from the synthetic CRM by email address.",
      schema: z.object({
        email: z.string().email().describe("The customer email address from the refund request."),
      }),
    }),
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
      id: "det_lookup_customer",
      name: "lookupCustomer",
      args: { email: scenarioToolFacts.customerEmail },
    },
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
    if (call.name === "lookupCustomer") return Boolean(call.args.email);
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
  let customer = state.customer;
  let orderBundle = state.orderBundle;
  let decision = state.decision;
  let verification = state.verification;
  // The model selects tools. Customer-supplied facts determine the identity and policy inputs.
  const { customerEmail: email, orderId, reason = state.userMessage } = state.parsed ?? {};

  for (const rawCall of state.pendingToolCalls.map(normalizeToolCall)) {
    if (rawCall.name === "lookupCustomer") {
      recorder.progress("lookupCustomer", "started");
      const { value, error, latencyMs } = await measureLatency(async () => (email ? repository.findCustomerByEmail(email) : null));
      customer = value ?? null;
      const output = value ? { id: value.id, email: value.email, tier: value.tier, riskFlags: value.riskFlags } : null;
      results.push({ callId: rawCall.id, name: rawCall.name, args: rawCall.args, result: output, error: error?.message });
      await recorder.record({
        stepName: "execute_tool",
        eventType: error ? "error" : "tool",
        toolName: rawCall.name,
        inputJson: { email },
        outputJson: output,
        latencyMs,
        error: error?.message,
      });
      continue;
    }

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
      customer = verification?.customer ?? customer ?? null;
      orderBundle = verification?.verifiedOrder ?? null;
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
        customer = verification.customer ?? customer ?? null;
        orderBundle = verification.verifiedOrder ?? null;
      }

      recorder.progress("evaluateRefundPolicy", "started");
      const { value, latencyMs } = await measureLatency(async () =>
        evaluateRefundPolicy({
          customer: customer ?? null,
          orderBundle: orderBundle ?? null,
          requesterEmail: email,
          reason,
          verification,
        }),
      );
      decision =
        value ??
        evaluateRefundPolicy({
          customer: customer ?? null,
          orderBundle: orderBundle ?? null,
          requesterEmail: email,
          reason,
          verification,
        });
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
    customer,
    orderBundle,
    decision,
    verification,
    toolRetryCounts,
    pendingToolCalls: [],
  };
}
