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

  // Live mirror of `enabled` for async gaps (the TTS fetch can resolve after
  // the user has toggled voice off).
  const enabledRef = useRef(enabled);
  useEffect(() => { enabledRef.current = enabled; }, [enabled]);

  // The premium (ElevenLabs) audio element currently playing, and a session
  // latch: once we learn the server has no ElevenLabs key (503), stop asking
  // and use the free browser voice for the rest of the session.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const premiumUnavailableRef = useRef(false);

  const stopAll = useCallback(() => {
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, []);

  // Turning voice off silences Jarvis immediately - both engines.
  useEffect(() => {
    if (!enabled) stopAll();
  }, [enabled, stopAll]);

  const refreshVoices = useCallback(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const v = window.speechSynthesis.getVoices();
    if (v.length) voicesRef.current = v;
  }, []);

  // Free browser voice (Web Speech API) - the always-available fallback.
  const speakBrowser = useCallback((plain: string) => {
    if (typeof window === "undefined" || !window.speechSynthesis) { onSpeechEndRef.current?.(); return; }
    window.speechSynthesis.cancel();
    if (!voicesRef.current.length) refreshVoices();
    const personaId = persona ?? readSavedPersona();
    const def = getPersona(personaId);
    const voice = pickVoiceForPersona(voicesRef.current, personaId);

    const utterance = new SpeechSynthesisUtterance(plain);
    if (voice) utterance.voice = voice;
    utterance.rate = def.rate;
    utterance.pitch = def.pitch;
    utterance.volume = 1;
    utterance.onend = () => onSpeechEndRef.current?.();
    window.speechSynthesis.speak(utterance);
  }, [persona, refreshVoices]);

  const speak = useCallback(async (message: string) => {
    if (!enabled || !message) return;
    if (lastSpokenRef.current === message) return;
    lastSpokenRef.current = message;

    const plain = stripMarkdown(message);
    stopAll();

    // Try the premium ElevenLabs voice first; fall back to the free browser
    // voice on any failure (no key / quota exhausted / network / autoplay).
    if (!premiumUnavailableRef.current) {
      try {
        const res = await fetch("/api/v1/agents/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
          body: JSON.stringify({ text: plain }),
        });
        if (!enabledRef.current) return; // toggled off while fetching
        if (res.status === 503) {
          premiumUnavailableRef.current = true; // not configured - don't retry this session
        } else if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          if (!enabledRef.current) { URL.revokeObjectURL(url); return; }
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => { URL.revokeObjectURL(url); if (audioRef.current === audio) audioRef.current = null; onSpeechEndRef.current?.(); };
          audio.onerror = () => { URL.revokeObjectURL(url); speakBrowser(plain); };
          try {
            await audio.play();
            return; // premium voice playing
          } catch {
            URL.revokeObjectURL(url); // autoplay blocked - fall through to browser
          }
        }
        // non-ok (502 quota/error) falls through to the browser voice
      } catch {
        // network error - fall through
      }
      if (!enabledRef.current) return;
    }

    speakBrowser(plain);
  }, [enabled, stopAll, speakBrowser]);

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
