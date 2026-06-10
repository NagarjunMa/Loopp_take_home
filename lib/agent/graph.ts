import { END, START, StateGraph } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import { responseSystemPrompt } from "@/lib/agent/prompts";
import { AgentStateAnnotation, type AgentState } from "@/lib/agent/state";
import { createAgentTools } from "@/lib/agent/tools";
import type { Repository } from "@/lib/db/types";
import { fallbackResponse, verifyAgentResponse } from "@/lib/policy/response-verifier";
import { measureLatency } from "@/lib/tracing/latency";
import type { TraceRecorder } from "@/lib/tracing/trace-recorder";

async function draftResponseWithOptionalModel(state: AgentState) {
  if (!state.decision) return "I need more information before I can evaluate this refund.";

  if (!process.env.OPENAI_API_KEY) {
    return fallbackResponse(state.decision, state.customer?.name);
  }

  const model = new ChatOpenAI({
    model: process.env.OPENAI_MODEL ?? "gpt-4.1-mini",
    temperature: 0.2,
  });

  const result = await model.invoke([
    ["system", responseSystemPrompt],
    [
      "user",
      JSON.stringify({
        customer: state.customer ? { name: state.customer.name, tier: state.customer.tier } : null,
        orderId: state.orderBundle?.order.id,
        decision: state.decision,
        customerMessage: state.userMessage,
      }),
    ],
  ]);

  return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
}

export function buildRefundGraph(repository: Repository, recorder: TraceRecorder) {
  const tools = createAgentTools(repository, recorder);

  const graph = new StateGraph(AgentStateAnnotation)
    .addNode("parse_request", tools.parseRequest)
    .addNode("resolve_customer", tools.resolveCustomer)
    .addNode("resolve_order", tools.resolveOrder)
    .addNode("evaluate_policy", tools.evaluatePolicy)
    .addNode("create_decision", tools.createDecision)
    .addNode("draft_response", async (state) => {
      const { value, error, latencyMs } = await measureLatency(async () => draftResponseWithOptionalModel(state));
      const assistantMessage = error ? fallbackResponse(state.decision!, state.customer?.name) : value;

      await recorder.record({
        stepName: "draft_response",
        eventType: error ? "error" : "llm",
        inputJson: { decision: state.decision, customerMessage: state.userMessage },
        outputJson: { assistantMessage },
        latencyMs,
        error: error?.message,
        ruleIds: state.decision?.ruleIds ?? [],
      });

      return { assistantMessage };
    })
    .addNode("verify_response", async (state) => {
      if (!state.decision || !state.assistantMessage) return {};

      const verification = verifyAgentResponse(state.assistantMessage, state.decision);
      await recorder.record({
        stepName: "verify_response",
        eventType: "verifier",
        inputJson: { assistantMessage: state.assistantMessage, decision: state.decision },
        outputJson: verification,
        latencyMs: 1,
        retryCount: state.verifierRetryCount,
        ruleIds: state.decision.ruleIds,
      });

      if (verification.valid) return {};

      return {
        verifierRetryCount: state.verifierRetryCount + 1,
        assistantMessage: fallbackResponse(state.decision, state.customer?.name),
      };
    })
    .addNode("persist_messages", async (state) => {
      await repository.saveMessage({
        conversationId: state.conversationId,
        role: "user",
        content: state.userMessage,
      });
      await repository.saveMessage({
        conversationId: state.conversationId,
        role: "assistant",
        content: state.assistantMessage ?? fallbackResponse(state.decision!, state.customer?.name),
      });

      await recorder.record({
        stepName: "persist_messages",
        eventType: "tool",
        toolName: "recordTraceEvent",
        inputJson: { conversationId: state.conversationId },
        outputJson: { persisted: true },
        latencyMs: 1,
        ruleIds: state.decision?.ruleIds ?? [],
      });

      return {};
    })
    .addEdge(START, "parse_request")
    .addEdge("parse_request", "resolve_customer")
    .addEdge("resolve_customer", "resolve_order")
    .addEdge("resolve_order", "evaluate_policy")
    .addEdge("evaluate_policy", "create_decision")
    .addEdge("create_decision", "draft_response")
    .addEdge("draft_response", "verify_response")
    .addEdge("verify_response", "persist_messages")
    .addEdge("persist_messages", END);

  return graph.compile();
}
