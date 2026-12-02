import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserVoice, needsEmailReview } from "@/lib/voice/browser-voice";

class TestUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
}

class TestRecognition {
  static instances: TestRecognition[] = [];
  onresult: ((event: { results: { 0: { transcript: string }; isFinal: boolean }[] }) => void) | null = null;
  onend: (() => void) | null = null;
  abort = vi.fn();
  start = vi.fn();

  constructor() {
    TestRecognition.instances.push(this);
  }

  result(transcript: string, isFinal: boolean) {
    this.onresult?.({ results: [{ 0: { transcript }, isFinal }] });
  }
}

describe("browser voice", () => {
  const speak = vi.fn<(utterance: TestUtterance) => void>();
  const cancel = vi.fn();
  const getByteTimeDomainData = vi.fn((samples: Uint8Array) => { samples[0] = 180; });
  const close = vi.fn(async () => {});
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn<() => Promise<typeof stream>>();

  beforeEach(() => {
    vi.clearAllMocks();
    TestRecognition.instances = [];
    getUserMedia.mockResolvedValue(stream);
    vi.stubGlobal("window", { SpeechRecognition: TestRecognition, speechSynthesis: { speak, cancel } });
    vi.stubGlobal("SpeechSynthesisUtterance", TestUtterance);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal("AudioContext", class {
      resume = async () => {};
      close = close;
      createAnalyser = () => ({ getByteTimeDomainData });
      createMediaStreamSource = () => ({ connect: vi.fn() });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows a live transcript and waveform, then releases capture and submits the final text once", async () => {
    const state = vi.fn();
    const submit = vi.fn();
    const voice = createBrowserVoice(state);
    await voice.toggleMicrophone(submit);
    const recognition = TestRecognition.instances[0];
    expect(recognition.start).toHaveBeenCalledWith(track);
    recognition.result("Please check", false);
    expect(state).toHaveBeenLastCalledWith({ phase: "listening", transcript: "Please check" });
    expect(submit).not.toHaveBeenCalled();
    const samples = new Uint8Array(1);
    voice.sampleWaveform(samples);
    expect(samples[0]).toBe(180);
    recognition.result("Please check O. R. D. 1 0 0 2. My email is ord1002@example.com.", true);
    recognition.result("Late recognition event", true);
    expect(submit).toHaveBeenCalledExactlyOnceWith("Please check ORD-1002. My email is ord1002@example.com.");
    expect(track.stop).toHaveBeenCalledOnce();
    expect(recognition.abort).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("formats dictated order digits in the preview and final message", async () => {
    const state = vi.fn();
    const submit = vi.fn();
    await createBrowserVoice(state).toggleMicrophone(submit);
    const recognition = TestRecognition.instances[0];
    recognition.result("Ord one zero zero one", false);
    expect(state).toHaveBeenLastCalledWith({ phase: "listening", transcript: "ORD-1001" });
    recognition.result("Ord one zero zero one", true);
    expect(submit).toHaveBeenCalledExactlyOnceWith("ORD-1001");
  });

  it("flags garbled purchase emails for editing without guessing identity", () => {
    expect(needsEmailReview("Yeah got 108example.com")).toBe(true);
    expect(needsEmailReview("A y a {dot} c h n at example.com")).toBe(true);
    expect(needsEmailReview("My email is maya.chen@example.com")).toBe(false);
  });

  it("releases the microphone even if aborting recognition throws", async () => {
    const state = vi.fn();
    const submit = vi.fn();
    const voice = createBrowserVoice(state);
    await voice.toggleMicrophone(submit);
    const recognition = TestRecognition.instances[0];
    recognition.abort.mockImplementationOnce(() => { throw new Error("Recognition already ended"); });

    await voice.toggleMicrophone(submit);
    recognition.result("Late recognition event", true);
    expect(submit).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(state).toHaveBeenLastCalledWith({ phase: "idle", transcript: "" });
  });

  it("stops the active utterance and ignores its delayed callbacks", () => {
    const state = vi.fn();
    const voice = createBrowserVoice(state);
    voice.prepareReply()("Long spoken reply");
    const utterance = speak.mock.calls[0][0];
    utterance.onstart?.();
    expect(state).toHaveBeenLastCalledWith({ phase: "speaking", transcript: "" });
    voice.stopAudio();
    expect(cancel).toHaveBeenCalledOnce();
    expect(state).toHaveBeenLastCalledWith({ phase: "idle", transcript: "" });
    const nextReply = voice.prepareReply();
    utterance.onend?.();
    utterance.onerror?.();
    nextReply("Reply for a later turn");
    expect(speak.mock.calls.map(([item]) => item.text)).toEqual(["Long spoken reply", "Reply for a later turn"]);
    voice.stop();
  });

  it("returns to chat if the browser never starts speech playback", () => {
    vi.useFakeTimers();
    const state = vi.fn();
    const voice = createBrowserVoice(state);
    voice.prepareReply()("Speech refused by browser");
    vi.advanceTimersByTime(3000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(state).toHaveBeenLastCalledWith({
      phase: "idle", transcript: "", error: "Voice playback couldn’t start. The reply is in chat.",
    });
    speak.mock.calls[0][0].onstart?.();
    expect(state).toHaveBeenCalledTimes(2);
  });

  it("does not play a reply that arrives after it was cancelled", () => {
    const voice = createBrowserVoice(vi.fn());
    const reply = voice.prepareReply();
    voice.stopAudio();
    reply("Delayed reply");
    expect(speak).not.toHaveBeenCalled();
  });

  it("releases late microphone access and ignores its results after toggling off", async () => {
    const state = vi.fn();
    const voice = createBrowserVoice(state);
    const submit = vi.fn();
    let grant!: (value: typeof stream) => void;
    getUserMedia.mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
    const opening = voice.toggleMicrophone(submit);
    await voice.toggleMicrophone(submit);
    grant(stream);
    await opening;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(TestRecognition.instances).toHaveLength(0);
    expect(state).toHaveBeenLastCalledWith({ phase: "idle", transcript: "" });
    expect(submit).not.toHaveBeenCalled();
  });
});
