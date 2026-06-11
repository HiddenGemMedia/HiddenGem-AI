"use client";

import { useState, useEffect } from "react";
import { X, Trash2, CheckCircle2, Calendar, User, Tag } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OpsTask } from "./OpsWorkspace";

type Props = {
  task: OpsTask;
  onUpdate: (patch: Partial<OpsTask>) => Promise<void>;
  onDelete: () => Promise<void>;
  onClose: () => void;
};

const STATUS_OPTIONS: { value: OpsTask["status"]; label: string }[] = [
  { value: "todo",        label: "To Do" },
  { value: "in_progress", label: "In Progress" },
  { value: "done",        label: "Done" },
  { value: "cancelled",   label: "Cancelled" },
];

const PRIORITY_OPTIONS: { value: OpsTask["priority"]; label: string }[] = [
  { value: "urgent", label: "Urgent" },
  { value: "high",   label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low",    label: "Low" },
];

const PRIORITY_BG: Record<OpsTask["priority"], string> = {
  urgent: "bg-[rgba(220,38,38,0.1)] text-[#dc2626]",
  high:   "bg-[rgba(255,159,10,0.14)] text-[#c98a2e]",
  medium: "bg-[rgba(47,102,229,0.1)] text-[var(--brand)]",
  low:    "bg-slate-100 text-slate-500",
};

const FIELD = "w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none transition-all placeholder:text-slate-500 focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)]";
const LABEL = "mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600";

export default function OpsTaskDetail({ task, onUpdate, onDelete, onClose }: Props) {
  const [title,       setTitle]       = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [status,      setStatus]      = useState(task.status);
  const [priority,    setPriority]    = useState(task.priority);
  const [dueDate,     setDueDate]     = useState(task.due_date ?? "");
  const [assignee,    setAssignee]    = useState(task.assignee ?? "");
  const [tags,        setTags]        = useState(task.tags.join(", "));
  const [saving,      setSaving]      = useState(false);
  const [dirty,       setDirty]       = useState(false);

  useEffect(() => {
    setTitle(task.title);
    setDescription(task.description ?? "");
    setStatus(task.status);
    setPriority(task.priority);
    setDueDate(task.due_date ?? "");
    setAssignee(task.assignee ?? "");
    setTags(task.tags.join(", "));
    setDirty(false);
  }, [task.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function mark<T>(setter: (v: T) => void) {
    return (v: T) => { setter(v); setDirty(true); };
  }

  async function handleSave() {
    if (!title.trim()) return;
    setSaving(true);
    await onUpdate({
      title:       title.trim(),
      description: description.trim() || null,
      status,
      priority,
      due_date:    dueDate || null,
      assignee:    assignee.trim() || null,
      tags:        tags.split(",").map((t) => t.trim()).filter(Boolean),
    });
    setSaving(false);
    setDirty(false);
  }

  async function handleDelete() {
    if (!confirm("Delete this task? This cannot be undone.")) return;
    await onDelete();
  }

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-40 bg-slate-900/24 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />

      {/* Panel */}
      <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-white shadow-[0_24px_64px_rgba(15,23,42,0.18)] animate-slide-up">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-y-2 border-b border-[var(--border)] px-5 py-3.5" style={{ paddingTop: "max(0.875rem, env(safe-area-inset-top))" }}>
          <span className={cn("whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.06em]", PRIORITY_BG[priority])}>
            {priority}<span className="hidden sm:inline"> priority</span>
          </span>
          <div className="flex items-center gap-1.5">
            {task.status !== "done" && (
              <button
                onClick={async () => { await onUpdate({ status: "done" }); onClose(); }}
                className="flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[rgba(48,209,88,0.12)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#1c8a3c] transition hover:bg-[rgba(48,209,88,0.2)]"
              >
                <CheckCircle2 size={13} strokeWidth={2} />
                Mark Done
              </button>
            )}
            <button
              onClick={handleDelete}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-[rgba(220,38,38,0.08)] hover:text-[#dc2626]"
              aria-label="Delete task"
            >
              <Trash2 size={14} />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Title */}
          <textarea
            value={title}
            onChange={(e) => mark(setTitle)(e.target.value)}
            placeholder="Task title"
            rows={2}
            className="w-full resize-none rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[16px] font-semibold tracking-[-0.01em] text-slate-900 outline-none transition-all placeholder:text-slate-400 focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)]"
          />

          {/* Status + Priority */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL}>Status</label>
              <select value={status} onChange={(e) => mark(setStatus)(e.target.value as OpsTask["status"])} className={FIELD}>
                {STATUS_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL}>Priority</label>
              <select value={priority} onChange={(e) => mark(setPriority)(e.target.value as OpsTask["priority"])} className={FIELD}>
                {PRIORITY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          </div>

          {/* Due + Assignee */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={cn(LABEL, "flex items-center gap-1")}><Calendar size={11} /> Due Date</label>
              <input type="date" value={dueDate} onChange={(e) => mark(setDueDate)(e.target.value)} className={FIELD} />
            </div>
            <div>
              <label className={cn(LABEL, "flex items-center gap-1")}><User size={11} /> Assignee</label>
              <input type="text" value={assignee} onChange={(e) => mark(setAssignee)(e.target.value)} placeholder="Name" className={FIELD} />
            </div>
          </div>

          {/* Tags */}
          <div>
            <label className={cn(LABEL, "flex items-center gap-1")}><Tag size={11} /> Tags</label>
            <input
              type="text"
              value={tags}
              onChange={(e) => mark(setTags)(e.target.value)}
              placeholder="Social Media, Email, Campaign A…"
              className={FIELD}
            />
            <p className="mt-1.5 text-[12px] text-slate-500">Comma-separated</p>
          </div>

          {/* Notes */}
          <div>
            <label className={LABEL}>Notes</label>
            <textarea
              value={description}
              onChange={(e) => mark(setDescription)(e.target.value)}
              placeholder="Add context, instructions, or links…"
              rows={5}
              className={cn(FIELD, "resize-none leading-relaxed text-slate-700")}
            />
          </div>

          {/* Meta */}
          <div className="space-y-0.5 rounded-xl border border-[var(--border)] bg-slate-50 px-3.5 py-3 text-[12px] text-slate-500">
            <p>Created {new Date(task.created_at).toLocaleDateString()} by {task.created_by ?? "Jarvis"}</p>
            <p>Last updated {new Date(task.updated_at).toLocaleDateString()}</p>
          </div>
        </div>

        {/* Save footer */}
        {dirty && (
          <div className="border-t border-[var(--border)] p-4" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
            <button
              onClick={handleSave}
              disabled={saving || !title.trim()}
              className="w-full rounded-xl bg-[var(--brand)] py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save Changes"}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
