"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Plus, LayoutGrid, List, Sparkles, Search, X,
  ChevronRight, Menu, AlertTriangle, Clock, CheckSquare, Activity,
} from "lucide-react";
import { cn } from "@/lib/utils";
import OpsTaskBoard from "./OpsTaskBoard";
import OpsTaskList from "./OpsTaskList";
import OpsNewTaskModal from "./OpsNewTaskModal";
import OpsTaskDetail from "./OpsTaskDetail";
import OpsAriaPanel from "./OpsAriaPanel";

// ─── Types ───────────────────────────────────────────────────────────────────

export type OpsTask = {
  id: string;
  title: string;
  description: string | null;
  status: "todo" | "in_progress" | "done" | "cancelled";
  priority: "low" | "medium" | "high" | "urgent";
  due_date: string | null;
  assignee: string | null;
  tags: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type View   = "board" | "list";
type Filter = "all" | "today" | "overdue" | "priority";

type Props = {
  googleConnected: boolean;
  googleAuthUrl: string;
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function isOverdue(t: OpsTask) {
  return !!t.due_date && t.due_date < todayStr() && t.status !== "done" && t.status !== "cancelled";
}

function isDueToday(t: OpsTask) {
  return t.due_date === todayStr() && t.status !== "done" && t.status !== "cancelled";
}

const FILTERS: { key: Filter; label: string; icon: React.ElementType }[] = [
  { key: "all",      label: "All Tasks",  icon: Activity },
  { key: "today",    label: "Due Today",  icon: Clock },
  { key: "overdue",  label: "Overdue",    icon: AlertTriangle },
  { key: "priority", label: "High Priority", icon: CheckSquare },
];

const QUICK_PROMPTS: { label: string; prompt: string }[] = [
  { label: "Daily Brief",       prompt: "Give me a daily briefing — what's overdue, what's due today, and what's most urgent?" },
  { label: "Plan My Week",      prompt: "Help me plan and prioritize this week's tasks." },
  { label: "Draft Status Email", prompt: "Help me draft a status update email for a client." },
  { label: "Campaign Checklist", prompt: "Create a campaign launch checklist as tasks." },
  { label: "Check Calendar",    prompt: "What do I have coming up on my Google Calendar this week?" },
  { label: "Search Gmail",      prompt: "Search my Gmail for any urgent emails I may have missed." },
];

// ─── Component ───────────────────────────────────────────────────────────────

export default function OpsWorkspace({ googleConnected, googleAuthUrl }: Props) {
  const [tasks,        setTasks]        = useState<OpsTask[]>([]);
  const [loading,      setLoading]      = useState(true);
  const [view,         setView]         = useState<View>("board");
  const [filter,       setFilter]       = useState<Filter>("all");
  const [search,       setSearch]       = useState("");
  const [selectedTask, setSelectedTask] = useState<OpsTask | null>(null);
  const [ariaOpen,     setAriaOpen]     = useState(false);
  const [ariaPrompt,   setAriaPrompt]   = useState<string | undefined>(undefined);
  const [newTaskOpen,  setNewTaskOpen]  = useState(false);
  const [sidebarOpen,  setSidebarOpen]  = useState(false); // mobile

  // ── Fetch ──────────────────────────────────────────────────────────────────

  const fetchTasks = useCallback(async () => {
    try {
      const r = await fetch("/api/v1/agents/tasks?status=all", {
        headers: { "X-Dashboard-Session": "1" },
      });
      const j = await r.json();
      if (Array.isArray(j.tasks)) setTasks(j.tasks);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchTasks(); }, [fetchTasks]);

  // ── Derived ────────────────────────────────────────────────────────────────

  const stats = useMemo(() => ({
    active:  tasks.filter((t) => t.status === "todo" || t.status === "in_progress").length,
    done:    tasks.filter((t) => t.status === "done").length,
    overdue: tasks.filter(isOverdue).length,
    today:   tasks.filter(isDueToday).length,
  }), [tasks]);

  const filteredTasks = useMemo(() => {
    let ts = tasks.filter((t) => t.status !== "cancelled");
    if (filter === "today")    ts = ts.filter(isDueToday);
    if (filter === "overdue")  ts = ts.filter(isOverdue);
    if (filter === "priority") ts = ts.filter((t) => t.priority === "urgent" || t.priority === "high");
    if (search) {
      const q = search.toLowerCase();
      ts = ts.filter((t) =>
        t.title.toLowerCase().includes(q) ||
        (t.assignee?.toLowerCase().includes(q) ?? false) ||
        t.tags.some((g) => g.toLowerCase().includes(q))
      );
    }
    return ts;
  }, [tasks, filter, search]);

  // ── Mutations ──────────────────────────────────────────────────────────────

  async function createTask(data: Omit<OpsTask, "id" | "created_at" | "updated_at" | "created_by">) {
    const r = await fetch("/api/v1/agents/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify(data),
    });
    const j = await r.json();
    if (j.task) setTasks((prev) => [j.task, ...prev]);
  }

  async function updateTask(id: string, patch: Partial<OpsTask>) {
    const r = await fetch(`/api/v1/agents/tasks/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify(patch),
    });
    const j = await r.json();
    if (j.task) {
      setTasks((prev) => prev.map((t) => (t.id === id ? j.task : t)));
      if (selectedTask?.id === id) setSelectedTask(j.task);
    }
  }

  async function deleteTask(id: string) {
    await fetch(`/api/v1/agents/tasks/${id}`, {
      method: "DELETE",
      headers: { "X-Dashboard-Session": "1" },
    });
    setTasks((prev) => prev.filter((t) => t.id !== id));
    if (selectedTask?.id === id) setSelectedTask(null);
  }

  function openAria(prompt?: string) {
    setAriaPrompt(prompt);
    setAriaOpen(true);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f5f6f8]">

      {/* ── Top Header ─────────────────────────────────────────────────────── */}
      <header className="flex h-14 flex-shrink-0 items-center gap-3 border-b border-[var(--border)] bg-white px-3 sm:px-4">
        {/* Mobile sidebar toggle */}
        <button
          className="rounded-lg p-2 text-slate-500 lg:hidden hover:bg-slate-100"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label="Toggle sidebar"
        >
          <Menu size={16} />
        </button>

        {/* Logo */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-indigo-600">
            <Sparkles size={13} className="text-white" />
          </div>
          <span className="hidden font-semibold text-slate-900 text-[14.5px] sm:block">Ops Workspace</span>
        </div>

        <div className="hidden lg:block h-4 w-px bg-slate-200" />

        {/* View switcher */}
        <div className="hidden sm:flex items-center gap-1 rounded-lg border border-[var(--border)] bg-slate-50 p-1">
          {(["board", "list"] as View[]).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-all capitalize",
                view === v
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-700"
              )}
            >
              {v === "board" ? <LayoutGrid size={12} /> : <List size={12} />}
              {v.charAt(0).toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X size={12} />
            </button>
          )}
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks…"
            className="w-full rounded-lg border border-[var(--border)] bg-slate-50 py-1.5 pl-8 pr-7 text-[12.5px] text-slate-900 placeholder:text-slate-400 outline-none focus:border-[rgba(47,102,229,0.4)] focus:bg-white transition-colors"
          />
        </div>

        <div className="flex-1" />

        {/* CTA buttons */}
        <button
          onClick={() => openAria()}
          className="hidden sm:flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-600 transition hover:border-[var(--brand)] hover:text-[var(--brand)]"
        >
          <Sparkles size={13} />
          Ask Aria
        </button>
        <button
          onClick={() => setNewTaskOpen(true)}
          className="flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-1.5 text-[12.5px] font-semibold text-white transition hover:opacity-90 active:scale-95"
        >
          <Plus size={13} strokeWidth={2.5} />
          <span className="hidden sm:inline">New Task</span>
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden">

        {/* ── Sidebar ──────────────────────────────────────────────────────── */}

        {/* Mobile overlay */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-30 bg-slate-900/20 backdrop-blur-sm lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-[var(--border)] bg-white transition-transform duration-200 lg:relative lg:translate-x-0",
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}
          style={{ top: "3.5rem", height: "calc(100% - 3.5rem)" }}
        >
          {/* Stats grid */}
          <div className="grid grid-cols-2 gap-2 p-3">
            <StatTile label="Active"   value={stats.active}  color="blue" />
            <StatTile label="Done"     value={stats.done}    color="green" />
            <StatTile label="Overdue"  value={stats.overdue} color="red" />
            <StatTile label="Due Today" value={stats.today}  color="orange" />
          </div>

          <div className="mx-3 border-t border-[var(--border)]" />

          {/* Filters */}
          <nav className="p-3 space-y-0.5">
            <p className="px-2 pb-1.5 text-[10.5px] font-bold uppercase tracking-widest text-slate-400">View</p>
            {FILTERS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() => { setFilter(key); setSidebarOpen(false); }}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium text-left transition-all",
                  filter === key
                    ? "bg-[rgba(47,102,229,0.08)] text-[var(--brand)]"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                )}
              >
                <Icon size={13} className="flex-shrink-0" />
                {label}
                {filter === key && <ChevronRight size={11} className="ml-auto" />}
              </button>
            ))}
          </nav>

          <div className="mx-3 border-t border-[var(--border)]" />

          {/* Quick actions */}
          <nav className="p-3 space-y-0.5">
            <p className="px-2 pb-1.5 text-[10.5px] font-bold uppercase tracking-widest text-slate-400">Ask Aria</p>
            {QUICK_PROMPTS.map(({ label, prompt }) => (
              <button
                key={label}
                onClick={() => { openAria(prompt); setSidebarOpen(false); }}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12px] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
              >
                <Sparkles size={11} className="flex-shrink-0 text-violet-400" />
                {label}
              </button>
            ))}
          </nav>

          <div className="flex-1" />

          {/* Google connection status */}
          {!googleConnected && (
            <div className="m-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-[12px] font-semibold text-amber-800">Connect Google</p>
              <p className="mt-0.5 text-[11px] text-amber-600 leading-snug">Enable Calendar, Gmail & Drive</p>
              <a
                href={googleAuthUrl}
                className="mt-2 block rounded-lg bg-amber-500 px-3 py-1.5 text-center text-[11.5px] font-semibold text-white transition hover:bg-amber-600"
              >
                Connect →
              </a>
            </div>
          )}
        </aside>

        {/* ── Main Content ──────────────────────────────────────────────────── */}
        <main className="flex flex-1 flex-col overflow-hidden">
          {/* Filter label bar */}
          <div className="flex items-center gap-2 border-b border-[var(--border)] bg-white px-4 py-2">
            <span className="text-[12px] font-semibold text-slate-500">
              {FILTERS.find((f) => f.key === filter)?.label ?? "All Tasks"}
            </span>
            {search && (
              <span className="text-[12px] text-slate-400">
                · {filteredTasks.length} result{filteredTasks.length !== 1 ? "s" : ""} for "{search}"
              </span>
            )}
            {!search && (
              <span className="text-[12px] text-slate-400">· {filteredTasks.filter((t) => t.status !== "done").length} open</span>
            )}

            {/* Mobile view toggle */}
            <div className="ml-auto flex sm:hidden items-center gap-1 rounded-lg border border-[var(--border)] bg-slate-50 p-1">
              {(["board", "list"] as View[]).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={cn(
                    "rounded-md p-1 transition",
                    view === v ? "bg-white shadow-sm text-slate-900" : "text-slate-400"
                  )}
                >
                  {v === "board" ? <LayoutGrid size={13} /> : <List size={13} />}
                </button>
              ))}
            </div>

            {/* Mobile Ask Aria */}
            <button
              onClick={() => openAria()}
              className="ml-2 flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11.5px] font-medium text-slate-600 sm:hidden hover:text-[var(--brand)]"
            >
              <Sparkles size={11} />
              Aria
            </button>
          </div>

          {loading ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--brand)] border-t-transparent" />
            </div>
          ) : view === "board" ? (
            <OpsTaskBoard
              tasks={filteredTasks}
              onSelect={setSelectedTask}
              onStatusChange={(id, status) => updateTask(id, { status })}
            />
          ) : (
            <OpsTaskList
              tasks={filteredTasks}
              onSelect={setSelectedTask}
              onStatusChange={(id, status) => updateTask(id, { status })}
            />
          )}
        </main>
      </div>

      {/* ── Drawers / Modals ──────────────────────────────────────────────── */}

      {selectedTask && (
        <OpsTaskDetail
          task={selectedTask}
          onUpdate={(patch) => updateTask(selectedTask.id, patch)}
          onDelete={() => deleteTask(selectedTask.id)}
          onClose={() => setSelectedTask(null)}
        />
      )}

      {ariaOpen && (
        <OpsAriaPanel
          key={ariaPrompt ?? "aria"}
          onClose={() => { setAriaOpen(false); setAriaPrompt(undefined); }}
          initialPrompt={ariaPrompt}
        />
      )}

      {newTaskOpen && (
        <OpsNewTaskModal
          onClose={() => setNewTaskOpen(false)}
          onCreate={async (data) => { await createTask(data); setNewTaskOpen(false); }}
        />
      )}
    </div>
  );
}

// ─── Stat Tile ────────────────────────────────────────────────────────────────

function StatTile({ label, value, color }: { label: string; value: number; color: "blue" | "green" | "red" | "orange" }) {
  const STYLES = {
    blue:   "bg-blue-50 text-blue-700",
    green:  "bg-green-50 text-green-700",
    red:    "bg-red-50 text-red-700",
    orange: "bg-orange-50 text-orange-700",
  };
  return (
    <div className={cn("rounded-xl p-3", STYLES[color])}>
      <p className="text-[22px] font-bold leading-none">{value}</p>
      <p className="mt-0.5 text-[11px] font-medium opacity-75">{label}</p>
    </div>
  );
}
