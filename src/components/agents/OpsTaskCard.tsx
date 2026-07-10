"use client";

import { Calendar, User, Play, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  task: OpsTask;
  onClick: () => void;
  onStatusChange: (status: OpsTask["status"]) => void;
  compact?: boolean;
};

const PRIORITY = {
  urgent: { bar: "bg-[#dc2626]", dot: "bg-[#dc2626]", badge: "bg-[rgba(220,38,38,0.1)] text-[#dc2626]" },
  high:   { bar: "bg-[#ff9f0a]", dot: "bg-[#ff9f0a]", badge: "bg-[rgba(255,159,10,0.14)] text-[#c98a2e]" },
  medium: { bar: "bg-[#2f66e5]", dot: "bg-[#2f66e5]", badge: "bg-[rgba(47,102,229,0.1)] text-[var(--brand)]" },
  low:    { bar: "bg-slate-300", dot: "bg-slate-300", badge: "bg-slate-100 text-slate-500" },
};

const NEXT: Partial<Record<OpsTask["status"], OpsTask["status"]>> = {
  todo: "in_progress",
  in_progress: "done",
};

export function formatRelativeDate(d: string | null, status: OpsTask["status"]): { label: string; overdue: boolean } | null {
  if (!d) return null;
  const date = new Date(d + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((date.getTime() - today.getTime()) / 86400000);
  const overdue = diff < 0 && status !== "done" && status !== "cancelled";
  if (diff === 0) return { label: "Today", overdue: false };
  if (diff === 1) return { label: "Tomorrow", overdue: false };
  if (diff === -1) return { label: "Yesterday", overdue };
  if (diff < 0) return { label: `${Math.abs(diff)}d overdue`, overdue };
  if (diff < 7) return { label: `In ${diff}d`, overdue: false };
  return { label: d.slice(5).replace("-", "/"), overdue: false };
}

export default function OpsTaskCard({ task, onClick, onStatusChange }: Props) {
  const p = PRIORITY[task.priority];
  const next = NEXT[task.status];
  const dateInfo = formatRelativeDate(task.due_date, task.status);
  const isDone = task.status === "done";

  return (
    <div
      className={cn(
        "group relative cursor-pointer overflow-hidden rounded-2xl border border-[var(--border)] bg-white",
        "shadow-[0_2px_10px_rgba(15,23,42,0.04)] transition-all duration-150",
        "hover:-translate-y-0.5 hover:border-[rgba(47,102,229,0.3)] hover:shadow-[0_10px_26px_rgba(15,23,42,0.08)]",
        isDone && "opacity-70"
      )}
      onClick={onClick}
    >
      {/* Priority left accent */}
      <div className={cn("absolute left-0 top-0 h-full w-[3px]", p.bar)} />

      <div className="p-3.5 pl-4">
        {/* Top row */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em]", p.badge)}>
            {task.priority}
          </span>

          {next && (
            <button
              onClick={(e) => { e.stopPropagation(); onStatusChange(next); }}
              className={cn(
                "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.04em] transition-all",
                "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
                task.status === "todo"
                  ? "border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[var(--brand)] hover:bg-[rgba(47,102,229,0.12)]"
                  : "border-[rgba(48,209,88,0.25)] bg-[rgba(48,209,88,0.08)] text-[#1c8a3c] hover:bg-[rgba(48,209,88,0.16)]"
              )}
            >
              {task.status === "todo" ? <><Play size={9} fill="currentColor" /> Start</> : <><Check size={10} strokeWidth={3} /> Done</>}
            </button>
          )}
        </div>

        {/* Title */}
        <p className={cn(
          "text-[13.5px] font-semibold leading-snug tracking-[-0.01em] text-slate-800 line-clamp-2",
          isDone && "line-through decoration-slate-300"
        )}>
          {task.title}
        </p>

        {/* Description preview */}
        {task.description && (
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500 line-clamp-1">
            {task.description}
          </p>
        )}

        {/* Metadata */}
        {(dateInfo || task.assignee || task.tags.length > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {dateInfo && (
              <span className={cn(
                "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold",
                dateInfo.overdue ? "bg-[rgba(220,38,38,0.08)] text-[#dc2626]" : "text-slate-500"
              )}>
                <Calendar size={10} />
                {dateInfo.label}
              </span>
            )}
            {task.assignee && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <User size={10} />
                {task.assignee.split(" ")[0]}
              </span>
            )}
            {task.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="rounded-full bg-[rgba(15,23,42,0.05)] px-2 py-0.5 text-[10.5px] font-medium text-slate-500">
                {tag}
              </span>
            ))}
            {task.tags.length > 2 && (
              <span className="text-[10.5px] font-medium text-slate-500">+{task.tags.length - 2}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
