"use client";

import { useState, useRef, useEffect } from "react";
import { Sparkles, ArrowUp, Plus } from "lucide-react";
import VoiceInput from "./VoiceInput";

type Props = {
  /** voice=true when the ask was spoken - the panel opens with voice replies on. */
  onAsk: (prompt: string, voice?: boolean) => void;
  onNewTask: () => void;
};

const CHIPS = [
  "Give me a daily brief",
  "Plan my week",
  "Draft a client status email",
  "Create a campaign launch checklist",
];

export default function OpsComposer({ onAsk, onNewTask }: Props) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }, [value]);

  function submit() {
    const text = value.trim();
    if (!text) return;
    onAsk(text);
    setValue("");
  }

  return (
    <div className="rounded-[22px] border border-[var(--border)] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.05)]">
      {/* Header */}
      <div className="flex items-center gap-2.5 px-4 pt-3.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-[linear-gradient(135deg,#2f66e5_0%,#bf5af2_100%)] shadow-[0_4px_12px_rgba(47,102,229,0.3)]">
          <Sparkles size={13} className="text-white" />
        </div>
        <div>
          <p className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Delegate to Jarvis</p>
          <p className="text-[11.5px] text-slate-500">He'll plan, draft, organize, and track the work</p>
        </div>
      </div>

      {/* Input */}
      <div className="px-4 pb-3 pt-2.5">
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
          rows={1}
          placeholder="Ask Jarvis to plan a campaign, draft an email, organize your week…"
          aria-label="Ask Jarvis"
          className="w-full resize-none bg-transparent text-[14.5px] leading-[1.6] text-slate-900 placeholder:text-slate-500 outline-none min-h-[28px] max-h-[160px]"
        />

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <button
            onClick={onNewTask}
            aria-label="New task manually"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-500 transition-all hover:border-[rgba(47,102,229,0.3)] hover:text-slate-700"
          >
            <Plus size={13} strokeWidth={2.5} />
            <span className="hidden min-[400px]:inline">New task manually</span>
          </button>

          <div className="flex items-center gap-2">
            <VoiceInput
              onTranscript={(t) => { setValue(""); onAsk(t, true); }}
              onInterim={setValue}
              compact
            />
            <button
              onClick={submit}
              disabled={!value.trim()}
              className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--brand)] px-4 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Ask Jarvis
              <ArrowUp size={14} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>

      {/* Quick chips */}
      <div className="flex flex-wrap gap-1.5 border-t border-[var(--border)] px-4 py-2.5">
        {CHIPS.map((c) => (
          <button
            key={c}
            onClick={() => onAsk(c)}
            className="rounded-full bg-[rgba(15,23,42,0.04)] px-2.5 py-1 text-[12px] font-medium text-slate-500 transition-all hover:bg-[rgba(47,102,229,0.08)] hover:text-[var(--brand)]"
          >
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}
