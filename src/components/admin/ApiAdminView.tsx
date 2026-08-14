"use client";

import { useState, useEffect, useCallback, type ReactNode } from "react";
import Link from "next/link";
import {
  Key, Plus, Trash2, Eye, Check, Copy, Loader2,
  ToggleLeft, ToggleRight, Shield, Gem, X,
  Target, RefreshCw, RotateCcw, LogOut, Users, Home, Zap,
  MessageSquare, Globe, UserSquare,
} from "lucide-react";
import SiteCommandSection from "./SiteCommandSection";
import { cn } from "@/lib/utils";

// Robust clipboard - falls back to execCommand for non-HTTPS / unfocused windows
function copyToClipboard(text: string, onDone?: () => void) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(onDone).catch(() => {
      legacyCopy(text);
      onDone?.();
    });
  } else {
    legacyCopy(text);
    onDone?.();
  }
}
function legacyCopy(text: string) {
  const el = document.createElement("textarea");
  el.value = text;
  el.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.appendChild(el);
  el.focus(); el.select();
  document.execCommand("copy");
  document.body.removeChild(el);
}

type ApiKey = {
  id: string; name: string; key_prefix: string; tenant_id: string; tenant_name: string;
  scopes: string[]; rate_limit: number; is_active: boolean;
  last_used_at: string | null; expires_at: string | null; created_at: string; requests_count: number;
};
type Tenant = { id: string; name: string; pixel_id?: string | null; ad_account_id?: string | null; capi_last_sent_at?: string | null; capi_last_sent_count?: number | null; capi_enabled?: boolean | null };

type CapiPreview = {
  pending_count: number;
  match_summary: { high: number; medium: number; none: number };
  events: Array<{
    booking_id: string; property: string; check_in: string; event_time: string; revenue: number;
    match_quality: string;
    guest: { name: string; email_preview: string | null; phone_preview: string | null; ghl_match: string | null };
    signals_to_send: string[];
  }>;
};

function fmtDate(d: string | null) {
  if (!d) return "Never";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function fmtNum(n: number) { return n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n); }
// API errors come in two shapes: a plain string or { code, message } from the
// error() helper - render the message either way (never "[object Object]").
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function errMsg(j: any, fallback = "Failed"): string {
  const e = j?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof e.message === "string") return e.message;
  return fallback;
}

// ── Permissions (super admins only) ────────────────────────────────────────────
type RoleRow = { email: string; role: "super_admin" | "admin"; updated_at: string };

function PermissionsSection() {
  const [rows, setRows] = useState<RoleRow[]>([]);
  // Owner email comes from the roles API (single source of truth in lib/roles.ts)
  const [owner, setOwner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<"admin" | "super_admin">("admin");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const H = { "X-Dashboard-Session": "1" };

  const load = useCallback(async () => {
    try {
      const j = await (await fetch("/api/v1/admin/roles", { headers: H })).json();
      if (Array.isArray(j.roles)) setRows(j.roles);
      if (typeof j.owner === "string") setOwner(j.owner);
    } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);

  async function upsert(e: string, role: "admin" | "super_admin") {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/v1/admin/roles", {
        method: "POST", headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({ email: e, role }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(j.error ?? "Failed"); return; }
      if (Array.isArray(j.roles)) setRows(j.roles);
    } finally { setBusy(false); }
  }

  async function remove(e: string) {
    if (!confirm(`Remove admin access for ${e}? They will no longer be able to open /admin.`)) return;
    setErr(null);
    const res = await fetch(`/api/v1/admin/roles?email=${encodeURIComponent(e)}`, { method: "DELETE", headers: H });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(j.error ?? "Failed"); return; }
    if (Array.isArray(j.roles)) setRows(j.roles);
  }

  async function add() {
    const e = email.trim().toLowerCase();
    if (!e.includes("@")) return;
    await upsert(e, newRole);
    setEmail("");
  }

  const sorted = [...rows].sort((a, b) =>
    (a.email === owner ? -1 : b.email === owner ? 1 : a.email.localeCompare(b.email)));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Permissions</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-500">
          Who can open <span className="font-mono text-[12px]">/admin</span> and what they can do.{" "}
          <span className="font-medium">Super admins</span> have full access (including Agent Access and this tab);{" "}
          <span className="font-medium">Admins</span> can manage API Keys and Meta CAPI.
        </p>
      </div>

      {/* Add */}
      <div className="flex flex-wrap gap-2">
        <input
          type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="name@hiddengem.media"
          className="min-w-[220px] flex-1 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all placeholder:text-slate-400"
        />
        <select
          value={newRole} onChange={(e) => setNewRole(e.target.value as "admin" | "super_admin")}
          className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all"
        >
          <option value="admin">Admin</option>
          <option value="super_admin">Super Admin</option>
        </select>
        <button onClick={add} disabled={busy || !email.includes("@")}
          className="rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1f54cf] disabled:opacity-40">
          Grant
        </button>
      </div>

      {err && <p className="text-[12px] font-medium text-red-500">{err}</p>}

      {/* List */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-12"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
        ) : sorted.map((r) => {
          const isOwner = r.email === owner;
          return (
            <div key={r.email} className="flex flex-wrap items-center gap-3 border-b border-[rgba(211,223,244,0.4)] px-5 py-4 last:border-0 hover:bg-slate-50/50 transition-colors">
              <span className="min-w-[140px] flex-1 truncate text-[13px] font-medium text-slate-800">{r.email}</span>
              {isOwner ? (
                <span className="rounded-full bg-[rgba(47,102,229,0.1)] px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.06em] text-[#2f66e5]">
                  Owner
                </span>
              ) : (
                <>
                  <select
                    value={r.role}
                    onChange={(e) => upsert(r.email, e.target.value as "admin" | "super_admin")}
                    disabled={busy}
                    className="rounded-lg border border-[rgba(211,223,244,0.92)] bg-white px-2 py-1 text-[12px] font-medium text-slate-700 outline-none focus:border-[#2f66e5] transition-colors disabled:opacity-40"
                  >
                    <option value="admin">Admin</option>
                    <option value="super_admin">Super Admin</option>
                  </select>
                  <button onClick={() => remove(r.email)} className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-500" aria-label={`Remove ${r.email}`}>
                    <Trash2 size={14} />
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>

    </div>
  );
}

// ── CAPI section ───────────────────────────────────────────────────────────────
function CapiSection({ tenants }: { tenants: Tenant[] }) {
  const [pixelMap, setPixelMap] = useState<Record<string, string>>({});
  // Saved (server-side) pixel values - drives configured/missing counts, the
  // status dot, and Preview/Send visibility; pixelMap is just the input state
  const [savedPixelMap, setSavedPixelMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<Record<string, CapiPreview>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [lastSentMap, setLastSentMap] = useState<Record<string, string>>({});
  const [sentCountMap, setSentCountMap] = useState<Record<string, number>>({});
  // Per-client CAPI on/off (capi_enabled). Off = the sync route skips the
  // client on both the 4-hour cron and the manual Send button.
  const [enabledMap, setEnabledMap] = useState<Record<string, boolean>>({});
  const [togglingCapi, setTogglingCapi] = useState<string | null>(null);

  useEffect(() => {
    const pMap: Record<string, string> = {};
    const lMap: Record<string, string> = {};
    const cMap: Record<string, number> = {};
    const eMap: Record<string, boolean> = {};
    tenants.forEach(t => {
      if (t.pixel_id) pMap[t.id] = t.pixel_id;
      if (t.capi_last_sent_at) lMap[t.id] = t.capi_last_sent_at;
      if (t.capi_last_sent_count != null) cMap[t.id] = t.capi_last_sent_count;
      eMap[t.id] = t.capi_enabled !== false;
    });
    // Prop→state reseed when the tenant list refreshes - deliberate sync.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPixelMap(pMap);
    setSavedPixelMap(pMap);
    setLastSentMap(lMap);
    setSentCountMap(cMap);
    setEnabledMap(eMap);
  }, [tenants]);

  async function toggleCapi(tenantId: string, enabled: boolean) {
    setTogglingCapi(tenantId);
    const r = await fetch("/api/v1/admin/capi-pixels", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ tenant_id: tenantId, capi_enabled: enabled }),
    });
    const j = await r.json().catch(() => ({}));
    setTogglingCapi(null);
    if (r.ok) {
      setEnabledMap(m => ({ ...m, [tenantId]: enabled }));
      setResults(prev => ({ ...prev, [tenantId]: enabled ? "✓ CAPI on - included in the 4-hour auto-send" : "✓ CAPI off - this client is skipped until turned back on" }));
    } else {
      setResults(prev => ({ ...prev, [tenantId]: `Error: ${errMsg(j)}` }));
    }
    setTimeout(() => setResults(prev => { const n = { ...prev }; delete n[tenantId]; return n; }), 4000);
  }

  async function savePixel(tenantId: string) {
    const tenant = tenants.find(t => t.id === tenantId);
    setSaving(tenantId);
    const r = await fetch(`/api/v1/meta-ads/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({
        tenant_id: tenantId,
        pixel_id: pixelMap[tenantId] || null,
        ...(tenant?.ad_account_id ? { ad_account_id: tenant.ad_account_id } : {}),
      }),
    });
    setSaving(null);
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      // Reconcile against what actually persisted (the POST returns the saved
      // row) rather than optimistic local state - so a save that didn't land
      // can't masquerade as success, and the input reflects the stored value.
      const persisted: string | null = j?.data?.assignment?.pixel_id ?? null;
      const apply = (m: Record<string, string>) => {
        const n = { ...m };
        if (persisted) n[tenantId] = persisted; else delete n[tenantId];
        return n;
      };
      setPixelMap(apply);
      setSavedPixelMap(apply);
      setResults(prev => ({ ...prev, [tenantId]: "✓ Pixel saved" }));
    } else {
      setResults(prev => ({ ...prev, [tenantId]: `Error: ${errMsg(j)}` }));
    }
    setTimeout(() => setResults(prev => { const n = { ...prev }; delete n[tenantId]; return n; }), 3000);
  }

  async function doPreview(tenantId: string) {
    if (expandedId === tenantId) { setExpandedId(null); return; }
    setPreviewingId(tenantId);
    const r = await fetch(`/api/v1/clients/${tenantId}/meta-capi/preview`, { headers: { "X-Dashboard-Session": "1" } });
    const j = await r.json().catch(() => null);
    setPreviewingId(null);
    if (r.ok && j) {
      setPreviewData(d => ({ ...d, [tenantId]: j }));
      setExpandedId(tenantId);
    } else {
      setResults(prev => ({ ...prev, [tenantId]: `Preview error: ${errMsg(j, "Unknown")}` }));
    }
  }

  async function doSend(tenantId: string) {
    setSending(tenantId); setConfirmId(null); setConfirmText("");
    const r = await fetch(`/api/v1/clients/${tenantId}/meta-capi/sync`, { method: "POST", headers: { "X-Dashboard-Session": "1" } });
    const j = await r.json().catch(() => ({}));
    setSending(null);
    setResults(prev => ({ ...prev, [tenantId]: r.ok ? `✓ ${j.sent ?? 0} events sent to Meta` : `Error: ${errMsg(j)}` }));
    // Only update "Last sent" when something actually went out - the route
    // returns 200 with sent: 0 (and keeps capi_last_sent_at) for empty queues
    if (r.ok && (j.sent ?? 0) > 0) {
      setLastSentMap(prev => ({ ...prev, [tenantId]: j.sent_at ?? new Date().toISOString() }));
      setSentCountMap(prev => ({ ...prev, [tenantId]: j.sent }));
    }
    setExpandedId(null);
    setPreviewData(d => { const n = { ...d }; delete n[tenantId]; return n; });
  }

  const configured = tenants.filter(t => savedPixelMap[t.id]);
  const missing = tenants.filter(t => !savedPixelMap[t.id]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Meta Conversions API</h2>
        <p className="text-[13px] text-slate-500 mt-1">Set pixel IDs, preview bookings, and send to Meta per client.</p>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "Clients configured", value: String(configured.length), color: "text-[#2f66e5]" },
          { label: "Missing pixel ID", value: String(missing.length), color: "text-amber-500" },
          // This tab only lists PMS-connected tenants (CAPI needs bookings), so
          // label the count accordingly - it is not the org-wide client total
          { label: "PMS-connected clients", value: String(tenants.length), color: "text-slate-800" },
        ].map(s => (
          <div key={s.label} className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white px-5 py-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{s.label}</p>
            <p className={cn("text-[28px] font-bold tracking-[-0.04em] mt-1", s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Client list */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        <div className="hidden md:grid grid-cols-[1fr_220px_auto] px-5 py-3 border-b border-[rgba(211,223,244,0.6)] bg-[#f8faff] text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">
          <span>Client</span><span>Pixel ID</span><span>Actions</span>
        </div>

        {tenants.map(t => {
          const hasPixel = !!savedPixelMap[t.id];
          const capiOn = enabledMap[t.id] !== false;
          const pData = previewData[t.id];
          const isExpanded = expandedId === t.id;

          return (
            <div key={t.id} className="border-b border-[rgba(211,223,244,0.4)] last:border-0">
              {/* Row */}
              <div className="px-5 py-4 hover:bg-slate-50/50 transition-colors">
                <div className="flex flex-col md:grid md:grid-cols-[1fr_220px_auto] md:items-center gap-3">
                  <div className="flex items-center gap-3">
                    <div className={cn("h-2 w-2 rounded-full flex-shrink-0", !hasPixel ? "bg-amber-400" : capiOn ? "bg-[#30d158]" : "bg-slate-300")} />
                    <div>
                      <span className="text-[13px] font-semibold text-slate-800">{t.name}</span>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Last sent: {lastSentMap[t.id] ? new Date(lastSentMap[t.id]).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never"}
                        {lastSentMap[t.id] && sentCountMap[t.id] != null && (
                          <span className="font-semibold text-[#1c8a3c]"> · {sentCountMap[t.id]} purchase event{sentCountMap[t.id] === 1 ? "" : "s"}</span>
                        )}
                        {hasPixel && !capiOn && <span className="font-semibold text-slate-500"> · CAPI off</span>}
                      </p>
                    </div>
                  </div>
                  <input
                    value={pixelMap[t.id] ?? ""}
                    onChange={e => setPixelMap(m => ({ ...m, [t.id]: e.target.value }))}
                    placeholder="Enter Pixel ID"
                    className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2 text-[12px] font-mono text-slate-800 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all placeholder:text-slate-400"
                  />
                  <div className="flex items-center gap-2 flex-wrap">
                    {hasPixel && (
                      <button
                        role="switch" aria-checked={capiOn} onClick={() => toggleCapi(t.id, !capiOn)} disabled={togglingCapi === t.id}
                        className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40", capiOn ? "bg-[#2f66e5]" : "bg-slate-200")}
                        title={capiOn ? "CAPI on - this client sends automatically every 4 hours" : "CAPI off - this client is skipped"}
                      >
                        <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", capiOn ? "translate-x-[18px]" : "translate-x-0.5")} />
                      </button>
                    )}
                    <button onClick={() => savePixel(t.id)} disabled={saving === t.id}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[rgba(47,102,229,0.08)] text-[#2f66e5] text-[11px] font-semibold hover:bg-[rgba(47,102,229,0.14)] transition-colors disabled:opacity-40">
                      {saving === t.id ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} strokeWidth={2.5} />}
                      Save
                    </button>
                    {hasPixel && <>
                      <button onClick={() => doPreview(t.id)} disabled={previewingId === t.id || sending === t.id}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-semibold hover:bg-slate-900 transition-colors disabled:opacity-40">
                        {previewingId === t.id ? <Loader2 size={10} className="animate-spin" /> : <Eye size={10} strokeWidth={2} />}
                        {isExpanded ? "Hide" : "Preview"}
                      </button>
                      {capiOn && (
                        <button onClick={() => { setConfirmId(t.id); setConfirmText(""); }} disabled={sending === t.id || previewingId === t.id}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#2f66e5] text-white text-[11px] font-semibold hover:bg-[#1f54cf] transition-colors disabled:opacity-40">
                          {sending === t.id ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} strokeWidth={2.5} />}
                          {sending === t.id ? "Sending…" : "Send to Meta"}
                        </button>
                      )}
                    </>}
                  </div>
                </div>
                {results[t.id] && (
                  <p className={cn("mt-2 text-[12px] font-medium", results[t.id].startsWith("✓") ? "text-[#30d158]" : "text-red-500")}>{results[t.id]}</p>
                )}
              </div>

              {/* Inline preview panel */}
              {isExpanded && pData && (
                <div className="border-t border-[rgba(211,223,244,0.6)] bg-[#f8faff] px-5 py-4">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <p className="text-[13px] font-semibold text-slate-800">{pData.pending_count} bookings ready to send</p>
                      <div className="flex gap-3 mt-1 flex-wrap">
                        <span className="text-[11px] text-[#30d158] font-medium">● {pData.match_summary.high} high quality</span>
                        <span className="text-[11px] text-amber-500 font-medium">● {pData.match_summary.medium} medium</span>
                        <span className="text-[11px] text-slate-500">● {pData.match_summary.none} no match</span>
                      </div>
                    </div>
                    <button onClick={() => setExpandedId(null)} className="p-1 text-slate-500 hover:text-slate-600"><X size={14} /></button>
                  </div>
                  <div className="max-h-[280px] overflow-y-auto divide-y divide-[rgba(211,223,244,0.4)] rounded-xl border border-[rgba(211,223,244,0.92)] bg-white">
                    {pData.pending_count === 0
                      ? <p className="px-4 py-6 text-center text-[12px] text-slate-500">No unsent bookings. All caught up.</p>
                      : pData.events.map(ev => (
                        <div key={ev.booking_id} className="px-4 py-3 flex items-start gap-3">
                          <span className={cn("mt-0.5 flex-shrink-0 h-2 w-2 rounded-full",
                            ev.match_quality === "high" ? "bg-[#30d158]" : ev.match_quality === "medium" ? "bg-amber-400" : "bg-slate-300"
                          )} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[12px] font-semibold text-slate-800 truncate">{ev.property || ev.booking_id}</span>
                              {/* The exact event_time sent to Meta (booking date), not the stay date */}
                              <span className="text-[11px] text-slate-500" title="Event time sent to Meta (when the guest booked)">{ev.event_time?.slice(0, 10)}</span>
                              <span className="text-[12px] font-medium text-slate-700">${Math.round(ev.revenue ?? 0).toLocaleString()}</span>
                            </div>
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              <span className="text-[11px] text-slate-500">{ev.guest.name}</span>
                              {ev.guest.email_preview && <span className="text-[11px] font-mono bg-[rgba(47,102,229,0.06)] text-[#2f66e5] px-1.5 py-0.5 rounded">{ev.guest.email_preview}</span>}
                              {ev.guest.phone_preview && <span className="text-[11px] font-mono bg-[rgba(47,102,229,0.06)] text-[#2f66e5] px-1.5 py-0.5 rounded">{ev.guest.phone_preview}</span>}
                            </div>
                          </div>
                          <div className="flex gap-1 flex-wrap">
                            {ev.signals_to_send.map(s => (
                              <span key={s} className="text-[10px] px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[#2f66e5] font-mono">{s}</span>
                            ))}
                          </div>
                        </div>
                      ))
                    }
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Send confirmation modal */}
      {confirmId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-16 sm:items-center sm:pt-4">
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm animate-fade-in" onClick={() => { setConfirmId(null); setConfirmText(""); }} />
          <div className="relative w-full max-w-sm bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.18)] border border-[rgba(211,223,244,0.92)] p-6 space-y-4 animate-slide-up">
            <div>
              <p className="text-[15px] font-semibold text-slate-900">Send bookings to Meta?</p>
              <p className="text-[12px] text-slate-500 mt-1 leading-relaxed">Sending confirmed PMS bookings for <strong className="text-slate-700">{tenants.find(t => t.id === confirmId)?.name}</strong> as Purchase events. Cannot be undone.</p>
            </div>
            <div className="rounded-xl border border-[rgba(245,158,11,0.3)] bg-[rgba(245,158,11,0.06)] px-3 py-2.5">
              <p className="text-[12px] text-amber-700">Use Preview first to verify bookings and contact data before sending.</p>
            </div>
            <div>
              <label className="text-[12px] font-semibold text-slate-600 block mb-1.5">Type <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-800">SEND</code> to confirm</label>
              <input autoFocus value={confirmText} onChange={e => setConfirmText(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && confirmText === "SEND") doSend(confirmId); }}
                placeholder="SEND"
                className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] font-mono text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all" />
            </div>
            <div className="flex gap-3">
              <button onClick={() => { setConfirmId(null); setConfirmText(""); }} className="flex-1 py-2.5 rounded-xl border border-[rgba(211,223,244,0.92)] text-[13px] text-slate-600 hover:bg-slate-50 transition-colors">Cancel</button>
              <button disabled={confirmText !== "SEND"} onClick={() => doSend(confirmId)}
                className="flex-1 py-2.5 rounded-xl bg-[#2f66e5] text-white text-[13px] font-semibold disabled:opacity-40 hover:bg-[#1f54cf] transition-colors">
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── GHL Reservations (push direct bookings to GoHighLevel) ──────────────────────
type GhlResClient = {
  tenant_id: string;
  name: string;
  location_id: string;
  is_active: boolean;
  enabled: boolean;
  last_push_at: string | null;
  last_push_error: string | null;
  pushed_count: number;
};

function GhlReservationsSection() {
  const [clients, setClients] = useState<GhlResClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  const H = { "X-Dashboard-Session": "1" };

  const load = useCallback(async () => {
    // `loading` defaults to true; don't setState synchronously inside the effect.
    try {
      const j = await (await fetch("/api/v1/admin/ghl-reservations", { headers: H })).json();
      setClients(j.clients ?? []);
    } catch {
      setClients([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // load() only setStates after an await (loading defaults true), so this is not
  // a synchronous-setState cascade; the rule can't see through the async call.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  async function toggle(tenantId: string, enabled: boolean) {
    setToggling(tenantId);
    const r = await fetch("/api/v1/admin/ghl-reservations", {
      method: "PATCH",
      headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ tenant_id: tenantId, enabled }),
    });
    setToggling(null);
    if (r.ok) setClients(cs => cs.map(c => c.tenant_id === tenantId ? { ...c, enabled } : c));
    else {
      const j = await r.json().catch(() => ({}));
      setResults(prev => ({ ...prev, [tenantId]: `Error: ${errMsg(j)}` }));
    }
  }

  async function syncNow(tenantId: string) {
    setSyncing(tenantId);
    const r = await fetch(`/api/v1/clients/${tenantId}/ghl/push-reservations`, { method: "POST", headers: H });
    const j = await r.json().catch(() => ({}));
    setSyncing(null);
    setResults(prev => ({ ...prev, [tenantId]: r.ok ? `✓ ${j.message ?? `${j.sent ?? 0} sent`}` : `Error: ${errMsg(j)}` }));
    if (r.ok) load(); // refresh counts / last-push
  }

  const enabledCount = clients.filter(c => c.enabled).length;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">GoHighLevel Reservations</h2>
        <p className="text-[13px] text-slate-500 mt-1">
          Push direct-booking reservations to each client&apos;s GoHighLevel as CRM contacts (tagged <span className="font-medium">direct booking</span>, with arrival/departure/booking dates, revenue, property, and booking reference). Opt in per client; enabled clients also sync automatically every 4 hours. Bookings without a guest email are skipped (email is GHL&apos;s dedup key).
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "GHL + PMS clients", value: String(clients.length), color: "text-slate-800" },
          { label: "Push enabled", value: String(enabledCount), color: "text-[#2f66e5]" },
          { label: "Contacts pushed (total)", value: fmtNum(clients.reduce((a, c) => a + c.pushed_count, 0)), color: "text-[#30d158]" },
        ].map(s => (
          <div key={s.label} className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white px-5 py-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{s.label}</p>
            <p className={cn("text-[28px] font-bold tracking-[-0.04em] mt-1", s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        <div className="hidden md:grid grid-cols-[1fr_130px_150px_auto] px-5 py-3 border-b border-[rgba(211,223,244,0.6)] bg-[#f8faff] text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">
          <span>Client</span><span>Auto-push</span><span>Last push</span><span>Actions</span>
        </div>

        {loading ? (
          <div className="flex justify-center py-12"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
        ) : clients.length === 0 ? (
          <div className="px-5 py-12 text-center text-slate-500 text-[13px]">No clients have both a GoHighLevel connection and a PMS connected. Connect both under a client&apos;s Settings first (a PMS is required, that&apos;s where the reservations come from).</div>
        ) : clients.map(c => (
          <div key={c.tenant_id} className="border-b border-[rgba(211,223,244,0.4)] last:border-0 px-5 py-4 hover:bg-slate-50/50 transition-colors">
            <div className="flex flex-col md:grid md:grid-cols-[1fr_130px_150px_auto] md:items-center gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className={cn("h-2 w-2 rounded-full flex-shrink-0", c.enabled ? "bg-[#30d158]" : "bg-slate-300")} />
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-slate-900 truncate">{c.name}</p>
                  <p className="text-[11px] text-slate-400 truncate">{c.pushed_count} pushed · loc {c.location_id}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  role="switch" aria-checked={c.enabled}
                  onClick={() => toggle(c.tenant_id, !c.enabled)}
                  disabled={toggling === c.tenant_id || !c.is_active}
                  className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40", c.enabled ? "bg-[#2f66e5]" : "bg-slate-200")}
                  title={c.is_active ? (c.enabled ? "Auto-push on" : "Auto-push off") : "GHL connection inactive"}
                >
                  <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", c.enabled ? "translate-x-[18px]" : "translate-x-0.5")} />
                </button>
                <span className="text-[12px] font-semibold text-slate-600">{c.enabled ? "On" : "Off"}</span>
              </div>

              <span className="text-[12px] text-slate-500">{fmtDate(c.last_push_at)}</span>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => syncNow(c.tenant_id)}
                  disabled={syncing === c.tenant_id || !c.enabled}
                  className="flex items-center gap-1.5 rounded-xl border border-[rgba(47,102,229,0.2)] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#2f66e5] transition-all hover:bg-[#2f66e5] hover:text-white disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-[#2f66e5]"
                  title={c.enabled ? "" : "Turn on auto-push first"}
                >
                  {syncing === c.tenant_id ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                  {syncing === c.tenant_id ? "Pushing…" : "Sync now"}
                </button>
              </div>
            </div>

            {(results[c.tenant_id] || c.last_push_error) && (
              <p className={cn("mt-2 text-[12px] font-medium", results[c.tenant_id]?.startsWith("✓") ? "text-[#30d158]" : "text-red-500")}>
                {results[c.tenant_id] ?? `Last error: ${c.last_push_error}`}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Access lists (Jarvis + client chat) ─────────────────────────────────────────
// One list component, two products: each is an email allowlist with the same
// semantics (empty list = every @hiddengem.media user; any rows = strict).
type AccessRow = { email: string; allowed: boolean; updated_at: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * What a request to an access-list endpoint leaves us entitled to believe.
 * A failure is a VALUE, never a thrown path, so no caller can forget to
 * handle it.
 *
 *  - `rows: AccessRow[]` - a read that actually succeeded. ONLY this may put an
 *    empty array on screen, because only then is "empty" a fact. On this screen
 *    no rows is not a neutral display value: empty MEANS "open to every
 *    @hiddengem.media address" (see canUseAgents in src/lib/agent-access.ts and
 *    canUseChat in src/lib/chat-access.ts), so an unreadable allowlist rendered
 *    as an empty one tells the one person managing access the opposite of the
 *    truth about who has it.
 *  - `rows: null` - UNKNOWN, distinct from `[]`.
 *  - `written` - for a mutating request, whether the mutation committed.
 *    `null` means the server did not tell us, which is NOT "no".
 */
// Generic in the row type, defaulting to AccessRow so the two existing call
// sites are unchanged. Capacity Access below is a third list with the same
// failure semantics and a different row shape (a scope, not a boolean); making
// the parameter generic was the smallest way to give it this door rather than a
// second, drifting copy of it.
type AccessOutcome<T = AccessRow> =
  | { rows: T[]; err: null; written: boolean }
  | { rows: null; err: string; written: boolean | null };

/**
 * The single door every access-list request goes through.
 *
 * It succeeds ONLY on `200 {access:[...]}`. Every failure body a broken route
 * can emit lands on the `rows: null` arm: a 500 with an HTML error page and a
 * 500 text/plain both fail JSON.parse, a 500 `{error}` parses but carries no
 * access array, and so does a 200 whose `access` is not an array. The original
 * body was `const j = await (await fetch(...)).json(); if (Array.isArray(j.access))`
 * with rows initialised to `[]`, which turned all of those into the empty-list
 * sentence.
 *
 * Keeping the try/catch here rather than inside the component also keeps every
 * setState out of a synchronously reachable error path: fetch() can throw in
 * the same tick (a bad URL is a synchronous TypeError), so a catch that
 * setStates is reachable during the effect body itself, which is a cascading
 * render - react-hooks/set-state-in-effect flags exactly that, correctly.
 */
async function tryAccess<T = AccessRow>(path: string, init: RequestInit | undefined, whatFailed: string): Promise<AccessOutcome<T>> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(path, init);
    text = await res.text();
  } catch (e) {
    // Never reached the route, or the body never arrived: the write may or may
    // not have committed and we have no way to find out from here.
    return { rows: null, err: `${whatFailed}: ${errText(e)}`, written: null };
  }

  let body: { access?: unknown; error?: unknown; written?: unknown } | null = null;
  try { body = JSON.parse(text); } catch { /* not JSON (HTML error page, proxy 502): falls through */ }

  // A 200 with a real list means both halves of the request succeeded - the
  // write (if there was one) and the re-read that produced these rows.
  if (res.ok && Array.isArray(body?.access)) return { rows: body.access as T[], err: null, written: true };

  // `written` is only worth anything when the route itself spoke; a gateway
  // that ate the response tells us nothing, and nothing is not "no".
  const written = typeof body?.written === "boolean" ? body.written : null;
  const why = typeof body?.error === "string" && body.error
    ? body.error
    // statusText is routinely empty over HTTP/2, so never rely on it alone.
    : res.ok
      ? `the server answered ${res.status} without an access list`
      : `${res.status}${res.statusText ? ` ${res.statusText}` : ""} from the server`;
  return { rows: null, err: `${whatFailed}: ${why}`, written };
}

/**
 * The only honest sentence about a write we could not fully read the answer to.
 * Three server states, three different sentences, and `null` is NOT "no".
 *
 * A grant or revoke is two database round trips - the write, then the re-read
 * that produces the fresh list - and only one of them has to fail. Measured on
 * the shipped code before the route reported `written`: with the upsert
 * answering 201 and only the follow-up select answering 502, this screen said
 * "Granting newperson@hiddengem.media failed: Could not read agent_access:
 * <html>...502... . Nothing was changed." while newperson could already use
 * Jarvis with every tool attached, and left the pre-write list up as if it were
 * current. The revoke half said "They still have whatever access they had."
 * over a row that was already deleted - and if it was the last row, the now
 * empty allowlist is the bootstrap branch, which opens Jarvis to every
 * @hiddengem.media address. Both sentences were unverified assertions about who
 * has access, rendered as fact, which is the one thing this screen must not do.
 */
function writeBanner(r: AccessOutcome<unknown>, saved: string): string | null {
  if (r.err === null) return null;
  if (r.written === false) return `${r.err}. Nothing was changed.`;
  if (r.written === true) {
    return `${r.err}. The change DID save - ${saved}. Only the list below could not be re-read, so it is hidden rather than shown stale.`;
  }
  return `${r.err}. The server did not say whether the change saved, so who has access is unknown until the list below loads.`;
}

function AccessListSection({ title, endpoint, blurb }: { title: string; endpoint: "agent-access" | "chat-access"; blurb: ReactNode }) {
  // `null` means the allowlist is UNKNOWN (never read, the last read failed, or
  // a write committed and left it unverifiable). Deliberately not `[]`: see
  // tryAccess above. Only a successful read may ever put an empty array here,
  // because only then is "empty" a fact - and the empty-list sentence further
  // down, which claims every @hiddengem.media user has access, is only true
  // then, for both endpoints.
  const [rows, setRows] = useState<AccessRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const H = { "X-Dashboard-Session": "1" };
  const base = `/api/v1/admin/${endpoint}`;

  // A failed read wipes the list back to "unknown": a stale list would be a
  // second way of stating something we can no longer stand behind.
  const load = useCallback(async () => {
    try {
      const r = await tryAccess(`/api/v1/admin/${endpoint}`, { headers: H, cache: "no-store" }, "Could not read the access list");
      setRows(r.rows);
      setErr(r.err);
    } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint]);

  useEffect(() => { load(); }, [load]);

  // Both writes report their own outcome. An unreported failure is
  // indistinguishable from a completed grant or revoke: the row just stays as
  // it was and the admin walks away believing someone was cut off when they
  // were not. A failure reported as "nothing changed" when the write actually
  // landed is worse, because the list left on screen then asserts an access
  // state the database disagrees with.
  //
  // So the on-screen list survives a failed write ONLY when we know the write
  // did not commit; in every other case it goes back to unknown, which is the
  // one thing we can still stand behind. Returns whether the mutation
  // committed - not whether the request succeeded; those are different
  // questions and only the first one is about access.
  function applyWrite(r: AccessOutcome, saved: string): boolean {
    if (r.err === null) setRows(r.rows);
    else if (r.written !== false) setRows(null);
    setErr(writeBanner(r, saved));
    setBusy(false);
    return r.err === null || r.written === true;
  }

  async function upsert(e: string, allowed: boolean): Promise<boolean> {
    setBusy(true); setErr(null);
    const r = await tryAccess(base, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ email: e, allowed }),
    }, `${allowed ? "Granting" : "Blocking"} ${e} failed`);
    return applyWrite(r, `${e} ${allowed ? "now has access" : "is now blocked"}`);
  }

  async function remove(e: string) {
    setBusy(true); setErr(null);
    const r = await tryAccess(`${base}?email=${encodeURIComponent(e)}`, { method: "DELETE", headers: H }, `Could not remove ${e}`);
    applyWrite(r, `${e} was removed and no longer has access`);
  }

  async function add() {
    const e = email.trim().toLowerCase();
    if (!e.includes("@")) return;
    // Clear the box only if the grant actually committed, so an add that did
    // not land leaves the address in place to retry instead of vanishing as if
    // it worked - and an add that DID land does not sit there inviting a
    // pointless retry just because the follow-up list read failed.
    if (await upsert(e, true)) setEmail("");
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">{title}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-500">{blurb}</p>
      </div>

      {/* Add */}
      <div className="flex flex-wrap gap-2">
        <input
          type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="name@hiddengem.media"
          className="min-w-[220px] flex-1 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all placeholder:text-slate-400"
        />
        <button onClick={add} disabled={busy || !email.includes("@")}
          className="rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1f54cf] disabled:opacity-40">
          Grant access
        </button>
      </div>

      {err && <p className="text-[12px] font-medium text-red-500">{err}</p>}

      {/* List */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-12"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
        ) : rows === null ? (
          // Unknown, NOT empty. The empty state below is an affirmative claim
          // about who has access; it is only allowed to appear after a read
          // that actually succeeded and came back with no rows.
          <div className="px-5 py-12 text-center">
            <p className="text-[13px] font-semibold text-slate-800">The access list could not be read.</p>
            <p className="mx-auto mt-1.5 max-w-[420px] text-[12px] leading-relaxed text-slate-500">
              This is not an empty list. Who has access is unknown right now, so do not read
              anything into the blank list. After a grant or revoke, the message above is the
              one that says whether it saved.
            </p>
            <button onClick={() => { setErr(null); setLoading(true); load(); }} disabled={busy}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5] disabled:opacity-40">
              <RefreshCw size={12} /> Try again
            </button>
          </div>
        ) : rows.length === 0 ? (
          <p className="py-12 px-5 text-center text-[13px] text-slate-500">No one added yet - all @hiddengem.media users currently have access.</p>
        ) : rows.map((r) => (
          <div key={r.email} className="flex items-center gap-3 border-b border-[rgba(211,223,244,0.4)] px-5 py-4 last:border-0 hover:bg-slate-50/50 transition-colors">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-800">{r.email}</span>
            <button
              role="switch" aria-checked={r.allowed} onClick={() => upsert(r.email, !r.allowed)} disabled={busy}
              className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40", r.allowed ? "bg-[#2f66e5]" : "bg-slate-200")}
              title={r.allowed ? "Allowed" : "Blocked"}
            >
              <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", r.allowed ? "translate-x-[18px]" : "translate-x-0.5")} />
            </button>
            <span className={cn("hidden w-16 text-[12px] font-semibold sm:block", r.allowed ? "text-[#1c8a3c]" : "text-slate-500")}>{r.allowed ? "Allowed" : "Blocked"}</span>
            {/* disabled={busy}, like the toggle above it. A trash icon that
                stays live while a write is in flight lets one person put two
                destructive requests on the wire at once, which is a race with
                or without a server-side guard behind it. */}
            <button onClick={() => remove(r.email)} disabled={busy} className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-500 disabled:opacity-40" aria-label={`Remove ${r.email}`}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function AgentAccessSection() {
  return (
    <AccessListSection
      title="Agent access"
      endpoint="agent-access"
      blurb={<>
        Choose who can use the Operations Agent (Jarvis) at <span className="font-mono text-[12px]">/agents</span>.
        While this list is empty, any <span className="font-medium">@hiddengem.media</span> user has access; once you add anyone,
        only people listed as <span className="font-medium">Allowed</span> can use it.
      </>}
    />
  );
}

function ChatAccessSection() {
  return (
    <AccessListSection
      title="Chat access"
      endpoint="chat-access"
      blurb={<>
        Choose who can use the client chat on the dashboard home page.
        While this list is empty, any <span className="font-medium">@hiddengem.media</span> user has access; once you add anyone,
        only people listed as <span className="font-medium">Allowed</span> can use it. Blocked users keep every other module -
        for them the Chat tab shows as <span className="font-medium">&ldquo;Coming soon&rdquo;</span> until you allow them here.
      </>}
    />
  );
}

// ── Capacity access (who sees the whole team at /capacity) ─────────────────────
//
// A SEPARATE COMPONENT FROM AccessListSection, and the reason is the copy, not
// the layout. That component's empty state reads "No one added yet - all
// @hiddengem.media users currently have access", which is true of agent_access
// and chat_access and is the exact opposite of the truth here: an empty
// capacity_access table means NOBODY sees the whole team (see
// supabase/migrations/00092_capacity_access.sql and src/lib/capacity-access.ts,
// which has no bootstrap branch and must never grow one). Reusing the component
// would have put that sentence on this screen, which is the same class of
// failure - a screen stating the opposite of the live permission - that the
// whole AccessOutcome apparatus downstream of it exists to prevent.
//
// What it does share is the failure handling, and that is shared by calling the
// same tryAccess/writeBanner rather than by re-deriving it: rows stay
// `CapacityAccessRow[] | null` so a failed read renders "could not be read"
// instead of an empty list, and a write reports whether it committed.
type CapacityScopeValue = "team" | "own_week";
type CapacityAccessRow = {
  email: string;
  scope: CapacityScopeValue;
  updated_at: string;
  updated_by: string | null;
};

/** "12 Aug 2026 by gillian@" or an honest blank. Never an invented date. */
function auditLine(r: CapacityAccessRow): string {
  const when = r.updated_at ? new Date(r.updated_at) : null;
  const stamp = when && !Number.isNaN(when.getTime())
    ? when.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
    : null;
  // updated_by is null when a script changed it through the admin-secret
  // bypass, which presents no identity. "unknown" is the honest word for that;
  // it must not be filled in with whoever is looking at the screen.
  const who = r.updated_by || "unknown";
  return stamp ? `Changed ${stamp} by ${who}` : `Last changed by ${who}`;
}

function CapacityAccessSection() {
  // `null` means UNKNOWN, never empty. Empty is a strong claim on this screen -
  // "nobody in the company can see the team board" - and only a successful read
  // may make it.
  const [rows, setRows] = useState<CapacityAccessRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const H = { "X-Dashboard-Session": "1" };
  const base = "/api/v1/admin/capacity-access";

  const load = useCallback(async () => {
    try {
      const r = await tryAccess<CapacityAccessRow>(base, { headers: H, cache: "no-store" }, "Could not read the capacity access list");
      setRows(r.rows);
      setErr(r.err);
    } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);

  function applyWrite(r: AccessOutcome<CapacityAccessRow>, saved: string): boolean {
    if (r.err === null) setRows(r.rows);
    else if (r.written !== false) setRows(null);
    setErr(writeBanner(r, saved));
    setBusy(false);
    return r.err === null || r.written === true;
  }

  async function setScope(e: string, scope: CapacityScopeValue): Promise<boolean> {
    setBusy(true); setErr(null);
    const r = await tryAccess<CapacityAccessRow>(base, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ email: e, scope }),
    }, `${scope === "team" ? "Granting the team view to" : "Restricting"} ${e} failed`);
    return applyWrite(r, scope === "team" ? `${e} now sees the whole team` : `${e} now sees only their own week`);
  }

  async function remove(e: string) {
    setBusy(true); setErr(null);
    const r = await tryAccess<CapacityAccessRow>(`${base}?email=${encodeURIComponent(e)}`, { method: "DELETE", headers: H }, `Could not remove ${e}`);
    applyWrite(r, `${e} was removed and now sees only their own week`);
  }

  async function add() {
    const e = email.trim().toLowerCase();
    if (!e.includes("@")) return;
    if (await setScope(e, "team")) setEmail("");
  }

  const teamCount = rows === null ? null : rows.filter((r) => r.scope === "team").length;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Capacity access</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-500">
          Choose who sees the <span className="font-medium">whole team</span> at{" "}
          <span className="font-mono text-[12px]">/capacity</span>. Everyone else with a{" "}
          <span className="font-medium">@hiddengem.media</span> login still sees their own week, so nobody is locked
          out by this list. Unlike Agent Access and Chat Access, an empty list here grants nothing:
          only the people below, set to <span className="font-medium">Whole team</span>, see anyone else&rsquo;s workload.
        </p>
      </div>

      {/* Add */}
      <div className="flex flex-wrap gap-2">
        <input
          type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="name@hiddengem.media"
          className="min-w-[220px] flex-1 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all placeholder:text-slate-400"
        />
        <button onClick={add} disabled={busy || !email.includes("@")}
          className="rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1f54cf] disabled:opacity-40">
          Grant team view
        </button>
      </div>

      {err && <p className="text-[12px] font-medium text-red-500">{err}</p>}

      {/* List */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-12"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
        ) : rows === null ? (
          <div className="px-5 py-12 text-center">
            <p className="text-[13px] font-semibold text-slate-800">The capacity access list could not be read.</p>
            <p className="mx-auto mt-1.5 max-w-[440px] text-[12px] leading-relaxed text-slate-500">
              This is not an empty list. Who sees the whole team is unknown right now, so do not read
              anything into the blank list. While the table is unreadable the team board itself shows
              nobody the whole team, which is deliberate. After a change, the message above is the one
              that says whether it saved.
            </p>
            <button onClick={() => { setErr(null); setLoading(true); load(); }} disabled={busy}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5] disabled:opacity-40">
              <RefreshCw size={12} /> Try again
            </button>
          </div>
        ) : rows.length === 0 ? (
          // The opposite sentence to the one AccessListSection prints, and the
          // reason this component exists.
          <p className="py-12 px-5 text-center text-[13px] text-slate-500">
            No one can see the whole team. Every @hiddengem.media user still sees their own week.
          </p>
        ) : rows.map((r) => (
          <div key={r.email} className="flex items-center gap-3 border-b border-[rgba(211,223,244,0.4)] px-5 py-4 last:border-0 hover:bg-slate-50/50 transition-colors">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-slate-800">{r.email}</span>
              <span className="block truncate text-[11px] text-slate-500">{auditLine(r)}</span>
            </span>
            <button
              role="switch" aria-checked={r.scope === "team"}
              onClick={() => setScope(r.email, r.scope === "team" ? "own_week" : "team")} disabled={busy}
              className={cn("relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40", r.scope === "team" ? "bg-[#2f66e5]" : "bg-slate-200")}
              title={r.scope === "team" ? "Sees the whole team" : "Sees their own week only"}
              aria-label={`${r.email}: ${r.scope === "team" ? "sees the whole team" : "sees their own week only"}`}
            >
              <span className={cn("inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform", r.scope === "team" ? "translate-x-[18px]" : "translate-x-0.5")} />
            </button>
            <span className={cn("hidden w-24 text-[12px] font-semibold sm:block", r.scope === "team" ? "text-[#1c8a3c]" : "text-slate-500")}>
              {r.scope === "team" ? "Whole team" : "Own week"}
            </span>
            {/* disabled={busy}, like the toggle above it. Without it one admin
                can click two trash icons in the same breath and put two
                DELETEs on the wire together - which is how the last-viewer
                race was reproduced. The rule that makes that harmless now
                lives in Postgres (migration 00092), but a screen that lets you
                fire two destructive requests at once is wrong on its own. */}
            <button onClick={() => remove(r.email)} disabled={busy} className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-500 disabled:opacity-40" aria-label={`Remove ${r.email}`}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      {/* Stated only when a read actually succeeded, for the same reason the
          empty state is. The database refuses to let this reach zero; saying so
          here is what stops the refusal reading as a bug when it fires. */}
      {teamCount !== null && (
        <p className="text-[12px] leading-relaxed text-slate-500">
          {teamCount === 0
            ? "Nobody can see the whole team. Grant someone the team view below. Reaching this state means the guard was not in place at the time - migration 00092 unapplied, or the last person removed before it was - because with it applied the database refuses to let the last one go, from this screen and from SQL alike."
            : teamCount === 1
              ? "One person can see the whole team. The last one cannot be removed or restricted - grant someone else the team view first."
              : `${teamCount} people can see the whole team. You cannot remove your own access, or the last remaining person's.`}
        </p>
      )}
    </div>
  );
}

// ── Main admin view ────────────────────────────────────────────────────────────
// Access is role-based (verified Google session): the page only renders for
// admin-and-up; super admins additionally see Agent Access + Permissions.
export default function ApiAdminView({ role }: { role: "owner" | "super_admin" | "admin" }) {
  const isSuper = role === "owner" || role === "super_admin";
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [capiTenants, setCapiTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [activeTab, setActiveTab] = useState<"keys" | "capi" | "sites" | "ghlres" | "chat" | "agents" | "capacity" | "perms">("keys");

  const load = useCallback(async () => {
    setLoading(true);
    const H = { "X-Dashboard-Session": "1" };
    // no-store: this list is edited in place (pixel IDs), so a reload must
    // always reflect what was just saved - never a browser/CDN-cached copy.
    const [keysRes, tenantsRes, capiTenantsRes] = await Promise.all([
      fetch("/api/v1/admin/keys", { headers: H, cache: "no-store" }),
      fetch("/api/v1/clients", { headers: H, cache: "no-store" }),
      fetch("/api/v1/admin/capi-pixels", { headers: H, cache: "no-store" }),
    ]);
    const keysJson = await keysRes.json();
    const tenantsJson = await tenantsRes.json();
    const capiJson = capiTenantsRes.ok ? await capiTenantsRes.json() : { clients: [], pms_tenant_ids: [] };
    setKeys(keysJson.keys ?? []);
    // Build map keyed by tenant_id (the field the capi-pixels endpoint returns)
    type CapiClient = { tenant_id: string; pixel_id: string | null; ad_account_id: string | null; capi_last_sent_at: string | null; capi_last_sent_count: number | null; capi_enabled?: boolean | null };
    const capiMap = Object.fromEntries((capiJson.clients ?? []).map((c: CapiClient) => [c.tenant_id, c]));
    const pmsIds = new Set<string>(capiJson.pms_tenant_ids ?? []);
    const allTenants: Tenant[] = (tenantsJson.clients ?? []).map((c: Tenant) => ({
      ...c,
      pixel_id: capiMap[c.id]?.pixel_id ?? null,
      ad_account_id: capiMap[c.id]?.ad_account_id ?? null,
      capi_last_sent_at: capiMap[c.id]?.capi_last_sent_at ?? null,
      capi_last_sent_count: capiMap[c.id]?.capi_last_sent_count ?? null,
      // Missing column (pre-migration) or missing row = enabled, matching send behavior
      capi_enabled: capiMap[c.id]?.capi_enabled ?? true,
    }));
    setTenants(allTenants);
    setCapiTenants(allTenants.filter(t => pmsIds.has(t.id)));
    setLoading(false);
  }, []);

  // load() flips `loading` before its first await; same async-fetch pattern
  // (and same justification) as GhlReservationsSection's effect above.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  async function toggleActive(keyId: string, current: boolean) {
    await fetch(`/api/v1/admin/keys/${keyId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ is_active: !current }),
    });
    setKeys(prev => prev.map(k => k.id === keyId ? { ...k, is_active: !current } : k));
  }

  async function revokeKey(keyId: string, name: string) {
    if (!confirm(`Delete "${name}"? This immediately invalidates all requests using it.`)) return;
    await fetch(`/api/v1/admin/keys/${keyId}`, { method: "DELETE", headers: { "X-Dashboard-Session": "1" } });
    setKeys(prev => prev.filter(k => k.id !== keyId));
  }

  async function rotateKey(keyId: string, name: string) {
    if (!confirm(`Rotate "${name}"? The current key stops working immediately and a new one is generated.`)) return;
    const res = await fetch(`/api/v1/admin/keys/${keyId}/rotate`, { method: "POST", headers: { "X-Dashboard-Session": "1" } });
    const j = await res.json();
    if (!res.ok) { alert(j.error); return; }
    setKeys(prev => prev.filter(k => k.id !== keyId));
    await load();
    setRevealedKey(j.key.raw_key);
  }

  const filtered = keys.filter(k => !filter || k.name.toLowerCase().includes(filter.toLowerCase()) || k.tenant_name.toLowerCase().includes(filter.toLowerCase()));

  // Admins see API Keys + Meta CAPI; super admins also manage agents + roles
  // Admin tier: API Keys, Chat Access, Site Command (per Leshan 2026-08-09).
  // Everything else - Meta CAPI, GHL Reservations, Agent Access, Permissions -
  // is super-admin+.
  const tabs = [
    { id: "keys" as const, label: "API Keys", icon: Key },
    ...(isSuper ? [
      { id: "capi" as const, label: "Meta CAPI", icon: Target },
      // Writes to a client's CRM, kept to super-admin+ like the other privileged tabs.
      { id: "ghlres" as const, label: "GHL Reservations", icon: Zap },
    ] : []),
    { id: "chat" as const, label: "Chat Access", icon: MessageSquare },
    ...(isSuper ? [{ id: "agents" as const, label: "Agent Access", icon: Shield }] : []),
    // Super-admin only, matching Agent Access and the capacity-access route's
    // own isSuperPlus check. The tab being hidden is not the gate - the route
    // re-checks the role on every call (PLAN 8e) - it is just the honest thing
    // to show an admin who could not use it.
    ...(isSuper ? [{ id: "capacity" as const, label: "Capacity Access", icon: UserSquare }] : []),
    { id: "sites" as const, label: "Site Command", icon: Globe },
    ...(isSuper ? [{ id: "perms" as const, label: "Permissions", icon: Users }] : []),
  ];

  return (
    <div className="min-h-screen" style={{ background: "radial-gradient(ellipse at 60% 0%, rgba(47,102,229,0.06) 0%, transparent 50%), radial-gradient(ellipse at 40% 100%, rgba(124,77,243,0.04) 0%, transparent 50%), #f0f4fb" }}>

      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-[rgba(211,223,244,0.6)] bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-2 px-4 sm:px-6">
          <Link
            href="/"
            title="Back to dashboard"
            className="flex min-w-0 items-center gap-3 rounded-xl transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.3)] focus-visible:ring-offset-2"
          >
            <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl border border-[rgba(193,209,236,0.8)] bg-white shadow-[0_2px_8px_rgba(47,102,229,0.12)]">
              <Gem size={16} className="text-[#2f66e5]" strokeWidth={1.75} />
            </div>
            <div className="min-w-0 truncate">
              <span className="text-[15px] font-bold tracking-[-0.02em] text-slate-900">HiddenGem AI</span>
              <span className="ml-2 hidden text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 sm:inline">Admin</span>
            </div>
          </Link>
          <div className="flex flex-shrink-0 items-center gap-2 sm:gap-3">
            <Link
              href="/"
              aria-label="Back to dashboard"
              className="flex flex-shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-500 transition-all hover:border-[rgba(47,102,229,0.3)] hover:text-[#2f66e5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.3)] focus-visible:ring-offset-2"
            >
              <Home size={13} strokeWidth={2} />
              <span className="hidden sm:inline">Dashboard</span>
            </Link>
            <div className="hidden items-center gap-2 text-[12px] font-medium text-slate-500 md:flex">
              <span className="h-2 w-2 rounded-full bg-[#30d158]" />
              Authenticated
            </div>
            <button
              onClick={async () => {
                const { getSupabaseBrowserClient } = await import("@/lib/supabase/browser");
                await getSupabaseBrowserClient().auth.signOut();
                window.location.href = "/";
              }}
              aria-label="Log out"
              className="flex flex-shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-500 transition-all hover:border-red-200 hover:text-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(47,102,229,0.3)] focus-visible:ring-offset-2"
            >
              <LogOut size={13} strokeWidth={2} />
              <span className="hidden sm:inline">Log Out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6">


        {/* Tabs - scrollable on narrow screens (4 tabs for super admins) */}
        <div className="mb-6 border-b border-[rgba(211,223,244,0.6)]">
          <div className="flex gap-1 overflow-x-auto">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => setActiveTab(id)}
                className={cn("flex flex-shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2.5 text-[13px] font-semibold transition-colors border-b-2",
                  activeTab === id ? "border-[#2f66e5] text-[#2f66e5]" : "border-transparent text-slate-500 hover:text-slate-700")}>
                <Icon size={14} strokeWidth={2} />{label}
              </button>
            ))}
            {/* A LINK, not a tab, because it is a different page. The capacity
                staff registry lives at /admin/capacity-people rather than
                inside this file, and until this line existed the only way to
                reach it was to type the URL - so the one screen where the CRM
                sheet's spelling of each name gets entered was unreachable by
                anyone who had not been told the path. Super-admin only, to
                match the page's own gate and its route's. */}
            {isSuper && (
              <Link
                href="/admin/capacity-people"
                className="flex flex-shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[13px] font-semibold text-slate-500 transition-colors hover:text-slate-700"
              >
                <UserSquare size={14} strokeWidth={2} />Capacity People
              </Link>
            )}
            {/* Same reasoning, second screen. /admin/capacity-client-map is where
                an Asana board is bound to a client; the matcher refuses every
                ambiguous board on purpose, so the queue it leaves behind is only
                worth building if somebody can find it. */}
            {isSuper && (
              <Link
                href="/admin/capacity-client-map"
                className="flex flex-shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[13px] font-semibold text-slate-500 transition-colors hover:text-slate-700"
              >
                <UserSquare size={14} strokeWidth={2} />Board Mapping
              </Link>
            )}
            {/* Third screen, same reasoning. /admin/sheet-reconcile is the only
                thing in the platform that reads the client management sheet as
                a whole DOCUMENT - sync-sheet reads its first tab and there are
                nine - so it is the only place the drift between the sheet and
                the platform is visible at all. Super-admin only, matching the
                page's gate and the route's. */}
            {isSuper && (
              <Link
                href="/admin/sheet-reconcile"
                className="flex flex-shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[13px] font-semibold text-slate-500 transition-colors hover:text-slate-700"
              >
                <UserSquare size={14} strokeWidth={2} />Sheet Reconcile
              </Link>
            )}
          </div>
        </div>

        {activeTab === "keys" && (
          <div className="space-y-6">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">API Keys</h2>
              <p className="text-[13px] text-slate-500 mt-1">Create and manage per-client API keys for external integrations.</p>
            </div>

            {/* Key stats - live under this tab */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-2">
              {[
                { icon: Key, label: "Total Keys", value: String(keys.length) },
                { icon: Shield, label: "Active Keys", value: String(keys.filter(k => k.is_active).length) },
              ].map(({ icon: Icon, label, value }) => (
                <div key={label} className="rounded-2xl px-5 py-4 border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
                  <div className="flex items-center gap-2 mb-2">
                    <Icon size={13} className="text-slate-500" strokeWidth={1.75} />
                    <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{label}</span>
                  </div>
                  <span className="text-[28px] font-bold tracking-[-0.04em] text-slate-900">{value}</span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-4 flex-wrap">
              <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search keys or clients…"
                className="w-full sm:max-w-sm rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-4 py-2.5 text-[13px] text-slate-700 placeholder:text-slate-500 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all shadow-[0_2px_4px_rgba(15,23,42,0.04)]" />
              <button onClick={() => setShowCreate(true)}
                className="flex items-center gap-2 rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.3)] hover:bg-[#1f54cf] transition-colors">
                <Plus size={14} strokeWidth={2.5} /> New API Key
              </button>
            </div>


            {/* The fixed grid columns need ~880px - below lg the card layout is
                used instead so Uses/Expiry/Actions are never clipped */}
            <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
              <div className="hidden lg:grid grid-cols-[1fr_160px_120px_90px_100px_80px_90px_100px] px-5 py-3 border-b border-[rgba(211,223,244,0.6)] bg-[#f8faff] text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">
                <span>Key</span><span>Client</span><span>Prefix</span><span>Scopes</span><span>Last Used</span><span className="text-right">Uses</span><span className="text-right">Expiry</span><span className="text-right">Actions</span>
              </div>
              {loading ? (
                <div className="flex justify-center py-12"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
              ) : filtered.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-slate-500">{filter ? "No keys match." : "No API keys yet."}</div>
              ) : filtered.map((key) => (
                <div key={key.id} className={cn("border-b border-[rgba(211,223,244,0.4)] last:border-0 hover:bg-slate-50/60 transition-colors", !key.is_active && "opacity-50")}>
                  <div className="hidden lg:grid grid-cols-[1fr_160px_120px_90px_100px_80px_90px_100px] items-center px-5 py-4">
                    <div>
                      <p className="text-[13px] font-semibold text-slate-900">{key.name}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">Created {fmtDate(key.created_at)}</p>
                    </div>
                    <span className="text-[12px] font-medium text-slate-700 truncate">{key.tenant_name}</span>
                    <code className="text-[11px] font-mono text-slate-500">{key.key_prefix}•••</code>
                    <div className="flex flex-wrap gap-1">
                      {key.scopes?.map(s => <span key={s} className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[#2f66e5]">{s}</span>)}
                    </div>
                    <span className="text-[12px] text-slate-500">{fmtDate(key.last_used_at)}</span>
                    <span className="text-right text-[13px] font-semibold text-slate-800">{fmtNum(key.requests_count ?? 0)}</span>
                    <span className="text-right">
                      <span className={cn("text-[10px] font-semibold px-2 py-0.5 rounded-full border",
                        key.expires_at ? "bg-amber-50 text-amber-600 border-amber-200" : "bg-[rgba(48,209,88,0.1)] text-[#30d158] border-[rgba(48,209,88,0.2)]")}>
                        {fmtDate(key.expires_at)}
                      </span>
                    </span>
                    <div className="flex items-center justify-end gap-1.5">
                      <button onClick={() => rotateKey(key.id, key.name)} title="Rotate key" className="p-1.5 rounded-lg text-slate-500 hover:text-amber-500 transition-colors">
                        <RotateCcw size={14} />
                      </button>
                      <button onClick={() => toggleActive(key.id, key.is_active)} title={key.is_active ? "Disable" : "Enable"} className="p-1.5 rounded-lg text-slate-500 hover:text-[#2f66e5] transition-colors">
                        {key.is_active ? <ToggleRight size={16} className="text-[#2f66e5]" /> : <ToggleLeft size={16} />}
                      </button>
                      <button onClick={() => revokeKey(key.id, key.name)} className="p-1.5 rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-500 transition-colors">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  {/* Mobile/tablet card */}
                  <div className="lg:hidden px-4 py-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[13px] font-semibold text-slate-900">{key.name}</p>
                        <p className="text-[12px] text-slate-500">{key.tenant_name}</p>
                      </div>
                      <div className="flex gap-2">
                        <button onClick={() => rotateKey(key.id, key.name)} title="Rotate key" className="p-2.5 text-slate-500 hover:text-amber-500"><RotateCcw size={14} /></button>
                        <button onClick={() => toggleActive(key.id, key.is_active)} title={key.is_active ? "Disable" : "Enable"} className="p-2.5 text-slate-500">
                          {key.is_active ? <ToggleRight size={18} className="text-[#2f66e5]" /> : <ToggleLeft size={18} />}
                        </button>
                        <button onClick={() => revokeKey(key.id, key.name)} title="Delete key" className="p-2.5 text-slate-500 hover:text-red-500"><Trash2 size={14} /></button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 font-mono">{key.key_prefix}••• · Last used {fmtDate(key.last_used_at)} · {fmtNum(key.requests_count ?? 0)} uses{key.expires_at ? ` · Expires ${fmtDate(key.expires_at)}` : ""}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {isSuper && activeTab === "capi" && <CapiSection tenants={capiTenants} />}

        {activeTab === "sites" && <SiteCommandSection />}

        {isSuper && activeTab === "ghlres" && <GhlReservationsSection />}

        {activeTab === "chat" && <ChatAccessSection />}

        {isSuper && activeTab === "agents" && <AgentAccessSection />}

        {isSuper && activeTab === "capacity" && <CapacityAccessSection />}

        {isSuper && activeTab === "perms" && <PermissionsSection />}
      </div>

      {/* Create key modal */}
      {showCreate && (
        <CreateKeyModal tenants={tenants}
          onCreated={(rawKey) => { setRevealedKey(rawKey); setShowCreate(false); load(); }}
          onClose={() => setShowCreate(false)} />
      )}

      {/* Key reveal modal - blocking, must copy before dismissing */}
      {revealedKey && (
        <KeyRevealModal rawKey={revealedKey} onClose={() => setRevealedKey(null)} />
      )}
    </div>
  );
}

// ── Key reveal modal ───────────────────────────────────────────────────────────
function KeyRevealModal({ rawKey, onClose }: { rawKey: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    copyToClipboard(rawKey, () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-16 sm:items-center sm:pt-4">
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm animate-fade-in" />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.18)] border border-[rgba(211,223,244,0.92)] overflow-hidden animate-slide-up">
        {/* Green header */}
        <div className="bg-[#30d158] px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20">
              <Key size={18} className="text-white" strokeWidth={2} />
            </div>
            <div>
              <p className="text-[16px] font-bold text-white">API Key Created</p>
              <p className="text-[13px] text-white/80">Copy it now - this is the only time you&apos;ll see the full key</p>
            </div>
          </div>
        </div>

        <div className="px-6 py-6 space-y-4">
          {/* Key display */}
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-2">Your API Key</label>
            <div className="relative">
              <code
                onClick={handleCopy}
                className="block w-full rounded-xl border-2 border-[rgba(48,209,88,0.3)] bg-[#f8fff9] px-4 py-3.5 text-[13px] font-mono text-slate-900 break-all cursor-pointer select-all hover:border-[#30d158] transition-colors"
                title="Click to copy"
              >
                {rawKey}
              </code>
              <span className="absolute right-3 top-3 text-[10px] text-slate-500">click to copy</span>
            </div>
          </div>

          {/* Copy button */}
          <button
            onClick={handleCopy}
            className={cn(
              "w-full flex items-center justify-center gap-2 rounded-xl py-3.5 text-[14px] font-semibold transition-all",
              copied
                ? "bg-[#30d158] text-white"
                : "bg-slate-900 text-white hover:bg-slate-800"
            )}
          >
            {copied ? <Check size={16} strokeWidth={2.5} /> : <Copy size={16} />}
            {copied ? "Copied to clipboard!" : "Copy API Key"}
          </button>

          {/* Warning */}
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <p className="text-[12px] text-amber-800 leading-relaxed">
              <strong>Store this key somewhere safe.</strong> For security, we only show it once and store a hash. If you lose it, delete this key and create a new one.
            </p>
          </div>

          {/* Dismiss */}
          <button
            onClick={onClose}
            className="w-full py-2.5 rounded-xl border border-[rgba(211,223,244,0.92)] text-[13px] text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors"
          >
            {copied ? "Done" : "I've copied it - close"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Create key modal ───────────────────────────────────────────────────────────
function CreateKeyModal({ tenants, onCreated, onClose }: {
  tenants: Tenant[];
  onCreated: (rawKey: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const [scopes, setScopes] = useState(["chat", "read"]);
  const [rateLimit, setRateLimit] = useState(60);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function toggleScope(s: string) { setScopes(p => p.includes(s) ? p.filter(x => x !== s) : [...p, s]); }

  async function create() {
    if (!name.trim() || !tenantId) return;
    setCreating(true); setErr(null);
    const res = await fetch("/api/v1/admin/keys", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ name: name.trim(), tenant_id: tenantId, scopes, rate_limit: rateLimit }),
    });
    const j = await res.json();
    if (!res.ok) { setErr(j.error); setCreating(false); return; }
    onCreated(j.key.raw_key);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-16 sm:items-center sm:pt-4" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-md bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.18)] border border-[rgba(211,223,244,0.92)] animate-slide-up">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[rgba(211,223,244,0.6)]">
          <h3 className="text-[16px] font-semibold text-slate-900">Create API Key</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-500 hover:text-slate-600"><X size={16} /></button>
        </div>
        <div className="px-6 py-5 space-y-4">
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Key name</label>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Zapier integration" autoFocus
              className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all" />
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Client</label>
            <select value={tenantId} onChange={e => setTenantId(e.target.value)}
              className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all bg-white">
              {tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Scopes</label>
            <div className="flex gap-2 flex-wrap">
              {["chat", "read", "*"].map(s => (
                <button key={s} onClick={() => toggleScope(s)}
                  className={cn("px-3 py-1.5 rounded-lg border text-[12px] font-mono font-semibold transition-colors",
                    scopes.includes(s) ? "border-[rgba(47,102,229,0.4)] bg-[rgba(47,102,229,0.1)] text-[#2f66e5]" : "border-[rgba(211,223,244,0.92)] text-slate-500 hover:border-slate-300")}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Rate limit (req/min)</label>
            <input type="number" value={rateLimit} onChange={e => setRateLimit(Number(e.target.value))} min={1} max={600}
              className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all" />
          </div>
          {err && <p className="text-[12px] text-red-500">{err}</p>}
        </div>
        <div className="flex items-center justify-end gap-3 px-6 pb-5">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-[13px] text-slate-600 hover:text-slate-800 transition-colors">Cancel</button>
          <button onClick={create} disabled={creating || !name.trim() || !tenantId}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#2f66e5] text-white text-[13px] font-semibold hover:bg-[#1f54cf] disabled:opacity-40 transition-colors">
            {creating ? <Loader2 size={12} className="animate-spin" /> : <Key size={12} strokeWidth={2.5} />}
            {creating ? "Creating…" : "Create key"}
          </button>
        </div>
      </div>
    </div>
  );
}
