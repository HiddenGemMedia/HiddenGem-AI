"use client";

import OpsTaskCard from "./OpsTaskCard";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  tasks: OpsTask[];
  onSelect: (task: OpsTask) => void;
  onStatusChange: (id: string, status: OpsTask["status"]) => void;
};

const GROUPS: { label: string; key: OpsTask["status"] }[] = [
  { label: "In Progress", key: "in_progress" },
  { label: "To Do",       key: "todo" },
  { label: "Done",        key: "done" },
];

export default function OpsTaskList({ tasks, onSelect, onStatusChange }: Props) {
  const hasAny = tasks.length > 0;

  return (
    <div className="h-full overflow-y-auto px-4 py-4">
      <div className="mx-auto max-w-2xl space-y-6">
        {GROUPS.map(({ label, key }) => {
          const group = tasks.filter((t) => t.status === key);
          if (group.length === 0) return null;
          return (
            <section key={key}>
              <h3 className="mb-2.5 flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-slate-400">
                {label}
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                  {group.length}
                </span>
              </h3>
              <div className="space-y-2">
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
            <p className="text-[14px] font-semibold text-slate-500">No tasks found</p>
            <p className="mt-1 text-[13px] text-slate-400">Adjust the filter or create a new task</p>
          </div>
        )}
      </div>
    </div>
  );
}
