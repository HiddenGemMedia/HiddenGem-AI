"use client";

import { useState, useEffect } from "react";
import { X, Clock } from "lucide-react";
import { cn } from "@/lib/utils";

export type Schedule = "hourly" | "daily" | "weekdays" | "weekly" | "manual";

export type ScheduledTaskInput = {
  id?: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  notify: boolean;
  run_hour: number | null; // UTC hour (0-23) for daily/weekdays; null = rolling
};

// Local-time label for a UTC hour, e.g. 12 (UTC) -> "8 AM" in ET
function localHourLabel(utcHour: number): string {
  const d = new Date();
  d.setUTCHours(utcHour, 0, 0, 0);
  return d.toLocaleTimeString([], { hour: "numeric" });
}

export const SCHEDULE_OPTIONS: { value: Schedule; label: string; hint: string }[] = [
  { value: "hourly",   label: "Hourly",            hint: "Every hour" },
  { value: "daily",    label: "Daily",             hint: "Once a day" },
  { value: "weekdays", label: "Weekdays only",     hint: "Mon–Fri, once a day" },
  { value: "weekly",   label: "Weekly",            hint: "Once a week" },
  { value: "manual",   label: "Manually",          hint: "Only when you click Run" },
];

const EXAMPLES = [
  "Give me a daily operations brief",
  "Scan all clients for lead drops and flag anything concerning",
  "Summarize team workload and who's overloaded",
  "Compile a weekly KPI report across clients",
  "Check that all client websites are online",
];

const FIELD = "w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none transition-all placeholder:text-slate-400 focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)]";
const LABEL = "mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600";

type Props = {
  initial?: Partial<ScheduledTaskInput>;
  onClose: () => void;
  onSave: (data: ScheduledTaskInput) => Promise<void>;
};

export default function OpsScheduleModal({ initial, onClose, onSave }: Props) {
  const [title, setTitle]       = useState(initial?.title ?? "");
  const [prompt, setPrompt]     = useState(initial?.prompt ?? "");
  const [schedule, setSchedule] = useState<Schedule>(initial?.schedule ?? "daily");
  const [enabled, setEnabled]   = useState(initial?.enabled ?? true);
  const [notify, setNotify]     = useState(initial?.notify ?? false);
  const [runHour, setRunHour]   = useState<number | null>(initial?.run_hour ?? null);
  const [saving, setSaving]     = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const editing = !!initial?.id;

  async function save() {
    if (!title.trim() || !prompt.trim() || saving) return;
    setSaving(true);
    try {
      await onSave({
        id: initial?.id,
        title: title.trim(),
        prompt: prompt.trim(),
        schedule,
        enabled,
        notify,
        run_hour: schedule === "daily" || schedule === "weekdays" ? runHour : null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto p-0 sm:items-center sm:p-4">
      <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />

      <div className="relative w-full max-w-none sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-[24px] sm:rounded-[24px] border border-[var(--border)] bg-white shadow-[0_-8px_40px_rgba(15,23,42,0.18)] sm:shadow-[0_24px_64px_rgba(15,23,42,0.18)] animate-sheet-up sm:animate-slide-up">
        {/* mobile bottom-sheet drag handle */}
        <div aria-hidden className="absolute left-1/2 top-2 z-20 h-1.5 w-10 -translate-x-1/2 rounded-full bg-slate-300 sm:hidden" />
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[rgba(41,151,255,0.1)]">
              <Clock size={15} className="text-[var(--brand)]" strokeWidth={2} />
            </div>
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
              {editing ? "Edit scheduled task" : "New scheduled task"}
            </h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div>
            <label className={LABEL}>Name</label>
            <input
              type="text" autoFocus value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Daily inbox summary"
              className={cn(FIELD, "text-[14px] font-medium")}
            />
          </div>

          <div>
            <label className={LABEL}>What should Jarvis do?</label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the task exactly as you'd ask Jarvis in chat…"
              rows={4}
              className={cn(FIELD, "resize-none leading-relaxed")}
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setPrompt(ex)}
                  className="rounded-full bg-[rgba(15,23,42,0.04)] px-2.5 py-1 text-[11.5px] font-medium text-slate-500 transition hover:bg-[rgba(47,102,229,0.08)] hover:text-[var(--brand)]"
                >
                  {ex.length > 38 ? ex.slice(0, 38) + "…" : ex}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={LABEL}>Run schedule</label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {SCHEDULE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSchedule(opt.value)}
                  className={cn(
                    "rounded-xl border px-3 py-2 text-left transition-all",
                    schedule === opt.value
                      ? "border-[rgba(41,151,255,0.4)] bg-[rgba(41,151,255,0.06)]"
                      : "border-[var(--border)] hover:border-[rgba(41,151,255,0.25)]"
                  )}
                >
                  <span className={cn("block text-[12.5px] font-semibold", schedule === opt.value ? "text-[var(--brand)]" : "text-slate-700")}>
                    {opt.label}
                  </span>
                  <span className="block text-[11px] text-slate-400">{opt.hint}</span>
                </button>
              ))}
            </div>
          </div>

          {(schedule === "daily" || schedule === "weekdays") && (
            <div>
              <label className={LABEL}>Run time</label>
              <select
                value={runHour ?? ""}
                onChange={(e) => setRunHour(e.target.value === "" ? null : Number(e.target.value))}
                className={FIELD}
              >
                <option value="">Any time (rolling)</option>
                {Array.from({ length: 24 }, (_, utcHour) => (
                  <option key={utcHour} value={utcHour}>
                    ~{localHourLabel(utcHour)} (your time)
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[12px] text-slate-500">Runs on the first hourly check at or after this time each day</p>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((v) => !v)}
              className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors", enabled ? "bg-[var(--brand)]" : "bg-slate-200")}
            >
              <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", enabled ? "translate-x-[18px]" : "translate-x-0.5")} />
            </button>
            <span className="text-[13px] font-medium text-slate-700">Enabled</span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={notify}
              onClick={() => setNotify((v) => !v)}
              className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors", notify ? "bg-[var(--brand)]" : "bg-slate-200")}
            >
              <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", notify ? "translate-x-[18px]" : "translate-x-0.5")} />
            </button>
            <span className="text-[13px] font-medium text-slate-700">
              Email me each result
              <span className="ml-1.5 text-[11.5px] font-normal text-slate-500">(sent to your login email)</span>
            </span>
          </label>
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--border)] p-4">
          <button onClick={onClose} className="flex-1 rounded-xl border border-[var(--border)] py-2.5 text-[13px] font-semibold text-slate-600 transition hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving || !title.trim() || !prompt.trim()}
            className="flex-1 rounded-xl bg-[var(--brand)] py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving…" : editing ? "Save changes" : "Create task"}
          </button>
        </div>
      </div>
    </div>
  );
}
