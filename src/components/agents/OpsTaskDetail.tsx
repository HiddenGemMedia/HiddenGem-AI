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

const PRIORITY_OPTIONS: { value: OpsTask["priority"]; label: string; color: string }[] = [
  { value: "urgent", label: "Urgent", color: "text-red-600" },
  { value: "high",   label: "High",   color: "text-orange-600" },
  { value: "medium", label: "Medium", color: "text-blue-600" },
  { value: "low",    label: "Low",    color: "text-slate-500" },
];

const PRIORITY_BG: Record<OpsTask["priority"], string> = {
  urgent: "bg-red-50 text-red-600",
  high:   "bg-orange-50 text-orange-600",
  medium: "bg-blue-50 text-blue-600",
  low:    "bg-slate-50 text-slate-500",
};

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

  const fieldClass = "w-full rounded-xl border border-[var(--border)] bg-slate-50 px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-[rgba(47,102,229,0.4)] focus:bg-white transition-colors";

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-slate-900/20 backdrop-blur-[2px]"
        onClick={onClose}
      />

      {/* Panel */}
      <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <span className={cn("rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide", PRIORITY_BG[priority])}>
            {priority}
          </span>
          <div className="flex items-center gap-1">
            {task.status !== "done" && (
              <button
                onClick={async () => { await onUpdate({ status: "done" }); onClose(); }}
                className="flex items-center gap-1.5 rounded-lg bg-green-50 px-2.5 py-1.5 text-[12.5px] font-semibold text-green-700 transition hover:bg-green-100"
              >
                <CheckCircle2 size={13} />
                Mark Done
              </button>
            )}
            <button
              onClick={handleDelete}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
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

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Title */}
          <textarea
            value={title}
            onChange={(e) => mark(setTitle)(e.target.value)}
            placeholder="Task title"
            rows={2}
            className="w-full resize-none rounded-xl border border-[var(--border)] bg-slate-50 px-3 py-2.5 text-[15px] font-semibold text-slate-900 outline-none placeholder:text-slate-400 focus:border-[rgba(47,102,229,0.4)] focus:bg-white transition-colors"
          />

          {/* Status + Priority */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label-xs">Status</label>
              <select value={status} onChange={(e) => mark(setStatus)(e.target.value as OpsTask["status"])} className={fieldClass}>
                {STATUS_OPTIONS.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label-xs">Priority</label>
              <select value={priority} onChange={(e) => mark(setPriority)(e.target.value as OpsTask["priority"])} className={fieldClass}>
                {PRIORITY_OPTIONS.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Due Date + Assignee */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label-xs flex items-center gap-1"><Calendar size={10} /> Due Date</label>
              <input type="date" value={dueDate} onChange={(e) => mark(setDueDate)(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label className="label-xs flex items-center gap-1"><User size={10} /> Assignee</label>
              <input type="text" value={assignee} onChange={(e) => mark(setAssignee)(e.target.value)} placeholder="Name" className={fieldClass} />
            </div>
          </div>

          {/* Tags */}
          <div>
            <label className="label-xs flex items-center gap-1"><Tag size={10} /> Tags</label>
            <input
              type="text"
              value={tags}
              onChange={(e) => mark(setTags)(e.target.value)}
              placeholder="Social Media, Email, Campaign A…"
              className={fieldClass}
            />
            <p className="mt-1 text-[11px] text-slate-400">Comma-separated</p>
          </div>

          {/* Notes */}
          <div>
            <label className="label-xs">Notes</label>
            <textarea
              value={description}
              onChange={(e) => mark(setDescription)(e.target.value)}
              placeholder="Add context, instructions, or links…"
              rows={5}
              className={cn(fieldClass, "resize-none py-2.5 text-slate-700")}
            />
          </div>

          {/* Meta */}
          <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-[11px] text-slate-400 space-y-0.5">
            <p>Created {new Date(task.created_at).toLocaleDateString()} by {task.created_by ?? "Aria"}</p>
            <p>Last updated {new Date(task.updated_at).toLocaleDateString()}</p>
          </div>
        </div>

        {/* Save footer */}
        {dirty && (
          <div className="border-t border-[var(--border)] p-4">
            <button
              onClick={handleSave}
              disabled={saving || !title.trim()}
              className="w-full rounded-xl bg-[var(--brand)] py-2.5 text-[13.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save Changes"}
            </button>
          </div>
        )}
      </aside>

      <style jsx>{`
        .label-xs {
          display: block;
          margin-bottom: 0.375rem;
          font-size: 0.6875rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.07em;
          color: rgb(148 163 184);
        }
      `}</style>
    </>
  );
}
