"use client";

import { useState, useEffect, useCallback } from "react";
import { Clock, Plus, Play, Pencil, Trash2, Loader2, CheckCircle2, AlertTriangle, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import OpsScheduleModal, { type Schedule, type ScheduledTaskInput, SCHEDULE_OPTIONS } from "./OpsScheduleModal";
import OpsApprovals from "./OpsApprovals";

export type ScheduledTask = {
  id: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  notify: boolean;
  run_hour: number | null;
  last_run_at: string | null;
  last_status: "success" | "error" | null;
  last_result: string | null;
  created_at: string;
  updated_at: string;
};

const SCHED_LABEL: Record<Schedule, string> = {
  hourly: "Hourly", daily: "Daily", weekdays: "Weekdays", weekly: "Weekly", manual: "Manual",
};

function relTime(iso: string | null) {
  if (!iso) return "never";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

const H = { "X-Dashboard-Session": "1" };

type Props = { createPrompt?: string | null; onConsumeCreatePrompt?: () => void };

export default function OpsScheduledView({ createPrompt, onConsumeCreatePrompt }: Props) {
  const [tasks, setTasks]   = useState<ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal]   = useState<{ open: boolean; initial?: Partial<ScheduledTaskInput> }>({ open: false });
  const [running, setRunning] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const j = await (await fetch("/api/v1/agents/scheduled", { headers: H })).json();
      if (Array.isArray(j.tasks)) setTasks(j.tasks);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Open the create modal prefilled when invoked from chat via /schedule
  useEffect(() => {
    if (createPrompt) {
      setModal({ open: true, initial: { prompt: createPrompt, title: createPrompt.slice(0, 60) } });
      onConsumeCreatePrompt?.();
    }
  }, [createPrompt, onConsumeCreatePrompt]);

  async function save(data: ScheduledTaskInput) {
    if (data.id) {
      const j = await (await fetch(`/api/v1/agents/scheduled/${data.id}`, {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(data),
      })).json();
      if (j.task) setTasks((p) => p.map((t) => (t.id === data.id ? j.task : t)));
    } else {
      const j = await (await fetch("/api/v1/agents/scheduled", {
        method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(data),
      })).json();
      if (j.task) setTasks((p) => [j.task, ...p]);
    }
    setModal({ open: false });
  }

  async function toggle(t: ScheduledTask) {
    setTasks((p) => p.map((x) => (x.id === t.id ? { ...x, enabled: !x.enabled } : x)));
    await fetch(`/api/v1/agents/scheduled/${t.id}`, {
      method: "PATCH", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !t.enabled }),
    });
  }

  async function remove(t: ScheduledTask) {
    if (!confirm(`Delete "${t.title}"? This can't be undone.`)) return;
    setTasks((p) => p.filter((x) => x.id !== t.id));
    await fetch(`/api/v1/agents/scheduled/${t.id}`, { method: "DELETE", headers: H });
  }

  async function runNow(t: ScheduledTask) {
    setRunning(t.id);
    try {
      const j = await (await fetch(`/api/v1/agents/scheduled/${t.id}/run`, { method: "POST", headers: H })).json();
      setTasks((p) => p.map((x) => (x.id === t.id ? { ...x, last_run_at: new Date().toISOString(), last_status: j.status, last_result: j.result } : x)));
      setExpanded(t.id);
      // The run may have staged actions for approval - refresh the banner now
      window.dispatchEvent(new Event("ops-approvals-refresh"));
    } finally { setRunning(null); }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-5 py-6 lg:px-8 lg:py-8">
        {/* Actions staged by runs - approve/reject */}
        <OpsApprovals />

        {/* Header */}
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">
              <Clock size={18} className="text-[var(--brand)]" /> Scheduled Tasks
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-slate-500">
              Saved prompts Jarvis runs automatically on a schedule - daily briefings, reports, monitoring, and recurring workflows.
            </p>
          </div>
          <button
            onClick={() => setModal({ open: true })}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-2 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] active:scale-95"
          >
            <Plus size={14} strokeWidth={2.5} /> New
          </button>
        </div>

        {loading ? (
          <div className="flex justify-center py-16"><div className="h-6 w-6 animate-spin rounded-full border-[2.5px] border-[var(--brand)] border-t-transparent" /></div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[22px] border border-dashed border-[var(--border)] bg-white/40 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)]">
              <Clock size={22} className="text-slate-300" strokeWidth={1.5} />
            </div>
            <p className="mt-3.5 text-[14.5px] font-semibold text-slate-700">No scheduled tasks yet</p>
            <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-slate-500">
              Automate a recurring job - e.g. a daily operations brief, a weekly KPI report, or inbox monitoring. You can also type <code className="rounded bg-slate-100 px-1 text-[12px]">/schedule</code> in chat with Jarvis.
            </p>
            <button onClick={() => setModal({ open: true })} className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6]">
              <Plus size={14} strokeWidth={2.5} /> Create your first task
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {tasks.map((t) => (
              <div key={t.id} className={cn("rounded-2xl border border-[var(--border)] bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]", !t.enabled && "opacity-60")}>
                <div className="flex items-center gap-3 p-3.5">
                  {/* enable toggle */}
                  <button
                    role="switch" aria-checked={t.enabled} onClick={() => toggle(t)}
                    className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors", t.enabled ? "bg-[var(--brand)]" : "bg-slate-200")}
                    title={t.enabled ? "Enabled" : "Paused"}
                  >
                    <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", t.enabled ? "translate-x-[18px]" : "translate-x-0.5")} />
                  </button>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-slate-800">{t.title}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-slate-400">
                      <span className="max-w-full truncate rounded-full bg-[rgba(47,102,229,0.1)] px-1.5 py-0.5 font-semibold text-[var(--brand)]">
                        {SCHED_LABEL[t.schedule]}
                        {t.run_hour != null && (t.schedule === "daily" || t.schedule === "weekdays") &&
                          ` · ~${(() => { const d = new Date(); d.setUTCHours(t.run_hour, 0, 0, 0); return d.toLocaleTimeString([], { hour: "numeric" }); })()}`}
                      </span>
                      <span>·</span>
                      <span>last run {relTime(t.last_run_at)}</span>
                      {t.last_status === "success" && <CheckCircle2 size={12} className="text-[#30d158]" />}
                      {t.last_status === "error" && <AlertTriangle size={12} className="text-[#dc2626]" />}
                    </div>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-1">
                    <button onClick={() => runNow(t)} disabled={running === t.id} title="Run now" aria-label={`Run ${t.title} now`}
                      className="flex h-8 flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border)] px-2.5 text-[12px] font-semibold text-slate-600 transition hover:border-[rgba(47,102,229,0.4)] hover:text-[var(--brand)] disabled:opacity-50">
                      {running === t.id ? <Loader2 size={12} className="animate-spin" /> : <Play size={11} fill="currentColor" />}
                      <span className="hidden min-[400px]:inline">{running === t.id ? "Running" : "Run"}</span>
                    </button>
                    <button onClick={() => setModal({ open: true, initial: t })} aria-label={`Edit ${t.title}`} title="Edit" className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 sm:p-2.5"><Pencil size={14} /></button>
                    <button onClick={() => remove(t)} aria-label={`Delete ${t.title}`} title="Delete" className="rounded-lg p-2 text-slate-400 transition hover:bg-[rgba(220,38,38,0.08)] hover:text-[#dc2626] sm:p-2.5"><Trash2 size={14} /></button>
                  </div>
                </div>

                {/* last result */}
                {t.last_result && (
                  <div className="border-t border-[var(--border)]">
                    <button onClick={() => setExpanded(expanded === t.id ? null : t.id)} className="flex w-full items-center gap-1.5 px-3.5 py-2 text-[12px] font-medium text-slate-500 transition hover:text-slate-700">
                      <ChevronDown size={13} className={cn("transition-transform", expanded === t.id && "rotate-180")} />
                      {expanded === t.id ? "Hide" : "Show"} last result
                    </button>
                    {expanded === t.id && (
                      <div className="max-h-72 overflow-y-auto whitespace-pre-wrap border-t border-[var(--border)] bg-slate-50 px-3.5 py-3 text-[12.5px] leading-relaxed text-slate-700">
                        {t.last_result}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {modal.open && (
        <OpsScheduleModal initial={modal.initial} onClose={() => setModal({ open: false })} onSave={save} />
      )}
    </div>
  );
}

export { SCHEDULE_OPTIONS };
