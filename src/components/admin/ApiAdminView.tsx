"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Key, Plus, Trash2, Eye, EyeOff, Check, Copy, Loader2,
  ToggleLeft, ToggleRight, Shield, Activity, DollarSign, Gem, X,
  Target, RefreshCw, BarChart2, ChevronRight,
} from "lucide-react";
import { cn } from "@/lib/utils";

type ApiKey = {
  id: string; name: string; key_prefix: string; tenant_id: string; tenant_name: string;
  scopes: string[]; rate_limit: number; is_active: boolean;
  last_used_at: string | null; created_at: string;
  usage_30d: { requests: number; input_tokens: number; output_tokens: number; cost_usd: number };
};
type Tenant = { id: string; name: string; pixel_id?: string | null };

function fmtDate(d: string | null) {
  if (!d) return "Never";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function fmtNum(n: number) { return n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n); }

// ── Lock screen ────────────────────────────────────────────────────────────────
function LockScreen({ onUnlock }: { onUnlock: (s: string) => void }) {
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(false);

  async function attempt() {
    if (!value.trim()) return;
    setChecking(true); setError(false);
    const res = await fetch("/api/v1/admin/keys", { headers: { "X-Admin-Secret": value } });
    setChecking(false);
    if (res.ok) onUnlock(value);
    else { setError(true); setValue(""); }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: "radial-gradient(ellipse at 60% 0%, rgba(47,102,229,0.08) 0%, transparent 60%), radial-gradient(ellipse at 40% 100%, rgba(124,77,243,0.06) 0%, transparent 60%), #f0f4fb" }}>
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex h-16 w-16 items-center justify-center rounded-[22px] bg-white shadow-[0_8px_32px_rgba(47,102,229,0.18)] border border-[rgba(211,223,244,0.6)] mb-4">
            <Gem size={28} className="text-[#2f66e5]" strokeWidth={1.5} />
          </div>
          <h1 className="text-[28px] font-bold tracking-[-0.04em] text-slate-900">HiddenGem Admin</h1>
          <p className="text-[14px] text-slate-500 mt-1.5">Restricted access — team only</p>
        </div>
        <div className="bg-white/90 backdrop-blur-xl rounded-3xl shadow-[0_32px_80px_rgba(15,23,42,0.12)] border border-white/60 px-8 py-8 space-y-5">
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">Admin secret</label>
            <div className="relative">
              <input
                type={show ? "text" : "password"}
                value={value}
                onChange={e => { setValue(e.target.value); setError(false); }}
                onKeyDown={e => e.key === "Enter" && attempt()}
                placeholder="Enter secret"
                autoFocus
                className={cn(
                  "w-full rounded-xl border px-4 py-3.5 pr-10 text-[14px] text-slate-900 outline-none transition-all",
                  error ? "border-red-300 bg-red-50 focus:ring-2 focus:ring-red-100" : "border-[rgba(211,223,244,0.92)] bg-white focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)]"
                )}
              />
              <button type="button" onClick={() => setShow(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                {show ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            {error && <p className="text-[12px] text-red-500">Incorrect secret</p>}
          </div>
          <button onClick={attempt} disabled={checking || !value.trim()}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#2f66e5] py-3.5 text-[14px] font-semibold text-white transition-all hover:bg-[#1f54cf] disabled:opacity-40">
            {checking ? <Loader2 size={14} className="animate-spin" /> : <ChevronRight size={14} />}
            {checking ? "Verifying…" : "Access dashboard"}
          </button>
        </div>
        <p className="text-center text-[12px] text-slate-400 mt-5">HiddenGem Media · Internal tools</p>
      </div>
    </div>
  );
}

// ── CAPI section ───────────────────────────────────────────────────────────────
function CapiSection({ secret, tenants }: { secret: string; tenants: Tenant[] }) {
  const [pixelMap, setPixelMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});

  useEffect(() => {
    const map: Record<string, string> = {};
    tenants.forEach(t => { if (t.pixel_id) map[t.id] = t.pixel_id; });
    setPixelMap(map);
  }, [tenants]);

  async function savePixel(tenantId: string) {
    setSaving(tenantId);
    await fetch(`/api/v1/clients/${tenantId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ pixel_id: pixelMap[tenantId] || null }),
    });
    setSaving(null);
    setResults(r => ({ ...r, [tenantId]: "✓ Saved" }));
    setTimeout(() => setResults(r => { const n = { ...r }; delete n[tenantId]; return n; }), 2000);
  }

  async function syncCapi(tenantId: string) {
    setSyncing(tenantId);
    const r = await fetch(`/api/v1/clients/${tenantId}/meta-capi/sync`, {
      method: "POST", headers: { "X-Dashboard-Session": "1" },
    });
    const j = await r.json().catch(() => ({}));
    setSyncing(null);
    setResults(r2 => ({ ...r2, [tenantId]: r.ok ? `✓ ${j.sent ?? 0} events sent` : `Error: ${j.error}` }));
  }

  const configured = tenants.filter(t => pixelMap[t.id]);
  const missing = tenants.filter(t => !pixelMap[t.id]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Meta Conversions API</h2>
        <p className="text-[13px] text-slate-500 mt-1">Assign pixel IDs and sync bookings to Meta for each client. Syncs automatically every 4 hours.</p>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Clients configured", value: String(configured.length), color: "text-[#2f66e5]" },
          { label: "Missing pixel ID", value: String(missing.length), color: "text-amber-500" },
          { label: "Total clients", value: String(tenants.length), color: "text-slate-800" },
        ].map(s => (
          <div key={s.label} className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white px-5 py-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{s.label}</p>
            <p className={cn("text-[28px] font-bold tracking-[-0.04em] mt-1", s.color)}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Client table */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
        <div className="hidden sm:grid grid-cols-[1fr_200px_100px] px-5 py-3 border-b border-[rgba(211,223,244,0.6)] bg-[#f8faff] text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">
          <span>Client</span><span>Pixel ID</span><span className="text-right">Actions</span>
        </div>
        {tenants.map((t, i) => {
          const hasPixel = !!pixelMap[t.id];
          return (
            <div key={t.id} className={cn("px-5 py-4 border-b border-[rgba(211,223,244,0.4)] last:border-0 hover:bg-slate-50/60 transition-colors")}>
              <div className="flex flex-col sm:grid sm:grid-cols-[1fr_200px_100px] sm:items-center gap-3">
                <div className="flex items-center gap-3">
                  <div className={cn("h-2 w-2 rounded-full flex-shrink-0", hasPixel ? "bg-[#30d158]" : "bg-amber-400")} />
                  <span className="text-[13px] font-semibold text-slate-800">{t.name}</span>
                </div>
                <input
                  value={pixelMap[t.id] ?? ""}
                  onChange={e => setPixelMap(m => ({ ...m, [t.id]: e.target.value }))}
                  placeholder="Enter Pixel ID"
                  className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2 text-[12px] font-mono text-slate-800 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all placeholder:text-slate-300"
                />
                <div className="flex items-center justify-end gap-2">
                  <button onClick={() => savePixel(t.id)} disabled={saving === t.id}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[rgba(47,102,229,0.08)] text-[var(--brand)] text-[11px] font-semibold hover:bg-[rgba(47,102,229,0.14)] transition-colors disabled:opacity-40">
                    {saving === t.id ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} strokeWidth={2.5} />}
                    Save
                  </button>
                  {hasPixel && (
                    <button onClick={() => syncCapi(t.id)} disabled={syncing === t.id}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-semibold hover:bg-slate-200 transition-colors disabled:opacity-40">
                      {syncing === t.id ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} strokeWidth={2.5} />}
                      Sync
                    </button>
                  )}
                </div>
              </div>
              {results[t.id] && (
                <p className={cn("mt-1.5 text-[11px] font-medium", results[t.id].startsWith("✓") ? "text-[#30d158]" : "text-red-500")}>{results[t.id]}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Main admin view ────────────────────────────────────────────────────────────
export default function ApiAdminView() {
  const [secret, setSecret] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [activeTab, setActiveTab] = useState<"keys" | "capi">("keys");

  const load = useCallback(async (s: string) => {
    setLoading(true);
    const [keysRes, tenantsRes, capiTenantsRes] = await Promise.all([
      fetch("/api/v1/admin/keys", { headers: { "X-Admin-Secret": s } }),
      fetch("/api/v1/clients", { headers: { "X-Dashboard-Session": "1" } }),
      fetch("/api/v1/admin/capi-pixels", { headers: { "X-Admin-Secret": s } }),
    ]);
    const keysJson = await keysRes.json();
    const tenantsJson = await tenantsRes.json();
    const capiJson = capiTenantsRes.ok ? await capiTenantsRes.json() : { clients: [] };
    setKeys(keysJson.keys ?? []);
    // Merge pixel_id from CAPI endpoint into tenants
    const pixelMap = Object.fromEntries((capiJson.clients ?? []).map((c: { id: string; pixel_id: string }) => [c.id, c.pixel_id]));
    setTenants((tenantsJson.clients ?? []).map((c: Tenant) => ({ ...c, pixel_id: pixelMap[c.id] ?? null })));
    setLoading(false);
  }, []);

  function handleUnlock(s: string) { setSecret(s); load(s); }

  async function toggleActive(keyId: string, current: boolean) {
    await fetch(`/api/v1/admin/keys/${keyId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", "X-Admin-Secret": secret! },
      body: JSON.stringify({ is_active: !current }),
    });
    setKeys(prev => prev.map(k => k.id === keyId ? { ...k, is_active: !current } : k));
  }

  async function revokeKey(keyId: string, name: string) {
    if (!confirm(`Delete "${name}"? This immediately invalidates all requests using it.`)) return;
    await fetch(`/api/v1/admin/keys/${keyId}`, { method: "DELETE", headers: { "X-Admin-Secret": secret! } });
    setKeys(prev => prev.filter(k => k.id !== keyId));
  }

  if (!secret) return <LockScreen onUnlock={handleUnlock} />;

  const filtered = keys.filter(k => !filter || k.name.toLowerCase().includes(filter.toLowerCase()) || k.tenant_name.toLowerCase().includes(filter.toLowerCase()));
  const totalRequests = keys.reduce((s, k) => s + k.usage_30d.requests, 0);
  const totalCost = keys.reduce((s, k) => s + k.usage_30d.cost_usd, 0);

  const tabs = [
    { id: "keys" as const, label: "API Keys", icon: Key },
    { id: "capi" as const, label: "Meta CAPI", icon: Target },
  ];

  return (
    <div className="min-h-screen" style={{ background: "radial-gradient(ellipse at 60% 0%, rgba(47,102,229,0.06) 0%, transparent 50%), radial-gradient(ellipse at 40% 100%, rgba(124,77,243,0.04) 0%, transparent 50%), #f0f4fb" }}>

      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-[rgba(211,223,244,0.6)] bg-white/80 backdrop-blur-xl">
        <div className="mx-auto max-w-[1200px] px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[rgba(193,209,236,0.8)] bg-white shadow-[0_2px_8px_rgba(47,102,229,0.12)]">
              <Gem size={16} className="text-[#2f66e5]" strokeWidth={1.75} />
            </div>
            <div>
              <span className="text-[15px] font-bold tracking-[-0.02em] text-slate-900">HiddenGem</span>
              <span className="ml-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">Admin</span>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[12px] font-medium text-slate-500">
            <span className="h-2 w-2 rounded-full bg-[#30d158]" />
            Authenticated
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6">

        {/* Summary stats */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 mb-8">
          {[
            { icon: Key, label: "Total Keys", value: String(keys.length), accent: false },
            { icon: Shield, label: "Active Keys", value: String(keys.filter(k => k.is_active).length), accent: false },
            { icon: Activity, label: "Requests (30d)", value: fmtNum(totalRequests), accent: false },
            { icon: DollarSign, label: "Est. Cost (30d)", value: `$${totalCost.toFixed(2)}`, accent: true },
          ].map(({ icon: Icon, label, value, accent }) => (
            <div key={label} className={cn("rounded-2xl px-5 py-4 border shadow-[0_2px_8px_rgba(15,23,42,0.04)]",
              accent ? "bg-[#0f172a] border-[#0f172a] text-white" : "bg-white border-[rgba(211,223,244,0.92)]")}>
              <div className="flex items-center gap-2 mb-2">
                <Icon size={13} className={accent ? "text-slate-400" : "text-slate-400"} strokeWidth={1.75} />
                <span className={cn("text-[10px] font-semibold uppercase tracking-[0.1em]", accent ? "text-slate-400" : "text-slate-400")}>{label}</span>
              </div>
              <span className={cn("text-[26px] font-bold tracking-[-0.04em]", accent ? "text-white" : "text-slate-900")}>{value}</span>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mb-6 border-b border-[rgba(211,223,244,0.6)]">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} onClick={() => setActiveTab(id)}
              className={cn("flex items-center gap-2 px-4 py-2.5 text-[13px] font-semibold transition-colors border-b-2 -mb-px",
                activeTab === id ? "border-[#2f66e5] text-[#2f66e5]" : "border-transparent text-slate-500 hover:text-slate-700")}>
              <Icon size={14} strokeWidth={2} />{label}
            </button>
          ))}
        </div>

        {activeTab === "keys" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search keys or clients…"
                className="w-full sm:max-w-sm rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-4 py-2.5 text-[13px] text-slate-700 placeholder:text-slate-400 outline-none focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all shadow-[0_2px_4px_rgba(15,23,42,0.04)]" />
              <button onClick={() => setShowCreate(true)}
                className="flex items-center gap-2 rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.3)] hover:bg-[#1f54cf] transition-colors">
                <Plus size={14} strokeWidth={2.5} /> New API Key
              </button>
            </div>

            {revealedKey && (
              <div className="rounded-2xl border border-[rgba(48,209,88,0.3)] bg-[rgba(48,209,88,0.06)] p-4 space-y-2">
                <p className="text-[13px] font-semibold text-[#30d158]">Key created — copy it now. It won't be shown again.</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-xl border border-[rgba(48,209,88,0.2)] bg-white px-3 py-2 text-[12px] font-mono text-slate-800 break-all select-all">{revealedKey}</code>
                  <button onClick={() => navigator.clipboard.writeText(revealedKey).then(() => {})}
                    className="flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 text-white text-[12px] font-semibold hover:bg-slate-900 transition-colors">
                    <Copy size={12} /> Copy
                  </button>
                  <button onClick={() => setRevealedKey(null)} className="p-2 text-slate-400 hover:text-slate-600"><X size={14} /></button>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
              <div className="hidden sm:grid grid-cols-[1fr_160px_120px_90px_120px_120px_80px] px-5 py-3 border-b border-[rgba(211,223,244,0.5)] bg-[#f8faff] text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">
                <span>Key</span><span>Client</span><span>Prefix</span><span>Scopes</span><span>Last Used</span><span>30d Usage</span><span className="text-right">Actions</span>
              </div>
              {loading ? (
                <div className="flex justify-center py-16"><Loader2 size={18} className="text-[#2f66e5] animate-spin" /></div>
              ) : filtered.length === 0 ? (
                <div className="py-16 text-center text-[13px] text-slate-400">{filter ? "No keys match." : "No API keys yet."}</div>
              ) : filtered.map((key, i) => (
                <div key={key.id} className={cn("border-b border-[rgba(211,223,244,0.4)] last:border-0 hover:bg-slate-50/60 transition-colors", !key.is_active && "opacity-50")}>
                  <div className="hidden sm:grid grid-cols-[1fr_160px_120px_90px_120px_120px_80px] items-center px-5 py-4">
                    <div>
                      <p className="text-[13px] font-semibold text-slate-900">{key.name}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Created {fmtDate(key.created_at)}</p>
                    </div>
                    <span className="text-[12px] font-medium text-slate-700 truncate">{key.tenant_name}</span>
                    <code className="text-[11px] font-mono text-slate-500">{key.key_prefix}•••</code>
                    <div className="flex flex-wrap gap-1">
                      {key.scopes?.map(s => <span key={s} className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[#2f66e5]">{s}</span>)}
                    </div>
                    <span className="text-[12px] text-slate-500">{fmtDate(key.last_used_at)}</span>
                    <div>
                      <p className="text-[12px] font-semibold text-slate-800">{fmtNum(key.usage_30d.requests)} req</p>
                      <p className="text-[11px] text-slate-400">${key.usage_30d.cost_usd.toFixed(2)}</p>
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button onClick={() => toggleActive(key.id, key.is_active)} title={key.is_active ? "Disable" : "Enable"} className="p-1.5 rounded-lg text-slate-400 hover:text-[#2f66e5] transition-colors">
                        {key.is_active ? <ToggleRight size={16} className="text-[#2f66e5]" /> : <ToggleLeft size={16} />}
                      </button>
                      <button onClick={() => revokeKey(key.id, key.name)} className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 transition-colors">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  {/* Mobile card */}
                  <div className="sm:hidden px-4 py-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[13px] font-semibold text-slate-900">{key.name}</p>
                        <p className="text-[12px] text-slate-500">{key.tenant_name}</p>
                      </div>
                      <div className="flex gap-1">
                        <button onClick={() => toggleActive(key.id, key.is_active)} className="p-1.5 text-slate-400">
                          {key.is_active ? <ToggleRight size={18} className="text-[#2f66e5]" /> : <ToggleLeft size={18} />}
                        </button>
                        <button onClick={() => revokeKey(key.id, key.name)} className="p-1.5 text-slate-400 hover:text-red-500"><Trash2 size={14} /></button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-400 font-mono">{key.key_prefix}••• · Last used {fmtDate(key.last_used_at)} · {fmtNum(key.usage_30d.requests)} req</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "capi" && <CapiSection secret={secret} tenants={tenants} />}
      </div>

      {/* Create key modal */}
      {showCreate && (
        <CreateKeyModal tenants={tenants} secret={secret!}
          onCreated={(rawKey) => { setRevealedKey(rawKey); setShowCreate(false); load(secret!); }}
          onClose={() => setShowCreate(false)} />
      )}
    </div>
  );
}

// ── Create key modal ───────────────────────────────────────────────────────────
function CreateKeyModal({ tenants, secret, onCreated, onClose }: {
  tenants: Tenant[]; secret: string;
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
      method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Secret": secret },
      body: JSON.stringify({ name: name.trim(), tenant_id: tenantId, scopes, rate_limit: rateLimit }),
    });
    const j = await res.json();
    if (!res.ok) { setErr(j.error); setCreating(false); return; }
    onCreated(j.key.raw_key);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.18)] border border-[rgba(211,223,244,0.92)]">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[rgba(211,223,244,0.6)]">
          <h3 className="text-[16px] font-semibold text-slate-900">Create API Key</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"><X size={16} /></button>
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
              className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] transition-all appearance-none bg-white">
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
              className="w-full rounded-xl border border-[rgba(211,223,244,0.92)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[#2f66e5] transition-all" />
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
