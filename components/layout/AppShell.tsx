"use client";

import { useEffect, useState } from "react";
import type { ChatMessage, DecisionStatus, DemoScenario, TraceEvent } from "@/lib/db/types";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { ScenarioPicker } from "@/components/chat/ScenarioPicker";
import { TracePanel } from "@/components/trace/TracePanel";

type DecisionView = { status: DecisionStatus; amountCents: number; ruleIds: string[] };

export function AppShell() {
  const [scenarios, setScenarios] = useState<DemoScenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>();
  const [conversationId, setConversationId] = useState<string>();
  const [messages, setMessages] = useState<Pick<ChatMessage, "id" | "role" | "content">[]>([]);
  const [trace, setTrace] = useState<TraceEvent[]>([]);
  const [decision, setDecision] = useState<DecisionView>();
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [usingDemoMemoryStore, setUsingDemoMemoryStore] = useState(false);

  useEffect(() => {
    fetch("/api/demo/scenarios")
      .then((response) => response.json())
      .then((data) => {
        setScenarios(data.scenarios ?? []);
        setUsingDemoMemoryStore(Boolean(data.usingDemoMemoryStore));
      });
  }, []);

  function selectScenario(scenario: DemoScenario) {
    setActiveScenarioId(scenario.id);
    setConversationId(undefined);
    setMessages([]);
    setTrace([]);
    setDecision(undefined);
    setInput(scenario.starterMessage);
  }

  async function resetDemo() {
    await fetch("/api/demo/reset", { method: "POST" });
    setConversationId(undefined);
    setMessages([]);
    setTrace([]);
    setDecision(undefined);
    setInput("");
    setActiveScenarioId(undefined);
  }

  async function submitMessage() {
    const content = input.trim();
    if (!content || loading) return;

    const optimisticId = `local_${Date.now()}`;
    setMessages((current) => [...current, { id: optimisticId, role: "user", content }]);
    setInput("");
    setLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, message: content, scenarioId: activeScenarioId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Agent request failed.");

      setConversationId(data.conversationId);
      setMessages((current) => [
        ...current,
        { id: `assistant_${Date.now()}`, role: "assistant", content: data.assistantMessage },
      ]);
      setTrace(data.trace ?? []);
      setDecision(data.decision);
      setUsingDemoMemoryStore(Boolean(data.usingDemoMemoryStore));
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: `error_${Date.now()}`,
          role: "assistant",
          content: error instanceof Error ? error.message : "Something went wrong while running the agent.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-100 text-zinc-950">
      <ScenarioPicker scenarios={scenarios} activeScenarioId={activeScenarioId} onSelect={selectScenario} onReset={resetDemo} />
      <div className="mx-auto grid max-w-7xl grid-cols-1 overflow-hidden border-x border-zinc-200 bg-white lg:grid-cols-[minmax(0,0.95fr)_minmax(440px,1.05fr)]">
        <ChatPanel messages={messages} input={input} loading={loading} onInputChange={setInput} onSubmit={submitMessage} />
        <TracePanel trace={trace} decision={decision} usingDemoMemoryStore={usingDemoMemoryStore} />
      </div>
    </main>
  );
}
