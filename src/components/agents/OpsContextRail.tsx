"use client";

import { Clock, AlertTriangle, Sparkles, ChevronRight, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatRelativeDate } from "./OpsTaskCard";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  tasks: OpsTask[];
  onSelect: (task: OpsTask) => void;
  onAsk: (prompt: string) => void;
};

const PRIORITY_DOT: Record<OpsTask["priority"], string> = {
  urgent: "bg-[#dc2626]",
  high:   "bg-[#ff9f0a]",
  medium: "bg-[#2f66e5]",
  low:    "bg-slate-300",
};

function todayStr() { return new Date().toISOString().slice(0, 10); }

function MiniRow({ task, onSelect }: { task: OpsTask; onSelect: () => void }) {
  const dateInfo = formatRelativeDate(task.due_date, task.status);
  return (
    <button
      onClick={onSelect}
      className="group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[rgba(15,23,42,0.03)]"
    >
      <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", PRIORITY_DOT[task.priority])} />
      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-slate-700">{task.title}</span>
      {dateInfo && (
        <span className={cn("flex-shrink-0 text-[11px] font-medium", dateInfo.overdue ? "text-[#dc2626]" : "text-slate-500")}>
          {dateInfo.label}
        </span>
      )}
      <ChevronRight size={13} className="flex-shrink-0 text-slate-300 opacity-0 transition group-hover:opacity-100" />
    </button>
  );
}

function RailCard({
  title, icon: Icon, accent, children,
}: {
  title: string;
  icon: React.ElementType;
  accent: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[20px] border border-[var(--border)] bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]">
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
        <Icon size={14} className={accent} strokeWidth={2} />
        <span className="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-700">{title}</span>
      </div>
      <div className="p-2">{children}</div>
    </section>
  );
}

export default function OpsContextRail({ tasks, onSelect, onAsk }: Props) {
  const today = todayStr();
  const active = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");

  const dueToday = active.filter((t) => t.due_date === today);
  const attention = active
    .filter((t) => (t.due_date && t.due_date < today) || t.priority === "urgent")
    .sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"))
    .slice(0, 6);

  return (
    <div className="space-y-4">
      {/* Due Today */}
      <RailCard title="Due Today" icon={Clock} accent="text-[#c98a2e]">
        {dueToday.length ? (
          <div className="space-y-0.5">
            {dueToday.map((t) => <MiniRow key={t.id} task={t} onSelect={() => onSelect(t)} />)}
          </div>
        ) : (
          <p className="flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-slate-500">
            <CheckCircle2 size={13} className="text-[#30d158]" />
            Nothing due today
          </p>
        )}
      </RailCard>

      {/* Needs Attention */}
      <RailCard title="Needs Attention" icon={AlertTriangle} accent="text-[#dc2626]">
        {attention.length ? (
          <div className="space-y-0.5">
            {attention.map((t) => <MiniRow key={t.id} task={t} onSelect={() => onSelect(t)} />)}
          </div>
        ) : (
          <p className="px-2.5 py-2 text-[12.5px] text-slate-500">Nothing urgent right now</p>
        )}
      </RailCard>

      {/* Jarvis nudge */}
      <section className="overflow-hidden rounded-[20px] border border-[var(--border)] bg-[linear-gradient(145deg,rgba(47,102,229,0.08)_0%,rgba(191,90,242,0.06)_100%)] p-4">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-[linear-gradient(135deg,#2f66e5_0%,#bf5af2_100%)] shadow-[0_4px_12px_rgba(47,102,229,0.3)]">
            <Sparkles size={13} className="text-white" />
          </div>
          <span className="text-[13px] font-semibold text-slate-800">Start your day</span>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-slate-500">
          Let Jarvis scan your tasks, calendar, and inbox and tell you what matters most today.
        </p>
        <button
          onClick={() => onAsk("Give me a daily briefing - what's overdue, what's due today, and what's most urgent?")}
          className="mt-3 w-full rounded-xl bg-[var(--brand)] py-2 text-[12.5px] font-semibold text-white shadow-[0_6px_16px_rgba(47,102,229,0.25)] transition-all hover:bg-[#1579d6] active:scale-[0.98]"
        >
          Get my daily brief
        </button>
      </section>
    </div>
  );
}
