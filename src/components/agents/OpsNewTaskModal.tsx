"use client";

import { useState } from "react";
import { X } from "lucide-react";
import type { OpsTask } from "./OpsWorkspace";

type CreateData = Omit<OpsTask, "id" | "created_at" | "updated_at" | "created_by">;

type Props = {
  onClose: () => void;
  onCreate: (data: CreateData) => Promise<void>;
};

const TEMPLATES = [
  { label: "Content Piece",   tags: ["Content"],             priority: "medium" as OpsTask["priority"] },
  { label: "Campaign Launch", tags: ["Campaign"],             priority: "high"   as OpsTask["priority"] },
  { label: "Client Report",   tags: ["Report"],               priority: "medium" as OpsTask["priority"] },
  { label: "Email Campaign",  tags: ["Email Campaign"],       priority: "high"   as OpsTask["priority"] },
  { label: "Social Post",     tags: ["Social Media"],         priority: "medium" as OpsTask["priority"] },
  { label: "Paid Ads",        tags: ["Paid Ads"],             priority: "high"   as OpsTask["priority"] },
  { label: "SEO Task",        tags: ["SEO"],                  priority: "low"    as OpsTask["priority"] },
  { label: "Meeting Prep",    tags: ["Meeting"],              priority: "high"   as OpsTask["priority"] },
];

const fieldClass = "w-full rounded-xl border border-[var(--border)] bg-slate-50 px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-[rgba(47,102,229,0.4)] focus:bg-white transition-colors placeholder:text-slate-400";

export default function OpsNewTaskModal({ onClose, onCreate }: Props) {
  const [title,       setTitle]       = useState("");
  const [description, setDescription] = useState("");
  const [priority,    setPriority]    = useState<OpsTask["priority"]>("medium");
  const [dueDate,     setDueDate]     = useState("");
  const [assignee,    setAssignee]    = useState("");
  const [tags,        setTags]        = useState("");
  const [saving,      setSaving]      = useState(false);

  function applyTemplate(t: typeof TEMPLATES[0]) {
    setPriority(t.priority);
    setTags(t.tags.join(", "));
    if (!title) setTitle(t.label + " — ");
  }

  async function handleCreate() {
    const trimmed = title.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onCreate({
        title:       trimmed,
        description: description.trim() || null,
        status:      "todo",
        priority,
        due_date:    dueDate || null,
        assignee:    assignee.trim() || null,
        tags:        tags.split(",").map((t) => t.trim()).filter(Boolean),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-16 sm:items-center sm:pt-4">
      {/* Backdrop */}
      <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative w-full max-w-lg rounded-2xl border border-[var(--border)] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <h2 className="text-[15px] font-semibold text-slate-900">New Task</h2>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Templates */}
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-slate-400">Quick Templates</p>
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => applyTemplate(t)}
                  className="rounded-full border border-[var(--border)] bg-slate-50 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 transition hover:border-[var(--brand)] hover:bg-[rgba(47,102,229,0.04)] hover:text-[var(--brand)]"
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Title */}
          <div>
            <label className="label-xs">Title *</label>
            <input
              type="text"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleCreate()}
              placeholder="What needs to be done?"
              className={fieldClass + " text-[14px] font-medium py-2.5"}
            />
          </div>

          {/* Priority + Due Date */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label-xs">Priority</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as OpsTask["priority"])} className={fieldClass}>
                <option value="urgent">🔴 Urgent</option>
                <option value="high">🟠 High</option>
                <option value="medium">🔵 Medium</option>
                <option value="low">⚪ Low</option>
              </select>
            </div>
            <div>
              <label className="label-xs">Due Date</label>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={fieldClass} />
            </div>
          </div>

          {/* Assignee + Tags */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label-xs">Assignee</label>
              <input type="text" value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="Team member" className={fieldClass} />
            </div>
            <div>
              <label className="label-xs">Tags</label>
              <input type="text" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Social, Campaign…" className={fieldClass} />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="label-xs">Notes</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add context, links, or instructions…"
              rows={3}
              className={fieldClass + " resize-none py-2.5 text-slate-700"}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 border-t border-[var(--border)] p-4">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl border border-[var(--border)] py-2.5 text-[13.5px] font-medium text-slate-600 transition hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={saving || !title.trim()}
            className="flex-1 rounded-xl bg-[var(--brand)] py-2.5 text-[13.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Creating…" : "Create Task"}
          </button>
        </div>
      </div>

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
    </div>
  );
}
