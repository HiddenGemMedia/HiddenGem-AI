"use client";
import { useEffect, useRef, useCallback } from "react";

type Props = {
  text: string | null;
  enabled: boolean;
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

export default function VoiceOutput({ text, enabled }: Props) {
  const lastSpokenRef = useRef<string | null>(null);

  const speak = useCallback((message: string) => {
    if (!enabled || !message || typeof window === "undefined" || !window.speechSynthesis) return;
    if (lastSpokenRef.current === message) return;
    lastSpokenRef.current = message;

    window.speechSynthesis.cancel();
    const clean = stripMarkdown(message);
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = 1.05;
    utterance.pitch = 1;
    utterance.volume = 1;

    // Prefer a female English voice
    const voices = window.speechSynthesis.getVoices();
    const preferred = voices.find((v) => v.lang.startsWith("en") && v.name.toLowerCase().includes("female"))
      ?? voices.find((v) => v.lang.startsWith("en-US"))
      ?? voices.find((v) => v.lang.startsWith("en"));
    if (preferred) utterance.voice = preferred;

    window.speechSynthesis.speak(utterance);
  }, [enabled]);

  useEffect(() => {
    if (text) speak(text);
  }, [text, speak]);

  // Voices load asynchronously in some browsers
  useEffect(() => {
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
    }
  }, []);

  return null;
}
