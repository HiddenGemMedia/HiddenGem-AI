"use client";

import { Plus, Circle, Loader, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import OpsTaskCard from "./OpsTaskCard";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  tasks: OpsTask[];
  onSelect: (task: OpsTask) => void;
  onStatusChange: (id: string, status: OpsTask["status"]) => void;
  onNewTask: () => void;
};

const COLUMNS: { key: OpsTask["status"]; label: string; icon: React.ElementType; accent: string; chip: string }[] = [
  { key: "todo",        label: "To Do",       icon: Circle,        accent: "text-slate-500", chip: "bg-[rgba(15,23,42,0.06)] text-slate-500" },
  { key: "in_progress", label: "In Progress", icon: Loader,        accent: "text-[var(--brand)]", chip: "bg-[rgba(47,102,229,0.1)] text-[var(--brand)]" },
  { key: "done",        label: "Done",        icon: CheckCircle2,  accent: "text-[#1c8a3c]", chip: "bg-[rgba(48,209,88,0.12)] text-[#1c8a3c]" },
];

export default function OpsTaskBoard({ tasks, onSelect, onStatusChange, onNewTask }: Props) {
  return (
    <div className="flex h-full gap-4 overflow-x-auto px-4 py-4">
      {COLUMNS.map(({ key, label, icon: Icon, accent, chip }) => {
        const col = tasks.filter((t) => t.status === key);
        return (
          <div
            key={key}
            className="flex w-[300px] min-w-[280px] flex-shrink-0 flex-col rounded-[22px] border border-[var(--border)] bg-[rgba(255,255,255,0.55)] backdrop-blur-sm"
          >
            {/* Column header */}
            <div className="flex items-center gap-2 px-4 pb-2 pt-3.5">
              <Icon size={14} className={accent} strokeWidth={2} />
              <span className="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-700">
                {label}
              </span>
              <span className={cn("ml-auto rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums", chip)}>
                {col.length}
              </span>
              {key === "todo" && (
                <button
                  onClick={onNewTask}
                  className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-white/70 hover:text-[var(--brand)]"
                  aria-label="Add task"
                >
                  <Plus size={15} strokeWidth={2.5} />
                </button>
              )}
            </div>

            {/* Cards */}
            <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-3 pb-3">
              {col.length === 0 ? (
                <button
                  onClick={key === "todo" ? onNewTask : undefined}
                  className={cn(
                    "flex flex-1 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--border)] py-10 text-center",
                    key === "todo" && "transition-colors hover:border-[rgba(47,102,229,0.4)] hover:bg-white/40"
                  )}
                >
                  <p className="text-[12px] font-medium text-slate-400">
                    {key === "todo" ? "Add your first task" : key === "in_progress" ? "Nothing in progress" : "No completed tasks"}
                  </p>
                  {key === "todo" && <span className="text-[11px] text-[var(--brand)]">+ New Task</span>}
                </button>
              ) : (
                col.map((task) => (
                  <OpsTaskCard
                    key={task.id}
                    task={task}
                    onClick={() => onSelect(task)}
                    onStatusChange={(s) => onStatusChange(task.id, s)}
                  />
                ))
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
