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

const GROUPS: { label: string; key: OpsTask["status"]; icon: React.ElementType; accent: string }[] = [
  { label: "In Progress", key: "in_progress", icon: Loader,       accent: "text-[var(--brand)]" },
  { label: "To Do",       key: "todo",        icon: Circle,       accent: "text-slate-500" },
  { label: "Done",        key: "done",        icon: CheckCircle2, accent: "text-[#1c8a3c]" },
];

export default function OpsTaskList({ tasks, onSelect, onStatusChange, onNewTask }: Props) {
  const hasAny = tasks.length > 0;

  return (
    <div className="h-full overflow-y-auto px-4 py-5">
      <div className="mx-auto max-w-2xl space-y-7">
        {GROUPS.map(({ label, key, icon: Icon, accent }) => {
          const group = tasks.filter((t) => t.status === key);
          if (group.length === 0) return null;
          return (
            <section key={key}>
              <h3 className="mb-2.5 flex items-center gap-2 px-1">
                <Icon size={14} className={accent} strokeWidth={2} />
                <span className="text-[12px] font-bold uppercase tracking-[0.1em] text-slate-700">{label}</span>
                <span className="rounded-full bg-[rgba(15,23,42,0.06)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-500">
                  {group.length}
                </span>
              </h3>
              <div className="space-y-2.5">
                {group.map((task) => (
                  <OpsTaskCard
                    key={task.id}
                    task={task}
                    onClick={() => onSelect(task)}
                    onStatusChange={(s) => onStatusChange(task.id, s)}
                  />
                ))}
              </div>
            </section>
          );
        })}

        {!hasAny && (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)]">
              <CheckCircle2 size={24} className="text-slate-300" strokeWidth={1.5} />
            </div>
            <p className="mt-4 text-[15px] font-semibold tracking-[-0.01em] text-slate-700">No tasks here</p>
            <p className="mt-1 text-[13px] text-slate-500">Adjust the filter or create a new task to get started</p>
            <button
              onClick={onNewTask}
              className={cn(
                "mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-[13px] font-semibold text-white",
                "shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] active:scale-95"
              )}
            >
              <Plus size={14} strokeWidth={2.5} />
              New Task
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
