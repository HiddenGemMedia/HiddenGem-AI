"use client";
import { deaccent } from "@/lib/utils";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import SyncBadge from "@/components/ui/SyncBadge";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

type WindowKey = "30" | "60" | "90";

type WindowData = {
  totalDays: number;
  bookedNights: number;
  directBookedNights: number; // nights of direct stays, subset of bookedNights
  availableNights: number;
  occupancyRate: number;
  totalRevenue: number;       // same direct figure under its legacy name (revenue-intelligence.ts); not read here
  directRevenue: number;      // direct channels only - every money figure below
};

type PropertyData = {
  id: string;
  name: string;
  bedrooms: number | null;
  windows: Record<WindowKey, WindowData>;
};

const WINDOW_KEYS: WindowKey[] = ["30", "60", "90"];

// ── formatters ─────────────────────────────────────────────────────────────

const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
function $n(v: number) { return moneyFmt.format(v || 0); }
function pct(v: number) { return `${Math.round(v || 0)}%`; }

// ── occupancy helpers ──────────────────────────────────────────────────────

function occupancyClass(v: number) {
  if (v >= 90) return "full";
  if (v >= 60) return "high";
  if (v >= 40) return "mid";
  return "low";
}
// Solid color that shifts shade based on value within the band.
// Higher value within a band = richer/deeper; lower = lighter/softer.
function occupancyColor(v: number) {
  const c = occupancyClass(v);

  if (c === "full") {
    // 90–100 %: green - deeper as it approaches 100
    const t = (v - 90) / 10;
    const l = Math.round(52 - t * 10); // 52 → 42 %
    return `hsl(134, 50%, ${l}%)`;
  }
  if (c === "high") {
    // 60–89 %: cornflower blue - lighter at 60, richer at 89
    const t = (v - 60) / 29;
    const s = Math.round(55 + t * 18); // 55 → 73 %
    const l = Math.round(68 - t * 16); // 68 → 52 %
    return `hsl(220, ${s}%, ${l}%)`;
  }
  if (c === "mid") {
    // 40–59 %: golden amber - lighter at 40, deeper at 59
    const t = (v - 40) / 19;
    const s = Math.round(62 + t * 18); // 62 → 80 %
    const l = Math.round(63 - t * 14); // 63 → 49 %
    return `hsl(38, ${s}%, ${l}%)`;
  }
  // Under 40 %: salmon/pink - very light at near-0, deeper pink at 39
  const t = Math.min(v / 39, 1);
  const s = Math.round(58 + t * 22); // 58 → 80 %
  const l = Math.round(82 - t * 22); // 82 → 60 %
  return `hsl(4, ${s}%, ${l}%)`;
}
function occupancyTone(v: number) {
  const c = occupancyClass(v);
  if (c === "full") return "text-[#16a34a] border-[rgba(22,163,74,0.35)]";
  if (c === "high") return "text-[#2f66e5] border-[rgba(47,102,229,0.35)]";
  if (c === "mid") return "text-[#e8920a] border-[rgba(232,146,10,0.35)]";
  return "text-[#e05252] border-[rgba(224,82,82,0.35)]";
}
function sparkHeight(v: number) { return Math.max(4, Math.round((v / 100) * 22)); }

// ── summary ────────────────────────────────────────────────────────────────

function summaryForWindow(properties: PropertyData[], windowKey: WindowKey) {
  return properties.reduce(
    (s, p) => {
      const w = p.windows[windowKey];
      s.occupancySum += w.occupancyRate;   // sum of per-property occupancy %; divide by count for avg
      // Money shown to the team is direct-only (PMS Reporting sheet, 27 Aug 2026).
      // Read from the field that says so rather than the legacy totalRevenue.
      s.directRevenue += w.directRevenue;
      return s;
    },
    { occupancySum: 0, directRevenue: 0 }
  );
}

// ── component ──────────────────────────────────────────────────────────────

// Weekly Revenue Intelligence verdict (+ evidence) - shape produced by
// src/lib/revenue/signals.ts and delivered on the same revenue-intelligence
// response. Null until snapshots exist (migration 00069 + the Monday cron).
type SignalData = {
  status: "raise_price" | "refresh_creative" | "hold" | "insufficient_history";
  confidence: "high" | "medium" | "low";
  headline: string;
  evidence: Array<{ label: string; path: number[]; unit: string; direction: "up" | "down" | "flat" }>;
  weeksOfHistory: number;
  weekStart: string | null;
};

// Coupon usage extracted from PMS booking payloads (cached server-side,
// refreshed when the PMS syncs). Hidden when the provider exposes none.
type CouponReport = {
  provider: string | null;
  coupons: Array<{ code: string; uses: number; revenue: number; discountTotal: number | null; lastUsed: string | null }>;
  bookingsWithCoupon: number;
  bookingsScanned: number;
  note?: string;
};

// Jarvis's written weekly read (LLM-generated server-side, cached ~24h per
// client). Fetched separately so the page never waits on the model.
type JarvisRead = {
  headline: string;
  narrative: string;
  actions: Array<{ title: string; detail: string }>;
  watch: string;
};

const SIGNAL_STYLES: Record<SignalData["status"], { label: string; pill: string }> = {
  raise_price:          { label: "Raise price",        pill: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  refresh_creative:     { label: "Refresh creative",   pill: "bg-amber-50 text-amber-700 border-amber-200" },
  hold:                 { label: "Hold",               pill: "bg-slate-100 text-slate-600 border-slate-200" },
  insufficient_history: { label: "Collecting history", pill: "bg-blue-50 text-blue-700 border-blue-200" },
};

export default function PricingToolView({ clientId, clientName }: { clientId: string; clientName: string }) {
  void clientName;
  const [properties, setProperties] = useState<PropertyData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [signal, setSignal] = useState<SignalData | null>(null);
  const [jarvisRead, setJarvisRead] = useState<JarvisRead | null>(null);
  const [jarvisLoading, setJarvisLoading] = useState(false);
  const [couponReport, setCouponReport] = useState<CouponReport | null>(null);
  const [couponsOpen, setCouponsOpen] = useState(false);

  // Coupon usage loads independently too - first uncached load can page a
  // large bookings table server-side.
  useEffect(() => {
    if (!clientId) return;
    setCouponReport(null); setCouponsOpen(false);
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/coupons`, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => setCouponReport(j?.coupons?.length ? j : null))
      .catch(() => setCouponReport(null));
    return () => ac.abort();
  }, [clientId]);

  // Jarvis's read loads independently of the page data - the model call can
  // take seconds on a cache miss and must never block the occupancy table.
  useEffect(() => {
    if (!clientId) return;
    setJarvisRead(null); setJarvisLoading(true);
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/revenue-analysis`, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => setJarvisRead(j?.analysis ?? null))
      .catch(() => setJarvisRead(null))
      .finally(() => setJarvisLoading(false));
    return () => ac.abort();
  }, [clientId]);

  const [activeWindow, setActiveWindow] = useState<WindowKey>("30");
  const [filterState, setFilterState] = useState<"ALL" | "HIGH" | "LOW">("ALL");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<"name" | "30" | "90" | "revenue">("name");
  const [openRowId, setOpenRowId] = useState<string>("");
  const [detailWindowByRow, setDetailWindowByRow] = useState<Record<string, WindowKey>>({});

  useEffect(() => {
    if (!clientId) return;
    setProperties([]); setError(null); setLoading(true);
    setOpenRowId(""); setDetailWindowByRow({});
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/revenue-intelligence`, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => {
        if (!j || j.error) throw new Error(j?.error ?? "Failed to load");
        setProperties(j.propertyBreakdown ?? []);
        if (j.lastSyncedAt) setLastSyncedAt(j.lastSyncedAt);
        setSignal(j.signal ?? null);
      })
      .catch((e) => { if (e.name !== "AbortError") setError(e.message); })
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, [clientId]);

  const summary = useMemo(() => summaryForWindow(properties, activeWindow), [properties, activeWindow]);
  const avgOccupancy = properties.length > 0 ? Math.round(summary.occupancySum / properties.length) : 0;

  const visibleProperties = useMemo(() => {
    return [...properties]
      .filter((p) => {
        const occ = p.windows[activeWindow].occupancyRate;
        if (filterState === "HIGH" && occ < 60) return false;
        if (filterState === "LOW" && occ >= 40) return false;
        if (search.trim() && !deaccent(p.name).includes(deaccent(search))) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortKey === "name") return a.name.localeCompare(b.name);
        if (sortKey === "30") return b.windows["30"].occupancyRate - a.windows["30"].occupancyRate;
        if (sortKey === "90") return b.windows["90"].occupancyRate - a.windows["90"].occupancyRate;
        return b.windows[activeWindow].directRevenue - a.windows[activeWindow].directRevenue;
      });
  }, [properties, activeWindow, filterState, search, sortKey]);

  // ── loading / error ──────────────────────────────────────────────────────

  if (loading) return <DashboardSkeleton variant="table" label="Loading Pricing Tool…" />;

  if (error) {
    return (
      <div className="flex h-full items-center justify-center py-24">
        <p className="text-[13px] text-red-500">{error}</p>
      </div>
    );
  }

  if (properties.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 py-24 text-center">
        <p className="text-[14px] font-semibold text-slate-700">No properties found</p>
        <p className="text-[12px] text-slate-400">Connect a PMS in Settings to sync property data.</p>
      </div>
    );
  }

  // ── main view ─────────────────────────────────────────────────────────────

  return (
    <div
      className="relative min-h-full overflow-y-auto text-slate-900"
      style={{
        background: `
          radial-gradient(circle at top right, rgba(47,102,229,0.1), transparent 32%),
          radial-gradient(circle at bottom left, rgba(191,90,242,0.07), transparent 28%),
          #eef4fd
        `,
      }}
    >
      <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-6 lg:px-12 xl:px-16">

        {/* Header */}
        <section className="pt-4 pb-2">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
              Revenue Intelligence
            </h1>
            <SyncBadge lastSyncedAt={lastSyncedAt} />
          </div>
          <p className="mt-1 text-[13px] text-slate-600">Upcoming occupancy and projected direct booking revenue over the next 30, 60, and 90 days.</p>
        </section>

        {/* Weekly Revenue Intelligence verdict + week-over-week evidence */}
        {signal && (
          <section className="mt-4 rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-4 shadow-[0_8px_24px_rgba(15,23,42,0.06)]">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className={`rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.08em] ${SIGNAL_STYLES[signal.status].pill}`}>
                {SIGNAL_STYLES[signal.status].label}
              </span>
              {signal.status !== "insufficient_history" && (
                <span className="text-[10px] font-bold uppercase tracking-[0.11em] text-slate-400">
                  {signal.confidence} confidence
                </span>
              )}
              <span className="ml-auto text-[11px] text-slate-400">
                Weekly verdict{signal.weekStart ? ` · week of ${signal.weekStart}` : ""}
              </span>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-700">{signal.headline}</p>
            {signal.evidence.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {signal.evidence.map((ev) => (
                  <div key={ev.label} className="rounded-[10px] border border-[#dbe6f3] bg-[#f8fbff] px-3 py-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500">{ev.label}</span>
                    <span className={`ml-2 text-[12px] font-semibold tabular-nums ${
                      ev.direction === "up" ? "text-emerald-600" : ev.direction === "down" ? "text-red-500" : "text-slate-600"
                    }`}>
                      {ev.path.map((v) => `${ev.unit === "$" ? "$" : ""}${v}${ev.unit === "%" ? "%" : ev.unit === "x" ? "x" : ""}`).join(" → ")}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Jarvis's read - the analyst narrative under the verdict */}
            {(jarvisLoading || jarvisRead) && (
              <div className="mt-4 rounded-[12px] border border-[#e4dcf7] bg-[#faf8ff] px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#7c4df3] text-[10px] font-bold text-white">J</span>
                  <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#6b46c1]">Jarvis&apos;s read</span>
                </div>
                {jarvisLoading && !jarvisRead ? (
                  <div className="mt-2.5 space-y-2">
                    <div className="h-3 w-3/4 animate-pulse rounded bg-[#ece5fa]" />
                    <div className="h-3 w-full animate-pulse rounded bg-[#ece5fa]" />
                    <div className="h-3 w-2/3 animate-pulse rounded bg-[#ece5fa]" />
                  </div>
                ) : jarvisRead && (
                  <>
                    <p className="mt-2 text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">{jarvisRead.headline}</p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-slate-700">{jarvisRead.narrative}</p>
                    {jarvisRead.actions.length > 0 && (
                      <ul className="mt-2.5 space-y-1.5">
                        {jarvisRead.actions.map((a) => (
                          <li key={a.title} className="flex gap-2 text-[12.5px] leading-snug">
                            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[#7c4df3]" />
                            <span><b className="text-slate-800">{a.title}.</b> <span className="text-slate-600">{a.detail}</span></span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {jarvisRead.watch && (
                      <p className="mt-2.5 text-[11.5px] text-slate-500">
                        <span className="font-bold uppercase tracking-[0.08em] text-[#6b46c1]">Watch:</span> {jarvisRead.watch}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </section>
        )}

        {/* Coupon usage - extracted from PMS booking payloads; hidden when none */}
        {couponReport && (
          <section className="mt-4 rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-4 shadow-[0_8px_24px_rgba(15,23,42,0.06)]">
            <button
              type="button"
              onClick={() => setCouponsOpen((v) => !v)}
              className="flex w-full items-center gap-2.5 text-left"
            >
              <span className="text-[13px] font-bold tracking-[-0.01em] text-slate-900">Coupon usage</span>
              <span className="rounded-full bg-[#f0f5ff] px-2.5 py-0.5 text-[11px] font-semibold text-[#2f66e5]">
                {couponReport.bookingsWithCoupon} bookings · {couponReport.coupons.length} codes
              </span>
              <span className="ml-auto text-slate-400">
                {couponsOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </span>
            </button>
            {couponsOpen && (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[#e6edf7] text-left text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500">
                      <th className="py-1.5 pr-3">Code</th>
                      <th className="py-1.5 pr-3">Uses</th>
                      <th className="py-1.5 pr-3">Booking revenue</th>
                      <th className="py-1.5 pr-3">Discount given</th>
                      <th className="py-1.5">Last used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {couponReport.coupons.slice(0, 25).map((c) => (
                      <tr key={c.code} className="border-b border-[#f1f5fb]">
                        <td className="py-1.5 pr-3 font-semibold text-slate-800">{c.code}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-slate-700">{c.uses}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-slate-700">{$n(c.revenue)}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-slate-500">{c.discountTotal != null ? $n(c.discountTotal) : "-"}</td>
                        <td className="py-1.5 tabular-nums text-slate-500">{c.lastUsed ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[11px] text-slate-400">
                  Booking revenue is the total value of stays that used the code, not incremental revenue.
                  {couponReport.note ? ` ${couponReport.note}` : ""}
                </p>
              </div>
            )}
          </section>
        )}

        {/* Summary + window tabs */}
        <section className="mt-4 rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5 shadow-[0_8px_24px_rgba(15,23,42,0.06)]">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
            {/* Stats */}
            <div className="grid grid-cols-3 gap-2 sm:flex sm:shrink-0 sm:gap-3">
              {[
                { label: filterState === "ALL" ? "Properties" : `${visibleProperties.length} of ${properties.length}`, value: filterState === "ALL" ? String(properties.length) : "Filtered", tone: "text-slate-900" },
                { label: "Avg Occupancy", value: pct(avgOccupancy), tone: "text-[#10b981]" },
                { label: "Direct Booking Revenue", value: $n(summary.directRevenue), tone: "text-[#2f66e5]" },
              ].map((item) => (
                <div key={item.label} className="min-w-0 rounded-[12px] border border-[#dbe6f3] bg-[#f8fbff] px-3 py-3 sm:min-w-[110px] sm:px-4">
                  <div className={`text-[20px] font-bold tracking-[-0.04em] sm:text-[22px] ${item.tone}`}>{item.value}</div>
                  <div className="text-[10px] font-bold uppercase tracking-[0.11em] text-slate-500">{item.label}</div>
                </div>
              ))}
            </div>

            <div className="hidden self-stretch lg:block lg:w-px lg:bg-[#dbe6f3]" />

            {/* Window tabs */}
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">Window</span>
              <div className="inline-flex rounded-[8px] bg-[#eef4ff] p-[3px]">
                {WINDOW_KEYS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setActiveWindow(w)}
                    className={`rounded-[6px] px-[14px] py-[7px] text-[11px] font-semibold uppercase tracking-[0.06em] transition-all ${
                      activeWindow === w ? "bg-[#2f66e5] text-white shadow-sm" : "text-slate-400 hover:text-slate-600"
                    }`}
                  >
                    {w}D
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Portfolio heatmap */}
        <section className="mt-4 rounded-[18px] border border-[#dbe6f3] bg-white p-5 shadow-[0_8px_24px_rgba(15,23,42,0.06)]">
          <div className="text-[16px] font-bold tracking-[-0.02em] text-slate-900">Portfolio Occupancy</div>
          <div className="mt-1 text-[12px] text-slate-400">Next 30D · 60D · 90D occupancy for all {properties.length} properties</div>

          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
            {[
              { label: "90–100%", color: "#22c55e" },
              { label: "60–89%", color: "#2f66e5" },
              { label: "40–59%", color: "#f59e0b" },
              { label: "Under 40%", color: "#f87171" },
            ].map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                {item.label}
              </span>
            ))}
          </div>

          <div className="mt-4 flex flex-col gap-2">
            {visibleProperties.map((p) => (
              <div key={p.id} className="flex flex-col gap-1.5 sm:grid sm:grid-cols-[minmax(0,200px)_1fr] sm:items-center sm:gap-3">
                <div className="truncate text-[12px] font-semibold text-slate-700" title={p.name}>{p.name}</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {WINDOW_KEYS.map((w) => {
                    const v = p.windows[w].occupancyRate;
                    return (
                      <button
                        key={w}
                        type="button"
                        onClick={() => {
                          setOpenRowId(p.id);
                          setDetailWindowByRow((prev) => ({ ...prev, [p.id]: w }));
                        }}
                        className="rounded-[7px] px-2 py-[6px] text-center text-[11px] font-bold"
                        style={{ backgroundColor: occupancyColor(v), color: "#fff" }}
                        title={`${w}D: ${pct(v)}`}
                      >
                        {pct(v)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Listing table */}
        <section className="mt-5">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-slate-500">Filter:</span>
              {(["ALL", "HIGH", "LOW"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => { setFilterState(f); setOpenRowId(""); }}
                  className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition-colors ${
                    filterState === f
                      ? "border-[#2f66e5] bg-[#2f66e5] text-white"
                      : "border-[#c7d8ef] bg-white text-slate-500 hover:border-[#2f66e5]"
                  }`}
                >
                  {f === "ALL" ? "All" : f === "HIGH" ? "High Occ." : "Low Occ."}
                </button>
              ))}
            </div>

            {/* Search + Sort */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setOpenRowId(""); }}
                placeholder="Search properties..."
                className="w-full rounded-[12px] border border-[#cfe0f5] bg-white px-3 py-2 text-[12px] text-slate-700 outline-none focus:border-[#2f66e5] sm:w-[220px]"
              />
              <select
                value={sortKey}
                onChange={(e) => { setSortKey(e.target.value as typeof sortKey); setOpenRowId(""); }}
                className="rounded-[12px] border border-[#cfe0f5] bg-white px-3 py-2 text-[12px] text-slate-700 outline-none focus:border-[#2f66e5]"
              >
                <option value="name">Sort: A–Z</option>
                <option value="30">Sort: Highest 30D occ.</option>
                <option value="90">Sort: Highest 90D occ.</option>
                <option value="revenue">Sort: Highest revenue</option>
              </select>
            </div>
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-white shadow-[0_8px_24px_rgba(15,23,42,0.06)] md:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse">
                <thead>
                  <tr className="bg-[rgba(239,246,255,0.9)]">
                    <th className="px-5 py-3 text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Property</th>
                    {WINDOW_KEYS.map((w) => (
                      <th key={w} className="px-4 py-3 text-center text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Next {w}D Occ.</th>
                    ))}
                    <th className="px-4 py-3 text-center text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Direct Booking Revenue (Next {activeWindow}D)</th>
                    <th className="px-4 py-3 text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Trend</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {visibleProperties.length ? (
                    visibleProperties.map((p) => {
                      const isOpen = openRowId === p.id;
                      const detailWindow = detailWindowByRow[p.id] ?? activeWindow;
                      const detailData = p.windows[detailWindow];
                      return (
                        <>
                          <tr
                            key={`${p.id}-row`}
                            className={`cursor-pointer border-t border-[#dbe6f3] align-middle transition-colors ${isOpen ? "bg-[#eef4ff]" : "hover:bg-[#f8fbff]"}`}
                            onClick={() => {
                              setOpenRowId((cur) => (cur === p.id ? "" : p.id));
                              setDetailWindowByRow((prev) => prev[p.id] ? prev : { ...prev, [p.id]: activeWindow });
                            }}
                          >
                            <td className="px-5 py-3">
                              <div className="text-[13px] font-bold text-slate-900">{p.name}</div>
                              {p.bedrooms != null && (
                                <div className="mt-0.5 text-[11px] text-slate-400">{p.bedrooms} BR</div>
                              )}
                            </td>
                            {WINDOW_KEYS.map((w) => {
                              const v = p.windows[w].occupancyRate;
                              const activePill = isOpen && detailWindow === w;
                              return (
                                <td key={w} className="px-4 py-3 text-center">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOpenRowId((cur) => (cur === p.id && detailWindow === w ? "" : p.id));
                                      setDetailWindowByRow((prev) => ({ ...prev, [p.id]: w }));
                                    }}
                                    className={`inline-flex min-w-[64px] justify-center rounded-[10px] px-3 py-1.5 text-[12px] font-extrabold text-white ${activePill ? "rounded-b-none pb-4" : ""}`}
                                    style={{ backgroundColor: occupancyColor(v) }}
                                  >
                                    {pct(v)}
                                  </button>
                                </td>
                              );
                            })}
                            <td className="px-4 py-3 text-center text-[13px] font-semibold text-slate-700">
                              {$n(p.windows[activeWindow].directRevenue)}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex h-[22px] items-end justify-center gap-0.5">
                                {WINDOW_KEYS.map((w) => (
                                  <div
                                    key={w}
                                    className="w-2 rounded-[2px]"
                                    style={{ height: `${sparkHeight(p.windows[w].occupancyRate)}px`, backgroundColor: occupancyColor(p.windows[w].occupancyRate) }}
                                  />
                                ))}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-slate-400">
                              {isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                            </td>
                          </tr>

                          {isOpen && (
                            <tr key={`${p.id}-detail`}>
                              <td colSpan={7} className="border-b-2 border-[#2f66e5] bg-white p-0">
                                <div className="p-5">
                                  {/* Window selector */}
                                  <div className="mb-4 flex gap-2">
                                    {WINDOW_KEYS.map((w) => (
                                      <button
                                        key={w}
                                        type="button"
                                        onClick={() => setDetailWindowByRow((prev) => ({ ...prev, [p.id]: w }))}
                                        className={`rounded-[8px] px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] transition-all ${detailWindow === w ? "bg-[#2f66e5] text-white" : "bg-[#eef4ff] text-slate-400"}`}
                                      >
                                        {w}D
                                      </button>
                                    ))}
                                  </div>
                                  {/* Metrics */}
                                  <div className="flex flex-wrap items-center gap-5">
                                    <div
                                      className="h-12 w-12 shrink-0 rounded-full"
                                      style={{
                                        background: `radial-gradient(circle at center, #fff 62%, transparent 63%), conic-gradient(${occupancyColor(detailData.occupancyRate)} 0 ${detailData.occupancyRate}%, #e7e7e7 ${detailData.occupancyRate}% 100%)`,
                                      }}
                                    />
                                    <div>
                                      <div className={`text-[28px] font-semibold leading-none ${occupancyClass(detailData.occupancyRate) === "full" ? "text-[#22c55e]" : occupancyClass(detailData.occupancyRate) === "high" ? "text-[#2f66e5]" : occupancyClass(detailData.occupancyRate) === "mid" ? "text-[#f59e0b]" : "text-[#f87171]"}`}>
                                        {pct(detailData.occupancyRate)}
                                      </div>
                                      <div className="mt-0.5 text-[12px] text-slate-500">{detailData.bookedNights}/{detailData.totalDays} nights booked</div>
                                    </div>
                                    <div className="rounded-[10px] border border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.06)] px-4 py-2.5">
                                      <div className="text-[16px] font-bold text-[#2f66e5]">{$n(detailData.directRevenue)}</div>
                                      <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">Direct Booking Revenue · {detailWindow}D</div>
                                    </div>
                                    {detailData.directBookedNights > 0 && (
                                      <div className="rounded-[10px] border border-[rgba(16,185,129,0.2)] bg-[rgba(16,185,129,0.06)] px-4 py-2.5">
                                        <div className="text-[16px] font-bold text-[#10b981]">{$n(Math.round(detailData.directRevenue / detailData.directBookedNights))}</div>
                                        <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">ADR (avg/night)</div>
                                      </div>
                                    )}
                                    <div className="rounded-[10px] border border-[#dbe6f3] bg-[#f8fbff] px-4 py-2.5">
                                      <div className="text-[16px] font-bold text-slate-700">{detailData.availableNights}</div>
                                      <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">Nights Open</div>
                                    </div>
                                  </div>
                                  {/* Night fill grid - shaded squares represent booked nights (sequential approximation) */}
                                  <div className="mt-4 mb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">{detailData.bookedNights} of {detailData.totalDays} nights booked · {detailWindow}-day window</div>
                                  <div className="mt-1 flex flex-wrap gap-[3px]">
                                    {Array.from({ length: detailData.totalDays }).map((_, i) => (
                                      <div
                                        key={i}
                                        className="h-2 w-2 rounded-[2px]"
                                        style={{
                                          backgroundColor: i < detailData.bookedNights
                                            ? occupancyColor(detailData.occupancyRate)
                                            : "rgba(200,210,230,0.4)",
                                        }}
                                      />
                                    ))}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-[12px] text-slate-400">
                        No properties match this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile cards */}
          <div className="space-y-3 md:hidden">
            {visibleProperties.length ? (
              visibleProperties.map((p) => {
                const isOpen = openRowId === p.id;
                const detailWindow = detailWindowByRow[p.id] ?? activeWindow;
                const detailData = p.windows[detailWindow];
                return (
                  <div key={p.id} className="overflow-hidden rounded-[16px] border border-[#dbe6f3] bg-white shadow-[0_4px_12px_rgba(15,23,42,0.04)]">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenRowId((cur) => (cur === p.id ? "" : p.id));
                        setDetailWindowByRow((prev) => prev[p.id] ? prev : { ...prev, [p.id]: activeWindow });
                      }}
                      className="w-full px-4 py-4 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-bold text-slate-900">{p.name}</div>
                          {p.bedrooms != null && <div className="text-[11px] text-slate-400">{p.bedrooms} BR</div>}
                        </div>
                        {isOpen ? <ChevronUp size={14} className="shrink-0 text-slate-400" /> : <ChevronDown size={14} className="shrink-0 text-slate-400" />}
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-2">
                        {WINDOW_KEYS.map((w) => {
                          const v = p.windows[w].occupancyRate;
                          return (
                            <div key={w} className="rounded-[8px] py-2 text-center text-[11px] font-bold text-white" style={{ backgroundColor: occupancyColor(v) }}>
                              <div>{pct(v)}</div>
                              <div className="text-[10px] font-bold opacity-80">{w}D</div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="mt-2 text-[12px] text-slate-500">
                        Direct Booking Revenue ({activeWindow}D): <span className="font-semibold text-slate-800">{$n(p.windows[activeWindow].directRevenue)}</span>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t-2 border-[#2f66e5] px-4 py-4">
                        <div className="mb-3 flex gap-2">
                          {WINDOW_KEYS.map((w) => (
                            <button
                              key={w}
                              type="button"
                              onClick={() => setDetailWindowByRow((prev) => ({ ...prev, [p.id]: w }))}
                              className={`flex-1 rounded-[8px] py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] ${detailWindow === w ? "bg-[#2f66e5] text-white" : "bg-[#eef4ff] text-slate-400"}`}
                            >
                              {w}D
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-4">
                          <div
                            className="h-10 w-10 shrink-0 rounded-full"
                            style={{
                              background: `radial-gradient(circle at center, #fff 62%, transparent 63%), conic-gradient(${occupancyColor(detailData.occupancyRate)} 0 ${detailData.occupancyRate}%, #e7e7e7 ${detailData.occupancyRate}% 100%)`,
                            }}
                          />
                          <div>
                            <div className={`text-[22px] font-semibold leading-none ${occupancyClass(detailData.occupancyRate) === "full" ? "text-[#22c55e]" : occupancyClass(detailData.occupancyRate) === "high" ? "text-[#2f66e5]" : occupancyClass(detailData.occupancyRate) === "mid" ? "text-[#f59e0b]" : "text-[#f87171]"}`}>
                              {pct(detailData.occupancyRate)}
                            </div>
                            <div className="text-[11px] text-slate-400">{detailData.bookedNights}/{detailData.totalDays} nights</div>
                          </div>
                          <div className="ml-auto text-right">
                            <div className="text-[14px] font-bold text-[#2f66e5]">{$n(detailData.directRevenue)}</div>
                            <div className="text-[10px] text-slate-400">{detailData.availableNights} open</div>
                          </div>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-[3px]">
                          {Array.from({ length: detailData.totalDays }).map((_, i) => (
                            <div
                              key={i}
                              className="h-1.5 w-1.5 rounded-[2px]"
                              style={{ backgroundColor: i < detailData.bookedNights ? occupancyColor(detailData.occupancyRate) : "rgba(200,210,230,0.4)" }}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="rounded-[16px] border border-[#dbe6f3] bg-white p-6 text-center text-[12px] text-slate-400">
                No properties match this filter.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
