"use client";

import React, { useState, useEffect, useCallback } from "react";
import { Check, Loader2, ToggleLeft, ToggleRight, FileText, Trash2, X, Plus, RefreshCw, Key, Eye, EyeOff, Zap, LogIn, Infinity, Link2, Unlink, AlertCircle, Pencil, Mail, Phone, User, ClipboardList, Settings, BookOpen, Database, Target, BarChart2, Users } from "lucide-react";
import { cn } from "@/lib/utils";

export type ClientRecord = {
  id: string; name: string; slug: string;
  system_prompt: string | null; is_active: boolean; created_at: string;
  account_manager?: string | null; marketing_assistant?: string | null;
  email_sheet_client?: string | null;
  performance_sheet_gid?: string | null;
};

type Props = { client: ClientRecord; clientIndex: number; onUpdate: (updated: ClientRecord) => void; onDelete?: (id: string) => void };

const SWATCH_COLORS = [
  "bg-[rgba(41,151,255,0.12)] text-[#2997ff] border-[rgba(41,151,255,0.2)]",
  "bg-[rgba(255,159,10,0.12)] text-[#ff9f0a] border-[rgba(255,159,10,0.2)]",
  "bg-[rgba(48,209,88,0.12)] text-[#30d158] border-[rgba(48,209,88,0.2)]",
  "bg-[rgba(191,90,242,0.12)] text-[#bf5af2] border-[rgba(191,90,242,0.2)]",
];

function getInitials(n: string) { return n.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase(); }
function toSlug(n: string) { return n.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").trim(); }
function formatDate(d: string | null) { return d ? new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : null; }
function formatDateTime(d: string | null) { return d ? new Date(d).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null; }

type Tab = "general" | "knowledge" | "pms" | "meta" | "ghl" | "performance" | "audiences" | "email";
const TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: "general",            label: "General",           icon: Settings },
  { id: "knowledge",          label: "Knowledge Base",    icon: BookOpen },
  { id: "pms",                label: "PMS Data",          icon: Database },
  { id: "meta",               label: "Meta Ads",          icon: Target },
  { id: "ghl",                label: "GoHighLevel",       icon: Zap },
  { id: "performance",        label: "Performance",       icon: BarChart2 },
  { id: "email",              label: "Email",             icon: Mail },
  { id: "audiences",          label: "Audiences",         icon: Users },
];

const field = "w-full rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-[13px] text-slate-900 placeholder:text-slate-500 outline-none focus:border-[rgba(41,151,255,0.4)] focus:ring-2 focus:ring-[rgba(41,151,255,0.12)] transition-all";
const lbl   = "text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600 block mb-1.5";
const btn   = "flex items-center gap-1.5 text-[12px] bg-[var(--brand)] hover:bg-[#1579d6] disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.35)] focus-visible:ring-offset-2";

type KDoc = { id: string; name: string; google_doc_url: string; mime_type: string | null; status: "pending"|"processing"|"ready"|"error"; error_msg?: string | null; last_modified_at: string | null; created_at: string };
type PmsCon = { id: string; provider: string; last_sync_at: string | null; sync_status: string; is_active: boolean; last_error?: string | null };

function StatusBadge({ status }: { status: string }) {
  if (status === "ready")  return <span className="text-[12px] px-2 py-0.5 rounded-full bg-[rgba(48,209,88,0.12)] text-[#30d158] border border-[rgba(48,209,88,0.2)]">ready</span>;
  if (status === "error")  return <span className="text-[12px] px-2 py-0.5 rounded-full bg-red-50 text-red-500 border border-red-200">error</span>;
  return <span className="inline-flex items-center gap-1 text-[12px] px-2 py-0.5 rounded-full bg-[rgba(41,151,255,0.1)] text-[var(--brand)] border border-[rgba(41,151,255,0.2)]"><Loader2 size={10} className="animate-spin" />{status}</span>;
}

function SheetSyncSection({ clientName, accountManager, marketingAssistant }: { clientName: string; accountManager?: string | null; marketingAssistant?: string | null }) {
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState<{ matched: string[]; unmatched: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function syncSheet() {
    setSyncing(true); setErr(null); setResult(null);
    try {
      const res = await fetch("/api/v1/admin/sync-sheet", { method: "POST", headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? "Sync failed");
      setResult(j);
    } catch (e) { setErr(e instanceof Error ? e.message : "Sync failed"); }
    finally { setSyncing(false); }
  }

  const thisClientMatched = result?.matched.some((n) => n.toLowerCase() === clientName.toLowerCase());

  return (
    <div className="pt-4 mt-2 border-t border-[var(--border)] space-y-3">
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600 mb-2">Staff Assignment</p>
        <div className="flex flex-wrap gap-2">
          {accountManager
            ? <span className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(47,102,229,0.18)] bg-[rgba(47,102,229,0.07)] px-3 py-1 text-[12px] font-medium text-slate-700"><span className="font-semibold text-slate-500">AM</span>{accountManager}</span>
            : <span className="text-[12px] text-slate-400 italic">No AM assigned</span>}
          {marketingAssistant && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(47,102,229,0.18)] bg-[rgba(47,102,229,0.07)] px-3 py-1 text-[12px] font-medium text-slate-700"><span className="font-semibold text-slate-500">MA</span>{marketingAssistant}</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <button onClick={syncSheet} disabled={syncing} className={cn(btn, "text-[12px]")}>
          {syncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} strokeWidth={2.5} />}
          {syncing ? "Syncing…" : "Sync from Google Sheet"}
        </button>
        {result && (
          <p className={cn("text-[12px] font-medium", thisClientMatched ? "text-[#30d158]" : "text-amber-500")}>
            {thisClientMatched ? "Updated." : "Not matched in sheet."} ({result.matched.length} clients updated)
          </p>
        )}
      </div>
      {err && <p className="text-[12px] text-red-500">{err}</p>}
    </div>
  );
}

function GeneralTab({ client, onUpdate, onDelete }: { client: ClientRecord; onUpdate: (c: ClientRecord) => void; onDelete?: (id: string) => void }) {
  const [name, setName] = useState(client.name);
  const [slug, setSlug] = useState(client.slug);
  const [sp, setSp]     = useState(client.system_prompt ?? "");
  const [active, setActive] = useState(client.is_active);
  const [saving, setSaving] = useState(false);
  const [err, setErr]       = useState<string | null>(null);
  const [ok, setOk]         = useState(false);
  const [confirmDelete, setConfirmDelete]     = useState(false);
  const [deleting, setDeleting]               = useState(false);
  const [deleteErr, setDeleteErr]             = useState<string | null>(null);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");

  useEffect(() => { setName(client.name); setSlug(client.slug); setSp(client.system_prompt ?? ""); setActive(client.is_active); }, [client]);

  const isDirty = name !== client.name || slug !== client.slug || sp !== (client.system_prompt ?? "") || active !== client.is_active;

  async function save() {
    if (!name.trim()) { setErr("Name is required"); return; }
    setSaving(true); setErr(null); setOk(false);
    try {
      const res = await fetch(`/api/v1/clients/${client.id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ name, slug, system_prompt: sp || null, is_active: active }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      onUpdate(json.client); setOk(true); setTimeout(() => setOk(false), 2000);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to save"); }
    finally { setSaving(false); }
  }

  async function handleDelete() {
    setDeleting(true); setDeleteErr(null);
    try {
      const res = await fetch(`/api/v1/clients/${client.id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? "Delete failed"); }
      onDelete?.(client.id);
    } catch (e) { setDeleteErr(e instanceof Error ? e.message : "Delete failed"); setDeleting(false); }
  }

  return (
    <div className="space-y-4">
      <div><label className={lbl}>Client name</label><input value={name} onChange={(e) => { setName(e.target.value); setSlug(toSlug(e.target.value)); }} className={field} /></div>
      <div className="flex items-center gap-3">
        <button type="button" aria-label={active ? "Deactivate client" : "Activate client"} onClick={() => setActive((v) => !v)} className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 rounded">
          {active ? <ToggleRight size={22} className="text-[var(--brand)]" /> : <ToggleLeft size={22} className="text-slate-300" />}
        </button>
        <span className="text-[13px] text-slate-700">Active</span>
      </div>
      {err && <p className="text-[12px] text-red-500">{err}</p>}
      <div className="flex items-center gap-3">
        <button onClick={save} disabled={saving || !isDirty} className={btn}>
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
          {saving ? "Saving…" : ok ? "Saved!" : "Save changes"}
        </button>
        {isDirty && !saving && (
          <span className="text-[12px] text-amber-500 font-medium">Unsaved changes</span>
        )}
      </div>

      {/* Staff assignments */}
      <SheetSyncSection clientName={client.name} accountManager={client.account_manager} marketingAssistant={client.marketing_assistant} />

      {/* Danger zone */}
      <div className="pt-4 mt-2 border-t border-[var(--border)]">
        <p className="text-[12px] font-semibold text-slate-500 uppercase tracking-[0.1em] mb-3">Danger zone</p>
        {!confirmDelete ? (
          <button
            onClick={() => setConfirmDelete(true)}
            className="flex items-center gap-2 px-3 py-2 rounded-xl border border-red-200 bg-red-50 text-[12px] font-medium text-red-600 hover:bg-red-100 hover:border-red-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2"
          >
            <Trash2 size={13} strokeWidth={2} /> Delete client
          </button>
        ) : (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 space-y-3">
            <p className="text-[13px] font-semibold text-red-700">Delete "{client.name}"?</p>
            <p className="text-[12px] text-red-600 leading-relaxed">This permanently deletes all conversations, PMS data, knowledge docs, and connections. This cannot be undone.</p>
            <div className="space-y-1.5">
              <label className="text-[12px] text-red-600">Type <strong>Delete {client.name}</strong> to confirm:</label>
              <input
                value={deleteConfirmName}
                onChange={(e) => setDeleteConfirmName(e.target.value)}
                placeholder={`Delete ${client.name}`}
                className="w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100 transition-all"
                disabled={deleting}
              />
            </div>
            {deleteErr && <p className="text-[12px] text-red-700 font-medium">{deleteErr}</p>}
            <div className="flex items-center gap-2">
              <button
                onClick={handleDelete}
                disabled={deleting || deleteConfirmName !== `Delete ${client.name}`}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2"
              >
                {deleting ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} strokeWidth={2.5} />}
                {deleting ? "Deleting…" : "Yes, delete permanently"}
              </button>
              <button
                onClick={() => { setConfirmDelete(false); setDeleteErr(null); setDeleteConfirmName(""); }}
                disabled={deleting}
                className="px-3 py-1.5 rounded-lg border border-red-200 text-[12px] text-red-600 hover:bg-red-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const DOC_NAME_OPTIONS = [
  "Master Brand Document",
  "Client Overall Internal Performance Data",
  "Client's Audience Assets",
  "Promotional Campaign History",
  "Email Performance",
] as const;

function KnowledgeTab({ clientId }: { clientId: string }) {
  const [docs, setDocs]         = useState<KDoc[]>([]);
  const [loading, setLoading]   = useState(true);
  const [err, setErr]           = useState<string | null>(null);
  const [url, setUrl]           = useState("");
  const [dname, setDname]       = useState("");
  const [adding, setAdding]     = useState(false);
  const [addErr, setAddErr]     = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try { const r = await fetch(`/api/v1/clients/${clientId}/knowledge`, { headers: { "X-Dashboard-Session": "1" } }); const j = await r.json(); if (!r.ok) throw new Error(j.error); setDocs(j.docs); }
    catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  // Auto-retry any stuck pending/error docs on mount
  useEffect(() => {
    const stuck = docs.some((d) => d.status === "pending" || d.status === "error");
    if (!stuck) return;
    fetch(`/api/v1/clients/${clientId}/knowledge`, { method: "PATCH", headers: { "X-Dashboard-Session": "1" } }).catch(() => {});
  }, [docs, clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll while any doc is still processing or pending
  useEffect(() => {
    const inFlight = docs.some((d) => d.status === "pending" || d.status === "processing");
    if (!inFlight) return;
    const t = setTimeout(async () => {
      const r = await fetch(`/api/v1/clients/${clientId}/knowledge`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await r.json();
      if (r.ok) setDocs(j.docs);
    }, 2500);
    return () => clearTimeout(t);
  }, [docs, clientId]);

  async function add() {
    if (!dname) { setAddErr("Please select a document name"); return; }
    if (!url.trim()) { setAddErr("Please enter a Google Drive URL"); return; }
    setAdding(true); setAddErr(null);
    try { const r = await fetch(`/api/v1/clients/${clientId}/knowledge`, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ drive_url: url.trim(), name: dname }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); setUrl(""); setDname(""); await load(); }
    catch (e) { setAddErr(e instanceof Error ? e.message : "Failed to add"); } finally { setAdding(false); }
  }

  async function del(id: string) {
    try { await fetch(`/api/v1/clients/${clientId}/knowledge/${id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } }); setDocs((p) => p.filter((d) => d.id !== id)); } catch { /* ignore */ }
  }

  return (
    <div className="space-y-5">
      <div><h3 className="text-[14px] font-semibold text-slate-900">Knowledge Documents</h3><p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Add Google Drive links. The AI uses these as its knowledge base for this client.</p></div>
      {loading ? <div className="flex justify-center py-10"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
       : err ? <p className="text-[12px] text-red-500">{err}</p>
       : <div className="space-y-2">
           {docs.length === 0 && <p className="text-[12px] text-slate-500 py-3">No documents yet.</p>}
           {docs.map((doc) => (
             <div key={doc.id} className="rounded-xl bg-[rgba(41,151,255,0.04)] border border-[var(--border)]">
               <div className="flex items-center gap-3 px-3 py-2.5">
                 <FileText size={14} className="text-[var(--brand)] flex-shrink-0" />
                 <div className="flex-1 min-w-0"><p className="text-[12px] text-slate-800 truncate font-medium">{doc.name}</p>{doc.last_modified_at && <p className="text-[12px] text-slate-500 mt-0.5">Modified {formatDate(doc.last_modified_at)}</p>}</div>
                 <StatusBadge status={doc.status} />
                 <button onClick={() => del(doc.id)} aria-label={`Delete ${doc.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-red-500 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"><Trash2 size={13} /></button>
               </div>
               {doc.status === "error" && doc.error_msg && (
                 <p className="px-3 pb-2.5 text-[12px] text-red-500 leading-relaxed">{doc.error_msg}</p>
               )}
             </div>
           ))}
         </div>}
      <div className="pt-3 border-t border-[var(--border)] space-y-3">
        <div>
          <label className={lbl}>Document name</label>
          <select value={dname} onChange={(e) => setDname(e.target.value)} className={cn(field, "appearance-none cursor-pointer")}>
            <option value="">Select a document type…</option>
            {DOC_NAME_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div><label className={lbl}>Google Drive URL</label><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/..." className={field} /></div>
        {addErr && <p className="text-[12px] text-red-500">{addErr}</p>}
        <button onClick={add} disabled={adding} className={btn}>{adding ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} strokeWidth={2.5} />}{adding ? "Adding…" : "Add document"}</button>
      </div>
    </div>
  );
}

const PMS_PROVIDERS = [
  { value: "guesty",     label: "Guesty" },
  { value: "hostaway",   label: "Hostaway" },
  { value: "lodgify",    label: "Lodgify" },
  { value: "ownerrez",   label: "OwnerRez" },
  { value: "hostfully",  label: "Hostfully" },
  { value: "igms",       label: "iGMS" },
  { value: "smoobu",     label: "Smoobu" },
  { value: "beds24",     label: "Beds24" },
  { value: "streamline", label: "Streamline" },
  { value: "liverez",    label: "LiveRez" },
  { value: "track",      label: "Track (ResortPro)" },
  { value: "custom",     label: "Custom / Other" },
] as const;
type PmsProvider = "guesty" | "hostaway" | "lodgify" | "ownerrez" | "hostfully" | "igms" | "smoobu" | "beds24" | "streamline" | "liverez" | "track" | "custom";
function credFields(p: PmsProvider): { key: string; label: string; type?: string }[] {
  switch (p) {
    case "guesty":    return [{ key: "client_id", label: "Client ID" }, { key: "client_secret", label: "Client Secret", type: "password" }];
    case "hostaway":  return [{ key: "account_id", label: "Account ID" }, { key: "client_secret", label: "API Key", type: "password" }];
    case "ownerrez":  return [{ key: "client_id", label: "Client ID" }, { key: "client_secret", label: "Client Secret", type: "password" }];
    case "hostfully": return [{ key: "api_key", label: "API Key", type: "password" }, { key: "agency_uid", label: "Agency UID" }];
    case "beds24":    return [{ key: "entry_id", label: "Entry ID" }, { key: "api_key", label: "API Key", type: "password" }];
    case "streamline":
    case "liverez":
    case "track":     return [{ key: "base_url", label: "Base URL" }, { key: "username", label: "Username" }, { key: "password", label: "Password", type: "password" }];
    case "custom":    return [{ key: "base_url", label: "Base URL" }, { key: "api_key", label: "API Key", type: "password" }];
    default:          return [{ key: "api_key", label: "API Key", type: "password" }];
  }
}

function PropertyFilterField({ clientId }: { clientId: string }) {
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);

  useEffect(() => {
    fetch(`/api/v1/clients/${clientId}`, { headers: { "X-Dashboard-Session": "1" } })
      .then(r => r.json())
      .then(j => setFilter(j.client?.pms_property_filter ?? ""))
      .catch(() => {});
  }, [clientId]);

  async function save() {
    setSaving(true);
    const r = await fetch(`/api/v1/clients/${clientId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ pms_property_filter: filter.trim() || null }),
    });
    if (r.ok) { setOk(true); setTimeout(() => setOk(false), 2000); }
    setSaving(false);
  }

  return (
    <div className="pt-3 mt-2 border-t border-[var(--border)] space-y-2">
      <div>
        <label className={lbl}>Property name filter</label>
        <p className="text-[11px] text-slate-400 mb-1.5 leading-relaxed">
          If your PMS pulls from multiple websites, enter a keyword that all your properties share (e.g. <code className="font-mono">AL (PP)</code> for Paradise Pointe). Only matching properties will show in the dashboard.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <input
          value={filter}
          onChange={e => setFilter(e.target.value)}
          placeholder="Leave blank to show all properties"
          className={cn(field, "flex-1")}
        />
        <button onClick={save} disabled={saving} className={cn(btn, "text-[12px] flex-shrink-0")}>
          {saving ? <Loader2 size={12} className="animate-spin" /> : ok ? <Check size={12} strokeWidth={2.5} /> : <Check size={12} strokeWidth={2.5} />}
          {ok ? "Saved!" : "Save"}
        </button>
      </div>
    </div>
  );
}

function PmsTab({ clientId }: { clientId: string }) {
  const [con, setCon]       = useState<PmsCon | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr]       = useState<string | null>(null);
  const [form, setForm]     = useState(false);
  const [prov, setProv]     = useState<PmsProvider>("guesty");
  const [creds, setCreds]   = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncErr, setSyncErr] = useState<string | null>(null);
  const [syncOk, setSyncOk] = useState(false);
  const [syncStalled, setSyncStalled] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await fetch(`/api/v1/clients/${clientId}/pms`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      const conn = j.connection;
      setCon(conn);
      if (!conn) { setForm(true); return; }
      if (conn.sync_status === "running") {
        // Auto-reset if running longer than Netlify's 15-min background function limit
        const ageMs = conn.last_sync_at ? Date.now() - new Date(conn.last_sync_at).getTime() : Number.POSITIVE_INFINITY;
        if (ageMs > 20 * 60 * 1000) {
          await fetch(`/api/v1/clients/${clientId}/pms`, { method: "PATCH", headers: { "X-Dashboard-Session": "1" } });
          const r2 = await fetch(`/api/v1/clients/${clientId}/pms`, { headers: { "X-Dashboard-Session": "1" } });
          const j2 = await r2.json();
          setCon(j2.connection);
        } else {
          setSyncStalled(true);
        }
      }
    }
    catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    for (const f of credFields(prov)) { if (!creds[f.key]?.trim()) { setSaveErr(`${f.label} is required`); return; } }
    setSaving(true); setSaveErr(null);
    try { const r = await fetch(`/api/v1/clients/${clientId}/pms`, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ provider: prov, credentials: creds }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); setCon(j.connection); setForm(false); setCreds({}); }
    catch (e) { setSaveErr(e instanceof Error ? e.message : "Failed to save"); } finally { setSaving(false); }
  }

  async function resetSync() {
    setSyncStalled(false); setSyncing(false); setSyncErr(null);
    await fetch(`/api/v1/clients/${clientId}/pms`, { method: "PATCH", headers: { "X-Dashboard-Session": "1" } });
    await load();
  }

  async function syncNow() {
    setSyncing(true); setSyncErr(null); setSyncOk(false); setSyncStalled(false);
    try {
      const r = await fetch("/api/v1/pms/sync", { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ tenant_id: clientId }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Sync failed");
      // Poll until sync_status leaves "running", timeout after 12 minutes (background function can run up to 15 min)
      let attempts = 0;
      const MAX_ATTEMPTS = 240; // 240 × 3s = 12 minutes
      const poll = async () => {
        attempts++;
        if (attempts > MAX_ATTEMPTS) {
          await load();
          setSyncing(false);
          setSyncStalled(true);
          return;
        }
        const pr = await fetch(`/api/v1/clients/${clientId}/pms`, { headers: { "X-Dashboard-Session": "1" } });
        const pj = await pr.json();
        const status = pj.connection?.sync_status;
        if (status === "running") {
          setTimeout(poll, 3000);
        } else {
          await load();
          setSyncing(false);
          if (status === "error") {
            setSyncErr("Sync encountered an error. Check credentials and try again.");
          } else {
            setSyncOk(true);
            setTimeout(() => setSyncOk(false), 4000);
          }
        }
      };
      setTimeout(poll, 3000);
    } catch (e) {
      setSyncErr(e instanceof Error ? e.message : "Sync failed");
      setSyncing(false);
    }
  }

  const provLabel = con ? PMS_PROVIDERS.find((p) => p.value === con.provider)?.label ?? con.provider : "";

  return (
    <div className="space-y-5">
      <div><h3 className="text-[14px] font-semibold text-slate-900">Property Management System</h3><p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Connect your PMS to give the AI access to bookings, occupancy, and revenue data. Syncs automatically every 4 hours.</p></div>
      {loading ? <div className="flex justify-center py-10"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
       : err ? <p className="text-[12px] text-red-500">{err}</p>
       : con && !form ? (
        <div className="space-y-3">
          <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold text-[var(--brand)] px-2 py-0.5 rounded-lg bg-[rgba(41,151,255,0.1)] border border-[rgba(41,151,255,0.2)]">{provLabel}</span>
                {con.is_active ? <span className="text-[12px] px-2 py-0.5 rounded-full bg-[rgba(48,209,88,0.12)] text-[#30d158] border border-[rgba(48,209,88,0.2)]">active</span> : <span className="text-[12px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">inactive</span>}
              </div>
              <span className="text-[12px] text-slate-500">{con.sync_status === "running" || syncing ? <span className="flex items-center gap-1 text-[var(--brand)]"><Loader2 size={10} className="animate-spin" />syncing</span> : con.sync_status === "error" ? <span className="text-red-500">sync error</span> : "idle"}</span>
            </div>
            <p className="text-[12px] text-slate-600">Last synced: <span className="text-slate-700">{con.last_sync_at ? formatDateTime(con.last_sync_at) : "Never"}</span></p>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={syncNow} disabled={syncing} className={cn(btn, "text-[12px]")}>
              {syncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} strokeWidth={2.5} />}
              {syncing ? "Syncing in background…" : "Sync now"}
            </button>
            <button onClick={() => setForm(true)} className="text-[12px] text-slate-500 hover:text-slate-600 underline underline-offset-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 rounded">Update credentials</button>
          </div>
          {syncOk && <p className="text-[12px] text-[#30d158] font-medium">Sync completed successfully.</p>}
          <PropertyFilterField clientId={clientId} />
          {syncErr && (
            <div className="space-y-1">
              <p className="text-[12px] text-red-500">{syncErr}</p>
              {con?.last_error && <p className="text-[11px] text-red-400 font-mono break-all">{con.last_error}</p>}
            </div>
          )}
          {syncStalled && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 space-y-1.5">
              <p className="text-[12px] text-amber-700 font-medium">Sync is running in the background — this can take several minutes for large accounts.</p>
              <button onClick={resetSync} className="text-[12px] text-amber-700 underline underline-offset-2 hover:text-amber-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 rounded">Reset sync status</button>
            </div>
          )}
        </div>
       ) : (
        <div className="space-y-4">
          {con && <button onClick={() => setForm(false)} className="flex items-center gap-1.5 text-[12px] text-slate-500 hover:text-slate-600 transition-colors"><X size={12} />Cancel</button>}
          <div><label className={lbl}>Provider</label><select value={prov} onChange={(e) => { setProv(e.target.value as PmsProvider); setCreds({}); }} className={cn(field, "appearance-none cursor-pointer")}>{PMS_PROVIDERS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></div>
          {credFields(prov).map((f) => (<div key={f.key}><label className={lbl}>{f.label}</label><input type={f.type ?? "text"} value={creds[f.key] ?? ""} onChange={(e) => setCreds((prev) => ({ ...prev, [f.key]: e.target.value }))} placeholder={`Enter ${f.label}`} className={field} /></div>))}
          {saveErr && <p className="text-[12px] text-red-500">{saveErr}</p>}
          <button onClick={save} disabled={saving} className={btn}>{saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}{saving ? "Saving…" : "Save connection"}</button>
        </div>
       )}
    </div>
  );
}

type MetaStatus = {
  connected: boolean;
  token_expires_at?: string | null;
  accounts: Array<{ id: string; name: string }>;
};
type MetaAssignment = { ad_account_id: string; account_name: string | null; last_sync_at: string | null; is_active: boolean; pixel_id?: string | null; capi_last_sent_at?: string | null } | null;

function MetaTab({ clientId }: { clientId: string }) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [status, setStatus]               = useState<MetaStatus>({ connected: false, accounts: [] });
  const [assignment, setAssignment]       = useState<MetaAssignment>(null);
  const [selectedId, setSelectedId]       = useState("");
  const [assigning, setAssigning]         = useState(false);
  const [syncing, setSyncing]             = useState(false);
  const [syncOk, setSyncOk]               = useState(false);
  const [pixelId, setPixelId]             = useState("");
  const [savingPixel, setSavingPixel]     = useState(false);
  const [pixelOk, setPixelOk]             = useState(false);
  const [capiSyncing, setCapiSyncing]     = useState(false);
  const [capiResult, setCapiResult]       = useState<string | null>(null);
  const [capiConfirmOpen, setCapiConfirmOpen] = useState(false);
  const [capiConfirmText, setCapiConfirmText] = useState("");
  const [capiResults, setCapiResults] = useState<null | {
    pixel_name: string | null;
    match_quality_score: number | null;
    last_sent: string | null;
    our_bookings: { sent: number; pending: number };
    meta_received_30d: { purchase_count: number; total_value: number };
    campaigns: Array<{ campaign_name: string; spend: number; attributed_purchases: number; attributed_revenue: number; roas: number }>;
  }>(null);
  const [capiResultsLoading, setCapiResultsLoading] = useState(false);
  const [capiPreviewing, setCapiPreviewing] = useState(false);
  const [capiPreview, setCapiPreview]     = useState<null | {
    pending_count: number;
    match_summary: { high: number; medium: number; none: number };
    pixel_id: string;
    events: Array<{
      booking_id: string; property: string; check_in: string | null;
      revenue: number | null; match_quality: string;
      guest: { name: string; email_preview: string | null; phone_preview: string | null; ghl_match: string | null };
      signals_to_send: string[];
    }>;
  }>(null);
  const [err, setErr]                     = useState<string | null>(null);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [systemToken, setSystemToken]       = useState("");
  const [savingToken, setSavingToken]       = useState(false);
  const [showPassword, setShowPassword]     = useState(false);

  const loadAll = useCallback(async () => {
    setStatusLoading(true); setErr(null);
    try {
      const [sr, ar] = await Promise.all([
        fetch("/api/v1/meta-ads/status", { headers: { "X-Dashboard-Session": "1" } }),
        fetch(`/api/v1/meta-ads/assign?tenant_id=${clientId}`, { headers: { "X-Dashboard-Session": "1" } }),
      ]);
      const [sj, aj] = await Promise.all([sr.json(), ar.json()]);
      if (sr.ok) setStatus(sj.data);
      if (ar.ok) { setAssignment(aj.data.assignment); setSelectedId(aj.data.assignment?.ad_account_id ?? ""); }
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
    finally { setStatusLoading(false); }
  }, [clientId]);

  useEffect(() => { loadAll(); }, [loadAll]);

  async function saveSystemToken() {
    if (!systemToken.trim()) return;
    setSavingToken(true); setErr(null);
    try {
      const r = await fetch("/api/v1/meta-ads/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ token: systemToken.trim() }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Invalid token");
      setSystemToken("");
      setShowTokenInput(false);
      await loadAll();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to save token"); }
    finally { setSavingToken(false); }
  }

  async function assign() {
    if (!selectedId) return;
    setAssigning(true); setErr(null);
    try {
      const accountName = status.accounts.find((a) => a.id === selectedId)?.name;
      const r = await fetch("/api/v1/meta-ads/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ tenant_id: clientId, ad_account_id: selectedId, account_name: accountName }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Failed to assign");
      setAssignment(j.data.assignment);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to assign"); }
    finally { setAssigning(false); }
  }

  async function syncNow() {
    setSyncing(true); setSyncOk(false); setErr(null);
    try {
      const r = await fetch("/api/v1/meta-ads/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ tenant_id: clientId }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Sync failed");
      setSyncOk(true);
      setTimeout(() => setSyncOk(false), 4000);
      await loadAll();
    } catch (e) { setErr(e instanceof Error ? e.message : "Sync failed"); }
    finally { setSyncing(false); }
  }

  return (
    <>
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Meta Advertising Account</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">
          One agency-level connection manages all clients. Connect once, then assign each client to their ad account.
        </p>
      </div>

      {statusLoading ? (
        <div className="flex justify-center py-10"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
      ) : (
        <>
          {/* ── Connected status banner ───────────────────────────── */}
          {status.connected && !showTokenInput && (
            <div className="rounded-2xl border bg-[rgba(48,209,88,0.06)] border-[rgba(48,209,88,0.22)] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex items-center justify-center w-9 h-9 rounded-xl flex-shrink-0 bg-[rgba(48,209,88,0.15)]">
                <Infinity size={16} className="text-[#30d158]" strokeWidth={2} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[12px] font-semibold text-slate-800">System User Token</span>
                  <span className="text-[12px] font-semibold px-2 py-0.5 rounded-full border bg-[rgba(48,209,88,0.12)] text-[#30d158] border-[rgba(48,209,88,0.2)]">connected</span>
                </div>
                <p className="text-[12px] text-slate-500 mt-0.5">Permanent · never expires · covers all assigned ad accounts</p>
              </div>
              <button
                onClick={() => setShowTokenInput(true)}
                className="text-[12px] text-slate-500 hover:text-slate-700 transition-colors whitespace-nowrap flex-shrink-0 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 rounded"
              >
                Change
              </button>
            </div>
          )}

          {/* ── System token form (not connected, or changing) ── */}
          {(!status.connected || showTokenInput) && (
            <div className="space-y-3">
              {showTokenInput && status.connected && (
                <div className="flex items-center justify-end">
                  <button
                    onClick={() => { setShowTokenInput(false); setSystemToken(""); setErr(null); }}
                    className="flex items-center gap-1 text-[12px] text-slate-500 hover:text-slate-600 transition-colors"
                  >
                    <X size={12} /> Cancel
                  </button>
                </div>
              )}

              <div className="bg-white border-2 border-[rgba(41,151,255,0.25)] rounded-2xl p-4 space-y-4 shadow-[0_4px_20px_rgba(41,151,255,0.08)]">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[rgba(41,151,255,0.1)] flex items-center justify-center flex-shrink-0">
                    <Key size={16} className="text-[var(--brand)]" strokeWidth={2} />
                  </div>
                  <div>
                    <p className="text-[13px] font-semibold text-slate-800">System User Token</p>
                    <p className="text-[12px] text-slate-500">Permanent · covers all assigned ad accounts</p>
                  </div>
                </div>

                <div className="bg-[rgba(41,151,255,0.04)] border border-[rgba(41,151,255,0.14)] rounded-xl px-3 py-2.5">
                  <p className="text-[12px] text-slate-600 leading-relaxed">
                    Generate this token in <strong className="text-slate-700">Meta Business Manager → System Users → Generate Token</strong>. Assign the system user to each client's ad account first.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className={lbl}>Access token</label>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      value={systemToken}
                      onChange={(e) => setSystemToken(e.target.value)}
                      placeholder="EAABwzL..."
                      className={cn(field, "pr-10 font-mono text-[12px]")}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Hide token" : "Show token"}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2"
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <button
                  onClick={saveSystemToken}
                  disabled={savingToken || !systemToken.trim()}
                  className={cn(btn, "w-full sm:w-auto justify-center")}
                >
                  {savingToken ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
                  {savingToken ? "Validating…" : "Save token"}
                </button>
              </div>
            </div>
          )}

          {/* ── Ad account assignment ─────────────────────────────── */}
          {status.connected && !showTokenInput && (
            <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-slate-700">Client Ad Account</span>
                {assignment && (
                  <button
                    onClick={() => setAssignment(null)}
                    className="text-[12px] text-slate-500 hover:text-slate-600 transition-colors underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 rounded"
                  >
                    Change
                  </button>
                )}
              </div>

              {assignment ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[12px] font-semibold text-[var(--brand)] px-2.5 py-1 rounded-lg bg-[rgba(41,151,255,0.08)] border border-[rgba(41,151,255,0.2)]">
                      {assignment.account_name ?? `act_${assignment.ad_account_id}`}
                    </span>
                    <span className="text-[12px] text-slate-500 font-mono">act_{assignment.ad_account_id}</span>
                  </div>
                  {assignment.last_sync_at && (
                    <p className="text-[12px] text-slate-500">Last synced: {formatDateTime(assignment.last_sync_at)}</p>
                  )}
                  <button onClick={syncNow} disabled={syncing} className={cn(btn, "w-full sm:w-auto justify-center sm:justify-start")}>
                    {syncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} strokeWidth={2.5} />}
                    {syncing ? "Syncing…" : "Sync now"}
                  </button>
                  {syncOk && (
                    <div className="flex items-center gap-1.5 text-[12px] text-[#30d158] font-medium">
                      <Check size={13} strokeWidth={2.5} /> Sync completed successfully.
                    </div>
                  )}

                  {/* Conversions API */}
                  <div className="pt-3 mt-2 border-t border-[var(--border)] space-y-3">
                    <div>
                      <p className="text-[12px] font-semibold text-slate-700">Meta Conversions API (CAPI)</p>
                      <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">Send confirmed bookings from the PMS directly to your Meta Pixel to improve ad attribution and ROAS accuracy.</p>
                    </div>
                    <div>
                      <label className={lbl}>Pixel ID</label>
                      <div className="flex gap-2">
                        <input
                          value={pixelId || assignment.pixel_id || ""}
                          onChange={(e) => setPixelId(e.target.value)}
                          placeholder="e.g. 1234567890"
                          className={cn(field, "flex-1")}
                        />
                        <button
                          onClick={async () => {
                            const pid = pixelId || assignment.pixel_id || "";
                            if (!pid) return;
                            setSavingPixel(true);
                            const r = await fetch(`/api/v1/meta-ads/assign`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
                              body: JSON.stringify({ tenant_id: clientId, ad_account_id: assignment.ad_account_id, pixel_id: pid }),
                            });
                            if (r.ok) { setPixelOk(true); setAssignment((prev) => prev ? { ...prev, pixel_id: pid } : prev); setTimeout(() => setPixelOk(false), 2000); }
                            setSavingPixel(false);
                          }}
                          disabled={savingPixel}
                          className={cn(btn, "text-[12px] flex-shrink-0")}
                        >
                          {savingPixel ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
                          {pixelOk ? "Saved!" : "Save"}
                        </button>
                      </div>
                    </div>
                    {(assignment.pixel_id || pixelId) && (
                      <div className="space-y-3">
                        <div className="flex items-center gap-3 flex-wrap">
                          <button
                            onClick={async () => {
                              setCapiPreviewing(true); setCapiPreview(null); setCapiResult(null);
                              const r = await fetch(`/api/v1/clients/${clientId}/meta-capi/preview`, { headers: { "X-Dashboard-Session": "1" } });
                              const j = await r.json();
                              if (r.ok) setCapiPreview(j);
                              else setCapiResult(`Error: ${j.error}`);
                              setCapiPreviewing(false);
                            }}
                            disabled={capiPreviewing || capiSyncing}
                            className={cn(btn, "text-[12px] bg-slate-700 hover:bg-slate-900")}
                          >
                            {capiPreviewing ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} strokeWidth={2} />}
                            {capiPreviewing ? "Loading…" : "Preview before sending"}
                          </button>
                          <button
                            onClick={() => { setCapiConfirmOpen(true); setCapiConfirmText(""); }}
                            disabled={capiSyncing || capiPreviewing}
                            className={cn(btn, "text-[12px]")}
                          >
                            <RefreshCw size={12} strokeWidth={2.5} />
                            Send to Meta
                          </button>
                          {assignment.capi_last_sent_at && <span className="text-[11px] text-slate-400">Last sent: {formatDateTime(assignment.capi_last_sent_at)}</span>}
                        </div>

                        {/* Preview panel */}
                        {capiPreview && (
                          <div className="rounded-2xl border border-[var(--border)] bg-white shadow-[0_4px_16px_rgba(15,23,42,0.04)] overflow-hidden">
                            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)] bg-[#f8faff]">
                              <div>
                                <p className="text-[13px] font-semibold text-slate-800">{capiPreview.pending_count} bookings ready to send</p>
                                <div className="flex gap-3 mt-1">
                                  <span className="text-[11px] text-[#30d158] font-medium">● {capiPreview.match_summary.high} high quality</span>
                                  <span className="text-[11px] text-amber-500 font-medium">● {capiPreview.match_summary.medium} medium</span>
                                  <span className="text-[11px] text-slate-400">● {capiPreview.match_summary.none} no match</span>
                                </div>
                              </div>
                              <button onClick={() => setCapiPreview(null)} className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
                            </div>
                            <div className="max-h-[320px] overflow-y-auto divide-y divide-[var(--border)]">
                              {capiPreview.events.map((ev) => (
                                <div key={ev.booking_id} className="px-4 py-3 flex items-start gap-3">
                                  <span className={cn("mt-0.5 flex-shrink-0 h-2 w-2 rounded-full",
                                    ev.match_quality === "high" ? "bg-[#30d158]" : ev.match_quality === "medium" ? "bg-amber-400" : "bg-slate-300"
                                  )} />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-[12px] font-semibold text-slate-800 truncate">{ev.property || ev.booking_id}</span>
                                      <span className="text-[11px] text-slate-500">{ev.check_in}</span>
                                      <span className="text-[12px] font-medium text-slate-700">${Math.round(ev.revenue ?? 0).toLocaleString()}</span>
                                    </div>
                                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                                      <span className="text-[11px] text-slate-500">{ev.guest.name}</span>
                                      {ev.guest.email_preview && <span className="text-[11px] font-mono bg-[rgba(47,102,229,0.06)] text-[var(--brand)] px-1.5 py-0.5 rounded">{ev.guest.email_preview}</span>}
                                      {ev.guest.phone_preview && <span className="text-[11px] font-mono bg-[rgba(47,102,229,0.06)] text-[var(--brand)] px-1.5 py-0.5 rounded">{ev.guest.phone_preview}</span>}
                                      {ev.guest.ghl_match && <span className="text-[11px] text-slate-400">via GHL {ev.guest.ghl_match}</span>}
                                    </div>
                                  </div>
                                  <div className="flex-shrink-0 flex gap-1">
                                    {ev.signals_to_send.map(s => (
                                      <span key={s} className="text-[10px] px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[var(--brand)] font-mono">{s}</span>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                            {capiPreview.pending_count === 0 && (
                              <p className="px-4 py-6 text-center text-[12px] text-slate-400">No unsent bookings — all caught up.</p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {capiResult && <p className={cn("text-[12px] font-medium", capiResult.startsWith("✓") ? "text-[#30d158]" : "text-red-500")}>{capiResult}</p>}

                    {/* Attribution Results */}
                    <div className="pt-2">
                      <button
                        onClick={async () => {
                          setCapiResultsLoading(true); setCapiResults(null);
                          const r = await fetch(`/api/v1/clients/${clientId}/meta-capi/results`, { headers: { "X-Dashboard-Session": "1" } });
                          const text = await r.text();
                          let j: Record<string, unknown> = {};
                          try { j = JSON.parse(text); } catch { j = { error: text || "Empty response" }; }
                          if (r.ok && !j.error) setCapiResults(j as typeof capiResults);
                          else setCapiResult(`Error loading results: ${j.error ?? `HTTP ${r.status}`}`);
                          setCapiResultsLoading(false);
                        }}
                        disabled={capiResultsLoading}
                        className="text-[12px] text-[var(--brand)] hover:underline font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {capiResultsLoading ? <Loader2 size={11} className="animate-spin" /> : <BarChart2 size={11} strokeWidth={2} />}
                        {capiResultsLoading ? "Loading results…" : "View attribution results from Meta"}
                      </button>
                    </div>

                    {capiResults && (
                      <div className="rounded-2xl border border-[var(--border)] bg-white shadow-[0_4px_16px_rgba(15,23,42,0.04)] overflow-hidden">
                        {/* Header stats */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 border-b border-[var(--border)]">
                          {[
                            { label: "Bookings sent", value: String(capiResults.our_bookings.sent), sub: `${capiResults.our_bookings.pending} pending` },
                            { label: "Meta received (30d)", value: String(capiResults.meta_received_30d.purchase_count), sub: `$${Math.round(capiResults.meta_received_30d.total_value).toLocaleString()} value` },
                            {
                              label: "Match quality",
                              value: capiResults.match_quality_score != null ? `${capiResults.match_quality_score}/10` : "—",
                              sub: capiResults.match_quality_score != null
                                ? capiResults.match_quality_score >= 7 ? "Strong" : capiResults.match_quality_score >= 4 ? "Fair" : "Weak"
                                : "Not available",
                            },
                            { label: "Pixel", value: capiResults.pixel_name ?? "—", sub: "connected" },
                          ].map((s) => (
                            <div key={s.label} className="px-4 py-3 border-r border-[var(--border)] last:border-r-0">
                              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{s.label}</p>
                              <p className="text-[16px] font-semibold text-slate-900 mt-1 truncate">{s.value}</p>
                              <p className="text-[11px] text-slate-400 mt-0.5">{s.sub}</p>
                            </div>
                          ))}
                        </div>

                        {/* Campaign breakdown */}
                        {capiResults.campaigns.length > 0 ? (
                          <div>
                            <p className="px-4 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">Campaigns — last 30 days</p>
                            <div className="divide-y divide-[var(--border)]">
                              {capiResults.campaigns.map((c) => (
                                <div key={c.campaign_name} className="grid grid-cols-[1fr_64px_64px_72px] items-center px-4 py-2.5 text-[12px]">
                                  <span className="text-slate-800 font-medium truncate pr-3">{c.campaign_name}</span>
                                  <span className="text-slate-500 text-right">${c.spend.toFixed(0)}<span className="text-[10px] text-slate-400 ml-0.5">spend</span></span>
                                  <span className="text-slate-500 text-right">{c.attributed_purchases}<span className="text-[10px] text-slate-400 ml-0.5">conv</span></span>
                                  <span className={cn("text-right font-semibold", c.roas >= 3 ? "text-[#30d158]" : c.roas >= 1.5 ? "text-amber-500" : "text-red-500")}>
                                    {c.roas.toFixed(2)}x
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <p className="px-4 py-4 text-[12px] text-slate-400">No campaign data found for the last 30 days.</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {status.accounts.length > 0 ? (
                    <>
                      <p className="text-[12px] text-slate-500">Select which ad account belongs to this client:</p>
                      <select
                        value={selectedId}
                        onChange={(e) => setSelectedId(e.target.value)}
                        className={cn(field, "appearance-none cursor-pointer")}
                      >
                        <option value="">— select an ad account —</option>
                        {status.accounts.map((a) => (
                          <option key={a.id} value={a.id}>{a.name} (act_{a.id})</option>
                        ))}
                      </select>
                      <button onClick={assign} disabled={assigning || !selectedId} className={cn(btn, "w-full sm:w-auto justify-center sm:justify-start")}>
                        {assigning ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
                        {assigning ? "Assigning…" : "Assign account"}
                      </button>
                    </>
                  ) : (
                    <div className="rounded-xl bg-slate-50 border border-[var(--border)] px-3 py-3">
                      <p className="text-[12px] text-slate-500 leading-relaxed">
                        No ad accounts found. Make sure the system user has been assigned ad accounts in Meta Business Manager, then reconnect.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {err && (
            <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2.5">
              <X size={13} className="text-red-400 flex-shrink-0 mt-0.5" />
              <p className="text-[12px] text-red-600">{err}</p>
            </div>
          )}
        </>
      )}
    </div>

    {/* CAPI send confirmation modal */}
    {capiConfirmOpen && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) { setCapiConfirmOpen(false); setCapiConfirmText(""); } }}>
        <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => { setCapiConfirmOpen(false); setCapiConfirmText(""); }} />
        <div className="relative w-full max-w-sm bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.2)] border border-[var(--border)] p-6 space-y-4">
          <div className="space-y-1">
            <p className="text-[15px] font-semibold text-slate-900">Send bookings to Meta?</p>
            <p className="text-[12px] text-slate-500 leading-relaxed">
              This sends confirmed PMS bookings as Purchase events to Meta Pixel <span className="font-mono text-slate-700">{assignment?.pixel_id}</span>. Events cannot be deleted after sending.
            </p>
          </div>
          <div className="rounded-xl border border-[rgba(255,159,10,0.3)] bg-[rgba(255,159,10,0.06)] px-3 py-2.5">
            <p className="text-[12px] text-amber-700">Use the Preview first to verify the bookings and contact data look correct before proceeding.</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-[12px] font-semibold text-slate-600 block">Type <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-800">SEND</span> to confirm</label>
            <input
              autoFocus
              value={capiConfirmText}
              onChange={(e) => setCapiConfirmText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && capiConfirmText === "SEND") {
                setCapiConfirmOpen(false);
                setCapiSyncing(true); setCapiResult(null); setCapiPreview(null);
                fetch(`/api/v1/clients/${clientId}/meta-capi/sync`, { method: "POST", headers: { "X-Dashboard-Session": "1" } })
                  .then(r => r.json()).then(j => {
                    setCapiResult(j.sent != null ? `✓ ${j.sent} booking events sent to Meta.` : `Error: ${j.error}`);
                  }).finally(() => setCapiSyncing(false));
              }}}
              placeholder="SEND"
              className="w-full rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13px] font-mono text-slate-900 outline-none focus:border-[rgba(47,102,229,0.5)] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all"
            />
          </div>
          <div className="flex gap-3">
            <button onClick={() => { setCapiConfirmOpen(false); setCapiConfirmText(""); }} className="flex-1 py-2 rounded-xl border border-[var(--border)] text-[13px] text-slate-600 hover:bg-slate-50 transition-colors">
              Cancel
            </button>
            <button
              disabled={capiConfirmText !== "SEND"}
              onClick={() => {
                setCapiConfirmOpen(false); setCapiConfirmText("");
                setCapiSyncing(true); setCapiResult(null); setCapiPreview(null);
                fetch(`/api/v1/clients/${clientId}/meta-capi/sync`, { method: "POST", headers: { "X-Dashboard-Session": "1" } })
                  .then(r => r.json()).then(j => {
                    setCapiResult(j.sent != null ? `✓ ${j.sent} booking events sent to Meta.` : `Error: ${j.error}`);
                  }).finally(() => setCapiSyncing(false));
              }}
              className="flex-1 py-2 rounded-xl bg-[var(--brand)] text-white text-[13px] font-semibold hover:bg-[#1f54cf] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {capiSyncing ? <Loader2 size={13} className="animate-spin mx-auto" /> : "Confirm send"}
            </button>
          </div>
        </div>
      </div>
    )}
  </>
  );
}

type GhlConn = { id: string; location_id: string; location_name: string | null; is_active: boolean; updated_at: string; last_error?: string | null; last_checked_at?: string | null };


function GhlTab({ clientId, clientName }: { clientId: string; clientName: string }) {
  const [loading, setLoading]       = useState(true);
  const [conn, setConn]             = useState<GhlConn | null>(null);
  const [locationId, setLocationId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [locationName, setLocationName] = useState(clientName);
  const [showToken, setShowToken]   = useState(false);
  const [saving, setSaving]         = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [ghlSyncing, setGhlSyncing] = useState(false);
  const [ghlSyncResult, setGhlSyncResult] = useState<string | null>(null);
  const [err, setErr]               = useState<string | null>(null);
  const [ok, setOk]                 = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await fetch(`/api/v1/ghl?tenant_id=${clientId}`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed to load");
      setConn(j.connection ?? null);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to load"); }
    finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!locationId.trim()) { setErr("Location ID is required"); return; }
    if (!accessToken.trim()) { setErr("Access token is required"); return; }
    setSaving(true); setErr(null); setOk(false);
    try {
      const r = await fetch(`/api/v1/ghl?tenant_id=${clientId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ location_id: locationId, access_token: accessToken, location_name: locationName || undefined }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed to connect");
      setConn(j.connection ?? null); setOk(true); setLocationId(""); setAccessToken(""); setLocationName(clientName);
      setTimeout(() => setOk(false), 3000);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to connect"); }
    finally { setSaving(false); }
  }

  async function disconnect() {
    setDisconnecting(true); setErr(null);
    try {
      await fetch(`/api/v1/ghl?tenant_id=${clientId}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
      setConn(null);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to disconnect"); }
    finally { setDisconnecting(false); }
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">GoHighLevel CRM</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">
          Connect a GoHighLevel sub-account so the AI can look up contacts, conversations, opportunities, appointments, and more via the GoHighLevel MCP server.
        </p>
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
      ) : conn ? (
        <div className="space-y-4">
          <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-600">GoHighLevel Sub-Account</span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[rgba(48,209,88,0.12)] text-[#30d158] border border-[rgba(48,209,88,0.2)]">connected</span>
            </div>
            {conn.location_name && (
              <p className="text-[13px] font-medium text-slate-800">{conn.location_name}</p>
            )}
            <p className="text-[12px] text-slate-500">Location ID: <span className="font-mono text-slate-700">{conn.location_id}</span></p>
            <p className="text-[11px] text-slate-400">Connected: {formatDateTime(conn.updated_at)} · Token does not expire</p>

            <div className="pt-1 flex items-center gap-4 flex-wrap">
              <button
                onClick={async () => {
                  setGhlSyncing(true); setGhlSyncResult(null);
                  try {
                    const res = await fetch(`/api/v1/clients/${clientId}/ghl/sync`, { method: "POST", headers: { "X-Dashboard-Session": "1" } });
                    const text = await res.text();
                    let j: { error?: string; synced?: { contacts: number }; message?: string; partial?: boolean } = {};
                    try { j = JSON.parse(text); } catch { throw new Error(res.ok ? "Sync timed out — try again" : "Sync failed"); }
                    if (!res.ok) throw new Error(j.error ?? "Sync failed");
                    setGhlSyncResult(`✓ ${j.message ?? `${j.synced?.contacts ?? 0} contacts synced`}`);
                  } catch (e) { setGhlSyncResult(`Error: ${e instanceof Error ? e.message : "Sync failed"}`); }
                  finally { setGhlSyncing(false); }
                }}
                disabled={ghlSyncing}
                className={cn(btn, "text-[12px]")}
              >
                {ghlSyncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} strokeWidth={2.5} />}
                {ghlSyncing ? "Syncing…" : "Sync GHL data"}
              </button>
              <button
                onClick={disconnect}
                disabled={disconnecting}
                className="flex items-center gap-1.5 text-[12px] text-red-500 hover:text-red-700 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 rounded"
              >
                {disconnecting ? <Loader2 size={12} className="animate-spin" /> : <Unlink size={12} />}
                {disconnecting ? "Disconnecting…" : "Disconnect"}
              </button>
            </div>
            {ghlSyncResult && (
              <p className={cn("text-[12px] font-medium", ghlSyncResult.startsWith("✓") ? "text-[#30d158]" : "text-red-500")}>{ghlSyncResult}</p>
            )}
          </div>

          <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-2 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
            <p className="text-[12px] font-semibold text-slate-600 mb-1">Available via AI</p>
            {[
              "Contacts — create, search, update, tag",
              "Conversations — search and send messages",
              "Opportunities — pipeline and stage management",
              "Appointments — calendar events and notes",
              "Payments — orders and transactions",
            ].map((cap) => (
              <div key={cap} className="flex items-start gap-2">
                <Check size={13} className="text-[#30d158] flex-shrink-0 mt-0.5" strokeWidth={2.5} />
                <span className="text-[12px] text-slate-700">{cap}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-4 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
          <div>
            <p className="text-[12px] font-semibold text-slate-600 mb-1">How to connect</p>
            <ol className="space-y-1 text-[12px] text-slate-500 list-decimal list-inside leading-relaxed">
              <li>In GoHighLevel → Settings → Private Integrations → create a new integration</li>
              <li>Select scopes: contacts, conversations, opportunities, calendars, payments</li>
              <li>Copy the token and your sub-account Location ID below</li>
            </ol>
          </div>

          <div className="space-y-3">
            <div>
              <label className={lbl}>Location name <span className="font-normal normal-case text-slate-400">(optional)</span></label>
              <input
                type="text"
                value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                placeholder="e.g. Sunrise Beach Villas"
                className={field}
              />
            </div>
            <div>
              <label className={lbl}>Location ID</label>
              <input
                type="text"
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
                placeholder="e.g. abc123XYZ"
                className={field}
              />
            </div>
            <div>
              <label className={lbl}>Private Integration Token</label>
              <div className="relative">
                <input
                  type={showToken ? "text" : "password"}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="eyJ…"
                  className={cn(field, "pr-10")}
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? "Hide token" : "Show token"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)] focus-visible:ring-offset-2 rounded"
                  tabIndex={-1}
                >
                  {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          </div>

          {err && <p className="text-[12px] text-red-600">{err}</p>}
          {ok  && <p className="text-[12px] text-[#30d158] font-medium">Connected successfully.</p>}

          <button
            onClick={save}
            disabled={saving || !locationId.trim() || !accessToken.trim()}
            className={cn(btn, "w-full sm:w-auto justify-center")}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
            {saving ? "Verifying…" : "Connect GoHighLevel"}
          </button>
        </div>
      )}
    </div>
  );
}

type PerfStatus = {
  pms: { connected: boolean; has_metrics: boolean; provider: string | null; last_sync_at: string | null };
  meta: { connected: boolean; has_insights: boolean; account_name: string | null; last_sync_at: string | null };
} | null;

function PerformanceTab({ clientId, currentSheetGid }: { clientId: string; currentSheetGid?: string | null }) {
  const [sheetName, setSheetName] = useState(currentSheetGid ?? "");
  const [options, setOptions] = useState<{ name: string; am: string }[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok2, setOk2] = useState(false);

  useEffect(() => {
    fetch("/api/v1/admin/performance-sheets", { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json())
      .then((j) => setOptions(j.clients ?? []))
      .catch(() => {})
      .finally(() => setLoadingOptions(false));
  }, []);

  async function save() {
    if (!sheetName.trim()) return;
    setSaving(true); setErr(null); setSyncResult(null);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ performance_sheet_gid: sheetName.trim() }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      setSyncing(true);
      const syncRes = await fetch("/api/v1/admin/sync-performance", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ tenant_id: clientId }),
      });
      const syncJ = await syncRes.json();
      if (!syncRes.ok) throw new Error(syncJ.error ?? "Sync failed");
      const result = syncJ.results?.[0];
      const rows = result?.rows ?? syncJ.totalInserted ?? 0;
      if (result?.error) throw new Error(result.error);
      setSyncResult(`✓ ${rows} months synced`);
      setOk2(true);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
    finally { setSaving(false); setSyncing(false); }
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Performance Data</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">
          Select which tab in the HiddenGem performance spreadsheet belongs to this client. Data syncs automatically every 4 hours.
        </p>
      </div>

      <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
        <label className={lbl}>Client sheet</label>
        {loadingOptions ? (
          <div className="flex items-center gap-2 text-[12px] text-slate-400"><Loader2 size={12} className="animate-spin" />Loading sheet clients…</div>
        ) : (
          <select value={sheetName} onChange={(e) => setSheetName(e.target.value)} className={cn(field, "appearance-none cursor-pointer")}>
            <option value="">— select a sheet tab —</option>
            {options.map((o) => (
              <option key={o.name} value={o.name}>{o.name} {o.am ? `(AM: ${o.am})` : ""}</option>
            ))}
          </select>
        )}
        {err && <p className="text-[12px] text-red-500">{err}</p>}
        {syncResult && <p className="text-[12px] font-medium text-[#30d158]">{syncResult}</p>}
        <button onClick={save} disabled={saving || syncing || !sheetName.trim() || loadingOptions} className={cn(btn, "text-[12px]")}>
          {(saving || syncing) ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
          {saving ? "Saving…" : syncing ? "Syncing data…" : ok2 ? "Saved!" : "Save & sync"}
        </button>
      </div>
    </div>
  );
}

// Legacy status-only tab (kept for reference, replaced above)
function _PerformanceTabLegacy({ clientId }: { clientId: string }) {
  const [status, setStatus] = useState<PerfStatus>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/v1/performance/status?clientId=${clientId}`, { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json())
      .then((j) => setStatus(j.data ?? null))
      .catch(() => setStatus(null))
      .finally(() => setLoading(false));
  }, [clientId]);

  const pmsOk   = status?.pms.connected && status.pms.has_metrics;
  const pmsSoon = status?.pms.connected && !status.pms.has_metrics;
  const metaOk  = status?.meta.connected && status.meta.has_insights;
  const metaSoon = status?.meta.connected && !status.meta.has_insights;

  const metrics: { label: string; desc: string; available: boolean; pending: boolean; hint: string }[] = [
    { label: "Occupancy rate",          desc: "from PMS bookings",             available: !!pmsOk,  pending: !!pmsSoon,  hint: "Connect PMS Data" },
    { label: "Average daily rate (ADR)", desc: "from PMS revenue",             available: !!pmsOk,  pending: !!pmsSoon,  hint: "Connect PMS Data" },
    { label: "RevPAR",                  desc: "calculated from occupancy × ADR", available: !!pmsOk, pending: !!pmsSoon, hint: "Connect PMS Data" },
    { label: "ROAS",                    desc: "from Meta Ads spend vs revenue", available: !!metaOk, pending: !!metaSoon, hint: "Connect Meta Ads" },
    { label: "CTR & CPM",               desc: "from Meta Ads insights",         available: !!metaOk, pending: !!metaSoon, hint: "Connect Meta Ads" },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Performance Data</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Metrics are automatically calculated from connected PMS and Meta Ads data.</p>
      </div>

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
      ) : (
        <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
          {metrics.map(({ label, desc, available, pending, hint }) => (
            <div key={label} className="flex items-start gap-2.5">
              {available ? (
                <Check size={14} className="text-[#30d158] flex-shrink-0 mt-0.5" strokeWidth={2.5} />
              ) : pending ? (
                <Loader2 size={14} className="text-[var(--brand)] flex-shrink-0 mt-0.5 animate-spin" />
              ) : (
                <AlertCircle size={14} className="text-slate-300 flex-shrink-0 mt-0.5" strokeWidth={2} />
              )}
              <div>
                <span className={cn("text-[12px] font-medium", available ? "text-slate-800" : "text-slate-400")}>{label}</span>
                <span className={cn("text-[12px]", available ? "text-slate-500" : "text-slate-400")}> — {desc}</span>
                {!available && !pending && (
                  <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-400 border border-slate-200">{hint}</span>
                )}
                {pending && (
                  <span className="ml-2 text-[11px] text-[var(--brand)]">syncing…</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {status && (
        <div className="space-y-1.5">
          {status.pms.connected && status.pms.last_sync_at && (
            <p className="text-[11px] text-slate-400">PMS last synced: {formatDateTime(status.pms.last_sync_at)}</p>
          )}
          {status.meta.connected && status.meta.last_sync_at && (
            <p className="text-[11px] text-slate-400">Meta last synced: {formatDateTime(status.meta.last_sync_at)}</p>
          )}
          {(!status.pms.connected || !status.meta.connected) && (
            <p className="text-[12px] text-slate-500 leading-relaxed">Data refreshes every 2–4 hours once PMS and Meta Ads are connected.</p>
          )}
        </div>
      )}
    </div>
  );
}

type Contact = { id: string; name: string; role: string | null; email: string | null; phone: string | null };
type ContactForm = { name: string; role: string; email: string; phone: string };
const EMPTY_CONTACT: ContactForm = { name: "", role: "", email: "", phone: "" };

function AccountManagerTab({ clientId }: { clientId: string }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ContactForm>(EMPTY_CONTACT);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/v1/clients/${clientId}/contacts`, { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json()).then((j) => setContacts(j.contacts ?? []))
      .catch(() => {}).finally(() => setLoading(false));
  }, [clientId]);

  function openAdd() { setEditId(null); setForm(EMPTY_CONTACT); setErr(null); setShowForm(true); }
  function openEdit(c: Contact) { setEditId(c.id); setForm({ name: c.name, role: c.role ?? "", email: c.email ?? "", phone: c.phone ?? "" }); setErr(null); setShowForm(true); }
  function closeForm() { setShowForm(false); setEditId(null); setForm(EMPTY_CONTACT); setErr(null); }

  async function save() {
    if (!form.name.trim()) { setErr("Name is required"); return; }
    setSaving(true); setErr(null);
    try {
      const url = editId ? `/api/v1/clients/${clientId}/contacts/${editId}` : `/api/v1/clients/${clientId}/contacts`;
      const res = await fetch(url, { method: editId ? "PUT" : "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify(form) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      setContacts((prev) => editId ? prev.map((c) => c.id === editId ? j.contact : c) : [...prev, j.contact]);
      closeForm();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to save"); }
    finally { setSaving(false); }
  }

  async function del(id: string) {
    setDeletingId(id);
    await fetch(`/api/v1/clients/${clientId}/contacts/${id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
    setContacts((prev) => prev.filter((c) => c.id !== id));
    setDeletingId(null);
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Account Manager</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Team contacts and key people for this client. These appear as quick-reference pills in the sidebar.</p>
      </div>

      {/* Add / Edit form */}
      {showForm && (
        <div className="bg-white border border-[rgba(41,151,255,0.25)] rounded-2xl p-4 shadow-[0_4px_16px_rgba(41,151,255,0.08)] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-slate-900">{editId ? "Edit contact" : "New contact"}</span>
            <button onClick={closeForm} className="text-slate-400 hover:text-slate-600 transition-colors"><X size={14} /></button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div><label className={lbl}>Name *</label><input className={field} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Jane Smith" /></div>
            <div><label className={lbl}>Role</label><input className={field} value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))} placeholder="Account Manager, Owner…" /></div>
            <div><label className={lbl}>Email</label><input type="email" className={field} value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="jane@example.com" /></div>
            <div><label className={lbl}>Phone</label><input type="tel" className={field} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="+1 555 000 0000" /></div>
          </div>
          {err && <p className="text-[12px] text-red-500">{err}</p>}
          <div className="flex items-center gap-3 pt-1">
            <button onClick={save} disabled={saving} className={cn(btn, "text-[12px]")}>{saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}{saving ? "Saving…" : editId ? "Save changes" : "Add contact"}</button>
            <button onClick={closeForm} className="text-[12px] text-slate-400 hover:text-slate-600 transition-colors underline underline-offset-2">Cancel</button>
          </div>
        </div>
      )}

      {/* Contacts list */}
      {loading ? (
        <div className="flex justify-center py-8"><Loader2 size={18} className="animate-spin text-[var(--brand)]" /></div>
      ) : contacts.length === 0 && !showForm ? (
        <div className="bg-white border border-[var(--border)] rounded-2xl p-6 shadow-[0_4px_16px_rgba(15,23,42,0.04)] text-center">
          <User size={22} className="text-slate-300 mx-auto mb-2" strokeWidth={1.5} />
          <p className="text-[12px] text-slate-500">No contacts yet. Add the first one.</p>
        </div>
      ) : (
        <div className="bg-white border border-[var(--border)] rounded-2xl shadow-[0_4px_16px_rgba(15,23,42,0.04)] divide-y divide-[var(--border)]">
          {contacts.map((c) => (
            <div key={c.id} className="flex items-start gap-3 p-3.5">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                  <span className="text-[13px] font-semibold text-slate-900">{c.name}</span>
                  {c.role && <span className="text-[11px] px-2 py-0.5 rounded-full bg-[rgba(41,151,255,0.1)] text-[var(--brand)] border border-[rgba(41,151,255,0.2)] font-medium">{c.role}</span>}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {c.email && <a href={`mailto:${c.email}`} className="flex items-center gap-1 text-[12px] text-slate-500 hover:text-[var(--brand)] transition-colors"><Mail size={10} strokeWidth={2} />{c.email}</a>}
                  {c.phone && <a href={`tel:${c.phone}`} className="flex items-center gap-1 text-[12px] text-slate-500 hover:text-[var(--brand)] transition-colors"><Phone size={10} strokeWidth={2} />{c.phone}</a>}
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button onClick={() => openEdit(c)} className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"><Pencil size={12} strokeWidth={2} /></button>
                <button onClick={() => del(c.id)} disabled={deletingId === c.id} className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-500 transition-colors disabled:opacity-50">{deletingId === c.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} strokeWidth={2} />}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {!showForm && (
        <button onClick={openAdd} className={cn(btn, "text-[12px]")}><Plus size={12} strokeWidth={2.5} />Add contact</button>
      )}
    </div>
  );
}

type NoteItem = { id: string; content: string; is_done: boolean; created_at: string };

function AccountAssistanceTab({ clientId }: { clientId: string }) {
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/v1/clients/${clientId}/notes`, { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json()).then((j) => setNotes(j.notes ?? []))
      .catch(() => {}).finally(() => setLoading(false));
  }, [clientId]);

  async function add() {
    if (!draft.trim()) return;
    setAdding(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/notes`, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ content: draft.trim() }) });
      const j = await res.json();
      if (res.ok) { setNotes((prev) => [j.note, ...prev]); setDraft(""); }
    } finally { setAdding(false); }
  }

  async function toggle(note: NoteItem) {
    setTogglingId(note.id);
    const res = await fetch(`/api/v1/clients/${clientId}/notes/${note.id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" }, body: JSON.stringify({ is_done: !note.is_done }) });
    const j = await res.json();
    if (res.ok) setNotes((prev) => prev.map((n) => n.id === note.id ? j.note : n));
    setTogglingId(null);
  }

  async function del(id: string) {
    setDeletingId(id);
    await fetch(`/api/v1/clients/${clientId}/notes/${id}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
    setNotes((prev) => prev.filter((n) => n.id !== id));
    setDeletingId(null);
  }

  const pending = notes.filter((n) => !n.is_done);
  const done = notes.filter((n) => n.is_done);

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Account Assistance</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Notes, tasks, and follow-ups for this client account.</p>
      </div>

      {/* Add note */}
      <div className="bg-white border border-[var(--border)] rounded-2xl p-4 shadow-[0_4px_16px_rgba(15,23,42,0.04)] space-y-3">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); } }}
          placeholder="Add a note or task…"
          rows={2}
          className="w-full resize-none bg-transparent text-[13px] text-slate-900 placeholder:text-slate-400 outline-none leading-relaxed"
          aria-label="New note"
        />
        <button onClick={add} disabled={adding || !draft.trim()} className={cn(btn, "text-[12px]")}>
          {adding ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} strokeWidth={2.5} />}
          {adding ? "Adding…" : "Add note"}
        </button>
      </div>

      {/* Notes list */}
      {loading ? (
        <div className="flex justify-center py-8"><Loader2 size={18} className="animate-spin text-[var(--brand)]" /></div>
      ) : notes.length === 0 ? (
        <div className="bg-white border border-[var(--border)] rounded-2xl p-6 shadow-[0_4px_16px_rgba(15,23,42,0.04)] text-center">
          <ClipboardList size={22} className="text-slate-300 mx-auto mb-2" strokeWidth={1.5} />
          <p className="text-[12px] text-slate-500">No notes yet.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {[{ label: "Open", items: pending }, { label: "Completed", items: done }].filter((g) => g.items.length > 0).map((group) => (
            <div key={group.label}>
              <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400 mb-2">{group.label} · {group.items.length}</p>
              <div className={cn("bg-white border border-[var(--border)] rounded-2xl shadow-[0_4px_16px_rgba(15,23,42,0.04)] divide-y divide-[var(--border)]", group.label === "Completed" && "opacity-60")}>
                {group.items.map((note) => (
                  <div key={note.id} className="flex items-start gap-3 p-3.5">
                    <button
                      onClick={() => toggle(note)}
                      disabled={togglingId === note.id}
                      aria-label={note.is_done ? "Mark open" : "Mark done"}
                      className={cn("mt-0.5 flex h-4.5 w-4.5 flex-shrink-0 items-center justify-center rounded border-2 transition-all", note.is_done ? "border-[#30d158] bg-[#30d158]" : "border-slate-300 hover:border-[#30d158]", togglingId === note.id && "opacity-50")}
                    >
                      {togglingId === note.id ? <Loader2 size={9} className="animate-spin text-white" /> : note.is_done ? <Check size={9} strokeWidth={3} className="text-white" /> : null}
                    </button>
                    <p className={cn("flex-1 text-[13px] leading-relaxed text-slate-800 whitespace-pre-wrap break-words", note.is_done && "line-through text-slate-400")}>{note.content}</p>
                    <button onClick={() => del(note.id)} disabled={deletingId === note.id} className="flex-shrink-0 h-6 w-6 flex items-center justify-center rounded-lg text-slate-300 hover:bg-red-50 hover:text-red-400 transition-colors disabled:opacity-50">
                      {deletingId === note.id ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} strokeWidth={2} />}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EmailTab({ clientId, currentSheetClient }: { clientId: string; currentSheetClient?: string | null }) {
  const [sheetClients, setSheetClients] = useState<string[]>([]);
  const [selected, setSelected] = useState(currentSheetClient ?? "");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/v1/email-performance", { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json())
      .then((j) => {
        if (j.error) { setErr(`Sheet error: ${j.error}`); return; }
        const clients: string[] = [...new Set<string>((j.rows ?? []).map((r: { client: string }) => r.client))].sort() as string[];
        if (clients.length === 0) setErr("No clients found in sheet — check the API route.");
        setSheetClients(clients);
      })
      .catch((e) => setErr(`Failed to load: ${e.message}`))
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    if (!selected) return;
    setSaving(true); setErr(null); setOk(false); setSyncResult(null);
    try {
      // 1. Save the mapping
      const res = await fetch(`/api/v1/clients/${clientId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ email_sheet_client: selected }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);

      // 2. Automatically sync email data now that mapping is set
      setSyncing(true);
      const syncRes = await fetch("/api/v1/admin/sync-email-campaigns", { method: "POST", headers: { "X-Dashboard-Session": "1" } });
      const syncJ = await syncRes.json();
      if (!syncRes.ok) throw new Error(syncJ.error ?? "Sync failed");
      setSyncResult(`✓ ${syncJ.inserted} campaigns synced`);
      setOk(true);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed to save"); }
    finally { setSaving(false); setSyncing(false); }
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">Email Performance</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">
          Select which name this client appears under in the email performance sheet. Data syncs automatically every 4 hours.
        </p>
      </div>

      <div className="bg-white border border-[var(--border)] rounded-2xl p-4 space-y-3 shadow-[0_4px_16px_rgba(15,23,42,0.04)]">
        <label className={lbl}>Sheet client name</label>
        {loading ? (
          <div className="flex items-center gap-2 text-[12px] text-slate-400"><Loader2 size={12} className="animate-spin" />Loading sheet clients…</div>
        ) : (
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            className={cn(field, "appearance-none cursor-pointer")}
          >
            <option value="">— not mapped —</option>
            {sheetClients.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        )}
        {err && <p className="text-[12px] text-red-500">{err}</p>}
        {syncResult && <p className="text-[12px] font-medium text-[#30d158]">{syncResult}</p>}
        <button onClick={save} disabled={saving || syncing || loading || !selected} className={cn(btn, "text-[12px]")}>
          {(saving || syncing) ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} strokeWidth={2.5} />}
          {saving ? "Saving…" : syncing ? "Syncing data…" : ok ? "Saved!" : "Save"}
        </button>
      </div>
    </div>
  );
}

type ApiKey = { id: string; name: string; key_prefix: string; scopes: string[]; rate_limit: number; is_active: boolean; last_used_at: string | null; created_at: string };

function ApiKeysTab({ clientId }: { clientId: string }) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/v1/clients/${clientId}/api-keys`, { headers: { "X-Dashboard-Session": "1" } })
      .then((r) => r.json())
      .then((j) => setKeys(j.keys ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [clientId]);

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold text-slate-900">API Keys</h3>
        <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">
          Keys assigned to this client. To create or revoke keys, go to the{" "}
          <a href="/admin" target="_blank" rel="noreferrer" className="text-[var(--brand)] hover:underline font-medium">
            API Admin page
          </a>.
        </p>
      </div>

      <div className="bg-white border border-[var(--border)] rounded-2xl shadow-[0_4px_16px_rgba(15,23,42,0.04)] overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-8"><Loader2 size={16} className="text-[var(--brand)] animate-spin" /></div>
        ) : keys.length === 0 ? (
          <div className="px-5 py-8 text-center text-[12px] text-slate-400">No API keys for this client yet.</div>
        ) : (
          keys.map((k, i) => (
            <div key={k.id} className={cn("flex items-center gap-3 px-4 py-3", i < keys.length - 1 && "border-b border-[var(--border)]")}>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[rgba(47,102,229,0.08)] flex-shrink-0">
                <Key size={13} className="text-[var(--brand)]" strokeWidth={1.75} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[13px] font-semibold text-slate-800 truncate">{k.name}</p>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <code className="text-[11px] font-mono text-slate-400">{k.key_prefix}•••••••••••••••••</code>
                  <span className="text-[11px] text-slate-400">·</span>
                  <span className="text-[11px] text-slate-400">{k.last_used_at ? `Last used ${new Date(k.last_used_at).toLocaleDateString()}` : "Never used"}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {k.scopes?.map((s) => (
                  <span key={s} className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[var(--brand)]">{s}</span>
                ))}
                <span className={cn("text-[11px] px-2 py-0.5 rounded-full border font-medium",
                  k.is_active ? "bg-[rgba(48,209,88,0.1)] text-[#30d158] border-[rgba(48,209,88,0.2)]" : "bg-slate-100 text-slate-400 border-slate-200")}>
                  {k.is_active ? "active" : "disabled"}
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      <a href="/admin" target="_blank" rel="noreferrer"
        className={cn(btn, "text-[12px] inline-flex no-underline")}>
        <Key size={12} strokeWidth={2.5} /> Manage keys in Admin
      </a>
    </div>
  );
}

function AudiencesTab() {
  return (
    <div className="space-y-5">
      <div><h3 className="text-[14px] font-semibold text-slate-900">Audience Assets & Campaign History</h3><p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Synced from your connected Meta Ads account.</p></div>
      {[["Custom Audiences", "Once connected, custom, lookalike, and saved audiences will appear here."], ["Campaign History", "Campaign history is imported from Meta Ads. The AI uses this to analyse past performance."]].map(([t, b]) => (
        <div key={t}>
          <h4 className="text-[12px] font-semibold uppercase tracking-[0.1em] text-slate-600 mb-2">{t}</h4>
          <div className="bg-white border border-[var(--border)] rounded-2xl p-4 shadow-[0_4px_16px_rgba(15,23,42,0.04)]"><p className="text-[12px] text-slate-500 leading-relaxed">{b}</p><p className="text-[12px] text-slate-500 mt-2">Connect Meta Ads to enable this.</p></div>
        </div>
      ))}
    </div>
  );
}

export default function ClientSettingsPanel({ client, clientIndex, onUpdate, onDelete }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>("general");
  const swatch = SWATCH_COLORS[clientIndex % SWATCH_COLORS.length];

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 mb-5 flex-shrink-0">
        <div className={cn("w-10 h-10 rounded-2xl border flex items-center justify-center flex-shrink-0 text-[13px] font-semibold", swatch)}>{getInitials(client.name)}</div>
        <div className="flex-1 min-w-0">
          <p className="text-[16px] font-semibold text-slate-900 truncate leading-tight">{client.name}</p>
        </div>
        <span className={cn("text-[12px] px-2.5 py-0.5 rounded-full border flex-shrink-0 font-medium", client.is_active ? "bg-[rgba(48,209,88,0.1)] text-[#30d158] border-[rgba(48,209,88,0.2)]" : "bg-slate-100 text-slate-500 border-slate-200")}>
          {client.is_active ? "active" : "inactive"}
        </span>
      </div>

      <div className="flex flex-1 gap-0 overflow-hidden">
        {/* Left nav */}
        <nav className="flex w-[152px] flex-shrink-0 flex-col gap-0.5 border-r border-[var(--border)] pr-2 pt-1 overflow-y-auto">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(41,151,255,0.3)]",
                  isActive
                    ? "bg-[rgba(47,102,229,0.08)] text-[var(--brand)] font-semibold"
                    : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                )}
              >
                <Icon size={13} strokeWidth={isActive ? 2.2 : 1.75} className="shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Content */}
        <div className="flex-1 overflow-y-auto pl-4">
          {activeTab === "general"              && <GeneralTab client={client} onUpdate={onUpdate} onDelete={onDelete} />}
          {activeTab === "knowledge"            && <KnowledgeTab clientId={client.id} />}
          {activeTab === "pms"                  && <PmsTab clientId={client.id} />}
          {activeTab === "meta"                 && <MetaTab clientId={client.id} />}
          {activeTab === "ghl"                  && <GhlTab clientId={client.id} clientName={client.name} />}
          {activeTab === "performance"          && <PerformanceTab clientId={client.id} currentSheetGid={client.performance_sheet_gid} />}
          {activeTab === "email"               && <EmailTab clientId={client.id} currentSheetClient={client.email_sheet_client} />}
          {activeTab === "audiences"            && <AudiencesTab />}
        </div>
      </div>
    </div>
  );
}
