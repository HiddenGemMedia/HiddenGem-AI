"use client";
import { useEffect, useRef, useCallback } from "react";
import {
  type VoicePersonaId,
  getPersona,
  pickVoiceForPersona,
  readSavedPersona,
} from "@/lib/voice-personas";

type Props = {
  text: string | null;
  enabled: boolean;
  /** Voice persona to use. Defaults to the saved preference (or "auto"). */
  persona?: VoicePersonaId;
  /** Fires when Jarvis finishes speaking a reply - used for conversation mode (auto re-open the mic). */
  onSpeechEnd?: () => void;
};

function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

export default function VoiceOutput({ text, enabled, persona, onSpeechEnd }: Props) {
  const lastSpokenRef = useRef<string | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const onSpeechEndRef = useRef(onSpeechEnd);
  useEffect(() => { onSpeechEndRef.current = onSpeechEnd; }, [onSpeechEnd]);

  // Turning voice off should silence Jarvis immediately, not after the sentence
  useEffect(() => {
    if (!enabled && typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  }, [enabled]);

  const refreshVoices = useCallback(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const v = window.speechSynthesis.getVoices();
    if (v.length) voicesRef.current = v;
  }, []);

  const speak = useCallback((message: string) => {
    if (!enabled || !message || typeof window === "undefined" || !window.speechSynthesis) return;
    if (lastSpokenRef.current === message) return;
    lastSpokenRef.current = message;

    window.speechSynthesis.cancel();

    if (!voicesRef.current.length) refreshVoices();
    const personaId = persona ?? readSavedPersona();
    const def = getPersona(personaId);
    const voice = pickVoiceForPersona(voicesRef.current, personaId);

    const utterance = new SpeechSynthesisUtterance(stripMarkdown(message));
    if (voice) utterance.voice = voice;
    utterance.rate = def.rate;
    utterance.pitch = def.pitch;
    utterance.volume = 1;

    // Conversation mode hook - fires once the reply has been spoken
    utterance.onend = () => onSpeechEndRef.current?.();

    window.speechSynthesis.speak(utterance);
  }, [enabled, persona, refreshVoices]);

  useEffect(() => {
    if (text) speak(text);
  }, [text, speak]);

  // Voices load asynchronously in some browsers - refresh when they arrive
  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    refreshVoices();
    window.speechSynthesis.onvoiceschanged = refreshVoices;
    return () => { window.speechSynthesis.onvoiceschanged = null; };
  }, [refreshVoices]);

  return null;
}
