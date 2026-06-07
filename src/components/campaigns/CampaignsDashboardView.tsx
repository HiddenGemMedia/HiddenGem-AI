"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { ChevronDown } from "lucide-react";
import { PageLoader } from "@/components/ui/PageLoader";
import type ApexCharts from "apexcharts";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

// ── types ──────────────────────────────────────────────────────────────────

type AdsRoiRow = {
  campaign_type: string;
  month: string | null;
  spend: number | null;
  impressions: number | null;
  website_visits: number | null;
  followers_leads: number | null;
  cost_per_follower_lead: number | null;
  fb_bookings: number | null;
  fb_ads_revenue: number | null;
  fb_roas: number | null;
  ig_bio_leads: number | null;
  email_bookings: number | null;
  avg_booking_value: number | null;
  cost_per_booking: number | null;
  pct_booking_value_spend: number | null;
  ad_revenue: number | null;
  roas: number | null;
  blended_roas: number | null;
  total_direct_booking_revenue: number | null;
  recommended_action: string | null;
  synced_at: string | null;
};

type CampaignTypeKey = "Discovery" | "Retargeting" | "New Leads";

type TypeMetrics = {
  spend: number;
  revenue: number;         // ad_revenue
  impressions: number;
  visits: number;          // website_visits
  leads: number;           // followers_leads
  costPerFollowerLead: number | null;
  emailBookings: number;
  fbBookings: number;
  fbAdsRevenue: number;
  fbRoas: number;
  igBioLeads: number;
  avgBookingValue: number;
  costPerBooking: number | null;
  pctBookingValueSpend: number | null;
  roas: number;            // blended_roas ?? roas
  directRevenue: number;
  recommendedAction: string | null;
};

type MonthlyBucket = {
  key: string;             // "YYYY-MM"
  monthShort: string;
  monthLong: string;
  spend: number;
  revenue: number;
  impressions: number;
  visits: number;
  leads: number;
  emailBookings: number;
  fbBookings: number;
  igBioLeads: number;
  roas: number;
  avgBookingValue: number;
  costPerBooking: number | null;
  directRevenue: number;
  byType: Record<CampaignTypeKey, TypeMetrics>;
};

type Props = { clientId: string; clientName: string };

// ── formatters ─────────────────────────────────────────────────────────────

const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const numFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
function $n(v: number) { return moneyFmt.format(v); }
function n(v: number)  { return numFmt.format(v); }
function roasStr(v: number) { return v.toFixed(2) + "x"; }
function monthShortLabel(key: string) {
  return new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "short" });
}
function monthLongLabel(key: string) {
  return new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
function monthAxisLabel(key: string) {
  return new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}
function monthPillClass(index: number) {
  if (index === 0) return "bg-[rgba(34,197,94,0.12)] text-[#22c55e]";
  if (index === 1) return "bg-[rgba(245,158,11,0.14)] text-[#f59e0b]";
  return "bg-[rgba(47,102,229,0.14)] text-[#2f66e5]";
}
function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── helpers ────────────────────────────────────────────────────────────────

function emptyTypeMetrics(): TypeMetrics {
  return {
    spend: 0, revenue: 0, impressions: 0, visits: 0, leads: 0,
    costPerFollowerLead: null, emailBookings: 0, fbBookings: 0,
    fbAdsRevenue: 0, fbRoas: 0, igBioLeads: 0, avgBookingValue: 0,
    costPerBooking: null, pctBookingValueSpend: null, roas: 0,
    directRevenue: 0, recommendedAction: null,
  };
}

function emptyBucket(key: string): MonthlyBucket {
  return {
    key, monthShort: monthShortLabel(key), monthLong: monthLongLabel(key),
    spend: 0, revenue: 0, impressions: 0, visits: 0, leads: 0,
    emailBookings: 0, fbBookings: 0, igBioLeads: 0, roas: 0,
    avgBookingValue: 0, costPerBooking: null, directRevenue: 0,
    byType: { "Discovery": emptyTypeMetrics(), "Retargeting": emptyTypeMetrics(), "New Leads": emptyTypeMetrics() },
  };
}

// ── chart base ─────────────────────────────────────────────────────────────

const chartBase: ApexCharts.ApexOptions = {
  chart: { toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false }, background: "transparent" },
  dataLabels: { enabled: false },
  grid: { borderColor: "rgba(219,230,243,0.6)", strokeDashArray: 4, xaxis: { lines: { show: false } } },
  tooltip: { theme: "light" },
  xaxis: { axisBorder: { show: false }, axisTicks: { show: false }, labels: { style: { fontSize: "10px", colors: "#94a3b8", fontWeight: "600" } } },
};

// ── month picker dropdown ──────────────────────────────────────────────────

const MONTH_LABELS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function MonthPickerDropdown({
  value, buckets, onChange,
}: { value: string; buckets: MonthlyBucket[]; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const years = useMemo(() => Array.from(new Set(buckets.map(b => b.key.slice(0, 4)))).sort(), [buckets]);
  const defaultYear = useMemo(() => value !== "All" ? value.slice(0, 4) : (years[years.length - 1] ?? "All"), [value, years]);
  const [yearTab, setYearTab] = useState<string>(defaultYear);

  useEffect(() => { if (value !== "All") setYearTab(value.slice(0, 4)); }, [value]);
  useEffect(() => {
    function handle(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }
    if (open) document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [open]);

  const availableKeys = useMemo(() => new Set(buckets.map(b => b.key)), [buckets]);
  const displayLabel = value === "All"
    ? "All Months"
    : new Date(`${value}-01T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 rounded-full border border-[rgba(47,102,229,0.18)] bg-white px-5 py-2.5 text-[13px] font-semibold text-slate-700 shadow-[0_2px_8px_rgba(15,23,42,0.06)] transition hover:border-[#2f66e5] hover:text-[#2f66e5]"
      >
        {displayLabel}
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[300px] rounded-[20px] border border-[#dbe6f3] bg-white p-5 shadow-[0_16px_48px_rgba(15,23,42,0.14)]" onClick={e => e.stopPropagation()}>
          <div className="mb-5 flex items-center gap-2">
            <button onClick={() => { onChange("All"); setOpen(false); }} className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition ${value === "All" ? "bg-[#2f66e5] text-white shadow-sm" : "bg-[#f1f5f9] text-slate-500 hover:bg-[#e2e8f0]"}`}>All</button>
            {years.map(yr => (
              <button key={yr} onClick={() => setYearTab(yr)} className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition ${yearTab === yr && value !== "All" ? "bg-[#2f66e5] text-white shadow-sm" : "bg-[#f1f5f9] text-slate-500 hover:bg-[#e2e8f0]"}`}>{yr}</button>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-2">
            {MONTH_LABELS.map((label, idx) => {
              const monthNum = String(idx + 1).padStart(2, "0");
              const key = `${yearTab}-${monthNum}`;
              const isAvailable = availableKeys.has(key);
              const isSelected = value === key;
              return (
                <button key={label} disabled={!isAvailable} onClick={() => { if (isAvailable) { onChange(key); setOpen(false); } }}
                  className={`rounded-[12px] py-2.5 text-[13px] font-semibold transition ${isSelected ? "bg-[#2f66e5] text-white shadow-sm" : isAvailable ? "bg-[#f1f5f9] text-slate-700 hover:bg-[#dbe6f3]" : "cursor-not-allowed bg-transparent text-slate-300"}`}
                >{label}</button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── main component ─────────────────────────────────────────────────────────

export default function CampaignsDashboardView({ clientId, clientName }: Props) {
  const [roiRows, setRoiRows] = useState<AdsRoiRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [breakdown, setBreakdown] = useState<"Month over Month" | "3 Months Comparison">("3 Months Comparison");
  const [selectedMonth, setSelectedMonth] = useState<string>("All");
  const [openChannel, setOpenChannel] = useState<CampaignTypeKey>("Discovery");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/ads-roi`, { headers: { "X-Dashboard-Session": "1" } });
      if (res.ok) {
        const j = await res.json();
        setRoiRows(j.data?.rows ?? j.rows ?? []);
      }
    } finally { setLoading(false); }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setSelectedMonth("All"); }, [breakdown]);

  // Build monthly buckets from ROI rows — must be before early returns (Rules of Hooks)
  const monthlyBuckets = useMemo<MonthlyBucket[]>(() => {
    const map = new Map<string, MonthlyBucket>();
    for (const row of roiRows) {
      if (!row.month) continue;
      const key = row.month.slice(0, 7); // "YYYY-MM-01" → "YYYY-MM"
      if (!map.has(key)) map.set(key, emptyBucket(key));
      const b = map.get(key)!;
      const typeKey: CampaignTypeKey =
        row.campaign_type === "retargeting" ? "Retargeting" :
        row.campaign_type === "new_leads"   ? "New Leads"   : "Discovery";

      b.spend        += row.spend ?? 0;
      b.revenue      += row.ad_revenue ?? 0;
      b.impressions  += row.impressions ?? 0;
      b.visits       += row.website_visits ?? 0;
      b.leads        += row.followers_leads ?? 0;
      b.emailBookings += row.email_bookings ?? 0;
      b.fbBookings   += row.fb_bookings ?? 0;
      b.igBioLeads   += row.ig_bio_leads ?? 0;
      b.directRevenue += row.total_direct_booking_revenue ?? 0;
      if (row.blended_roas) b.roas = row.blended_roas;

      const t = b.byType[typeKey];
      t.spend              += row.spend ?? 0;
      t.revenue            += row.ad_revenue ?? 0;
      t.impressions        += row.impressions ?? 0;
      t.visits             += row.website_visits ?? 0;
      t.leads              += row.followers_leads ?? 0;
      t.costPerFollowerLead = row.cost_per_follower_lead;
      t.emailBookings      += row.email_bookings ?? 0;
      t.fbBookings         += row.fb_bookings ?? 0;
      t.fbAdsRevenue       += row.fb_ads_revenue ?? 0;
      t.fbRoas              = row.fb_roas ?? t.fbRoas;
      t.igBioLeads         += row.ig_bio_leads ?? 0;
      t.avgBookingValue     = row.avg_booking_value ?? t.avgBookingValue;
      t.costPerBooking      = row.cost_per_booking;
      t.pctBookingValueSpend = row.pct_booking_value_spend;
      t.roas                = row.blended_roas ?? row.roas ?? t.roas;
      t.directRevenue      += row.total_direct_booking_revenue ?? 0;
      t.recommendedAction   = row.recommended_action;
    }
    return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
  }, [roiRows]);

  const syncedAt = useMemo(
    () => roiRows.reduce<string | null>((l, r) => r.synced_at && (!l || r.synced_at > l) ? r.synced_at : l, null),
    [roiRows]
  );

  if (loading) return <PageLoader label="Loading campaigns data…" />;

  if (roiRows.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm text-2xl">📊</div>
        <div>
          <p className="text-[15px] font-semibold text-slate-800">No campaign data available</p>
          <p className="mt-1 text-[13px] text-slate-500">
            Campaign ROI data for {clientName} will appear here once the ROI sheet has been synced.
          </p>
        </div>
      </div>
    );
  }

  // ── derived (regular vars, no hooks past early returns) ────────────────────

  const recentMonths = monthlyBuckets.slice(-3);

  const viewMonths: MonthlyBucket[] = (() => {
    if (selectedMonth === "All") return recentMonths;
    if (breakdown === "3 Months Comparison") {
      const end = new Date(`${selectedMonth}-01T00:00:00`);
      return [2, 1, 0].map(offset => {
        const d = new Date(end.getFullYear(), end.getMonth() - offset, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        return monthlyBuckets.find(b => b.key === key) ?? emptyBucket(key);
      });
    }
    if (breakdown === "Month over Month") {
      const end = new Date(`${selectedMonth}-01T00:00:00`);
      const prev = new Date(end.getFullYear(), end.getMonth() - 1, 1);
      const prevKey = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
      return [
        monthlyBuckets.find(b => b.key === prevKey) ?? emptyBucket(prevKey),
        monthlyBuckets.find(b => b.key === selectedMonth) ?? emptyBucket(selectedMonth),
      ];
    }
    return [monthlyBuckets.find(b => b.key === selectedMonth) ?? emptyBucket(selectedMonth)];
  })();

  const latestMonth  = viewMonths[viewMonths.length - 1] ?? null;
  const portfolioRows = [...viewMonths].reverse();

  // Display summary (what the stats bar shows)
  const displaySummary: { months: MonthlyBucket[]; label: string; mode: "3mc" | "mom" | "single" } = (() => {
    if (selectedMonth !== "All") {
      if (breakdown === "3 Months Comparison") {
        return { months: viewMonths, label: viewMonths.length > 0 ? `${viewMonths[0].monthShort} – ${viewMonths[viewMonths.length - 1].monthShort}` : "", mode: "3mc" };
      }
      if (breakdown === "Month over Month") {
        return { months: [viewMonths[viewMonths.length - 1]], label: viewMonths.length === 2 ? `${viewMonths[0].monthShort} – ${viewMonths[1].monthShort}` : "", mode: "mom" };
      }
      return { months: viewMonths, label: latestMonth?.monthLong ?? "", mode: "single" };
    }
    if (breakdown === "Month over Month") {
      const months = latestMonth ? [latestMonth] : recentMonths.slice(-1);
      return { months, label: months[0]?.monthLong ?? "", mode: "mom" };
    }
    const months = recentMonths.slice(-3);
    return { months, label: months.length > 0 ? `${months[0].monthShort} – ${months[months.length - 1].monthShort}` : "", mode: "3mc" };
  })();

  const displaySpend          = displaySummary.months.reduce((s, m) => s + m.spend, 0);
  const displayRev            = displaySummary.months.reduce((s, m) => s + m.revenue, 0);
  const displayRoas           = displaySpend > 0 ? displayRev / displaySpend : 0;
  const displayLeads          = displaySummary.months.reduce((s, m) => s + m.leads, 0);
  const displayEmailBookings  = displaySummary.months.reduce((s, m) => s + m.emailBookings, 0);
  const displayVisits         = displaySummary.months.reduce((s, m) => s + m.visits, 0);
  const displayDirectRev      = displaySummary.months.reduce((s, m) => s + m.directRevenue, 0);
  const displayCostPerBooking = displayEmailBookings > 0 ? displaySpend / displayEmailBookings : null;
  const displayCpbPct         = displayCostPerBooking && displayRev > 0 ? (displayCostPerBooking / (displayRev / Math.max(displayEmailBookings, 1))) * 100 : 0;

  // MoM deltas
  const isMom = breakdown === "Month over Month" && viewMonths.length >= 2;
  const curM  = viewMonths[viewMonths.length - 1];
  const prvM  = viewMonths[viewMonths.length - 2];
  function momDelta(cur: number, prv: number): string | null {
    if (!isMom || prv <= 0) return null;
    const p = Math.round(((cur - prv) / prv) * 100);
    return `${p > 0 ? "+" : ""}${p}% vs ${prvM?.monthShort ?? "prior"}`;
  }

  // Channel totals
  const channelTotals: Record<CampaignTypeKey, TypeMetrics> = {
    "Discovery": emptyTypeMetrics(), "Retargeting": emptyTypeMetrics(), "New Leads": emptyTypeMetrics(),
  };
  for (const bucket of viewMonths) {
    (["Discovery", "Retargeting", "New Leads"] as CampaignTypeKey[]).forEach(type => {
      const src = bucket.byType[type];
      const dst = channelTotals[type];
      dst.spend += src.spend;
      dst.revenue += src.revenue;
      dst.impressions += src.impressions;
      dst.visits += src.visits;
      dst.leads += src.leads;
      dst.emailBookings += src.emailBookings;
      dst.fbBookings += src.fbBookings;
      dst.igBioLeads += src.igBioLeads;
      dst.directRevenue += src.directRevenue;
    });
  }
  (["Discovery", "Retargeting", "New Leads"] as CampaignTypeKey[]).forEach(type => {
    const m = channelTotals[type];
    m.roas = m.spend > 0 ? m.revenue / m.spend : 0;
    m.costPerBooking = (m.emailBookings + m.fbBookings) > 0 ? m.spend / (m.emailBookings + m.fbBookings) : null;
  });

  // Recommended actions (promo code / notes from ROI sheet)
  const recommendedActions = viewMonths.flatMap(b =>
    (["Discovery", "Retargeting", "New Leads"] as CampaignTypeKey[]).flatMap(type => {
      const action = b.byType[type].recommendedAction;
      return action ? [{ month: b.monthShort, type, text: action }] : [];
    })
  );

  function channelPeakMonth(type: CampaignTypeKey): string {
    const peak = viewMonths.reduce<{ key: string; spend: number } | null>((best, b) => {
      const spend = b.byType[type].spend;
      return !best || spend > best.spend ? { key: b.key, spend } : best;
    }, null);
    return peak && peak.spend > 0 ? monthLongLabel(peak.key) : "No data";
  }

  const chartLabels = viewMonths.map(b => monthAxisLabel(b.key));

  // ── render ────────────────────────────────────────────────────────────────

  return (
    <div
      className="relative min-h-full overflow-y-auto text-slate-900"
      style={{ background: "radial-gradient(circle at top right, rgba(47,102,229,0.1), transparent 32%), radial-gradient(circle at bottom left, rgba(191,90,242,0.07), transparent 28%), #eef4fd" }}
    >
      <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-8 lg:px-12 xl:px-16">
        <section className="mb-10">

          {/* ── Page header ── */}
          <div className="mb-5 flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
                  Campaign ROI Dashboard
                </h1>
                {syncedAt && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(16,185,129,0.1)] px-3 py-1 text-[11px] font-semibold text-[#059669]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#10b981]" />
                    Synced {relativeTime(syncedAt)}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[13px] font-medium text-slate-500">
                {clientName} · ROI Sheet · {displaySummary.label || "All time"}
              </p>
            </div>

            <div className="flex flex-wrap gap-3 sm:flex-row sm:items-end">
              <div className="flex flex-col items-start gap-1 flex-1 min-w-[140px]">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Breakdown</span>
                <div className="relative w-full">
                  <select
                    value={breakdown}
                    onChange={e => setBreakdown(e.target.value as "Month over Month" | "3 Months Comparison")}
                    className="w-full appearance-none rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 pr-9 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                  >
                    <option>Month over Month</option>
                    <option>3 Months Comparison</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                </div>
              </div>
              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Month</span>
                <MonthPickerDropdown value={selectedMonth} buckets={monthlyBuckets} onChange={setSelectedMonth} />
              </div>
            </div>
          </div>

          {latestMonth && (
            <>
              {/* ── Stats bar ── */}
              <div className="overflow-hidden rounded-[32px] border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_10px_24px_rgba(15,23,42,0.04)]">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
                  {([
                    ["Ad Spend",         $n(displaySpend),                                                   momDelta(curM?.spend ?? 0, prvM?.spend ?? 0)        ?? displaySummary.label],
                    ["Ad Revenue",       $n(displayRev),                                                     momDelta(curM?.revenue ?? 0, prvM?.revenue ?? 0)     ?? displaySummary.label],
                    ["Blended ROAS",     roasStr(displayRoas),                                               displaySummary.label],
                    ["Cost / Booking",   displayCostPerBooking ? $n(displayCostPerBooking) : "—",            displayCpbPct > 0 ? `${Math.round(displayCpbPct)}% avg BV` : displaySummary.label],
                    ["Email Bookings",   n(displayEmailBookings),                                            momDelta(curM?.emailBookings ?? 0, prvM?.emailBookings ?? 0) ?? displaySummary.label],
                    ["Followers/Leads",  n(displayLeads),                                                    momDelta(curM?.leads ?? 0, prvM?.leads ?? 0)         ?? displaySummary.label],
                    ["Website Visits",   n(displayVisits),                                                   momDelta(curM?.visits ?? 0, prvM?.visits ?? 0)        ?? displaySummary.label],
                  ] as [string, string, string][]).map(([label, value, note], index) => {
                    const isMomDelta = isMom && note.includes("vs ");
                    const isUp = isMomDelta && note.startsWith("+");
                    const isDown = isMomDelta && note.startsWith("-");
                    const noteColor = isMomDelta
                      ? (label === "Ad Spend" || label === "Cost / Booking"
                          ? (isUp ? "text-red-500" : isDown ? "text-[#30d158]" : "text-slate-500")
                          : (isUp ? "text-[#30d158]" : isDown ? "text-amber-500" : "text-slate-500"))
                      : "text-slate-500";
                    return (
                      <div key={label} className={`flex min-h-[136px] flex-col justify-center px-5 py-6 text-center ${index > 0 ? "border-t border-[rgba(211,223,244,0.92)] xl:border-l xl:border-t-0 md:[&:nth-child(n+3)]:border-t lg:[&:nth-child(n+5)]:border-t" : ""}`}>
                        <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{label}</div>
                        <div className="mt-4 text-[clamp(18px,1.3vw,24px)] font-semibold leading-none tracking-[-0.03em] text-slate-900">{value}</div>
                        <div className={`mt-4 text-[12px] font-semibold tracking-[-0.01em] ${noteColor}`}>{note}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* ── Section 01: Portfolio Snapshot ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">01</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Portfolio Snapshot</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              <div className="mt-5 grid gap-5 xl:grid-cols-2">
                {/* Spend vs Revenue */}
                <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                  <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Spend vs Revenue</div>
                  <div className="mt-1 text-[12px] font-medium text-slate-500">Ad spend · attributed revenue · direct booking revenue</div>
                  <Chart
                    type="bar" height={260} width="100%"
                    options={{
                      ...chartBase,
                      chart: { ...chartBase.chart, type: "bar" },
                      stroke: { show: false },
                      colors: ["#2f66e5", "#7c4df3", "#f3b34c"],
                      plotOptions: { bar: { columnWidth: "55%", borderRadius: 6, borderRadiusApplication: "end" } },
                      xaxis: { ...chartBase.xaxis, categories: chartLabels },
                      yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: v => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
                      legend: { position: "bottom", fontSize: "12px", fontWeight: 600, markers: { size: 6 }, itemMargin: { horizontal: 12 } },
                      tooltip: { theme: "light", y: { formatter: v => $n(v) } },
                    }}
                    series={[
                      { name: "Ad Spend",   data: viewMonths.map(b => b.spend) },
                      { name: "Ad Revenue", data: viewMonths.map(b => b.revenue) },
                      ...(displayDirectRev > 0 ? [{ name: "Direct Rev", data: viewMonths.map(b => b.directRevenue) }] : []),
                    ]}
                  />
                </div>

                {/* Revenue by Campaign Type */}
                <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                  <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Revenue by Campaign Type</div>
                  <div className="mt-1 text-[12px] font-medium text-slate-500">Discovery · Retargeting · New Leads contribution by month</div>
                  <Chart
                    type="bar" height={260} width="100%"
                    options={{
                      ...chartBase,
                      chart: { ...chartBase.chart, type: "bar", stacked: true },
                      colors: ["#4f74e0", "#f3b34c", "#10b981"],
                      plotOptions: { bar: { columnWidth: "44%", borderRadius: 8 } },
                      xaxis: { ...chartBase.xaxis, categories: chartLabels },
                      yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: v => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
                      legend: { position: "bottom", fontSize: "12px", fontWeight: 600, markers: { size: 6 }, itemMargin: { horizontal: 12 } },
                      tooltip: { theme: "light", y: { formatter: v => $n(v) } },
                    }}
                    series={[
                      { name: "Discovery",   data: viewMonths.map(b => b.byType.Discovery.revenue) },
                      { name: "Retargeting", data: viewMonths.map(b => b.byType.Retargeting.revenue) },
                      { name: "New Leads",   data: viewMonths.map(b => b.byType["New Leads"].revenue) },
                    ]}
                  />
                </div>
              </div>

              {/* Portfolio table — all ROI fields */}
              <div className="mt-5 overflow-hidden rounded-[28px] border border-[#dbe6f3] bg-white shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse">
                    <thead>
                      <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                        {["Month","Ad Spend","Ad Revenue","Blended ROAS","Email Bookings","FB Bookings","IG Bio Leads","Followers/Leads","Website Visits","Cost/Booking","Direct Rev"].map(h => (
                          <th key={h} className="whitespace-nowrap px-4 py-3 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {portfolioRows.map((bucket, index) => (
                        <tr key={bucket.key} className="border-b border-[#dbe6f3] last:border-b-0 transition-colors hover:bg-[rgba(239,246,255,0.4)]">
                          <td className="px-4 py-3"><span className={`inline-flex rounded-full px-3 py-1 text-[11px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span></td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{$n(bucket.spend)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{$n(bucket.revenue)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.roas > 0 ? roasStr(bucket.roas) : "—"}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{n(bucket.emailBookings)}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{n(bucket.fbBookings)}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{n(bucket.igBioLeads)}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{n(bucket.leads)}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{n(bucket.visits)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.costPerBooking ? $n(bucket.costPerBooking) : "—"}</td>
                          <td className="px-4 py-3 text-[13px] text-slate-700">{bucket.directRevenue > 0 ? $n(bucket.directRevenue) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* ── Section 02: Promo Code Analysis ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">02</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Promo Code Analysis</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {recommendedActions.length === 0 ? (
                <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 py-10 shadow-[0_10px_26px_rgba(15,23,42,0.04)] flex flex-col items-center justify-center text-center gap-2">
                  <div className="text-[28px]">🏷️</div>
                  <div className="text-[14px] font-semibold text-slate-700">No promo code data available</div>
                  <div className="text-[12px] text-slate-400 max-w-xs">Promo code and recommended action notes will appear here once added to the ROI sheet.</div>
                </div>
              ) : (
                <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {recommendedActions.map((item, i) => (
                    <div key={i} className="rounded-[20px] border border-[#dbe6f3] bg-white px-6 py-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                      <div className="flex items-center gap-2 mb-3">
                        <span className="inline-flex rounded-full bg-[rgba(47,102,229,0.1)] px-3 py-1 text-[11px] font-bold text-[#2f66e5]">{item.type}</span>
                        <span className="text-[11px] font-semibold text-slate-400">{item.month}</span>
                      </div>
                      <p className="text-[13px] leading-relaxed text-slate-700">{item.text}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* ── Section 03: Campaign Channels ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">03</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Campaign Channels</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {/* Channel tab selector */}
              <div className="mt-5 flex gap-2">
                {(["Discovery", "Retargeting", "New Leads"] as CampaignTypeKey[]).map(type => (
                  <button key={type} onClick={() => setOpenChannel(type)}
                    className={`rounded-full px-5 py-2 text-[13px] font-semibold transition ${openChannel === type ? "bg-[#2f66e5] text-white shadow-sm" : "bg-white border border-[#dbe6f3] text-slate-600 hover:border-[#2f66e5] hover:text-[#2f66e5]"}`}
                  >{type}</button>
                ))}
              </div>

              {/* Active channel summary card */}
              {(["Discovery", "Retargeting", "New Leads"] as CampaignTypeKey[]).map(type => {
                if (type !== openChannel) return null;
                const totals = channelTotals[type];
                const descMap: Record<CampaignTypeKey, string> = {
                  "Discovery": "Follower growth campaign",
                  "Retargeting": "High-intent conversion campaign",
                  "New Leads": "Lead generation campaign",
                };
                return (
                  <div key={type} className="mt-4 rounded-[28px] border border-[#dbe6f3] bg-white px-6 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                    <div className="text-[16px] font-semibold tracking-[-0.03em] text-slate-900">{type}</div>
                    <div className="mt-1 text-[12px] font-medium text-slate-500">{descMap[type]}</div>
                    <div className="mt-5 overflow-hidden rounded-[20px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.45)] grid grid-cols-2 sm:grid-cols-4">
                      {[
                        ["Ad Spend",       totals.spend > 0 ? $n(totals.spend) : "—",                           viewMonths.length === 1 ? viewMonths[0].monthLong : `${viewMonths.length}-month total`],
                        ["Ad Revenue",     totals.revenue > 0 ? $n(totals.revenue) : "—",                       "Attributed"],
                        ["Blended ROAS",   totals.roas > 0 ? roasStr(totals.roas) : "—",                        "Revenue ÷ spend"],
                        ["Peak Month",     channelPeakMonth(type),                                               "Highest spend"],
                      ].map(([label, value, note], idx) => (
                        <div key={`${type}-${label}`} className={`px-5 py-4 ${idx !== 0 ? "border-l border-[#dbe6f3]" : ""}`}>
                          <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">{label}</div>
                          <div className="mt-2 text-[15px] font-bold tracking-[-0.03em] text-slate-900">{value}</div>
                          {note ? <div className="mt-1 text-[11px] font-semibold text-slate-500">{note}</div> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}

              {/* Channel detail table — ALL ROI sheet columns */}
              <div className="mt-6 overflow-hidden rounded-[24px] border border-[#dbe6f3] bg-white shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                <div className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.5)] px-5 py-3">
                  <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">{openChannel} · Monthly Breakdown</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse">
                    <thead>
                      <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                        {["Month","Spend","Impressions","Followers/Leads","Cost/Lead","Email Bookings","FB Bookings","FB Ads Revenue","FB ROAS","IG Bio Leads","Ad Revenue","Blended ROAS","Avg Booking Val","Cost/Booking","% Booking Val","Direct Rev"].map(h => (
                          <th key={`${openChannel}-${h}`} className="whitespace-nowrap px-5 py-3 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...viewMonths].reverse().map(({ key, monthShort, byType }, index) => {
                        const m = byType[openChannel];
                        return (
                          <tr key={`${openChannel}-${key}`} className="border-b border-[#eef2f7] last:border-b-0">
                            <td className="px-5 py-4"><span className={`inline-flex rounded-full px-4 py-2 text-[12px] font-bold ${monthPillClass(index)}`}>{monthShort}</span></td>
                            <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{m.spend > 0 ? $n(m.spend) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.impressions > 0 ? n(m.impressions) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.leads > 0 ? n(m.leads) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.costPerFollowerLead ? `$${m.costPerFollowerLead.toFixed(2)}` : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.emailBookings > 0 ? n(m.emailBookings) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.fbBookings > 0 ? n(m.fbBookings) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.fbAdsRevenue > 0 ? $n(m.fbAdsRevenue) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.fbRoas > 0 ? roasStr(m.fbRoas) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.igBioLeads > 0 ? n(m.igBioLeads) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{m.revenue > 0 ? $n(m.revenue) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.roas > 0 ? roasStr(m.roas) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.avgBookingValue > 0 ? $n(m.avgBookingValue) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{m.costPerBooking ? $n(m.costPerBooking) : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.pctBookingValueSpend ? `${m.pctBookingValueSpend.toFixed(1)}%` : "—"}</td>
                            <td className="px-5 py-4 text-[13px] text-slate-700">{m.directRevenue > 0 ? $n(m.directRevenue) : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

            </>
          )}
        </section>
      </div>
    </div>
  );
}
