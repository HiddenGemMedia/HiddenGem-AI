"use client";

import { Circle, Loader, CheckCircle2, ChevronRight, Calendar, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatRelativeDate } from "./OpsTaskCard";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  tasks: OpsTask[];
  onSelect: (task: OpsTask) => void;
  onStatusChange: (id: string, status: OpsTask["status"]) => void;
};

const PRIORITY_DOT: Record<OpsTask["priority"], string> = {
  urgent: "bg-[#dc2626]",
  high:   "bg-[#ff9f0a]",
  medium: "bg-[#2f66e5]",
  low:    "bg-slate-300",
};

// One click completes the task (a checkbox, not a status cycler). Clicking a
// done task reopens it. "In progress" can still be set from the task detail.
function StatusToggle({ task, onStatusChange }: { task: OpsTask; onStatusChange: (s: OpsTask["status"]) => void }) {
  const isDone = task.status === "done";
  const onClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onStatusChange(isDone ? "todo" : "done");
  };

  if (isDone) {
    return (
      <button onClick={onClick} className="flex-shrink-0 -m-3 p-3 text-[#30d158] transition hover:scale-110" aria-label="Reopen task" title="Reopen">
        <CheckCircle2 size={20} className="fill-[rgba(48,209,88,0.15)]" strokeWidth={2} />
      </button>
    );
  }
  return (
    <button
      onClick={onClick}
      className="group/check flex-shrink-0 -m-3 p-3 transition hover:scale-110"
      aria-label="Mark complete"
      title="Mark complete"
    >
      {task.status === "in_progress" ? (
        <Loader size={19} strokeWidth={2} className="text-[var(--brand)] group-hover/check:hidden" />
      ) : (
        <Circle size={19} strokeWidth={2} className="text-slate-300 group-hover/check:hidden" />
      )}
      <CheckCircle2 size={19} strokeWidth={2} className="hidden text-[#30d158] group-hover/check:block" />
    </button>
  );
}

function Row({ task, onSelect, onStatusChange }: { task: OpsTask; onSelect: () => void; onStatusChange: (s: OpsTask["status"]) => void }) {
  const dateInfo = formatRelativeDate(task.due_date, task.status);
  const isDone = task.status === "done";

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(); } }}
      aria-label={`Open task: ${task.title}`}
      className={cn(
        "group flex cursor-pointer items-center gap-3.5 rounded-2xl border border-[var(--border)] bg-white px-4 py-3",
        "shadow-[0_1px_3px_rgba(15,23,42,0.03)] transition-all duration-150",
        "hover:border-[rgba(47,102,229,0.3)] hover:shadow-[0_6px_18px_rgba(15,23,42,0.07)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.3)] focus-visible:ring-offset-2",
        isDone && "opacity-60"
      )}
    >
      <StatusToggle task={task} onStatusChange={onStatusChange} />

      <div className="min-w-0 flex-1">
        <p className={cn(
          "truncate text-[14px] font-semibold tracking-[-0.01em] text-slate-800",
          isDone && "line-through decoration-slate-300"
        )}>
          {task.title}
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <span className={cn("h-1.5 w-1.5 rounded-full", PRIORITY_DOT[task.priority])} />
            <span className="capitalize">{task.priority}</span>
          </span>
          {dateInfo && (
            <>
              <span className="text-slate-300">·</span>
              <span className={cn("inline-flex items-center gap-1 font-medium", dateInfo.overdue ? "text-[#dc2626]" : "text-slate-500")}>
                <Calendar size={11} />
                {dateInfo.label}
              </span>
            </>
          )}
          {task.assignee && (
            <>
              <span className="text-slate-300">·</span>
              <span className="inline-flex items-center gap-1">
                <User size={11} />
                {task.assignee.split(" ")[0]}
              </span>
            </>
          )}
          {task.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="rounded-full bg-[rgba(15,23,42,0.05)] px-2 py-0.5 text-[10.5px] font-medium text-slate-500">
              {tag}
            </span>
          ))}
        </div>
      </div>

      <ChevronRight size={16} className="flex-shrink-0 text-slate-300 opacity-0 transition group-hover:opacity-100" />
    </div>
  );
}

export default function OpsTaskFeed({ tasks, onSelect, onStatusChange }: Props) {
  const active = tasks
    .filter((t) => t.status === "in_progress" || t.status === "todo")
    .sort((a, b) => {
      const order = { in_progress: 0, todo: 1 } as Record<string, number>;
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
      if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date);
      if (a.due_date) return -1;
      if (b.due_date) return 1;
      return 0;
    });
  const done = tasks.filter((t) => t.status === "done");

  return (
    <div className="space-y-2.5">
      {active.map((task) => (
        <Row key={task.id} task={task} onSelect={() => onSelect(task)} onStatusChange={(s) => onStatusChange(task.id, s)} />
      ))}

      {done.length > 0 && (
        <>
          <p className="px-1 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            Completed · {done.length}
          </p>
          {done.map((task) => (
            <Row key={task.id} task={task} onSelect={() => onSelect(task)} onStatusChange={(s) => onStatusChange(task.id, s)} />
          ))}
        </>
      )}
    </div>
  );
}
