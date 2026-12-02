"use client";

import { Mic, MicOff, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import type { VoiceState } from "@/lib/voice/browser-voice";

export function VoiceControls({ voice, disabled, toggleMicrophone, stopAudio, sampleWaveform }: {
  voice: VoiceState;
  disabled: boolean;
  toggleMicrophone: () => void;
  stopAudio: () => void;
  sampleWaveform: (samples: Uint8Array<ArrayBuffer>) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const listening = voice.phase === "listening";
  const micActive = listening || voice.phase === "requesting";
  const canStopReply = voice.phase === "waiting" || voice.phase === "speaking";

  useEffect(() => {
    if (!listening || !canvas.current) return;
    const { width, height } = canvas.current;
    const context = canvas.current.getContext("2d");
    if (!context) return;
    const samples = new Uint8Array(256);
    const bars = 16;
    const stride = samples.length / bars;
    let frame = 0;
    function draw() {
      if (!context) return;
      samples.fill(128);
      sampleWaveform(samples);
      context.clearRect(0, 0, width, height);
      context.fillStyle = "#0f766e";
      for (let bar = 0; bar < bars; bar++) {
        let peak = 0;
        for (let i = 0; i < stride; i++) peak = Math.max(peak, Math.abs(samples[bar * stride + i] - 128));
        const amplitude = Math.max(2, height * Math.min(peak / 48, 1));
        context.fillRect(bar * width / bars, (height - amplitude) / 2, 3, amplitude);
      }
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => cancelAnimationFrame(frame);
  }, [listening, sampleWaveform]);

  return (
    <div className="mb-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-label="Microphone"
          aria-pressed={micActive}
          disabled={disabled && !micActive}
          onClick={toggleMicrophone}
          className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50 aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {micActive ? <MicOff size={16} aria-hidden /> : <Mic size={16} aria-hidden />}
          {micActive ? "Turn mic off" : "Turn mic on"}
        </button>
        {canStopReply && (
          <button type="button" onClick={stopAudio} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-50">
            <Square size={14} aria-hidden /> Stop voice reply
          </button>
        )}
        {listening && <canvas ref={canvas} width={96} height={28} aria-hidden="true" className="h-7 w-24" />}
        <p role="status" className="text-sm text-zinc-600">
          {voice.phase === "requesting" && "Opening microphone…"}
          {listening && "Listening…"}
          {voice.phase === "speaking" && "Speaking…"}
        </p>
      </div>
      {voice.transcript && <p className="break-words rounded-md bg-teal-50 px-3 py-2 text-sm text-teal-950">{voice.transcript}</p>}
      {voice.error && <p role="alert" className="text-sm text-red-800">{voice.error}</p>}
    </div>
  );
}
