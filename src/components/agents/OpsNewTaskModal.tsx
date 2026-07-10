"use client";

import { useState, useEffect } from "react";
import { X, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OpsTask } from "./OpsWorkspace";

type CreateData = Omit<OpsTask, "id" | "created_at" | "updated_at" | "created_by">;

type Props = {
  onClose: () => void;
  onCreate: (data: CreateData) => Promise<void>;
};

const TEMPLATES: { label: string; tags: string[]; priority: OpsTask["priority"] }[] = [
  { label: "Content Piece",   tags: ["Content"],        priority: "medium" },
  { label: "Campaign Launch", tags: ["Campaign"],       priority: "high"   },
  { label: "Client Report",   tags: ["Report"],         priority: "medium" },
  { label: "Email Campaign",  tags: ["Email Campaign"], priority: "high"   },
  { label: "Social Post",     tags: ["Social Media"],   priority: "medium" },
  { label: "Paid Ads",        tags: ["Paid Ads"],       priority: "high"   },
  { label: "SEO Task",        tags: ["SEO"],            priority: "low"    },
  { label: "Meeting Prep",    tags: ["Meeting"],        priority: "high"   },
];

const FIELD = "w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none transition-all placeholder:text-slate-500 focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)]";
const LABEL = "mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600";

export default function OpsNewTaskModal({ onClose, onCreate }: Props) {
  const [title,       setTitle]       = useState("");
  const [description, setDescription] = useState("");
  const [priority,    setPriority]    = useState<OpsTask["priority"]>("medium");
  const [dueDate,     setDueDate]     = useState("");
  const [assignee,    setAssignee]    = useState("");
  const [tags,        setTags]        = useState("");
  const [activeTemplate, setActiveTemplate] = useState<string | null>(null);
  const [saving,      setSaving]      = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function applyTemplate(t: typeof TEMPLATES[number]) {
    setActiveTemplate(t.label);
    setPriority(t.priority);
    setTags(t.tags.join(", "));
    if (!title) setTitle(t.label + " - ");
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
      <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />

      {/* Modal */}
      <div className="relative w-full max-w-lg overflow-hidden rounded-[24px] border border-[var(--border)] bg-white shadow-[0_24px_64px_rgba(15,23,42,0.18)] animate-slide-up">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[rgba(41,151,255,0.1)]">
              <Plus size={15} className="text-[var(--brand)]" strokeWidth={2.5} />
            </div>
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">New Task</h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Templates */}
          <div>
            <p className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600">Quick Templates</p>
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => applyTemplate(t)}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-[12px] font-medium transition-all",
                    activeTemplate === t.label
                      ? "border-[rgba(41,151,255,0.35)] bg-[rgba(41,151,255,0.08)] text-[var(--brand)]"
                      : "border-[var(--border)] bg-white text-slate-600 hover:border-[rgba(41,151,255,0.25)] hover:text-slate-800"
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Title */}
          <div>
            <label className={LABEL}>Title</label>
            <input
              type="text"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleCreate()}
              placeholder="What needs to be done?"
              className={cn(FIELD, "text-[14px] font-medium")}
            />
          </div>

          {/* Priority + Due */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL}>Priority</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as OpsTask["priority"])} className={FIELD}>
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
            <div>
              <label className={LABEL}>Due Date</label>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={FIELD} />
            </div>
          </div>

          {/* Assignee + Tags */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL}>Assignee</label>
              <input type="text" value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="Team member" className={FIELD} />
            </div>
            <div>
              <label className={LABEL}>Tags</label>
              <input type="text" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Social, Campaign…" className={FIELD} />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className={LABEL}>Notes</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add context, links, or instructions…"
              rows={3}
              className={cn(FIELD, "resize-none leading-relaxed text-slate-700")}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 border-t border-[var(--border)] p-4">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl border border-[var(--border)] py-2.5 text-[13px] font-semibold text-slate-600 transition hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={saving || !title.trim()}
            className="flex-1 rounded-xl bg-[var(--brand)] py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.28)] transition-all hover:bg-[#1579d6] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Creating…" : "Create Task"}
          </button>
        </div>
      </div>
    </div>
  );
}
