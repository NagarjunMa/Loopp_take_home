"use client";

import { useEffect, useRef, useState } from "react";
import type { ChatMessage, DecisionStatus, DemoScenario, TraceEvent } from "@/lib/db/types";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { VoiceControls } from "@/components/chat/VoiceControls";
import { ScenarioPicker } from "@/components/chat/ScenarioPicker";
import { TracePanel } from "@/components/trace/TracePanel";
import { readChatStream, type ChatProgress } from "@/lib/chat-stream";
import { createBrowserVoice, idleVoice, needsEmailReview } from "@/lib/voice/browser-voice";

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
  const [pendingTurn, setPendingTurn] = useState<{ turnId: string; message: string; fromVoice: boolean }>();
  const [usingDemoMemoryStore, setUsingDemoMemoryStore] = useState(false);
  const [voiceState, setVoiceState] = useState(idleVoice);
  const [voice] = useState(() => createBrowserVoice(setVoiceState));
  const busy = useRef(false);

  useEffect(() => () => voice.stop(), [voice]);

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
    if (busy.current) return;
    voice.stop();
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
    if (busy.current) return;
    busy.current = true;
    voice.stop();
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
      busy.current = false;
      setLoading(false);
    }
  }

  async function submitMessage(message: string, fromVoice = false) {
    const content = message.trim();
    if (!content || busy.current || !sessionReady) return;
    busy.current = true;
    voice.stop();
    const speakReply = fromVoice ? voice.prepareReply() : undefined;

    const turn = pendingTurn?.message === content
      ? { ...pendingTurn, fromVoice }
      : { turnId: crypto.randomUUID(), message: content, fromVoice };
    setPendingTurn(turn);
    setMessages((current) => [...current, { id: turn.turnId, role: "user", content }]);
    setInput((current) => fromVoice && current !== content ? current : "");
    setLoading(true);
    setErrorMessage(undefined);
    setProgress([]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, turnId: turn.turnId, message: turn.message, scenarioId: activeScenarioId }),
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
      speakReply?.(data.assistantMessage);
    } catch (error) {
      voice.stopAudio();
      setMessages((current) => current.filter((message) => message.id !== turn.turnId));
      setInput((current) => current || content);
      setErrorMessage(error instanceof Error ? error.message : "Chat request failed. Retry the message.");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-100 text-zinc-950">
      <ScenarioPicker scenarios={scenarios} activeScenarioId={activeScenarioId} disabled={loading} onSelect={selectScenario} onReset={resetDemo} />
      {errorMessage && (
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 border-b border-red-200 bg-red-50 px-5 py-2 text-sm text-red-800">
          <p role="alert">{errorMessage}</p>
          {pendingTurn && !loading && (
            <button type="button" className="font-semibold underline" onClick={() => void submitMessage(pendingTurn.message, pendingTurn.fromVoice)}>
              Retry message
            </button>
          )}
        </div>
      )}
      <div className="mx-auto grid max-w-7xl grid-cols-1 overflow-hidden border-x border-zinc-200 bg-white lg:grid-cols-[minmax(0,0.95fr)_minmax(440px,1.05fr)]">
        <ChatPanel
          messages={messages} input={input} loading={loading || !sessionReady}
          awaitingReply={loading && Boolean(pendingTurn)} onInputChange={setInput} onSubmit={() => void submitMessage(input)}
          voiceControls={<VoiceControls voice={voiceState} disabled={loading || !sessionReady}
            toggleMicrophone={() => { if (!busy.current && sessionReady) void voice.toggleMicrophone((text) => {
              if (needsEmailReview(text)) {
                setInput(text);
                setErrorMessage("Please correct the purchase email in the message box, then send it.");
                return;
              }
              void submitMessage(text, true);
            }); }}
            stopAudio={voice.stopAudio} sampleWaveform={voice.sampleWaveform} />}
        />
        <TracePanel trace={trace} decision={decision} progress={progress} usingDemoMemoryStore={usingDemoMemoryStore} />
      </div>
    </main>
  );
}
