"use client";

import { useCallback, useEffect, useState } from "react";
import { Globe, RefreshCw, ExternalLink, GitBranch, Eye, EyeOff } from "lucide-react";

// Site Command: MainWP-style fleet health for the AI websites.
// Data comes from /api/v1/admin/sites (collector runs every 30 min).

type Latest = {
  checked_at: string;
  http_status: number | null;
  latency_ms: number | null;
  deploy_state: string | null;
  deploy_at: string | null;
  ssl_days_left: number | null;
  domain_days_left: number | null;
  booking_flow: string | null;
  money_flow: string | null;
  stripe_webhook: string | null;
  pms_webhook: string | null;
  notes: string[];
} | null;

type Site = {
  id: string;
  name: string;
  slug: string | null;
  hidden: boolean;
  url: string;
  repo_url: string | null;
  is_platform: boolean;
  latest: Latest;
  uptime24h: number | null;
  checks24h: number;
};

const FLOW_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  ok: { bg: "#e7f6ec", fg: "#16a34a", label: "OK" },
  verifying: { bg: "#e7f6ec", fg: "#16a34a", label: "Verifying" },
  unconfigured: { bg: "#fdf6e9", fg: "#c98a2e", label: "Unconfigured" },
  broken: { bg: "#fdecec", fg: "#dc2626", label: "Broken" },
  not_detected: { bg: "#f5f5f7", fg: "#6e6e73", label: "n/a" },
};

function Flow({ label, state }: { label: string; state: string | null | undefined }) {
  const s = FLOW_STYLE[state ?? "not_detected"] ?? FLOW_STYLE.not_detected;
  return (
    <div className="flex items-center justify-between text-[12px]">
      <span className="text-slate-500">{label}</span>
      <span className="rounded-full px-2 py-0.5 font-semibold" style={{ background: s.bg, color: s.fg }}>{s.label}</span>
    </div>
  );
}

function siteIsHealthy(s: Site): boolean {
  const l = s.latest;
  if (!l) return false;
  const httpOk = (l.http_status ?? 0) >= 200 && (l.http_status ?? 0) < 400;
  const deployOk = l.deploy_state !== "error";
  const flowsOk = ![l.booking_flow, l.money_flow, l.stripe_webhook, l.pms_webhook].includes("broken");
  const certsOk = (l.ssl_days_left ?? 99) > 14 && (l.domain_days_left ?? 99) > 30;
  return httpOk && deployOk && flowsOk && certsOk;
}

export default function SiteCommandSection() {
  const [fleet, setFleet] = useState<Site[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/admin/sites", { headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      setFleet(j.fleet ?? []);
    } catch { /* leave as-is */ }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const redeploy = async (site: Site) => {
    if (!window.confirm(`Trigger a fresh build + deploy of ${site.name}?`)) return;
    setBusy(site.id);
    try {
      const res = await fetch("/api/v1/admin/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ action: "redeploy", site_id: site.id }),
      });
      setMsg(res.ok ? `Redeploy triggered for ${site.name}` : `Redeploy failed for ${site.name}`);
    } catch {
      setMsg(`Redeploy failed for ${site.name}`);
    }
    setBusy(null);
    setTimeout(() => setMsg(null), 5000);
  };

  const setHidden = async (site: Site, hidden: boolean) => {
    await fetch("/api/v1/admin/sites", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ action: "set_hidden", site_id: site.id, hidden }),
    }).catch(() => null);
    void load();
  };

  const hiddenCount = fleet.filter((s) => s.hidden).length;
  const visibleFleet = fleet.filter((s) => showHidden || !s.hidden);
  const clientSites = fleet.filter((s) => !s.is_platform && !s.hidden);
  const issues = clientSites.filter((s) => !siteIsHealthy(s));

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Site Command</h2>
          <p className="text-sm text-slate-500">
            {loading ? "Loading fleet..." : issues.length === 0
              ? `${clientSites.length} sites - all green`
              : `${clientSites.length} sites - ${issues.length} need attention`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hiddenCount > 0 && (
            <button onClick={() => setShowHidden((v) => !v)} className="flex items-center gap-2 rounded-lg border border-[rgba(193,209,236,1)] bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-[#f8fbff]">
              {showHidden ? <EyeOff size={14} /> : <Eye size={14} />} {showHidden ? "Hide hidden" : `Show hidden (${hiddenCount})`}
            </button>
          )}
          <button onClick={() => void load()} className="flex items-center gap-2 rounded-lg border border-[rgba(193,209,236,1)] bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-[#f8fbff]">
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>
      {msg && <div className="mb-3 rounded-lg bg-[#eef4fd] px-3 py-2 text-sm text-[#1f54cf]">{msg}</div>}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {visibleFleet.map((s) => {
          const l = s.latest;
          const healthy = siteIsHealthy(s);
          return (
            <div key={s.id} className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white p-4 shadow-[0_8px_22px_rgba(15,23,42,0.04)]">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: !l ? "#94a3b8" : healthy ? "#30d158" : "#dc2626" }} />
                  <span className="truncate text-sm font-bold text-slate-900">{s.name}</span>
                  {s.is_platform && <span className="rounded-full bg-[#f5f5f7] px-2 py-0.5 text-[10px] font-semibold text-slate-500">platform</span>}
                  {s.hidden && <span className="rounded-full bg-[#fdf6e9] px-2 py-0.5 text-[10px] font-semibold text-[#c98a2e]">hidden</span>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={() => void setHidden(s, !s.hidden)} title={s.hidden ? "Unhide from dashboard" : "Hide from dashboard"} className="text-slate-400 hover:text-[#2f66e5]">
                    {s.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <a href={s.url} target="_blank" rel="noreferrer" title="Open site" className="text-slate-400 hover:text-[#2f66e5]"><ExternalLink size={14} /></a>
                  {s.repo_url && <a href={s.repo_url} target="_blank" rel="noreferrer" title="Repo" className="text-slate-400 hover:text-[#2f66e5]"><GitBranch size={14} /></a>}
                  <a href={`https://app.netlify.com/sites/${s.slug ?? s.name}`} target="_blank" rel="noreferrer" title="Netlify" className="text-slate-400 hover:text-[#2f66e5]"><Globe size={14} /></a>
                </div>
              </div>

              {!l ? (
                <p className="text-xs text-slate-400">No checks yet - the collector runs every 30 minutes.</p>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-slate-500">Uptime 24h</span>
                    <span className="font-semibold text-slate-800">{s.uptime24h !== null ? `${s.uptime24h}%` : "-"} <span className="font-normal text-slate-400">({s.checks24h} checks{l.latency_ms ? `, ${l.latency_ms}ms` : ""})</span></span>
                  </div>
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-slate-500">Last deploy</span>
                    <span className={`font-semibold ${l.deploy_state === "error" ? "text-[#dc2626]" : "text-slate-800"}`}>
                      {l.deploy_state ?? "-"}{l.deploy_at ? ` · ${new Date(l.deploy_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-slate-500">SSL / domain</span>
                    <span className="font-semibold text-slate-800">
                      {l.ssl_days_left !== null ? `${l.ssl_days_left}d` : "-"} / {l.domain_days_left !== null ? `${l.domain_days_left}d` : "-"}
                    </span>
                  </div>
                  <div className="my-2 border-t border-[rgba(211,223,244,0.6)]" />
                  <Flow label="Booking flow" state={l.booking_flow} />
                  <Flow label="Money flow" state={l.money_flow} />
                  <Flow label="Stripe webhook" state={l.stripe_webhook} />
                  <Flow label="PMS webhook" state={l.pms_webhook} />
                </div>
              )}

              <button
                onClick={() => void redeploy(s)}
                disabled={busy === s.id}
                className="mt-3 w-full rounded-lg bg-[#2f66e5] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#1f54cf] disabled:opacity-50"
              >
                {busy === s.id ? "Triggering..." : "Redeploy"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
