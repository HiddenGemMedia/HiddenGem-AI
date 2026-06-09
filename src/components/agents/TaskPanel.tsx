"use client";
import { useState, useEffect, useCallback } from "react";
import { CheckCircle2, Clock, AlertCircle, ChevronRight, X, RefreshCw } from "lucide-react";

type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  due_date: string | null;
  assignee: string | null;
  tags: string[];
};

const PRIORITY_COLORS: Record<string, string> = {
  urgent: "text-red-600 bg-red-50 border-red-200",
  high: "text-orange-600 bg-orange-50 border-orange-200",
  medium: "text-blue-600 bg-blue-50 border-blue-200",
  low: "text-slate-500 bg-slate-50 border-slate-200",
};

const STATUS_ICON: Record<string, React.ReactNode> = {
  todo: <Clock size={13} className="text-[var(--muted-soft)]" />,
  in_progress: <RefreshCw size={13} className="text-[var(--brand)]" />,
  done: <CheckCircle2 size={13} className="text-[var(--brand-green)]" />,
  cancelled: <X size={13} className="text-[var(--muted-soft)]" />,
};

type Props = {
  open: boolean;
  onClose: () => void;
  refreshTrigger: number;
};

export default function TaskPanel({ open, onClose, refreshTrigger }: Props) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"active" | "done">("active");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/agents/tasks?status=${filter}`, {
        headers: { "X-Dashboard-Session": "1" },
      });
      const json = await res.json();
      setTasks(json.tasks ?? []);
    } catch { /* ignore */ }
    setLoading(false);
  }, [filter]);

  useEffect(() => { if (open) load(); }, [open, load, refreshTrigger]);

  const today = new Date().toISOString().split("T")[0];
  const overdue = tasks.filter((t) => t.due_date && t.due_date < today && t.status !== "done");
  const dueToday = tasks.filter((t) => t.due_date === today);
  const upcoming = tasks.filter((t) => (!t.due_date || t.due_date > today) && t.due_date !== today);

  const Section = ({ title, items, icon }: { title: string; items: Task[]; icon: React.ReactNode }) => {
    if (!items.length) return null;
    return (
      <div className="mb-4">
        <div className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">
          {icon} {title} ({items.length})
        </div>
        <div className="space-y-1 px-2">
          {items.map((task) => (
            <div
              key={task.id}
              className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-white border border-[var(--border)] hover:border-[var(--border-strong)] transition-colors"
            >
              <span className="mt-0.5 flex-shrink-0">{STATUS_ICON[task.status] ?? STATUS_ICON.todo}</span>
              <div className="flex-1 min-w-0">
                <p className={`text-sm leading-snug ${task.status === "done" ? "line-through text-[var(--muted-soft)]" : "text-[var(--foreground)]"}`}>
                  {task.title}
                </p>
                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                  <span className={`inline-flex items-center px-1.5 py-0 rounded text-[10px] font-medium border ${PRIORITY_COLORS[task.priority] ?? PRIORITY_COLORS.medium}`}>
                    {task.priority}
                  </span>
                  {task.assignee && (
                    <span className="text-[10px] text-[var(--muted)]">→ {task.assignee}</span>
                  )}
                  {task.due_date && (
                    <span className={`text-[10px] ${task.due_date < today ? "text-red-500 font-medium" : "text-[var(--muted)]"}`}>
                      {task.due_date}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Overlay */}
      <div
        className={`fixed inset-0 bg-black/20 z-20 transition-opacity ${open ? "opacity-100" : "opacity-0 pointer-events-none"}`}
        onClick={onClose}
      />

      {/* Drawer */}
      <aside
        className={`fixed top-0 right-0 h-full w-80 bg-[var(--background)] border-l border-[var(--border)] z-30 flex flex-col shadow-xl transition-transform duration-300 ${open ? "translate-x-0" : "translate-x-full"}`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)] bg-white">
          <span className="font-semibold text-sm text-[var(--foreground)]">Tasks</span>
          <div className="flex items-center gap-2">
            <button onClick={load} className="text-[var(--muted)] hover:text-[var(--brand)] transition-colors">
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <button onClick={onClose} className="text-[var(--muted)] hover:text-[var(--foreground)]">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        {/* Filter tabs */}
        <div className="flex border-b border-[var(--border)] bg-white">
          {(["active", "done"] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`flex-1 py-2 text-xs font-medium transition-colors ${filter === f ? "text-[var(--brand)] border-b-2 border-[var(--brand)]" : "text-[var(--muted)] hover:text-[var(--foreground)]"}`}
            >
              {f === "active" ? "Active" : "Completed"}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto py-2">
          {loading ? (
            <div className="flex items-center justify-center h-24 text-xs text-[var(--muted)]">Loading…</div>
          ) : tasks.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 text-xs text-[var(--muted-soft)] gap-2">
              <CheckCircle2 size={20} className="opacity-40" />
              <span>{filter === "active" ? "No active tasks" : "No completed tasks"}</span>
            </div>
          ) : filter === "active" ? (
            <>
              <Section title="Overdue" items={overdue} icon={<AlertCircle size={12} className="text-red-500" />} />
              <Section title="Due Today" items={dueToday} icon={<Clock size={12} className="text-orange-500" />} />
              <Section title="Upcoming" items={upcoming} icon={<Clock size={12} className="text-[var(--muted)]" />} />
            </>
          ) : (
            <Section title="Completed" items={tasks} icon={<CheckCircle2 size={12} className="text-[var(--brand-green)]" />} />
          )}
        </div>

        <div className="px-4 py-3 border-t border-[var(--border)] bg-white">
          <p className="text-[10px] text-[var(--muted-soft)] text-center">Ask Aria to create or update tasks</p>
        </div>
      </aside>
    </>
  );
}
