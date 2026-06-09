"use client";

import { Calendar, User, ArrowRight, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  task: OpsTask;
  onClick: () => void;
  onStatusChange: (status: OpsTask["status"]) => void;
  compact?: boolean;
};

const PRIORITY = {
  urgent: { bar: "bg-red-500", badge: "bg-red-50 text-red-600 border-red-100" },
  high:   { bar: "bg-orange-500", badge: "bg-orange-50 text-orange-600 border-orange-100" },
  medium: { bar: "bg-blue-500", badge: "bg-blue-50 text-blue-600 border-blue-100" },
  low:    { bar: "bg-slate-300", badge: "bg-slate-50 text-slate-500 border-slate-100" },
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
  if (diff < 7) return { label: `${diff}d`, overdue: false };
  return { label: d.slice(5).replace("-", "/"), overdue: false };
}

export default function OpsTaskCard({ task, onClick, onStatusChange, compact }: Props) {
  const p = PRIORITY[task.priority];
  const next = NEXT[task.status];
  const dateInfo = formatRelativeDate(task.due_date, task.status);

  return (
    <div
      className="group relative cursor-pointer overflow-hidden rounded-xl border border-[var(--border)] bg-white transition-shadow hover:shadow-md active:shadow-sm"
      onClick={onClick}
    >
      {/* Priority left bar */}
      <div className={cn("absolute left-0 top-0 h-full w-[3px]", p.bar)} />

      <div className="p-3 pl-4">
        {/* Top row: priority badge + action */}
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className={cn("rounded-full border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide", p.badge)}>
            {task.priority}
          </span>

          {next && (
            <button
              onClick={(e) => { e.stopPropagation(); onStatusChange(next); }}
              className="flex items-center gap-0.5 rounded-full border border-transparent px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 opacity-0 transition hover:border-[var(--border)] hover:bg-slate-50 hover:text-slate-700 group-hover:opacity-100"
            >
              {task.status === "todo" ? "Start" : "Complete"}
              {task.status === "todo" ? <ArrowRight size={9} /> : <CheckCircle2 size={9} />}
            </button>
          )}
        </div>

        {/* Title */}
        <p className={cn(
          "font-medium leading-snug text-slate-800",
          compact ? "text-[12.5px] line-clamp-1" : "text-[13px] line-clamp-2"
        )}>
          {task.title}
        </p>

        {/* Metadata row */}
        {!compact && (dateInfo || task.assignee || task.tags.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {dateInfo && (
              <span className={cn("flex items-center gap-1 text-[11px] font-medium", dateInfo.overdue ? "text-red-500" : "text-slate-400")}>
                <Calendar size={10} />
                {dateInfo.label}
              </span>
            )}
            {task.assignee && (
              <span className="flex items-center gap-1 text-[11px] text-slate-400">
                <User size={10} />
                {task.assignee.split(" ")[0]}
              </span>
            )}
            {task.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                {tag}
              </span>
            ))}
            {task.tags.length > 2 && (
              <span className="text-[10px] text-slate-400">+{task.tags.length - 2}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
