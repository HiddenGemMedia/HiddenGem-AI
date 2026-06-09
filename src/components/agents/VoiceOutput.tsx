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

/**
 * Score a voice by how human it's likely to sound. Modern browsers ship free
 * neural voices that are dramatically better than the default robotic ones —
 * we just have to find them:
 *   • Microsoft Edge:  "… Online (Natural)" voices  → near-human, free
 *   • Chrome:          "Google US English"          → cloud neural, free
 *   • macOS/iOS:       "(Premium)" / "(Enhanced)"   → free, downloadable
 * Network voices (localService === false) are almost always the neural ones.
 */
const QUALITY_KEYWORDS: { kw: string; score: number }[] = [
  { kw: "natural",  score: 100 }, // Edge neural ("Aria Online (Natural)")
  { kw: "premium",  score: 80 },  // macOS premium voices
  { kw: "enhanced", score: 70 },  // macOS enhanced voices
  { kw: "neural",   score: 90 },
  { kw: "google",   score: 60 },  // Chrome cloud voices
  // Known good named voices, in rough quality order
  { kw: "jenny",    score: 40 },
  { kw: "aria",     score: 40 },
  { kw: "emma",     score: 38 },
  { kw: "ava",      score: 36 },
  { kw: "zoe",      score: 34 },
  { kw: "samantha", score: 25 },
  { kw: "serena",   score: 20 },
];

function scoreVoice(v: SpeechSynthesisVoice): number {
  const name = v.name.toLowerCase();
  let score = 0;
  for (const { kw, score: s } of QUALITY_KEYWORDS) if (name.includes(kw)) score += s;
  if (!v.localService) score += 45;                       // cloud/network voice
  if (v.lang?.toLowerCase() === "en-us") score += 6;
  else if (v.lang?.toLowerCase().startsWith("en")) score += 3;
  return score;
}

function pickBestVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const english = voices.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const pool = english.length ? english : voices;
  if (!pool.length) return null;
  return pool.reduce((best, v) => (scoreVoice(v) > scoreVoice(best) ? v : best), pool[0]);
}

export default function VoiceOutput({ text, enabled }: Props) {
  const lastSpokenRef = useRef<string | null>(null);
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null);

  const refreshVoice = useCallback(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const voices = window.speechSynthesis.getVoices();
    if (voices.length) voiceRef.current = pickBestVoice(voices);
  }, []);

  const speak = useCallback((message: string) => {
    if (!enabled || !message || typeof window === "undefined" || !window.speechSynthesis) return;
    if (lastSpokenRef.current === message) return;
    lastSpokenRef.current = message;

    window.speechSynthesis.cancel();
    const clean = stripMarkdown(message);
    const utterance = new SpeechSynthesisUtterance(clean);

    if (!voiceRef.current) refreshVoice();
    if (voiceRef.current) utterance.voice = voiceRef.current;

    // Slightly slower + natural pitch reads more human than the default cadence
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    utterance.volume = 1;

    window.speechSynthesis.speak(utterance);
  }, [enabled, refreshVoice]);

  useEffect(() => {
    if (text) speak(text);
  }, [text, speak]);

  // Voices load asynchronously in some browsers — pick again when they arrive
  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    refreshVoice();
    window.speechSynthesis.onvoiceschanged = refreshVoice;
    return () => { window.speechSynthesis.onvoiceschanged = null; };
  }, [refreshVoice]);

  return null;
}
