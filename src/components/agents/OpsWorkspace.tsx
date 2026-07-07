"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Plus, Clock, Rows3, Sparkles, Search, X, Gem,
  Menu, AlertTriangle, CheckCircle2, Activity, Flame, LogOut, Home,
} from "lucide-react";
import { cn } from "@/lib/utils";
import OpsScheduledView from "./OpsScheduledView";
import OpsTaskFeed from "./OpsTaskFeed";
import OpsContextRail from "./OpsContextRail";
import OpsComposer from "./OpsComposer";
import OpsApprovals from "./OpsApprovals";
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

type View   = "feed" | "scheduled";
type Filter = "all" | "today" | "overdue" | "priority" | "completed";

type Props = {
  googleConnected: boolean;
  googleAuthUrl: string;
  userName?: string | null;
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
  { key: "all",      label: "All Tasks",     icon: Activity },
  { key: "today",    label: "Due Today",     icon: Clock },
  { key: "overdue",  label: "Overdue",       icon: AlertTriangle },
  { key: "priority", label: "High Priority", icon: Flame },
];

// ─── Component ───────────────────────────────────────────────────────────────

export default function OpsWorkspace({ googleConnected, googleAuthUrl, userName }: Props) {
  const [tasks,        setTasks]        = useState<OpsTask[]>([]);
  const [loading,      setLoading]      = useState(true);
  const [view,         setView]         = useState<View>("feed");
  const [schedulePrompt, setSchedulePrompt] = useState<string | null>(null);
  const [filter,       setFilter]       = useState<Filter>("all");
  const [search,       setSearch]       = useState("");
  const [selectedTask, setSelectedTask] = useState<OpsTask | null>(null);
  const [ariaOpen,     setAriaOpen]     = useState(false);
  const [ariaPrompt,   setAriaPrompt]   = useState<string | undefined>(undefined);
  const [ariaVoice,    setAriaVoice]    = useState(false);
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
    if (filter === "completed") ts = ts.filter((t) => t.status === "done");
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

  function openAria(prompt?: string, voice = false) {
    setAriaPrompt(prompt);
    setAriaVoice(voice);
    setAriaOpen(true);
    setSidebarOpen(false);
  }

  const openCount = filteredTasks.filter((t) => t.status !== "done").length;
  const filterLabel = filter === "completed" ? "Completed" : (FILTERS.find((f) => f.key === filter)?.label ?? "All Tasks");

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex h-screen-safe flex-col overflow-hidden">

      {/* ── Top Header ─────────────────────────────────────────────────────── */}
      <header
        className="flex flex-shrink-0 items-center gap-3 border-b border-[var(--border)] bg-[rgba(255,255,255,0.68)] px-3 backdrop-blur-xl sm:px-4"
        style={{ minHeight: "calc(3.5rem + env(safe-area-inset-top))", paddingTop: "max(0px, env(safe-area-inset-top))" }}
      >
        <button
          className="flex-shrink-0 rounded-xl p-2.5 text-slate-500 transition-colors hover:bg-white/70 hover:text-[var(--brand)] lg:hidden"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label="Toggle sidebar"
        >
          <Menu size={16} />
        </button>

        {/* Logo / breadcrumb - links back to the main dashboard */}
        <a
          href="/"
          title="Back to dashboard"
          className="flex min-w-0 items-center gap-2.5 rounded-xl transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
        >
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-2xl border border-[rgba(193,209,236,1)] bg-[rgba(41,151,255,0.1)]">
            <Gem size={17} className="text-[var(--brand)]" strokeWidth={1.5} />
          </div>
          <div className="hidden min-w-0 flex-col sm:flex">
            <span className="text-[14px] font-semibold leading-none tracking-[-0.02em] text-slate-900">
              Operations Hub
            </span>
            <span className="mt-1 truncate text-[12px] font-medium text-slate-500">
              {userName ? `Welcome, ${userName}` : "Your AI ops manager"}
            </span>
          </div>
        </a>

        <div className="ml-1 hidden h-5 w-px bg-[var(--border)] lg:block" />

        {/* View switcher */}
        <div className="hidden items-center gap-1 rounded-xl border border-[var(--border)] bg-white/70 p-1 sm:flex">
          {([["feed", Rows3, "Tasks"], ["scheduled", Clock, "Scheduled"]] as const).map(([v, Icon, label]) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={cn(
                "flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-semibold transition-all",
                view === v
                  ? "bg-[#2f66e5] text-white shadow-[0_4px_12px_rgba(47,102,229,0.3)]"
                  : "text-slate-500 hover:text-slate-700"
              )}
            >
              <Icon size={12} />
              {label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative ml-auto w-32 sm:w-56">
          <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
              <X size={12} />
            </button>
          )}
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks…"
            className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white py-2 pl-8 pr-7 text-[13px] text-slate-900 placeholder:text-slate-500 outline-none transition-all focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)]"
          />
        </div>

        {/* CTAs */}
        <button
          onClick={() => openAria()}
          className="hidden items-center gap-1.5 rounded-xl border border-[rgba(47,102,229,0.16)] bg-white px-3 py-2 text-[13px] font-semibold text-slate-600 transition-all hover:border-[rgba(47,102,229,0.4)] hover:text-[var(--brand)] sm:flex"
        >
          <Sparkles size={13} className="text-[var(--brand)]" />
          Ask Jarvis
        </button>
        <button
          onClick={() => setNewTaskOpen(true)}
          className="flex flex-shrink-0 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-2 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] active:scale-95"
        >
          <Plus size={14} strokeWidth={2.5} />
          <span className="hidden sm:inline">New Task</span>
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden">

        {/* ── Sidebar ──────────────────────────────────────────────────────── */}

        {sidebarOpen && (
          <button
            type="button"
            aria-label="Close sidebar"
            className="fixed inset-0 z-30 cursor-default border-0 bg-slate-900/24 backdrop-blur-[2px] lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <aside
          className={cn(
            "fixed bottom-0 top-[calc(3.5rem+env(safe-area-inset-top))] z-40 flex w-[248px] flex-col overflow-y-auto border-r border-[var(--border)] bg-white pb-4 transition-transform duration-200 lg:relative lg:bottom-auto lg:top-auto lg:z-0 lg:translate-x-0",
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {/* Mobile-only: view switch + Ask Jarvis (header controls are hidden < sm) */}
          <div className="px-3 pt-4 sm:hidden">
            <div className="flex gap-1 rounded-xl border border-[var(--border)] bg-slate-50 p-1">
              {([["feed", Rows3, "Tasks"], ["scheduled", Clock, "Scheduled"]] as const).map(([v, Icon, label]) => (
                <button
                  key={v}
                  onClick={() => { setView(v); setSidebarOpen(false); }}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-semibold transition-all",
                    view === v ? "bg-[#2f66e5] text-white shadow-[0_4px_12px_rgba(47,102,229,0.3)]" : "text-slate-500"
                  )}
                >
                  <Icon size={12} /> {label}
                </button>
              ))}
            </div>
            <button
              onClick={() => openAria()}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[rgba(47,102,229,0.16)] bg-white py-2 text-[12.5px] font-semibold text-slate-600 transition-all hover:border-[rgba(47,102,229,0.4)] hover:text-[var(--brand)]"
            >
              <Sparkles size={13} className="text-[var(--brand)]" /> Ask Jarvis
            </button>
          </div>

          {/* Stats */}
          <div className="px-3 pt-4">
            <p className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-600">Overview</p>
            <div className="grid grid-cols-2 gap-2">
              <StatTile label="Active"    value={stats.active}  icon={Activity}      tone="brand"  onClick={() => { setFilter("all"); setView("feed"); setSidebarOpen(false); }} />
              <StatTile label="Due Today" value={stats.today}   icon={Clock}         tone="orange" onClick={() => { setFilter("today"); setView("feed"); setSidebarOpen(false); }} />
              <StatTile label="Overdue"   value={stats.overdue} icon={AlertTriangle} tone="red"    onClick={() => { setFilter("overdue"); setView("feed"); setSidebarOpen(false); }} />
              <StatTile label="Completed" value={stats.done}    icon={CheckCircle2}  tone="green"  onClick={() => { setFilter("completed"); setView("feed"); setSidebarOpen(false); }} />
            </div>
          </div>

          {/* Filters */}
          <nav className="px-2 pt-5" aria-label="Task filters">
            <p className="mb-2 px-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-600">Views</p>
            <div className="space-y-1">
              {FILTERS.map(({ key, label, icon: Icon }) => {
                const isActive = filter === key;
                const count =
                  key === "today"    ? stats.today :
                  key === "overdue"  ? stats.overdue :
                  key === "priority" ? tasks.filter((t) => (t.priority === "urgent" || t.priority === "high") && t.status !== "done" && t.status !== "cancelled").length :
                  stats.active;
                return (
                  <button
                    key={key}
                    onClick={() => { setFilter(key); setView("feed"); setSidebarOpen(false); }}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2",
                      isActive
                        ? "bg-[#2f66e5] text-white shadow-[0_8px_20px_rgba(47,102,229,0.34)]"
                        : "text-slate-500 hover:bg-white/70 hover:text-slate-800"
                    )}
                  >
                    <div className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                      isActive ? "bg-white/20" : "bg-[rgba(15,23,42,0.06)]"
                    )}>
                      <Icon size={15} strokeWidth={isActive ? 2 : 1.75} className={isActive ? "text-white" : "text-current"} />
                    </div>
                    <span className="flex-1 text-[12px] font-bold uppercase tracking-[0.08em]">{label}</span>
                    {count > 0 && (
                      <span className={cn(
                        "rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums",
                        isActive ? "bg-white/20 text-white" : "bg-[rgba(15,23,42,0.06)] text-slate-500"
                      )}>
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          <div className="flex-1" />

          {/* Google connection */}
          <div className="p-3">
            {googleConnected ? (
              <div className="flex items-center gap-2 rounded-xl border border-[rgba(48,209,88,0.2)] bg-[rgba(48,209,88,0.08)] px-3 py-2.5">
                <span className="flex h-2 w-2 flex-shrink-0 rounded-full bg-[#30d158]" />
                <span className="text-[12px] font-medium text-[#1c8a3c]">Google connected</span>
                <button
                  type="button"
                  onClick={async () => {
                    if (!confirm("Disconnect your Google account from Jarvis? You can reconnect anytime.")) return;
                    await fetch("/api/v1/agents/google", { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
                    window.location.reload();
                  }}
                  className="-mx-2 -my-3 ml-auto px-2 py-3 text-[11px] font-medium text-slate-400 underline-offset-2 transition-colors hover:text-red-500 hover:underline"
                >
                  Disconnect
                </button>
              </div>
            ) : googleAuthUrl ? (
              <div className="rounded-[18px] border border-[rgba(255,159,10,0.25)] bg-[rgba(255,159,10,0.08)] p-3.5">
                <p className="text-[13px] font-semibold text-[#b8740a]">Connect your Google</p>
                <p className="mt-0.5 text-[12px] leading-snug text-[#c98a2e]">Jarvis uses your account for Calendar, Gmail, Drive &amp; Chat</p>
                <a
                  href={googleAuthUrl}
                  className="mt-2.5 block rounded-xl bg-[#ff9f0a] px-3 py-2 text-center text-[12px] font-semibold text-white transition-all hover:bg-[#e8870a]"
                >
                  Connect Google →
                </a>
              </div>
            ) : (
              <div className="rounded-[18px] border border-[var(--border)] bg-slate-50 p-3.5">
                <p className="text-[13px] font-semibold text-slate-600">Google not configured</p>
                <p className="mt-0.5 text-[12px] leading-snug text-slate-500">
                  Calendar, Gmail &amp; Drive need GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and OPS_GOOGLE_REDIRECT_URI set in Netlify.
                </p>
              </div>
            )}

            {/* Back to dashboard */}
            <a
              href="/"
              className="mt-2 flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-slate-500 transition-all hover:bg-white/70 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[rgba(15,23,42,0.06)]">
                <Home size={15} strokeWidth={1.75} className="text-current" />
              </div>
              <span className="text-[12px] font-bold uppercase tracking-[0.08em]">Dashboard</span>
            </a>

            {/* Log out */}
            <button
              onClick={async () => {
                const { getSupabaseBrowserClient } = await import("@/lib/supabase/browser");
                await getSupabaseBrowserClient().auth.signOut();
                window.location.href = "/";
              }}
              className="mt-2 flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-slate-500 transition-all hover:bg-white/70 hover:text-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[rgba(15,23,42,0.06)]">
                <LogOut size={15} strokeWidth={1.75} className="text-current" />
              </div>
              <span className="text-[12px] font-bold uppercase tracking-[0.08em]">Log Out</span>
            </button>
          </div>
        </aside>

        {/* ── Main Content ──────────────────────────────────────────────────── */}
        <main className="flex flex-1 flex-col overflow-hidden bg-transparent">
          {loading ? (
            <div className="flex flex-1 items-center justify-center">
              <div className="h-7 w-7 animate-spin rounded-full border-[2.5px] border-[var(--brand)] border-t-transparent" />
            </div>
          ) : view === "feed" ? (
            <div className="flex-1 overflow-y-auto">
              <div className="mx-auto flex w-full max-w-[1200px] gap-7 px-5 py-6 lg:px-8 lg:py-8">
                {/* Main feed column */}
                <div className="min-w-0 flex-1">
                  {/* Actions staged by autonomous runs - approve/reject */}
                  <OpsApprovals />

                  {/* Hero composer */}
                  <OpsComposer onAsk={openAria} onNewTask={() => setNewTaskOpen(true)} />

                  {/* Feed header */}
                  <div className="mb-3 mt-7 flex items-center gap-2 px-1">
                    <h2 className="text-[13px] font-bold uppercase tracking-[0.1em] text-slate-700">{filterLabel}</h2>
                    <span className="rounded-full bg-[rgba(47,102,229,0.1)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--brand)]">
                      {search ? `${filteredTasks.length} found` : filter === "completed" ? `${filteredTasks.length} done` : `${openCount} open`}
                    </span>
                  </div>

                  {/* Feed */}
                  {filteredTasks.length === 0 ? (
                    <EmptyFeed onNewTask={() => setNewTaskOpen(true)} filtered={filter !== "all" || !!search} />
                  ) : (
                    <OpsTaskFeed
                      tasks={filteredTasks}
                      onSelect={setSelectedTask}
                      onStatusChange={(id, status) => updateTask(id, { status })}
                    />
                  )}
                </div>

                {/* Right context rail (wide screens) */}
                <aside className="hidden w-[300px] flex-shrink-0 xl:block">
                  <OpsContextRail tasks={tasks} onSelect={setSelectedTask} onAsk={openAria} />
                </aside>
              </div>
            </div>
          ) : (
            <OpsScheduledView
              createPrompt={schedulePrompt}
              onConsumeCreatePrompt={() => setSchedulePrompt(null)}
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
          onClose={() => { setAriaOpen(false); setAriaPrompt(undefined); setAriaVoice(false); }}
          onTasksChanged={fetchTasks}
          onSchedule={(prompt) => { setAriaOpen(false); setAriaPrompt(undefined); setAriaVoice(false); setView("scheduled"); setSchedulePrompt(prompt); }}
          initialPrompt={ariaPrompt}
          initialVoice={ariaVoice}
          userName={userName}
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

// ─── Empty Feed ───────────────────────────────────────────────────────────────

function EmptyFeed({ onNewTask, filtered }: { onNewTask: () => void; filtered: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[22px] border border-dashed border-[var(--border)] bg-white/40 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)]">
        <CheckCircle2 size={22} className="text-slate-300" strokeWidth={1.5} />
      </div>
      <p className="mt-3.5 text-[14.5px] font-semibold tracking-[-0.01em] text-slate-700">
        {filtered ? "No tasks match this view" : "No tasks yet"}
      </p>
      <p className="mt-1 max-w-xs text-[13px] leading-relaxed text-slate-500">
        {filtered ? "Try a different filter or clear your search." : "Ask Jarvis above to plan your work, or add a task manually."}
      </p>
      {!filtered && (
        <button
          onClick={onNewTask}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] active:scale-95"
        >
          <Plus size={14} strokeWidth={2.5} />
          New Task
        </button>
      )}
    </div>
  );
}

// ─── Stat Tile ────────────────────────────────────────────────────────────────

function StatTile({
  label, value, icon: Icon, tone, onClick,
}: {
  label: string;
  value: number;
  icon: React.ElementType;
  tone: "brand" | "green" | "red" | "orange";
  onClick?: () => void;
}) {
  const TONES = {
    brand:  { num: "text-[#2f66e5]", chip: "bg-[rgba(47,102,229,0.1)] text-[var(--brand)]" },
    green:  { num: "text-[#1c8a3c]", chip: "bg-[rgba(48,209,88,0.12)] text-[#1c8a3c]" },
    red:    { num: "text-[#dc2626]", chip: "bg-[rgba(220,38,38,0.1)] text-[#dc2626]" },
    orange: { num: "text-[#c98a2e]", chip: "bg-[rgba(255,159,10,0.14)] text-[#c98a2e]" },
  }[tone];

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Show ${label.toLowerCase()} tasks`}
      className={cn(
        "rounded-2xl border border-[var(--border)] bg-white p-3 text-left shadow-[0_2px_8px_rgba(15,23,42,0.03)]",
        "transition-all hover:-translate-y-0.5 hover:border-[rgba(47,102,229,0.3)] hover:shadow-[0_6px_16px_rgba(15,23,42,0.07)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
      )}
    >
      <div className="flex items-center justify-between">
        <span className={cn("text-[24px] font-bold leading-none tabular-nums tracking-[-0.03em]", value === 0 ? "text-slate-300" : TONES.num)}>
          {value}
        </span>
        <span className={cn("flex h-6 w-6 items-center justify-center rounded-lg", TONES.chip)}>
          <Icon size={13} strokeWidth={2} />
        </span>
      </div>
      <p className="mt-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
    </button>
  );
}
