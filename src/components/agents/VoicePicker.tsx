"use client";

import { useState, useRef, useEffect } from "react";
import { Check, ChevronDown, Volume2, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  VOICE_PERSONAS,
  type VoicePersonaId,
  getPersona,
  pickVoiceForPersona,
  personaAvailable,
} from "@/lib/voice-personas";

type Props = {
  value: VoicePersonaId;
  onChange: (id: VoicePersonaId) => void;
  /** "up" when the trigger sits near the bottom of the screen/panel. */
  direction?: "down" | "up";
};

export default function VoicePicker({ value, onChange, direction = "down" }: Props) {
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.onvoiceschanged = load;
    return () => { window.speechSynthesis.onvoiceschanged = null; };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  function preview(id: VoicePersonaId, e: React.MouseEvent) {
    e.stopPropagation();
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const def = getPersona(id);
    const v = pickVoiceForPersona(voices, id);
    const u = new SpeechSynthesisUtterance(
      id === "jarvis" ? "Good evening. All systems are online and at your service." : "Hello - this is how I'll sound."
    );
    if (v) u.voice = v;
    u.rate = def.rate;
    u.pitch = def.pitch;
    window.speechSynthesis.speak(u);
  }

  const current = getPersona(value);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-white px-2.5 py-1 text-[12px] font-medium text-slate-600 transition-all hover:border-[rgba(47,102,229,0.3)] hover:text-slate-800"
        aria-label="Choose voice"
        title="Choose voice"
      >
        <Volume2 size={12} className="text-[var(--brand)]" />
        <span className="max-w-[110px] truncate">{current.label}</span>
        <ChevronDown size={12} className={cn("text-slate-400 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className={cn(
          "absolute right-0 z-50 w-[min(268px,calc(100vw-24px))] overflow-hidden rounded-[16px] border border-[var(--border)] bg-white shadow-[0_24px_64px_rgba(15,23,42,0.18)]",
          direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
        )}>
          <p className="px-3 pb-1.5 pt-2.5 text-[11px] font-bold uppercase tracking-[0.1em] text-slate-400">Voice</p>
          {VOICE_PERSONAS.map((p) => {
            const selected = p.id === value;
            const available = personaAvailable(voices, p.id);
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={selected}
                tabIndex={0}
                onClick={() => { onChange(p.id); setOpen(false); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onChange(p.id); setOpen(false); } }}
                className={cn(
                  "flex w-full cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[rgba(47,102,229,0.04)] focus-visible:outline-none focus-visible:bg-[rgba(47,102,229,0.06)]",
                  selected && "bg-[rgba(47,102,229,0.06)]"
                )}
              >
                <span className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center">
                  {selected && <Check size={14} className="text-[var(--brand)]" strokeWidth={2.5} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-slate-800">{p.label}</span>
                    {!available && p.id !== "auto" && (
                      <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-slate-400">
                        not installed
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-slate-500">{p.description}</span>
                </span>
                <button
                  type="button"
                  onClick={(e) => preview(p.id, e)}
                  className="-m-2 -mt-1.5 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-[var(--brand)]"
                  aria-label={`Preview ${p.label}`}
                  title="Preview"
                >
                  <Play size={11} fill="currentColor" />
                </button>
              </div>
            );
          })}
          <p className="border-t border-[var(--border)] px-3 py-2 text-[11px] leading-snug text-slate-400">
            Best results in <span className="font-medium text-slate-500">Edge</span> or{" "}
            <span className="font-medium text-slate-500">Chrome</span> (free neural voices). On macOS, add voices in
            System Settings → Spoken Content.
          </p>
        </div>
      )}
    </div>
  );
}
