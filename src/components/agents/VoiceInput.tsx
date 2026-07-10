"use client";
import { useState, useRef, useCallback, forwardRef, useImperativeHandle } from "react";
import { Mic, Square, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

type Props = {
  onTranscript: (text: string) => void;
  /** Live partial transcript while the user is speaking - show it in the input so dictation is visible. */
  onInterim?: (text: string) => void;
  onVoiceStart?: () => void;
  disabled?: boolean;
  compact?: boolean;
  /** Compact mic icon on mobile + labeled "Speak" pill on desktop - one shared mic state. */
  responsive?: boolean;
};

/** Imperative control so a parent can re-open the mic (conversation mode). */
export type VoiceInputHandle = { start: () => void };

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

const VoiceInput = forwardRef<VoiceInputHandle, Props>(function VoiceInput(
  { onTranscript, onInterim, onVoiceStart, disabled, compact, responsive },
  ref
) {
  const [state, setState] = useState<"idle" | "listening" | "processing">("idle");
  const [interimText, setInterimText] = useState("");
  const recogRef = useRef<SpeechRecognitionInstance | null>(null);

  const isSupported =
    typeof window !== "undefined" &&
    !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  const startListening = useCallback(() => {
    if (!isSupported || state !== "idle") return;

    // Stop Jarvis from speaking so the mic doesn't pick up his voice and the
    // user can interrupt a reply to talk again.
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }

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
      if (interim) onInterim?.(interim); // live dictation into the input box
      if (final.trim()) {
        onInterim?.("");
        onTranscript(final.trim());
        setInterimText("");
      }
    };

    // Always return to idle when recognition stops, regardless of prior state.
    // (Previously a final-result left state in "processing" and onend never
    // cleared it, so the button stayed disabled and you couldn't speak again.)
    recog.onerror = () => { setState("idle"); setInterimText(""); };
    recog.onend   = () => { setState("idle"); setInterimText(""); };

    recogRef.current = recog;
    recog.start();
    setState("listening");
    onVoiceStart?.();
  }, [isSupported, state, onTranscript, onInterim, onVoiceStart]);

  const stopListening = useCallback(() => {
    recogRef.current?.stop();
    setState("idle");
    setInterimText("");
    onInterim?.("");
  }, [onInterim]);

  // Conversation mode: parent re-opens the mic after Jarvis finishes speaking
  useImperativeHandle(ref, () => ({ start: startListening }), [startListening]);

  if (!isSupported) return null;

  const isListening   = state === "listening";
  const isProcessing  = state === "processing";

  // Compact: icon-only button that fits inside an input bar
  const compactButton = (extraClass?: string) => (
    <button
      type="button"
      onClick={isListening ? stopListening : startListening}
      disabled={disabled || isProcessing}
      aria-label={isListening ? "Stop recording" : "Start voice input"}
      title={isListening ? "Stop recording" : "Speak to send"}
      className={cn(
        "mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full transition-all duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.35)] focus-visible:ring-offset-2",
        isListening
          ? "animate-pulse bg-red-500 text-white shadow-[0_0_0_4px_rgba(239,68,68,0.2)]"
          : "bg-slate-100 text-slate-500 hover:bg-[rgba(47,102,229,0.08)] hover:text-[var(--brand)]",
        (disabled || isProcessing) && "cursor-not-allowed opacity-40",
        extraClass
      )}
    >
      {isProcessing ? (
        <Loader2 size={14} className="animate-spin" />
      ) : isListening ? (
        <Square size={12} fill="currentColor" />
      ) : (
        <Mic size={14} />
      )}
    </button>
  );

  // Pill: labeled "Speak" button
  const pillButton = (extraClass?: string) => (
    <button
      type="button"
      onClick={isListening ? stopListening : startListening}
      disabled={disabled || isProcessing}
      aria-label={isListening ? "Stop recording" : "Start voice input"}
      className={cn(
        "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold transition-all duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.35)] focus-visible:ring-offset-2",
        isListening
          ? "animate-pulse bg-red-500 text-white shadow-[0_0_0_6px_rgba(239,68,68,0.15)]"
          : "border border-[var(--border)] bg-white text-slate-600 hover:border-[var(--brand)] hover:text-[var(--brand)]",
        (disabled || isProcessing) && "cursor-not-allowed opacity-40",
        extraClass
      )}
    >
      {isProcessing ? (
        <Loader2 size={13} className="animate-spin" />
      ) : isListening ? (
        <Square size={11} fill="currentColor" />
      ) : (
        <Mic size={13} />
      )}
      {isProcessing ? "Processing…" : isListening ? "Listening…" : "Speak"}
    </button>
  );

  if (compact) return compactButton();

  if (responsive) {
    // One recognition instance behind two breakpoint-gated buttons, so
    // conversation mode (micRef) works on both layouts. Interim text shows in
    // the host input via onInterim - no extra span needed here.
    return (
      <>
        {compactButton("sm:hidden")}
        {pillButton("mb-0.5 hidden flex-shrink-0 sm:flex")}
      </>
    );
  }

  // Full: pill button with label + interim text
  return (
    <div className="flex items-center gap-2">
      {interimText && (
        <span className="max-w-48 truncate text-xs italic text-slate-400">{interimText}</span>
      )}
      {pillButton()}
    </div>
  );
});

export default VoiceInput;
