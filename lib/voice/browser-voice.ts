import { normalizeOrderReferences } from "@/lib/order-reference";

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: SpeechRecognitionResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(track?: MediaStreamTrack): void;
  abort(): void;
};
type RecognitionWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export type VoiceState = {
  phase: "idle" | "requesting" | "listening" | "waiting" | "speaking";
  transcript: string;
  error?: string;
};

export const idleVoice: VoiceState = { phase: "idle", transcript: "" };

type Capture = {
  context?: AudioContext;
  analyser?: AnalyserNode;
  stream?: MediaStream;
  recognition?: Recognition;
};

function micError(error: string) {
  if (["NotAllowedError", "SecurityError", "not-allowed", "service-not-allowed"].includes(error)) {
    return "Microphone or speech recognition access was denied. You can still type.";
  }
  if (["NotFoundError", "NotReadableError", "audio-capture"].includes(error)) {
    return "The microphone is unavailable. You can still type.";
  }
  return error === "no-speech"
    ? "I didn’t hear speech. Try the microphone again or type your message."
    : "Speech recognition couldn’t finish. Try again or type your message.";
}

function normalizeTranscript(text: string) {
  return text.split(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi)
    .map((part, index) => index % 2 ? part : normalizeOrderReferences(part)).join("");
}

export function needsEmailReview(text: string) {
  return !/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)
    && /\b(?:dot|email)\b|[a-z0-9]\.(?:com|net|org|edu|io)\b/i.test(text);
}

export function createBrowserVoice(onState: (state: VoiceState) => void) {
  let capture: Capture | undefined;
  let replyGeneration = 0;
  let playback: SpeechSynthesisUtterance | undefined;
  let playbackStartTimer: ReturnType<typeof setTimeout> | undefined;
  let state = idleVoice;

  function publish(next: VoiceState) {
    state = next;
    onState(next);
  }

  function release(active: Capture) {
    if (capture !== active) return;
    capture = undefined;
    if (active.recognition) {
      active.recognition.onresult = active.recognition.onerror = active.recognition.onend = null;
      try {
        active.recognition.abort();
      } catch {
        // Still release the microphone if the browser has ended recognition.
      }
    }
    active.stream?.getTracks().forEach((track) => track.stop());
    if (active.context && active.context.state !== "closed") void active.context.close().catch(() => undefined);
  }

  function stopAudio() {
    replyGeneration += 1;
    if (playback) {
      playback = undefined;
      clearTimeout(playbackStartTimer);
      window.speechSynthesis.cancel();
    }
    if (state.phase === "waiting" || state.phase === "speaking") publish(idleVoice);
  }

  return {
    async toggleMicrophone(onTranscript: (text: string) => void) {
      if (capture) {
        release(capture);
        publish(idleVoice);
        return;
      }

      stopAudio();
      const platform = window as RecognitionWindow;
      // shortcut: native recognition is browser-dependent, use a speech service when broader support is required.
      const Recognition = platform.SpeechRecognition ?? platform.webkitSpeechRecognition;
      if (!Recognition || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
        publish({ ...idleVoice, error: "Voice input is unavailable in this browser. You can still type." });
        return;
      }

      const active: Capture = {};
      capture = active;
      publish({ phase: "requesting", transcript: "" });
      try {
        const context = new AudioContext();
        active.context = context;
        void context.resume().catch(() => undefined);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (capture !== active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        active.stream = stream;
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        context.createMediaStreamSource(stream).connect(analyser);
        active.analyser = analyser;

        const recognition = new Recognition();
        active.recognition = recognition;
        recognition.lang = "en-US";
        recognition.interimResults = true;
        recognition.continuous = false;
        recognition.onresult = ({ results }) => {
          if (capture !== active) return;
          const entries = Array.from(results);
          const transcript = entries.map((entry) => entry[0]?.transcript ?? "").join(" ").trim();
          const finalText = entries.filter((entry) => entry.isFinal).map((entry) => entry[0]?.transcript ?? "").join(" ").trim();
          if (!finalText) {
            publish({ phase: "listening", transcript: normalizeTranscript(transcript) });
            return;
          }
          release(active);
          publish(idleVoice);
          onTranscript(normalizeTranscript(finalText));
        };
        const failed = (reason: string) => {
          if (capture !== active) return;
          const transcript = state.transcript;
          release(active);
          publish({ phase: "idle", transcript, error: micError(reason) });
        };
        recognition.onerror = ({ error }) => failed(error);
        recognition.onend = () => failed("no-speech");
        recognition.start(stream.getAudioTracks()[0]);
        if (capture === active) publish({ phase: "listening", transcript: "" });
      } catch (error) {
        if (capture !== active) return;
        release(active);
        publish({ ...idleVoice, error: micError(error instanceof Error ? error.name : "") });
      }
    },

    sampleWaveform(samples: Uint8Array<ArrayBuffer>) {
      capture?.analyser?.getByteTimeDomainData(samples);
    },

    prepareReply() {
      stopAudio();
      const generation = replyGeneration;
      publish({ phase: "waiting", transcript: "" });
      return (text: string) => {
        if (generation !== replyGeneration || state.phase !== "waiting") return;
        if (typeof SpeechSynthesisUtterance === "undefined" || !window.speechSynthesis) {
          publish({ ...idleVoice, error: "Voice playback is unavailable. The reply is in chat." });
          return;
        }

        const item = new SpeechSynthesisUtterance(text);
        item.lang = "en-US";
        playback = item;
        const finish = (error?: string) => {
          if (playback !== item) return;
          playback = undefined;
          clearTimeout(playbackStartTimer);
          publish({ ...idleVoice, error });
        };
        item.onstart = () => {
          if (playback !== item) return;
          clearTimeout(playbackStartTimer);
          publish({ phase: "speaking", transcript: "" });
        };
        item.onend = () => finish();
        item.onerror = () => finish("Voice playback couldn’t finish. The reply is in chat.");
        playbackStartTimer = setTimeout(() => {
          if (playback !== item) return;
          finish("Voice playback couldn’t start. The reply is in chat.");
          window.speechSynthesis.cancel();
        }, 3000);
        try { window.speechSynthesis.speak(item); }
        catch { finish("Voice playback couldn’t start. The reply is in chat."); }
      };
    },

    stopAudio,

    stop() {
      if (capture) release(capture);
      stopAudio();
      publish(idleVoice);
    },
  };
}
