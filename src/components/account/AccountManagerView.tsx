"use client";

import { useState, useEffect, useCallback } from "react";
import { Plus, Trash2, Pencil, Check, X, Loader2, Mail, Phone, User } from "lucide-react";
import { cn } from "@/lib/utils";

type Contact = {
  id: string;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  created_at: string;
};

type Props = { clientId: string; clientName: string };

const ROLE_COLORS: Record<string, string> = {
  "Owner": "bg-[rgba(41,151,255,0.1)] text-[#2997ff] border-[rgba(41,151,255,0.2)]",
  "Manager": "bg-[rgba(48,209,88,0.1)] text-[#30d158] border-[rgba(48,209,88,0.2)]",
  "Marketing": "bg-[rgba(191,90,242,0.1)] text-[#bf5af2] border-[rgba(191,90,242,0.2)]",
  "default": "bg-[rgba(255,159,10,0.1)] text-[#ff9f0a] border-[rgba(255,159,10,0.2)]",
};

function roleColor(role: string | null) {
  if (!role) return ROLE_COLORS.default;
  return ROLE_COLORS[role] ?? ROLE_COLORS.default;
}

function getInitials(name: string) {
  return name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

const field = "w-full rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-[13px] text-slate-900 placeholder:text-slate-400 outline-none focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)] transition-all";
const lbl = "text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1";

function EmptyBlankState() {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm">
        <User size={20} className="text-slate-400" strokeWidth={1.5} />
      </div>
      <p className="text-[13px] font-medium text-slate-700">No contacts yet</p>
      <p className="mt-1 text-[12px] text-slate-400">Add team members and contacts for this client.</p>
    </div>
  );
}

type FormData = { name: string; role: string; email: string; phone: string };
const EMPTY_FORM: FormData = { name: "", role: "", email: "", phone: "" };

export default function AccountManagerView({ clientId, clientName }: Props) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormData>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/contacts`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      setContacts(j.contacts ?? []);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  function openAdd() { setEditId(null); setForm(EMPTY_FORM); setErr(null); setShowForm(true); }

  function openEdit(c: Contact) {
    setEditId(c.id);
    setForm({ name: c.name, role: c.role ?? "", email: c.email ?? "", phone: c.phone ?? "" });
    setErr(null);
    setShowForm(true);
  }

  function closeForm() { setShowForm(false); setEditId(null); setForm(EMPTY_FORM); setErr(null); }

  async function save() {
    if (!form.name.trim()) { setErr("Name is required"); return; }
    setSaving(true); setErr(null);
    try {
      const url = editId
        ? `/api/v1/clients/${clientId}/contacts/${editId}`
        : `/api/v1/clients/${clientId}/contacts`;
      const res = await fetch(url, {
        method: editId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify(form),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      if (editId) {
        setContacts((prev) => prev.map((c) => c.id === editId ? j.contact : c));
      } else {
        setContacts((prev) => [...prev, j.contact]);
      }
      closeForm();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to save"); }
    finally { setSaving(false); }
  }

  async function deleteContact(id: string) {
    setDeletingId(id);
    try {
      await fetch(`/api/v1/clients/${clientId}/contacts/${id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
      setContacts((prev) => prev.filter((c) => c.id !== id));
    } catch { /* ignore */ } finally { setDeletingId(null); }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Account Manager</h2>
          <p className="mt-1 text-[13px] text-slate-500">Team contacts and key people for {clientName}.</p>
        </div>
        <button
          onClick={openAdd}
          className="flex flex-shrink-0 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3.5 py-2 text-[12px] font-semibold text-white shadow-[0_4px_12px_rgba(41,151,255,0.25)] transition-all hover:bg-[#1579d6] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2"
        >
          <Plus size={13} strokeWidth={2.5} />
          Add contact
        </button>
      </div>

      {/* Add / Edit form */}
      {showForm && (
        <div className="mb-5 rounded-2xl border border-[rgba(41,151,255,0.25)] bg-white p-4 shadow-[0_4px_24px_rgba(41,151,255,0.08)]">
          <div className="mb-4 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-slate-900">{editId ? "Edit contact" : "New contact"}</span>
            <button onClick={closeForm} aria-label="Close form" className="rounded-lg p-1 text-slate-400 hover:text-slate-600 transition-colors">
              <X size={14} strokeWidth={2} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={lbl}>Name *</label>
              <input className={field} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Jane Smith" />
            </div>
            <div>
              <label className={lbl}>Role</label>
              <input className={field} value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))} placeholder="Owner, Manager, Marketing…" />
            </div>
            <div>
              <label className={lbl}>Email</label>
              <input type="email" className={field} value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="jane@example.com" />
            </div>
            <div>
              <label className={lbl}>Phone</label>
              <input type="tel" className={field} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="+1 555 000 0000" />
            </div>
          </div>
          {err && <p className="mt-2 text-[12px] text-red-500">{err}</p>}
          <div className="mt-4 flex items-center gap-3">
            <button
              onClick={save}
              disabled={saving}
              className="flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-[#1579d6] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2"
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
              {saving ? "Saving…" : editId ? "Save changes" : "Add contact"}
            </button>
            <button onClick={closeForm} className="text-[12px] text-slate-400 hover:text-slate-600 transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {/* List */}
      {loading ? (
        <div className="flex justify-center py-12"><Loader2 size={18} className="animate-spin text-[var(--brand)]" /></div>
      ) : contacts.length === 0 && !showForm ? (
        <EmptyBlankState />
      ) : (
        <div className="space-y-3">
          {contacts.map((c) => (
            <div
              key={c.id}
              className="flex items-start gap-4 rounded-2xl border border-[var(--border)] bg-white p-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)] transition-shadow hover:shadow-[0_4px_16px_rgba(15,23,42,0.07)]"
            >
              {/* Avatar */}
              <div className={cn("flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl text-[13px] font-bold border", roleColor(c.role))}>
                {getInitials(c.name)}
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-slate-900">{c.name}</span>
                  {c.role && (
                    <span className={cn("text-[11px] px-2 py-0.5 rounded-full border font-medium", roleColor(c.role))}>
                      {c.role}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                  {c.email && (
                    <a href={`mailto:${c.email}`} className="flex items-center gap-1.5 text-[12px] text-slate-500 hover:text-[var(--brand)] transition-colors">
                      <Mail size={11} strokeWidth={2} />
                      {c.email}
                    </a>
                  )}
                  {c.phone && (
                    <a href={`tel:${c.phone}`} className="flex items-center gap-1.5 text-[12px] text-slate-500 hover:text-[var(--brand)] transition-colors">
                      <Phone size={11} strokeWidth={2} />
                      {c.phone}
                    </a>
                  )}
                </div>
              </div>

              {/* Actions */}
              <div className="flex flex-shrink-0 items-center gap-1">
                <button
                  onClick={() => openEdit(c)}
                  aria-label={`Edit ${c.name}`}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)]"
                >
                  <Pencil size={12} strokeWidth={2} />
                </button>
                <button
                  onClick={() => deleteContact(c.id)}
                  disabled={deletingId === c.id}
                  aria-label={`Delete ${c.name}`}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:opacity-50"
                >
                  {deletingId === c.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} strokeWidth={2} />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
