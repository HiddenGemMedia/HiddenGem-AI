"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Plus, Trash2, Loader2, ClipboardList, Check } from "lucide-react";
import { cn } from "@/lib/utils";

type Note = {
  id: string;
  content: string;
  is_done: boolean;
  created_at: string;
};

type Props = { clientId: string; clientName: string };

function formatDate(d: string) {
  return new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

export default function AccountAssistanceView({ clientId, clientName }: Props) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/notes`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      setNotes(j.notes ?? []);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }, [draft]);

  async function addNote() {
    if (!draft.trim()) return;
    setAdding(true); setAddErr(null);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ content: draft.trim() }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      setNotes((prev) => [j.note, ...prev]);
      setDraft("");
    } catch (e) { setAddErr(e instanceof Error ? e.message : "Failed to add"); }
    finally { setAdding(false); }
  }

  async function toggleDone(note: Note) {
    setTogglingId(note.id);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/notes/${note.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ is_done: !note.is_done }),
      });
      const j = await res.json();
      if (res.ok) setNotes((prev) => prev.map((n) => n.id === note.id ? j.note : n));
    } catch { /* ignore */ } finally { setTogglingId(null); }
  }

  async function deleteNote(id: string) {
    setDeletingId(id);
    try {
      await fetch(`/api/v1/clients/${clientId}/notes/${id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
      setNotes((prev) => prev.filter((n) => n.id !== id));
    } catch { /* ignore */ } finally { setDeletingId(null); }
  }

  const pending = notes.filter((n) => !n.is_done);
  const done = notes.filter((n) => n.is_done);

  return (
    <div className="mx-auto max-w-2xl px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="mb-6">
        <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Account Assistance</h2>
        <p className="mt-1 text-[13px] text-slate-500">Notes, tasks, and follow-ups for {clientName}.</p>
      </div>

      {/* Add note input */}
      <div className="mb-6 rounded-2xl border border-[var(--border)] bg-white p-4 shadow-[0_2px_12px_rgba(15,23,42,0.04)]">
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addNote(); } }}
          placeholder="Add a note or task…"
          rows={1}
          className="w-full resize-none bg-transparent text-[13px] text-slate-900 placeholder:text-slate-400 outline-none leading-relaxed min-h-[32px] max-h-[140px]"
          aria-label="New note"
        />
        <div className="mt-3 flex items-center justify-between">
          <p className="hidden sm:block text-[11px] text-slate-400 select-none" aria-hidden="true">
            <kbd className="inline-flex items-center rounded border border-[var(--border)] bg-slate-50 px-1 py-0.5 text-[10px] text-slate-500 shadow-[0_1px_0_rgba(15,23,42,0.1)] font-sans">⌘ ↵</kbd>
            {" "}to add
          </p>
          <button
            onClick={addNote}
            disabled={adding || !draft.trim()}
            className="ml-auto flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3.5 py-2 text-[12px] font-semibold text-white shadow-[0_4px_12px_rgba(41,151,255,0.25)] transition-all hover:bg-[#1579d6] disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2"
          >
            {adding ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} strokeWidth={2.5} />}
            {adding ? "Adding…" : "Add"}
          </button>
        </div>
        {addErr && <p className="mt-2 text-[12px] text-red-500">{addErr}</p>}
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Loader2 size={18} className="animate-spin text-[var(--brand)]" /></div>
      ) : notes.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm">
            <ClipboardList size={20} className="text-slate-400" strokeWidth={1.5} />
          </div>
          <p className="text-[13px] font-medium text-slate-700">No notes yet</p>
          <p className="mt-1 text-[12px] text-slate-400">Add notes, tasks, and follow-ups above.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Pending */}
          {pending.length > 0 && (
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">
                Open · {pending.length}
              </p>
              <div className="space-y-2">
                {pending.map((note) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    toggling={togglingId === note.id}
                    deleting={deletingId === note.id}
                    onToggle={() => toggleDone(note)}
                    onDelete={() => deleteNote(note.id)}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Done */}
          {done.length > 0 && (
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">
                Completed · {done.length}
              </p>
              <div className="space-y-2 opacity-60">
                {done.map((note) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    toggling={togglingId === note.id}
                    deleting={deletingId === note.id}
                    onToggle={() => toggleDone(note)}
                    onDelete={() => deleteNote(note.id)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function NoteRow({ note, toggling, deleting, onToggle, onDelete }: {
  note: Note;
  toggling: boolean;
  deleting: boolean;
  onToggle: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="group flex items-start gap-3 rounded-xl border border-[var(--border)] bg-white px-4 py-3 shadow-[0_1px_4px_rgba(15,23,42,0.04)] transition-shadow hover:shadow-[0_4px_12px_rgba(15,23,42,0.06)]">
      {/* Checkbox */}
      <button
        onClick={onToggle}
        disabled={toggling}
        aria-label={note.is_done ? "Mark as open" : "Mark as done"}
        className={cn(
          "mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md border-2 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2",
          note.is_done
            ? "border-[#30d158] bg-[#30d158]"
            : "border-[var(--border)] bg-white hover:border-[#30d158]",
          toggling && "opacity-50 cursor-not-allowed"
        )}
      >
        {toggling
          ? <Loader2 size={10} className="animate-spin text-white" />
          : note.is_done
            ? <Check size={11} strokeWidth={3} className="text-white" />
            : null}
      </button>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <p className={cn("text-[13px] leading-relaxed text-slate-800 whitespace-pre-wrap break-words", note.is_done && "line-through text-slate-400")}>
          {note.content}
        </p>
        <p className="mt-1 text-[11px] text-slate-400">{formatDate(note.created_at)}</p>
      </div>

      {/* Delete */}
      <button
        onClick={onDelete}
        disabled={deleting}
        aria-label="Delete note"
        className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-slate-300 opacity-0 transition-all group-hover:opacity-100 hover:bg-red-50 hover:text-red-400 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:opacity-50"
      >
        {deleting ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} strokeWidth={2} />}
      </button>
    </div>
  );
}
