"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Key, Plus, Trash2, Eye, EyeOff, Check, Copy, Loader2,
  ToggleLeft, ToggleRight, Shield, Activity, DollarSign, Gem, X,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ── types ─────────────────────────────────────────────────────────────────────
type ApiKey = {
  id: string; name: string; key_prefix: string; tenant_id: string; tenant_name: string;
  scopes: string[]; rate_limit: number; is_active: boolean;
  last_used_at: string | null; created_at: string;
  usage_30d: { requests: number; input_tokens: number; output_tokens: number; cost_usd: number };
};
type Tenant = { id: string; name: string };

// ── helpers ───────────────────────────────────────────────────────────────────
function fmtDate(d: string | null) {
  if (!d) return "Never";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function fmtNum(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n);
}

// ── lock screen ───────────────────────────────────────────────────────────────
function LockScreen({ onUnlock }: { onUnlock: (secret: string) => void }) {
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(false);

  async function attempt() {
    if (!value.trim()) return;
    setChecking(true); setError(false);
    const res = await fetch("/api/v1/admin/keys", { headers: { "X-Admin-Secret": value } });
    setChecking(false);
    if (res.ok) { onUnlock(value); }
    else { setError(true); setValue(""); }
  }

  return (
    <div className="min-h-screen bg-[#eef4fd] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="bg-white rounded-3xl shadow-[0_32px_80px_rgba(15,23,42,0.14)] border border-[rgba(211,223,244,0.92)] px-8 py-10 space-y-6">
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="relative">
              <div className="absolute -inset-6 rounded-full bg-[rgba(47,102,229,0.12)] blur-2xl" />
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-[rgba(193,209,236,1)] bg-white shadow-[0_8px_24px_rgba(47,102,229,0.14)]">
                <Shield size={24} className="text-[var(--brand)]" strokeWidth={1.75} />
              </div>
            </div>
            <div>
              <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-slate-900">Admin Access</h1>
              <p className="mt-1 text-[13px] text-slate-500">Enter your admin secret to manage API keys</p>
            </div>
          </div>

          <div className="space-y-3">
            <div className="relative">
              <input
                type={show ? "text" : "password"}
                value={value}
                onChange={(e) => { setValue(e.target.value); setError(false); }}
                onKeyDown={(e) => e.key === "Enter" && attempt()}
                placeholder="Admin secret"
                autoFocus
                className={cn(
                  "w-full rounded-xl border px-4 py-3 pr-10 text-[14px] text-slate-900 outline-none transition-all",
                  error
                    ? "border-red-400 bg-red-50 focus:ring-2 focus:ring-red-200"
                    : "border-[var(--border)] bg-white focus:border-[rgba(47,102,229,0.5)] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)]"
                )}
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                {show ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            {error && <p className="text-[12px] text-red-500 text-center">Incorrect secret. Try again.</p>}
            <button
              onClick={attempt}
              disabled={checking || !value.trim()}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[var(--brand)] py-3 text-[14px] font-semibold text-white transition-all hover:bg-[#1f54cf] disabled:opacity-50"
            >
              {checking ? <Loader2 size={14} className="animate-spin" /> : <Key size={14} strokeWidth={2.5} />}
              {checking ? "Verifying…" : "Unlock"}
            </button>
          </div>

          <p className="text-center text-[11px] text-slate-400">
            Only HiddenGem admins can access this page.
          </p>
        </div>
      </div>
    </div>
  );
}

// ── create key modal ──────────────────────────────────────────────────────────
function CreateKeyModal({ tenants, secret, onCreated, onClose }: {
  tenants: Tenant[]; secret: string;
  onCreated: (rawKey: string, key: ApiKey) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const [scopes, setScopes] = useState(["chat", "read"]);
  const [rateLimit, setRateLimit] = useState(60);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function toggleScope(s: string) {
    setScopes((prev) => prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]);
  }

  async function create() {
    if (!name.trim() || !tenantId) return;
    setCreating(true); setErr(null);
    try {
      const res = await fetch("/api/v1/admin/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Secret": secret },
        body: JSON.stringify({ name: name.trim(), tenant_id: tenantId, scopes, rate_limit: rateLimit }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      onCreated(j.key.raw_key, j.key);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
    finally { setCreating(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md bg-white rounded-2xl shadow-[0_32px_80px_rgba(15,23,42,0.18)] border border-[var(--border)]">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[var(--border)]">
          <h3 className="text-[16px] font-semibold text-slate-900">Create API Key</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 transition-colors"><X size={16} /></button>
        </div>
        <div className="px-6 py-5 space-y-4">
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Key name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Zapier integration" autoFocus
              className="w-full rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[rgba(47,102,229,0.5)] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)] transition-all" />
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Client</label>
            <select value={tenantId} onChange={(e) => setTenantId(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[rgba(47,102,229,0.5)] transition-all appearance-none bg-white">
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Scopes</label>
            <div className="flex gap-2 flex-wrap">
              {["chat", "read", "*"].map((s) => (
                <button key={s} onClick={() => toggleScope(s)}
                  className={cn("px-3 py-1.5 rounded-lg border text-[12px] font-mono font-semibold transition-colors",
                    scopes.includes(s) ? "border-[rgba(47,102,229,0.4)] bg-[rgba(47,102,229,0.1)] text-[var(--brand)]" : "border-[var(--border)] text-slate-500 hover:border-slate-300")}>
                  {s}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">* grants all access. chat = AI chat only. read = data queries only.</p>
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500 block mb-1.5">Rate limit (req/min)</label>
            <input type="number" value={rateLimit} onChange={(e) => setRateLimit(Number(e.target.value))} min={1} max={600}
              className="w-full rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13px] text-slate-900 outline-none focus:border-[rgba(47,102,229,0.5)] transition-all" />
          </div>
          {err && <p className="text-[12px] text-red-500">{err}</p>}
        </div>
        <div className="flex items-center justify-end gap-3 px-6 pb-5">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-[13px] text-slate-600 hover:text-slate-800 transition-colors">Cancel</button>
          <button onClick={create} disabled={creating || !name.trim() || !tenantId}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--brand)] text-white text-[13px] font-semibold hover:bg-[#1f54cf] disabled:opacity-50 transition-colors">
            {creating ? <Loader2 size={12} className="animate-spin" /> : <Key size={12} strokeWidth={2.5} />}
            {creating ? "Creating…" : "Create key"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── revealed key banner ───────────────────────────────────────────────────────
function RevealedKeyBanner({ rawKey, onDismiss }: { rawKey: string; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);
  function copy() {
    navigator.clipboard.writeText(rawKey).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  }
  return (
    <div className="rounded-2xl border border-[rgba(48,209,88,0.3)] bg-[rgba(48,209,88,0.06)] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold text-[#30d158]">✓ Key created — copy it now. It won't be shown again.</p>
        <button onClick={onDismiss} className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
      </div>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-xl border border-[rgba(48,209,88,0.2)] bg-white px-3 py-2 text-[13px] font-mono text-slate-800 break-all select-all">{rawKey}</code>
        <button onClick={copy}
          className={cn("flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-semibold transition-colors",
            copied ? "bg-[rgba(48,209,88,0.15)] text-[#30d158]" : "bg-slate-800 text-white hover:bg-slate-900")}>
          {copied ? <Check size={12} strokeWidth={2.5} /> : <Copy size={12} />}
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
    </div>
  );
}

// ── main view ─────────────────────────────────────────────────────────────────
export default function ApiAdminView() {
  const [secret, setSecret] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async (s: string) => {
    setLoading(true);
    const [keysRes, tenantsRes] = await Promise.all([
      fetch("/api/v1/admin/keys", { headers: { "X-Admin-Secret": s } }),
      fetch("/api/v1/clients", { headers: { "X-Dashboard-Session": "1" } }),
    ]);
    const keysJson = await keysRes.json();
    const tenantsJson = await tenantsRes.json();
    setKeys(keysJson.keys ?? []);
    setTenants((tenantsJson.clients ?? []).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })));
    setLoading(false);
  }, []);

  function handleUnlock(s: string) {
    setSecret(s);
    load(s);
  }

  async function toggleActive(keyId: string, current: boolean) {
    await fetch(`/api/v1/admin/keys/${keyId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Admin-Secret": secret! },
      body: JSON.stringify({ is_active: !current }),
    });
    setKeys((prev) => prev.map((k) => k.id === keyId ? { ...k, is_active: !current } : k));
  }

  async function revokeKey(keyId: string, name: string) {
    if (!confirm(`Delete "${name}"? This immediately invalidates all requests using it.`)) return;
    await fetch(`/api/v1/admin/keys/${keyId}`, { method: "DELETE", headers: { "X-Admin-Secret": secret! } });
    setKeys((prev) => prev.filter((k) => k.id !== keyId));
  }

  if (!secret) return <LockScreen onUnlock={handleUnlock} />;

  const filtered = keys.filter((k) =>
    !filter || k.name.toLowerCase().includes(filter.toLowerCase()) || k.tenant_name.toLowerCase().includes(filter.toLowerCase())
  );

  const totalRequests = keys.reduce((s, k) => s + k.usage_30d.requests, 0);
  const totalCost = keys.reduce((s, k) => s + k.usage_30d.cost_usd, 0);
  const activeKeys = keys.filter((k) => k.is_active).length;

  return (
    <div className="min-h-screen bg-[#eef4fd]" style={{
      background: `radial-gradient(circle at top right, rgba(47,102,229,0.1), transparent 35%), radial-gradient(circle at bottom left, rgba(191,90,242,0.07), transparent 30%), #eef4fd`,
    }}>
      <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-8">

        {/* Header */}
        <div className="mb-8 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[rgba(193,209,236,1)] bg-[rgba(255,255,255,0.8)] shadow-[0_4px_12px_rgba(47,102,229,0.12)]">
              <Gem size={18} className="text-[var(--brand)]" strokeWidth={1.75} />
            </div>
            <div>
              <h1 className="text-[22px] font-semibold tracking-[-0.03em] text-slate-900">API Keys</h1>
              <p className="text-[12px] text-slate-500">HiddenGem Admin · Restricted access</p>
            </div>
          </div>
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_8px_20px_rgba(47,102,229,0.3)] hover:bg-[#1f54cf] transition-colors"
          >
            <Plus size={14} strokeWidth={2.5} /> New API Key
          </button>
        </div>

        {/* Revealed key */}
        {revealedKey && <div className="mb-6"><RevealedKeyBanner rawKey={revealedKey} onDismiss={() => setRevealedKey(null)} /></div>}

        {/* Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
          {[
            { icon: Key, label: "Total Keys", value: String(keys.length) },
            { icon: Shield, label: "Active Keys", value: String(activeKeys) },
            { icon: Activity, label: "Requests (30d)", value: fmtNum(totalRequests) },
            { icon: DollarSign, label: "Est. Cost (30d)", value: `$${totalCost.toFixed(2)}` },
          ].map(({ icon: Icon, label, value }) => (
            <div key={label} className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white px-5 py-4 shadow-[0_2px_8px_rgba(15,23,42,0.04)]">
              <div className="flex items-center gap-2 mb-2">
                <Icon size={13} className="text-slate-400" strokeWidth={1.75} />
                <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">{label}</span>
              </div>
              <span className="text-[26px] font-semibold tracking-[-0.03em] text-slate-900">{value}</span>
            </div>
          ))}
        </div>

        {/* Search */}
        <div className="mb-4">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search by key name or client…"
            className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-white px-4 py-2.5 text-[13px] text-slate-700 placeholder:text-slate-400 outline-none focus:border-[rgba(47,102,229,0.4)] focus:ring-2 focus:ring-[rgba(47,102,229,0.1)] transition-all shadow-[0_2px_4px_rgba(15,23,42,0.04)]"
          />
        </div>

        {/* Keys table */}
        <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)] overflow-hidden">
          {/* Table header */}
          <div className="hidden sm:grid grid-cols-[1fr_160px_120px_90px_120px_120px_80px] px-5 py-3 border-b border-[var(--border)] bg-[#f8faff] text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">
            <span>Key</span><span>Client</span><span>Prefix</span><span>Scopes</span><span>Last Used</span><span>30d Usage</span><span className="text-right">Actions</span>
          </div>

          {loading ? (
            <div className="flex justify-center py-16"><Loader2 size={18} className="text-[var(--brand)] animate-spin" /></div>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center text-[13px] text-slate-400">{filter ? "No keys match your search." : "No API keys yet. Create one to get started."}</div>
          ) : (
            filtered.map((key, i) => (
              <div key={key.id} className={cn("border-b border-[var(--border)] last:border-0", !key.is_active && "opacity-50")}>
                {/* Desktop row */}
                <div className="hidden sm:grid grid-cols-[1fr_160px_120px_90px_120px_120px_80px] items-center px-5 py-4 hover:bg-[#f8faff] transition-colors">
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-slate-900 truncate">{key.name}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">Created {fmtDate(key.created_at)}</p>
                  </div>
                  <span className="text-[12px] font-medium text-slate-700 truncate">{key.tenant_name}</span>
                  <code className="text-[11px] font-mono text-slate-500">{key.key_prefix}•••</code>
                  <div className="flex flex-wrap gap-1">
                    {key.scopes?.map((s) => (
                      <span key={s} className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] text-[var(--brand)]">{s}</span>
                    ))}
                  </div>
                  <span className="text-[12px] text-slate-500">{fmtDate(key.last_used_at)}</span>
                  <div>
                    <p className="text-[12px] font-semibold text-slate-800">{fmtNum(key.usage_30d.requests)} req</p>
                    <p className="text-[11px] text-slate-400">${key.usage_30d.cost_usd.toFixed(2)} est.</p>
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <button onClick={() => toggleActive(key.id, key.is_active)} title={key.is_active ? "Disable" : "Enable"}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-[var(--brand)] transition-colors">
                      {key.is_active ? <ToggleRight size={16} className="text-[var(--brand)]" /> : <ToggleLeft size={16} />}
                    </button>
                    <button onClick={() => revokeKey(key.id, key.name)} title="Delete key"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 transition-colors">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Mobile card */}
                <div className="sm:hidden px-4 py-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-slate-900">{key.name}</p>
                      <p className="text-[12px] text-slate-500">{key.tenant_name}</p>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button onClick={() => toggleActive(key.id, key.is_active)} className="p-1.5 text-slate-400 hover:text-[var(--brand)] transition-colors">
                        {key.is_active ? <ToggleRight size={18} className="text-[var(--brand)]" /> : <ToggleLeft size={18} />}
                      </button>
                      <button onClick={() => revokeKey(key.id, key.name)} className="p-1.5 text-slate-400 hover:text-red-500 transition-colors">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <code className="font-mono">{key.key_prefix}•••</code>
                    <span>·</span>
                    <span>Last used {fmtDate(key.last_used_at)}</span>
                    <span>·</span>
                    <span className="font-semibold text-slate-700">{fmtNum(key.usage_30d.requests)} req / ${key.usage_30d.cost_usd.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <p className="mt-6 text-center text-[12px] text-slate-400">
          Usage data reflects the last 30 days per client. Cost estimates based on Claude Sonnet 4.6 pricing.
        </p>
      </div>

      {/* Create modal */}
      {showCreate && (
        <CreateKeyModal
          tenants={tenants}
          secret={secret}
          onCreated={(rawKey, key) => {
            setRevealedKey(rawKey);
            setShowCreate(false);
            load(secret);
          }}
          onClose={() => setShowCreate(false)}
        />
      )}
    </div>
  );
}
