"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Globe, RefreshCw, ExternalLink, GitBranch, Eye, EyeOff, X, ArrowUpRight, Clock, ShieldCheck, Camera, Search } from "lucide-react";

// Site Command: MainWP-style fleet console for the AI websites.
// Layout follows the Sentinel brief: KPI tiles answer "am I okay?" first,
// a calm bordered table handles triage, and a slide-over drawer carries the
// full Netlify picture (screenshot, deploy history, pulse) per site.
// Data: /api/v1/admin/sites (collector runs every 30 min + live Netlify merge).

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
  db_status: string | null;
  price_check: string | null;
  price_detail: string | null;
  notes: string[];
} | null;

type Live = {
  screenshot_url: string | null;
  domain_aliases: string[];
  ssl_status: string | null;
  framework: string | null;
  deploy_state: string | null;
  deploy_at: string | null;
  deploy_branch: string | null;
  deploy_title: string | null;
  deploy_committer: string | null;
  deploy_duration_sec: number | null;
  deploy_error: string | null;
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
  live: Live;
  uptime24h: number | null;
  checks24h: number;
  /** managed_sites.probe_routes, returned verbatim by the API's select("*").
   *  Its `coverage` half is what the probe asked on its last run. */
  probe_routes: { coverage?: Partial<Record<CoverageKey, FlowCoverage>> } | null;
};

type Deploy = {
  id: string;
  state: string;
  branch: string | null;
  title: string | null;
  committer: string | null;
  durationSec: number | null;
  errorMessage: string | null;
  createdAt: string | null;
};

type DbDetail = {
  project_name: string | null;
  region: string | null;
  version: string | null;
  size_bytes: number;
  table_count: number;
  tables: Array<{ name: string; rows: number; bytes: number }>;
} | null;

type Detail = {
  site: Site;
  database: DbDetail;
  deploys: Deploy[];
  latest: Latest;
  uptime24h: number | null;
  uptime7d: number | null;
  pulse: Array<{ t: string; ms: number | null; state: "ok" | "issues" | "down" }>;
  avgLatencyMs: number | null;
};

function prettyBytes(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

const FLOW_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  ok: { bg: "#e7f6ec", fg: "#16a34a", label: "OK" },
  verifying: { bg: "#e7f6ec", fg: "#16a34a", label: "Verifying" },
  unconfigured: { bg: "#fdf6e9", fg: "#a16207", label: "Unconfigured" },
  broken: { bg: "#fdecec", fg: "#dc2626", label: "Broken" },
  not_detected: { bg: "#f5f5f7", fg: "#6e6e73", label: "n/a" },
};

type FlowKey = "booking_flow" | "money_flow" | "stripe_webhook" | "pms_webhook" | "db_status" | "price_check";
const FLOW_LABELS: Array<{ key: FlowKey; short: string; long: string }> = [
  { key: "booking_flow", short: "B", long: "Booking flow" },
  { key: "price_check", short: "Q", long: "Quote pricing" },
  { key: "money_flow", short: "M", long: "Money flow" },
  { key: "stripe_webhook", short: "S", long: "Stripe webhook" },
  { key: "pms_webhook", short: "P", long: "PMS webhook" },
  { key: "db_status", short: "D", long: "Database" },
];

/**
 * WHAT THE PROBE ASKED, so a grey pill stops being ambiguous.
 *
 * A flow with no route renders "n/a". Until the collector started recording
 * coverage there was nothing on this page, or in the notes, to tell "we checked
 * every candidate and this template has no such route" from "we never checked".
 * Both facts wore the same pill, and on 23 Aug thecohostcompany.com's Stripe
 * webhook sat on the wrong one for seventeen hours while the site answered 200.
 *
 * One flow can be served by more than one route: booking is listings AND the
 * quote/book action, so it maps to two coverage entries.
 */
type CoverageKey = "listings" | "action" | "money" | "stripe_webhook" | "pms_webhook";
type FlowCoverage = {
  checked: string[];
  found: string | null;
  status?: number;
  wrongMethod?: string[];
  scanned: "full" | "cached-only";
};
const COVERAGE_OF: Record<FlowKey, CoverageKey[]> = {
  booking_flow: ["listings", "action"],
  money_flow: ["money"],
  stripe_webhook: ["stripe_webhook"],
  pms_webhook: ["pms_webhook"],
  db_status: [],
  // Its own explanation comes from price_detail, not from route coverage:
  // this check is about the ANSWER, not about which path was asked.
  price_check: [],
};

/** One line per route behind a flow. Says the path when there is one, and what
 *  was asked when there is not - never silence. */
function coverageLines(site: Pick<Site, "probe_routes">, key: FlowKey): string[] {
  const cov = site.probe_routes?.coverage;
  if (!cov) return [];
  const out: string[] = [];
  for (const ck of COVERAGE_OF[key]) {
    const c = cov[ck];
    if (!c) continue;
    const name = ck.replace("_", " ");
    if (c.found) {
      out.push(`${name}: ${c.found}${c.status ? ` (${c.status})` : ""}`);
    } else if (c.wrongMethod?.length) {
      out.push(`${name}: ${c.wrongMethod.join(", ")} exists but refuses the probe method`);
    } else if (c.checked.length === 0) {
      out.push(`${name}: not checked this run, next full scan within 24h`);
    } else {
      out.push(`${name}: none of ${c.checked.length} checked - ${c.checked.join(", ")}`);
    }
  }
  return out;
}

/** Normalize a check value to a FLOW_STYLE state. db_status carries Supabase
 *  project statuses (ACTIVE_HEALTHY etc.) rather than flow states. */
function flowOf(l: NonNullable<Latest>, key: FlowKey): string {
  const v = l[key];
  if (key === "db_status") return !v ? "not_detected" : v === "ACTIVE_HEALTHY" ? "ok" : "broken";
  // priced/unpriced are not flow states, so they are mapped rather than shown
  // raw. not_configured deliberately lands on amber, NOT on grey n/a: grey
  // here would read "this check does not apply to this template", and the
  // truth is "nobody has ever asked whether this site can price a stay".
  if (key === "price_check") {
    if (v === "priced") return "ok";
    if (v === "unpriced") return "broken";
    if (v === "not_configured") return "unconfigured";
    return "not_detected";
  }
  return v ?? "not_detected";
}

function siteIsHealthy(s: Site): boolean {
  const l = s.latest;
  if (!l) return false;
  const httpOk = (l.http_status ?? 0) >= 200 && (l.http_status ?? 0) < 400;
  const deployOk = (s.live?.deploy_state ?? l.deploy_state) !== "error";
  const flowsOk = ![l.booking_flow, l.money_flow, l.stripe_webhook, l.pms_webhook].includes("broken")
    && l.price_check !== "unpriced";
  const dbOk = !l.db_status || l.db_status === "ACTIVE_HEALTHY";
  const certsOk = (l.ssl_days_left ?? 99) > 14 && (l.domain_days_left ?? 99) > 30;
  return httpOk && deployOk && flowsOk && dbOk && certsOk;
}

/** Minutes until the next collector sweep (cron at :12 and :42). */
function nextSweepMins(): number {
  const m = new Date().getMinutes();
  for (const t of [12, 42, 72]) if (t > m) return t - m;
  return 12;
}

function relTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)}h ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function StatusDot({ healthy, unknown, size = 8 }: { healthy: boolean; unknown?: boolean; size?: number }) {
  return (
    <span
      className="inline-block flex-shrink-0 rounded-full"
      style={{ width: size, height: size, background: unknown ? "#94a3b8" : healthy ? "#30d158" : "#dc2626", boxShadow: unknown ? "none" : `0 0 0 3px ${healthy ? "rgba(48,209,88,0.15)" : "rgba(220,38,38,0.12)"}` }}
    />
  );
}

function FlowPill({ state, label }: { state: string | null | undefined; label?: string }) {
  const s = FLOW_STYLE[state ?? "not_detected"] ?? FLOW_STYLE.not_detected;
  return (
    <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: s.bg, color: s.fg }}>
      {label ? `${label} ` : ""}{s.label}
    </span>
  );
}

export default function SiteCommandSection() {
  const [fleet, setFleet] = useState<Site[]>([]);
  const [dbHealth, setDbHealth] = useState<{ ok: boolean; latency_ms: number | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [msg, setMsg] = useState<{ text: string; kind: "ok" | "error" } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const [drawerIn, setDrawerIn] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const toast = useCallback((text: string, kind: "ok" | "error") => {
    setMsg({ text, kind });
    setTimeout(() => setMsg(null), 5000);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/admin/sites", { headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      setFleet(j.fleet ?? []);
      setDbHealth(j.db ?? null);
    } catch { /* leave as-is */ }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const openDetail = useCallback(async (site: Site) => {
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setDetailLoading(site.id);
    try {
      const res = await fetch(`/api/v1/admin/sites?site_id=${site.id}&detail=1`, { headers: { "X-Dashboard-Session": "1" } });
      const j = await res.json();
      if (j.site) setDetail(j);
    } catch { /* keep list view */ }
    setDetailLoading(null);
  }, []);

  useEffect(() => {
    if (!detail) return;
    // Entrance: next frame so the closed position paints first (200ms slide).
    const raf = requestAnimationFrame(() => setDrawerIn(true));
    const focusables = () =>
      Array.from(panelRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? []);
    panelRef.current?.querySelector<HTMLElement>("[data-drawer-close]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setDetail(null); return; }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!panelRef.current?.contains(active)) { e.preventDefault(); first.focus(); return; }
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(raf);
      setDrawerIn(false);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      returnFocusRef.current?.focus?.();
    };
  }, [detail]);

  const redeploy = async (site: Site) => {
    if (!window.confirm(`Trigger a fresh build + deploy of ${site.name}?`)) return;
    setBusy(site.id);
    try {
      const res = await fetch("/api/v1/admin/sites", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ action: "redeploy", site_id: site.id }),
      });
      if (res.ok) toast(`Redeploy triggered for ${site.name}`, "ok");
      else toast(`Redeploy failed for ${site.name}`, "error");
    } catch {
      toast(`Redeploy failed for ${site.name}`, "error");
    }
    setBusy(null);
  };

  // Optimistic: flip locally first, reconcile in the background.
  const setHidden = async (site: Site, hidden: boolean) => {
    setFleet((f) => f.map((s) => (s.id === site.id ? { ...s, hidden } : s)));
    const res = await fetch("/api/v1/admin/sites", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ action: "set_hidden", site_id: site.id, hidden }),
    }).catch(() => null);
    if (!res?.ok) {
      setFleet((f) => f.map((s) => (s.id === site.id ? { ...s, hidden: !hidden } : s)));
      toast(`Could not ${hidden ? "hide" : "unhide"} ${site.name}`, "error");
    }
  };

  const lastSnapshotIso = fleet.reduce<string | null>(
    (max, s) => (s.latest?.checked_at && (!max || s.latest.checked_at > max) ? s.latest.checked_at : max),
    null
  );
  const hiddenCount = fleet.filter((s) => s.hidden).length;
  // An active search looks across EVERYTHING, hidden included - searching for
  // a site and finding nothing because it is collapsed would mislead.
  const q = query.trim().toLowerCase();
  const visibleFleet = fleet.filter((s) =>
    q
      ? `${s.name} ${s.slug ?? ""} ${s.url}`.toLowerCase().includes(q)
      : showHidden || !s.hidden
  );
  const clientSites = fleet.filter((s) => !s.is_platform && !s.hidden);
  const issues = clientSites.filter((s) => !siteIsHealthy(s));
  const latencies = clientSites.map((s) => s.latest?.latency_ms).filter((n): n is number => typeof n === "number");
  const avgLatency = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
  const avgUptime = clientSites.length
    ? Math.round(clientSites.reduce((a, s) => a + (s.uptime24h ?? 0), 0) / clientSites.length * 10) / 10
    : null;

  const kpis = [
    { label: "Client sites", value: loading ? "-" : String(clientSites.length), sub: hiddenCount ? `${hiddenCount} hidden` : "all visible" },
    { label: "Need attention", value: loading ? "-" : String(issues.length), sub: issues.length ? issues.map((s) => s.name).join(", ") : "all green", alert: issues.length > 0 },
    { label: "Uptime 24h", value: loading || avgUptime === null ? "-" : `${avgUptime}%`, sub: "fleet average" },
    { label: "Response", value: loading || avgLatency === null ? "-" : `${avgLatency}ms`, sub: "latest checks" },
    {
      label: "Database",
      value: loading ? "-" : dbHealth?.ok && dbHealth.latency_ms !== null ? `${dbHealth.latency_ms}ms` : dbHealth ? "down" : "-",
      sub: dbHealth ? (dbHealth.ok ? "Supabase - reachable" : "Supabase - unreachable") : "no reading",
      alert: dbHealth ? !dbHealth.ok : false,
    },
  ];

  return (
    <div>
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Site Command</h2>
          <p className="text-sm text-slate-500">
            {loading ? "Loading fleet..." : issues.length === 0
              ? `${clientSites.length} sites - all green`
              : `${clientSites.length} sites - ${issues.length} need attention`}
            {!loading && lastSnapshotIso && (
              <span title={new Date(lastSnapshotIso).toLocaleString()}>
                {` · snapshot ${relTime(lastSnapshotIso)} · next in ~${nextSweepMins()}m`}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }}
              placeholder="Search sites..."
              aria-label="Search sites"
              className="h-11 w-44 rounded-lg border border-[rgba(193,209,236,1)] bg-white pl-9 pr-8 text-[14px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus-visible:border-[#2f66e5] focus-visible:ring-2 focus-visible:ring-[#2f66e5]/20 md:h-9 md:w-52 md:text-sm [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:text-slate-700">
                <X size={13} />
              </button>
            )}
          </div>
          {hiddenCount > 0 && (
            <button onClick={() => setShowHidden((v) => !v)} className="flex h-11 items-center gap-2 rounded-lg border border-[rgba(193,209,236,1)] bg-white px-3 text-sm font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5] md:h-9">
              {showHidden ? <EyeOff size={14} /> : <Eye size={14} />} {showHidden ? "Hide hidden" : `Show hidden (${hiddenCount})`}
            </button>
          )}
          <button onClick={() => void load()} className="flex h-11 items-center gap-2 rounded-lg border border-[rgba(193,209,236,1)] bg-white px-3 text-sm font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5] md:h-9">
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>
      <div role="status" aria-live="polite">
        {msg && (
          <div className={`mb-3 rounded-lg px-3 py-2 text-sm ${msg.kind === "error" ? "bg-[#fdecec] text-[#b91c1c]" : "bg-[#eef4fd] text-[#1f54cf]"}`}>
            {msg.text}
          </div>
        )}
      </div>

      {/* KPI tiles */}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white p-4">
            <p className="text-[12px] font-medium text-slate-500">{k.label}</p>
            <p className="mt-1 text-[26px] font-semibold leading-8 tabular-nums" style={{ color: k.alert ? "#dc2626" : "#0f172a" }}>{k.value}</p>
            <p className="mt-0.5 truncate text-[12px] text-slate-500">{k.sub}</p>
          </div>
        ))}
      </div>

      {/* Fleet table (>=md); scrolls inside its own card when squeezed */}
      <div className="hidden overflow-x-auto rounded-xl border border-[rgba(211,223,244,0.92)] bg-white md:block">
        <table className="w-full min-w-[720px] border-collapse text-left">
          <thead>
            <tr className="border-b border-[rgba(211,223,244,0.6)] text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th className="px-4 py-3">Site</th>
              <th className="px-2.5 py-3">Checks</th>
              <th className="px-2.5 py-3">Uptime 24h</th>
              <th className="px-2.5 py-3">Last deploy</th>
              <th className="hidden px-2.5 py-3 lg:table-cell">SSL / Domain</th>
              <th className="px-2.5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && Array.from({ length: 4 }).map((_, i) => (
              <tr key={i} className="border-b border-[rgba(211,223,244,0.4)]">
                <td colSpan={6} className="px-4 py-4"><div className="h-5 animate-pulse rounded bg-slate-100" /></td>
              </tr>
            ))}
            {!loading && visibleFleet.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[13px] text-slate-500">
                  {q ? `No sites match "${query.trim()}".` : "No sites yet."}
                </td>
              </tr>
            )}
            {!loading && visibleFleet.map((s) => {
              const l = s.latest;
              const healthy = siteIsHealthy(s);
              const live = s.live;
              return (
                <tr
                  key={s.id}
                  onClick={() => void openDetail(s)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void openDetail(s); } }}
                  tabIndex={0}
                  role="button"
                  aria-label={`Open ${s.name} details`}
                  className="cursor-pointer border-b border-[rgba(211,223,244,0.4)] transition-colors last:border-0 hover:bg-[#f8fbff] focus-visible:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#2f66e5]"
                >
                  {/* w-full max-w-0: this column absorbs leftover width and
                      truncates - without it, long names + badges inflate the
                      table past its card and cut off the Actions column */}
                  <td className="w-full max-w-0 px-4 py-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <StatusDot healthy={healthy} unknown={!l} />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <span title={s.name} className="truncate text-[14px] font-semibold text-slate-900">{s.name}</span>
                          {s.is_platform && <span className="flex-shrink-0 rounded-full bg-[#f5f5f7] px-2 py-0.5 text-[10px] font-semibold text-slate-500">platform</span>}
                          {s.hidden && <span className="flex-shrink-0 rounded-full bg-[#fdf6e9] px-2 py-0.5 text-[10px] font-semibold text-[#c98a2e]">hidden</span>}
                        </div>
                        <p className="truncate text-[12px] text-slate-500">{s.url.replace(/^https?:\/\//, "")}{live?.framework ? ` · ${live.framework}` : ""}</p>
                      </div>
                      {detailLoading === s.id && <RefreshCw size={13} className="flex-shrink-0 animate-spin text-slate-300" />}
                    </div>
                  </td>
                  <td className="px-2.5 py-3.5">
                    {!l ? <span className="text-[12px] text-slate-500">no checks yet</span> : (
                      <div className="flex items-center gap-1">
                        {FLOW_LABELS.map(({ key, short, long }) => {
                          const st = FLOW_STYLE[flowOf(l, key)] ?? FLOW_STYLE.not_detected;
                          // The tooltip carries the routes behind the letter, so
                          // the grey ones can be told apart without opening the
                          // drawer - which is the whole complaint about "n/a".
                          const tip = [`${long}: ${st.label}`, ...(key === "price_check" && l.price_detail ? [l.price_detail] : coverageLines(s, key))].join("\n");
                          return (
                            <span key={key} title={tip} className="flex h-6 w-6 items-center justify-center rounded-md text-[11px] font-bold" style={{ background: st.bg, color: st.fg }}>
                              {short}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </td>
                  <td className="px-2.5 py-3.5">
                    <span className="text-[13px] font-semibold tabular-nums text-slate-800">{s.uptime24h !== null ? `${s.uptime24h}%` : "-"}</span>
                    <span className="ml-1 text-[12px] text-slate-500">{l?.latency_ms ? `${l.latency_ms}ms` : ""}</span>
                  </td>
                  <td className="px-2.5 py-3.5">
                    <div className="text-[13px] font-medium" style={{ color: (live?.deploy_state ?? l?.deploy_state) === "error" ? "#dc2626" : "#334155" }}>
                      {(live?.deploy_state ?? l?.deploy_state) ?? "-"} · {relTime(live?.deploy_at ?? l?.deploy_at)}
                    </div>
                    <p className="hidden max-w-[220px] truncate text-[12px] text-slate-500 xl:block">
                      {live?.deploy_title ?? ""}{live?.deploy_committer ? ` — ${live.deploy_committer}` : ""}
                    </p>
                  </td>
                  <td className="hidden px-2.5 py-3.5 lg:table-cell">
                    <span className="text-[13px] tabular-nums text-slate-700">
                      {l?.ssl_days_left != null ? `${l.ssl_days_left}d` : "-"} / {l?.domain_days_left != null ? `${l.domain_days_left}d` : "-"}
                    </span>
                  </td>
                  <td className="px-2.5 py-3.5" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1">
                      <button onClick={() => void setHidden(s, !s.hidden)} title={s.hidden ? "Unhide" : "Hide"} className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-[#eef4fd] hover:text-[#2f66e5]">
                        {s.hidden ? <Eye size={15} /> : <EyeOff size={15} />}
                      </button>
                      <a href={s.url} target="_blank" rel="noreferrer" title="Open site" className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-[#eef4fd] hover:text-[#2f66e5] xl:flex"><ExternalLink size={15} /></a>
                      {s.repo_url && <a href={s.repo_url} target="_blank" rel="noreferrer" title="Repo" className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-[#eef4fd] hover:text-[#2f66e5] xl:flex"><GitBranch size={15} /></a>}
                      <a href={`https://app.netlify.com/sites/${s.slug ?? s.name}`} target="_blank" rel="noreferrer" title="Netlify" className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-[#eef4fd] hover:text-[#2f66e5] xl:flex"><Globe size={15} /></a>
                      <button onClick={() => void redeploy(s)} disabled={busy === s.id} className="ml-1 h-8 rounded-lg bg-[#2f66e5] px-3 text-[12px] font-semibold text-white hover:bg-[#1f54cf] disabled:opacity-50">
                        {busy === s.id ? "..." : "Redeploy"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards (<md) */}
      <div className="space-y-3 md:hidden">
        {loading && Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl border border-[rgba(211,223,244,0.92)] bg-slate-50" />
        ))}
        {!loading && visibleFleet.length === 0 && (
          <p className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white p-6 text-center text-[14px] text-slate-500">
            {q ? `No sites match "${query.trim()}".` : "No sites yet."}
          </p>
        )}
        {!loading && visibleFleet.map((s) => {
          const l = s.latest;
          const healthy = siteIsHealthy(s);
          return (
            <button key={s.id} onClick={() => void openDetail(s)} className="block w-full rounded-xl border border-[rgba(211,223,244,0.92)] bg-white p-4 text-left">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <StatusDot healthy={healthy} unknown={!l} />
                  <span className="truncate text-[16px] font-semibold text-slate-900">{s.name}</span>
                  {s.hidden && <span className="rounded-full bg-[#fdf6e9] px-2 py-0.5 text-[10px] font-semibold text-[#c98a2e]">hidden</span>}
                </div>
                <ArrowUpRight size={16} className="flex-shrink-0 text-slate-300" />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] text-slate-500">
                <span className="tabular-nums">{s.uptime24h !== null ? `${s.uptime24h}% uptime` : "no checks yet"}</span>
                <span>{(s.live?.deploy_state ?? l?.deploy_state) ?? "-"} · {relTime(s.live?.deploy_at ?? l?.deploy_at)}</span>
                <span className="tabular-nums">SSL {l?.ssl_days_left != null ? `${l.ssl_days_left}d` : "-"}</span>
              </div>
              {l && (
                <div className="mt-2.5 flex items-center gap-1.5">
                  {FLOW_LABELS.map(({ key, long }) => <FlowPill key={key} state={flowOf(l, key)} label={long.split(" ")[0]} />)}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Detail drawer */}
      {detail && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={`${detail.site.name} details`}>
          <div
            className={`absolute inset-0 bg-slate-900/30 backdrop-blur-[2px] transition-opacity duration-200 motion-reduce:transition-none ${drawerIn ? "opacity-100" : "opacity-0"}`}
            onClick={() => setDetail(null)}
          />
          <div
            ref={panelRef}
            className={`absolute inset-y-0 right-0 flex w-full max-w-[560px] flex-col bg-white shadow-2xl transition-transform duration-200 ease-out motion-reduce:transition-none ${drawerIn ? "translate-x-0" : "translate-x-full motion-reduce:translate-x-0"}`}
          >
            {/* Drawer header */}
            <div className="flex items-center justify-between border-b border-[rgba(211,223,244,0.6)] px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <StatusDot healthy={siteIsHealthy({ ...detail.site, latest: detail.latest })} unknown={!detail.latest} size={10} />
                <div className="min-w-0">
                  <h3 className="truncate text-[16px] font-bold text-slate-900">{detail.site.name}</h3>
                  <p className="truncate text-[12px] text-slate-500">
                    checked {relTime(detail.latest?.checked_at)}{detail.site.live?.framework ? ` · ${detail.site.live.framework}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => void redeploy(detail.site)} disabled={busy === detail.site.id} className="h-11 rounded-lg bg-[#2f66e5] px-4 text-[13px] font-semibold text-white hover:bg-[#1f54cf] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2f66e5] disabled:opacity-50">
                  {busy === detail.site.id ? "Triggering..." : "Redeploy"}
                </button>
                <button data-drawer-close onClick={() => setDetail(null)} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-50 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5]">
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {/* Screenshot */}
              <div className="overflow-hidden rounded-xl border border-[rgba(211,223,244,0.92)] bg-[#f8fbff]">
                {detail.site.live?.screenshot_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={detail.site.live.screenshot_url} alt={`${detail.site.name} screenshot`} loading="lazy" decoding="async" className="aspect-video w-full object-cover object-top" />
                ) : (
                  <div className="flex aspect-video w-full items-center justify-center text-slate-300"><Camera size={28} /></div>
                )}
              </div>

              {/* Pulse strip: last 48 checks, oldest -> newest */}
              {detail.pulse.length > 0 && (
                <div className="mt-5">
                  <div className="mb-1.5 flex items-center justify-between text-[12px] text-slate-500">
                    <span className="font-medium">Last {detail.pulse.length} checks</span>
                    <span>older → newer</span>
                  </div>
                  <div
                    className="flex h-8 items-end gap-[2px]"
                    role="img"
                    aria-label={`${detail.pulse.filter((p) => p.state === "ok").length} of ${detail.pulse.length} checks fully healthy`}
                  >
                    {[...detail.pulse].reverse().map((p, i) => {
                      const c = p.state === "ok" ? { bg: "#30d158", h: "100%", word: "all checks passed" }
                        : p.state === "issues" ? { bg: "#f59e0b", h: "100%", word: "up, but something broken" }
                        : { bg: "#dc2626", h: "45%", word: "site down" };
                      return (
                        <span key={i} title={`${new Date(p.t).toLocaleString()} · ${p.ms != null ? `${p.ms}ms · ` : ""}${c.word}`} className="flex-1 rounded-sm" style={{ height: c.h, background: c.bg, opacity: p.state === "ok" ? 0.85 : 1 }} />
                      );
                    })}
                  </div>
                  {detail.pulse.some((p) => p.state !== "ok") && (
                    <p className="mt-1.5 text-[12px] text-slate-500">
                      <span className="font-semibold" style={{ color: "#a16207" }}>Amber</span> = site up but a check failing · <span className="font-semibold text-[#dc2626]">red</span> = site unreachable
                    </p>
                  )}
                </div>
              )}

              {/* Stats grid */}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  { icon: Clock, label: "Uptime 24h", value: detail.uptime24h !== null ? `${detail.uptime24h}%` : "-" },
                  { icon: Clock, label: "Uptime 7d", value: detail.uptime7d !== null ? `${detail.uptime7d}%` : "-" },
                  { icon: ArrowUpRight, label: "Avg response", value: detail.avgLatencyMs !== null ? `${detail.avgLatencyMs}ms` : "-" },
                  { icon: ShieldCheck, label: "SSL / Domain", value: `${detail.latest?.ssl_days_left ?? "-"}d / ${detail.latest?.domain_days_left ?? "-"}d` },
                ].map((t) => (
                  <div key={t.label} className="rounded-xl border border-[rgba(211,223,244,0.92)] p-3">
                    <p className="text-[11px] font-medium text-slate-500">{t.label}</p>
                    <p className="mt-0.5 text-[16px] font-semibold tabular-nums text-slate-900">{t.value}</p>
                  </div>
                ))}
              </div>

              {/* Flows */}
              <h4 className="mb-2 mt-6 text-[13px] font-semibold text-slate-900">Health checks</h4>
              <div className="space-y-2 rounded-xl border border-[rgba(211,223,244,0.92)] p-4">
                {FLOW_LABELS.map(({ key, long }) => {
                  const lines = coverageLines(detail.site, key);
                  return (
                    <div key={key}>
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] text-slate-600">
                          {long}
                          {key === "db_status" && detail.latest?.db_status && detail.latest.db_status !== "ACTIVE_HEALTHY" && (
                            <span className="ml-1.5 text-[11px] text-[#b91c1c]">{detail.latest.db_status.toLowerCase().replace(/_/g, " ")}</span>
                          )}
                        </span>
                        <FlowPill state={detail.latest ? flowOf(detail.latest, key) : null} />
                      </div>
                      {/* The paths behind the pill. A flow that found nothing
                          says what it asked, so "n/a" is never left to mean
                          whatever the reader assumes. */}
                      {lines.map((t) => (
                        <p key={t} className="mt-0.5 pl-0.5 text-[11px] leading-4 text-slate-400">{t}</p>
                      ))}
                    </div>
                  );
                })}
                {(detail.latest?.notes?.length ?? 0) > 0 && (
                  <div className="mt-2 border-t border-[rgba(211,223,244,0.6)] pt-2.5">
                    {detail.latest!.notes.map((n, i) => <p key={i} className="text-[12px] leading-5 text-slate-500">{n}</p>)}
                  </div>
                )}
              </div>

              {/* Database */}
              {detail.database && (
                <>
                  <div className="mb-2 mt-6 flex items-center justify-between">
                    <h4 className="text-[13px] font-semibold text-slate-900">Database</h4>
                    <span className="text-[12px] text-slate-500">
                      {detail.database.project_name ?? "Supabase"}{detail.database.region ? ` · ${detail.database.region}` : ""}
                    </span>
                  </div>
                  <div className="rounded-xl border border-[rgba(211,223,244,0.92)] p-4">
                    <div className="grid grid-cols-3 gap-3">
                      {[
                        { label: "Size", value: prettyBytes(detail.database.size_bytes) },
                        { label: "Tables", value: String(detail.database.table_count) },
                        { label: "Postgres", value: detail.database.version ?? "-" },
                      ].map((t) => (
                        <div key={t.label} className="rounded-lg bg-[#f8fbff] px-3 py-2.5">
                          <p className="text-[11px] font-medium text-slate-500">{t.label}</p>
                          <p className="mt-0.5 text-[15px] font-semibold tabular-nums text-slate-900">{t.value}</p>
                        </div>
                      ))}
                    </div>
                    {detail.database.tables.length > 0 && (
                      <div className="mt-3 max-h-72 overflow-y-auto">
                        <div className="mb-1 flex items-center justify-between px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          <span>Table</span>
                          <span className="flex gap-6"><span>Rows</span><span className="w-16 text-right">Size</span></span>
                        </div>
                        <div className="space-y-0.5">
                          {detail.database.tables.map((t) => {
                            const maxBytes = detail.database!.tables[0]?.bytes || 1;
                            return (
                              <div key={t.name} className="relative overflow-hidden rounded-md">
                                <div className="absolute inset-y-0 left-0 bg-[#eef4fd]" style={{ width: `${Math.max(2, (t.bytes / maxBytes) * 100)}%` }} />
                                <div className="relative flex items-center justify-between px-2 py-1.5">
                                  <span className="truncate pr-3 font-mono text-[12px] text-slate-700">{t.name}</span>
                                  <span className="flex flex-shrink-0 gap-6 text-[12px] tabular-nums text-slate-600">
                                    <span>{t.rows.toLocaleString()}</span>
                                    <span className="w-16 text-right">{prettyBytes(t.bytes)}</span>
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {detail.database.table_count > detail.database.tables.length && (
                          <p className="mt-2 px-2 text-[12px] text-slate-500">
                            Top {detail.database.tables.length} of {detail.database.table_count} tables by size.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Deploy history */}
              <h4 className="mb-2 mt-6 text-[13px] font-semibold text-slate-900">Recent deploys</h4>
              <div className="divide-y divide-[rgba(211,223,244,0.6)] rounded-xl border border-[rgba(211,223,244,0.92)]">
                {detail.deploys.length === 0 && <p className="p-4 text-[13px] text-slate-500">No deploy history available.</p>}
                {detail.deploys.map((d) => (
                  <div key={d.id} className="p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <StatusDot healthy={d.state === "ready"} unknown={!["ready", "error"].includes(d.state)} size={7} />
                        <span className="truncate text-[13px] font-medium text-slate-800">{d.title ?? d.state}</span>
                      </div>
                      <span className="flex-shrink-0 text-[12px] tabular-nums text-slate-500">{relTime(d.createdAt)}</span>
                    </div>
                    <p className="mt-0.5 pl-[15px] text-[12px] text-slate-500">
                      {d.state}{d.branch ? ` · ${d.branch}` : ""}{d.committer ? ` · ${d.committer}` : ""}{d.durationSec ? ` · ${d.durationSec}s` : ""}
                    </p>
                    {d.errorMessage && (
                      <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap rounded-lg bg-[#fdecec] p-2.5 text-[11px] leading-4 text-[#b91c1c]">{d.errorMessage}</pre>
                    )}
                  </div>
                ))}
              </div>

              {/* Domains + links */}
              <h4 className="mb-2 mt-6 text-[13px] font-semibold text-slate-900">Domains & links</h4>
              <div className="rounded-xl border border-[rgba(211,223,244,0.92)] p-4">
                <div className="flex flex-wrap gap-1.5">
                  <span className="rounded-full bg-[#eef4fd] px-2.5 py-1 text-[12px] font-medium text-[#1f54cf]">{detail.site.url.replace(/^https?:\/\//, "")}</span>
                  {(detail.site.live?.domain_aliases ?? []).map((a) => (
                    <span key={a} className="rounded-full bg-[#f5f5f7] px-2.5 py-1 text-[12px] font-medium text-slate-500">{a}</span>
                  ))}
                </div>
                {detail.site.live?.ssl_status && <p className="mt-2 text-[12px] text-slate-500">SSL status: {detail.site.live.ssl_status}</p>}
                <div className="mt-3 flex flex-wrap gap-2 border-t border-[rgba(211,223,244,0.6)] pt-3">
                  <a href={detail.site.url} target="_blank" rel="noreferrer" className="flex h-11 items-center gap-1.5 rounded-lg border border-[rgba(193,209,236,1)] px-3.5 text-[13px] font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5]"><ExternalLink size={14} /> Open site</a>
                  {detail.site.repo_url && <a href={detail.site.repo_url} target="_blank" rel="noreferrer" className="flex h-11 items-center gap-1.5 rounded-lg border border-[rgba(193,209,236,1)] px-3.5 text-[13px] font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5]"><GitBranch size={14} /> Repository</a>}
                  <a href={`https://app.netlify.com/sites/${detail.site.slug ?? detail.site.name}`} target="_blank" rel="noreferrer" className="flex h-11 items-center gap-1.5 rounded-lg border border-[rgba(193,209,236,1)] px-3.5 text-[13px] font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5]"><Globe size={14} /> Netlify console</a>
                  <button onClick={() => { void setHidden(detail.site, !detail.site.hidden); setDetail(null); }} className="flex h-11 items-center gap-1.5 rounded-lg border border-[rgba(193,209,236,1)] px-3.5 text-[13px] font-medium text-slate-700 hover:bg-[#f8fbff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f66e5]">
                    {detail.site.hidden ? <><Eye size={14} /> Unhide</> : <><EyeOff size={14} /> Hide from dashboard</>}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
