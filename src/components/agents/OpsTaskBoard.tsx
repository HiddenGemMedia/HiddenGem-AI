"use client";

import { cn } from "@/lib/utils";
import OpsTaskCard from "./OpsTaskCard";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  tasks: OpsTask[];
  onSelect: (task: OpsTask) => void;
  onStatusChange: (id: string, status: OpsTask["status"]) => void;
};

const COLUMNS: { key: OpsTask["status"]; label: string; emptyText: string }[] = [
  { key: "todo",        label: "To Do",       emptyText: "No pending tasks" },
  { key: "in_progress", label: "In Progress",  emptyText: "Nothing in progress" },
  { key: "done",        label: "Done",         emptyText: "No completed tasks" },
];

const HEADER_COLORS: Record<string, string> = {
  todo:        "text-slate-600",
  in_progress: "text-blue-600",
  done:        "text-green-600",
};

const COUNT_COLORS: Record<string, string> = {
  todo:        "bg-slate-100 text-slate-600",
  in_progress: "bg-blue-50 text-blue-600",
  done:        "bg-green-50 text-green-600",
};

export default function OpsTaskBoard({ tasks, onSelect, onStatusChange }: Props) {
  return (
    <div className="flex h-full gap-3 overflow-x-auto p-4">
      {COLUMNS.map(({ key, label, emptyText }) => {
        const col = tasks.filter((t) => t.status === key);
        return (
          <div
            key={key}
            className="flex w-[280px] min-w-[260px] flex-shrink-0 flex-col rounded-2xl border border-[var(--border)] bg-[rgba(248,249,251,0.8)] p-3"
          >
            {/* Column header */}
            <div className="mb-3 flex items-center gap-2 px-1">
              <span className={cn("text-[12.5px] font-semibold", HEADER_COLORS[key])}>
                {label}
              </span>
              <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", COUNT_COLORS[key])}>
                {col.length}
              </span>
            </div>

            {/* Cards */}
            <div className="flex flex-1 flex-col gap-2 overflow-y-auto">
              {col.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-10">
                  <p className="text-[12px] text-slate-400">{emptyText}</p>
                </div>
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
