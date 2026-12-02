"use client";

import { useEffect, useState } from "react";
import type { ChatMessage, DecisionStatus, DemoScenario, TraceEvent } from "@/lib/db/types";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { ScenarioPicker } from "@/components/chat/ScenarioPicker";
import { TracePanel } from "@/components/trace/TracePanel";
import { readChatStream, type ChatProgress } from "@/lib/chat-stream";

type DecisionView = { status: DecisionStatus; amountCents: number; ruleIds: string[] };

export function AppShell() {
  const [scenarios, setScenarios] = useState<DemoScenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>();
  const [conversationId, setConversationId] = useState<string>();
  const [messages, setMessages] = useState<Pick<ChatMessage, "id" | "role" | "content">[]>([]);
  const [trace, setTrace] = useState<TraceEvent[]>([]);
  const [progress, setProgress] = useState<ChatProgress[]>([]);
  const [decision, setDecision] = useState<DecisionView>();
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();
  const [pendingTurn, setPendingTurn] = useState<{ turnId: string; message: string }>();
  const [usingDemoMemoryStore, setUsingDemoMemoryStore] = useState(false);

  useEffect(() => {
    fetch("/api/demo/scenarios")
      .then((response) => {
        if (!response.ok) throw new Error("Session setup failed. Reload to try again.");
        return response.json();
      })
      .then((data) => {
        setScenarios(data.scenarios ?? []);
        setUsingDemoMemoryStore(Boolean(data.usingDemoMemoryStore));
        setSessionReady(true);
      })
      .catch(() => setErrorMessage("Session setup failed. Reload to try again."));
  }, []);

  function selectScenario(scenario: DemoScenario) {
    if (loading) return;
    setPendingTurn(undefined);
    setErrorMessage(undefined);
    setActiveScenarioId(scenario.id);
    setConversationId(undefined);
    setMessages([]);
    setTrace([]);
    setProgress([]);
    setDecision(undefined);
    setInput(scenario.starterMessage);
  }

  async function resetDemo() {
    if (loading) return;
    setLoading(true);
    setErrorMessage(undefined);
    try {
      const response = await fetch("/api/demo/reset", { method: "POST" });
      if (!response.ok) throw new Error("Reset failed. Try again later.");
      setConversationId(undefined);
      setMessages([]);
      setTrace([]);
      setProgress([]);
      setDecision(undefined);
      setInput("");
      setActiveScenarioId(undefined);
      setPendingTurn(undefined);
      setSessionReady(false);
      const session = await fetch("/api/demo/scenarios").catch(() => null);
      if (!session?.ok) {
        setErrorMessage("Conversations reset. Reload to start a new session.");
        return;
      }
      setSessionReady(true);
    } catch {
      setErrorMessage("Reset failed. Try again later.");
    } finally {
      setLoading(false);
    }
  }

  async function submitMessage() {
    const content = input.trim();
    if (!content || loading || !sessionReady) return;

    const turn = pendingTurn?.message === content
      ? pendingTurn
      : { turnId: crypto.randomUUID(), message: content };
    setPendingTurn(turn);
    setMessages((current) => [...current, { id: turn.turnId, role: "user", content }]);
    setInput("");
    setLoading(true);
    setErrorMessage(undefined);
    setProgress([]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, ...turn, scenarioId: activeScenarioId }),
      });
      const data = await readChatStream(response, (event) => setProgress((current) => [...current, event]));

      setConversationId(data.conversationId);
      setMessages((current) => [
        ...current,
        { id: `assistant_${turn.turnId}`, role: "assistant", content: data.assistantMessage },
      ]);
      setTrace((current) => {
        const known = new Set(current.map(({ id }) => id));
        return [...current, ...data.trace.filter(({ id }) => !known.has(id))];
      });
      setDecision(data.decision);
      setUsingDemoMemoryStore(Boolean(data.usingDemoMemoryStore));
      setPendingTurn(undefined);
    } catch (error) {
      setMessages((current) => current.filter((message) => message.id !== turn.turnId));
      setInput(content);
      setErrorMessage(error instanceof Error ? error.message : "Chat request failed. Retry the message.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-100 text-zinc-950">
      <ScenarioPicker scenarios={scenarios} activeScenarioId={activeScenarioId} disabled={loading} onSelect={selectScenario} onReset={resetDemo} />
      {errorMessage && (
        <p role="alert" className="mx-auto max-w-7xl border-b border-red-200 bg-red-50 px-5 py-2 text-sm text-red-800">
          {errorMessage}
        </p>
      )}
      <div className="mx-auto grid max-w-7xl grid-cols-1 overflow-hidden border-x border-zinc-200 bg-white lg:grid-cols-[minmax(0,0.95fr)_minmax(440px,1.05fr)]">
        <ChatPanel messages={messages} input={input} loading={loading || !sessionReady} awaitingReply={loading && Boolean(pendingTurn)} onInputChange={setInput} onSubmit={submitMessage} />
        <TracePanel trace={trace} decision={decision} progress={progress} usingDemoMemoryStore={usingDemoMemoryStore} />
      </div>
    </main>
  );
}
