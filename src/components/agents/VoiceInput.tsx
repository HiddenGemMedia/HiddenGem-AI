"use client";
import { useState, useRef, useCallback } from "react";
import { Mic, MicOff, Loader2 } from "lucide-react";

type Props = {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  compact?: boolean;
};

type SpeechRecognitionInstance = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (event: SpeechRecognitionEvent) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionEvent = {
  resultIndex: number;
  results: SpeechRecognitionResultList;
};

type SpeechRecognitionResultList = {
  length: number;
  [index: number]: SpeechRecognitionResult;
};

type SpeechRecognitionResult = {
  isFinal: boolean;
  [index: number]: { transcript: string };
};

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  }
}

export default function VoiceInput({ onTranscript, disabled, compact }: Props) {
  const [state, setState] = useState<"idle" | "listening" | "processing">("idle");
  const [interimText, setInterimText] = useState("");
  const recogRef = useRef<SpeechRecognitionInstance | null>(null);

  const isSupported = typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  const startListening = useCallback(() => {
    if (!isSupported || state !== "idle") return;
    const SpeechRec = window.SpeechRecognition ?? window.webkitSpeechRecognition!;
    const recog = new SpeechRec();
    recog.continuous = false;
    recog.interimResults = true;
    recog.lang = "en-US";

    recog.onresult = (event) => {
      let interim = "";
      let final = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) final += t;
        else interim += t;
      }
      setInterimText(interim);
      if (final.trim()) {
        setState("processing");
        onTranscript(final.trim());
        setInterimText("");
      }
    };

    recog.onerror = () => { setState("idle"); setInterimText(""); };
    recog.onend = () => { setState((s) => s === "listening" ? "idle" : s); setInterimText(""); };

    recogRef.current = recog;
    recog.start();
    setState("listening");
  }, [isSupported, state, onTranscript]);

  const stopListening = useCallback(() => {
    recogRef.current?.stop();
    setState("idle");
    setInterimText("");
  }, []);

  if (!isSupported) return null;

  return (
    <div className="flex items-center gap-2">
      {interimText && !compact && (
        <span className="text-xs text-[var(--muted)] italic truncate max-w-48">{interimText}</span>
      )}
      <button
        type="button"
        onClick={state === "listening" ? stopListening : startListening}
        disabled={disabled || state === "processing"}
        title={state === "listening" ? "Stop listening" : "Start voice input"}
        className={`flex items-center justify-center w-9 h-9 rounded-full transition-all border ${
          state === "listening"
            ? "bg-red-50 border-red-200 text-red-500 animate-pulse"
            : "bg-white border-[var(--border)] text-[var(--muted)] hover:text-[var(--brand)] hover:border-[var(--brand)]"
        } disabled:opacity-40`}
      >
        {state === "processing" ? (
          <Loader2 size={16} className="animate-spin" />
        ) : state === "listening" ? (
          <MicOff size={16} />
        ) : (
          <Mic size={16} />
        )}
      </button>
    </div>
  );
}
