"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { RefreshCw, AlertCircle, ChevronDown, ChevronUp, Link2Off, Loader2 } from "lucide-react";
import SyncBadge from "@/components/ui/SyncBadge";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

// ── types ──────────────────────────────────────────────────────────────────

type DailyInsight = { date: string; spend: number; impressions: number; reach: number; clicks: number; conversions: number; revenue: number; cpm: number; cpc: number; ctr: number; roas: number; checkout?: number; purchases?: number; likes?: number; linkClicks?: number; leads?: number };

type Campaign = {
  id: string;
  external_id: string;
  name: string;
  status: string;
  objective: string | null;
  budget_type: string | null;
  daily_budget: number | null;
  lifetime_budget: number | null;
  insights: {
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    conversions: number;
    revenue: number;
    purchases: number;
    avg_roas: number;
    avg_ctr: number;
    avg_cpm: number;
    avg_cpc: number;
    daily: DailyInsight[];
  };
};

type Assignment = { ad_account_id: string; account_name: string | null; last_sync_at: string | null };

type Summary = {
  total_spend: number;
  total_impressions: number;
  total_clicks: number;
  total_conversions: number;
  total_revenue: number;
  avg_roas: number;
  avg_ctr: number;
};

type AdsRoiRow = {
  campaign_type: string;
  spend: number | null;
  impressions: number | null;
  website_visits: number | null;
  followers_leads: number | null;
  cost_per_follower_lead: number | null;
  fb_bookings: number | null;
  fb_ads_revenue: number | null;
  fb_roas: number | null;
  roas: number | null;
  blended_roas: number | null;
  avg_booking_value: number | null;
  cost_per_booking: number | null;
  pct_booking_value_spend: number | null;
  ad_revenue: number | null;
  total_direct_booking_revenue: number | null;
  email_bookings: number | null;
  ig_bio_leads: number | null;
  recommended_action: string | null;
  // Derived by the campaigns route from spend/impressions/website_visits.
  cpm: number | null;
  ctr: number | null;
  cpc: number | null;
};
type ApiData = { assignment: Assignment | null; campaigns: Campaign[]; summary: Summary; adsRoi?: Record<string, AdsRoiRow>; adsRoiByMonth?: Record<string, Record<string, AdsRoiRow>> };

type Props = { clientId: string; clientName: string; clientSlug?: string };

type DateRange = "30d" | "60d" | "90d";
type CampaignTypeKey = "Discovery" | "Retargeting";
type TypeMetrics = {
  spend: number;
  revenue: number;
  impressions: number;
  clicks: number;
  cpm: number;
  cpc: number;
  ctr: number;
  visits: number;
  leads: number;
  followers: number;
  bookings: number;
  roas: number;
  avgBookingValue: number;
  costPerBooking: number | null;
};
type MonthlyBucket = {
  key: string;
  monthShort: string;
  monthLong: string;
  spend: number;
  revenue: number;
  impressions: number;
  reach: number;
  clicks: number;
  conversions: number;
  cpm: number;
  cpc: number;
  ctr: number;
  visits: number;
  leads: number;
  followers: number;
  bookings: number;
  bookingsEmail: number;
  bookingsFb: number;
  roas: number;
  checkout: number;
  purchases: number;
  avgBookingValue: number;
  costPerBooking: number | null;
  costPerBookingPct: number;
  byType: Record<CampaignTypeKey, TypeMetrics>;
};

// ── formatters ─────────────────────────────────────────────────────────────

const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const numFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function $n(v: number) { return moneyFmt.format(v); }
function n(v: number) { return numFmt.format(v); }
function pct(v: number) { return v.toFixed(2) + "%"; }
function roas(v: number) { return v.toFixed(2) + "x"; }
function shortDate(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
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

function monthKeyFromDate(iso: string) {
  return iso.slice(0, 7);
}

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

function emptyTypeMetrics(): TypeMetrics {
  return {
    spend: 0,
    revenue: 0,
    impressions: 0,
    clicks: 0,
    cpm: 0,
    cpc: 0,
    ctr: 0,
    visits: 0,
    leads: 0,
    followers: 0,
    bookings: 0,
    roas: 0,
    avgBookingValue: 0,
    costPerBooking: null,
  };
}

function emptyBucket(key: string): MonthlyBucket {
  return {
    key,
    monthShort: monthShortLabel(key),
    monthLong: monthLongLabel(key),
    spend: 0, revenue: 0, impressions: 0, reach: 0, clicks: 0, conversions: 0,
    cpm: 0, cpc: 0, ctr: 0, visits: 0, leads: 0, followers: 0, bookings: 0,
    bookingsEmail: 0, bookingsFb: 0, checkout: 0, purchases: 0,
    roas: 0, avgBookingValue: 0, costPerBooking: null, costPerBookingPct: 0,
    byType: { Discovery: emptyTypeMetrics(), Retargeting: emptyTypeMetrics() },
  };
}

function detectCampaignType(campaign: Campaign): CampaignTypeKey {
  const haystack = `${campaign.name} ${campaign.objective ?? ""}`.toLowerCase();
  return /retarget|remarket|re-engage/.test(haystack) ? "Retargeting" : "Discovery";
}

// ── chart options ──────────────────────────────────────────────────────────

const chartBase: ApexCharts.ApexOptions = {
  chart: { toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false }, background: "transparent" },
  dataLabels: { enabled: false },
  grid: { borderColor: "rgba(219,230,243,0.6)", strokeDashArray: 4, xaxis: { lines: { show: false } } },
  tooltip: { theme: "light" },
  xaxis: { axisBorder: { show: false }, axisTicks: { show: false }, labels: { style: { fontSize: "10px", colors: "#94a3b8", fontWeight: "600" } } },
};

// ── status badge ───────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const s = status.toUpperCase();
  const styles =
    s === "ACTIVE"   ? "bg-[rgba(22,163,74,0.1)] border-[rgba(22,163,74,0.25)] text-[#16a34a]" :
    s === "PAUSED"   ? "bg-[rgba(234,179,8,0.1)] border-[rgba(234,179,8,0.25)] text-[#a16207]" :
    s === "ARCHIVED" ? "bg-slate-100 border-slate-200 text-slate-500" :
                       "bg-slate-50 border-slate-200 text-slate-500";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] ${styles}`}>
      {s === "ACTIVE" && <span className="h-1 w-1 rounded-full bg-[#16a34a]" />}
      {s === "PAUSED" && <span className="h-1 w-1 rounded-full bg-[#ca8a04]" />}
      {status}
    </span>
  );
}

// ── kpi card ───────────────────────────────────────────────────────────────

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-[16px] border border-[#dbe6f3] bg-white px-5 py-4 shadow-[0_4px_12px_rgba(15,23,42,0.04)]">
      <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{label}</span>
      <span className="text-[24px] font-bold tracking-[-0.04em] text-slate-900">{value}</span>
      {sub && <span className="text-[11px] text-slate-500">{sub}</span>}
    </div>
  );
}

function MetaSummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-8 py-7 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
      <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500">{label}</div>
      <div className="mt-4 text-[20px] font-bold leading-none tracking-[-0.04em] text-slate-900">{value}</div>
      {sub ? <div className="mt-4 text-[14px] font-medium text-slate-500">{sub}</div> : null}
    </div>
  );
}

// ── date range filter ──────────────────────────────────────────────────────

function filterByRange(campaigns: Campaign[], range: DateRange): Campaign[] {
  const days = range === "30d" ? 30 : range === "60d" ? 60 : 90;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  // Local date parts, not toISOString() - UTC formatting shifts the cutoff a day late for users west of UTC
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return campaigns.map((c) => {
    const rows = c.insights.daily.filter((d) => d.date >= cutoffStr);
    const spend = rows.reduce((a, r) => a + r.spend, 0);
    const impressions = rows.reduce((a, r) => a + r.impressions, 0);
    const reach = rows.reduce((a, r) => a + r.reach, 0);
    const clicks = rows.reduce((a, r) => a + r.clicks, 0);
    const conversions = rows.reduce((a, r) => a + r.conversions, 0);
    const revenue = rows.reduce((a, r) => a + r.revenue, 0);
    const purchases = rows.reduce((a, r) => a + (r.purchases ?? 0), 0);
    return {
      ...c,
      insights: {
        ...c.insights,
        daily: rows,
        spend,
        impressions,
        reach,
        clicks,
        conversions,
        revenue,
        purchases,
        avg_roas: spend > 0 ? revenue / spend : 0,
        avg_ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
        avg_cpm: impressions > 0 ? (spend / impressions) * 1000 : 0,
        avg_cpc: clicks > 0 ? spend / clicks : 0,
      },
    };
  });
}

// ── spend trend chart ──────────────────────────────────────────────────────

function SpendTrendChart({ campaigns }: { campaigns: Campaign[] }) {
  const dateMap: Record<string, { spend: number; roas: number; count: number }> = {};
  for (const c of campaigns) {
    for (const d of c.insights.daily) {
      if (!dateMap[d.date]) dateMap[d.date] = { spend: 0, roas: 0, count: 0 };
      dateMap[d.date].spend += d.spend;
      dateMap[d.date].roas += d.roas;
      dateMap[d.date].count += 1;
    }
  }
  const dates = Object.keys(dateMap).sort();
  if (dates.length === 0) return null;

  const spendSeries = dates.map((d) => dateMap[d].spend);
  const roasSeries = dates.map((d) => dateMap[d].count > 0 ? dateMap[d].roas / dateMap[d].count : 0);
  const labels = dates.map(shortDate);

  const tickAmount = Math.min(10, Math.ceil(dates.length / 7));
  const options: ApexCharts.ApexOptions = {
    ...chartBase,
    chart: { ...chartBase.chart, type: "line", id: "spend-trend" },
    stroke: { curve: "smooth", width: [2.5, 2] },
    markers: { size: 0 },
    colors: ["#2f66e5", "#10b981"],
    xaxis: {
      ...chartBase.xaxis,
      categories: labels,
      tickAmount,
      labels: {
        ...chartBase.xaxis?.labels,
        rotate: dates.length > 30 ? -45 : 0,
        rotateAlways: dates.length > 30,
      },
    },
    yaxis: [
      { labels: { style: { fontSize: "10px", colors: "#94a3b8" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
      { opposite: true, labels: { style: { fontSize: "10px", colors: "#94a3b8" }, formatter: (v) => v.toFixed(1) + "x" } },
    ],
    legend: { show: false },
    tooltip: {
      theme: "light",
      y: [
        { formatter: (v) => $n(v) },
        { formatter: (v) => v.toFixed(2) + "x" },
      ],
    },
  };

  return (
    <Chart
      type="line"
      options={options}
      series={[
        { name: "Spend", data: spendSeries },
        { name: "ROAS", data: roasSeries },
      ]}
      height={200}
      width="100%"
    />
  );
}

// ── campaign detail chart ──────────────────────────────────────────────────

function CampaignDetailChart({ daily }: { daily: DailyInsight[] }) {
  if (daily.length === 0) {
    return <p className="py-4 text-[12px] text-slate-500">No daily data available.</p>;
  }
  const labels = daily.map((d) => shortDate(d.date));
  const tickAmount = Math.min(10, Math.ceil(daily.length / 7));
  const options: ApexCharts.ApexOptions = {
    ...chartBase,
    chart: { ...chartBase.chart, type: "bar" },
    plotOptions: { bar: { borderRadius: 4, borderRadiusApplication: "end", columnWidth: "55%" } },
    colors: ["#2f66e5"],
    xaxis: {
      ...chartBase.xaxis,
      categories: labels,
      tickAmount,
      labels: {
        ...chartBase.xaxis?.labels,
        rotate: daily.length > 30 ? -45 : 0,
        rotateAlways: daily.length > 30,
      },
    },
    yaxis: { labels: { style: { fontSize: "10px", colors: "#94a3b8" }, formatter: (v) => "$" + Math.round(v) } },
    legend: { show: false },
    tooltip: { theme: "light", y: { formatter: (v) => $n(v) } },
  };
  return (
    <Chart
      type="bar"
      options={options}
      series={[{ name: "Daily Spend", data: daily.map((d) => d.spend) }]}
      height={130}
      width="100%"
    />
  );
}

// ── expanded detail panel (shared by desktop table + mobile cards) ─────────

function ExpandedDetail({ campaign, isOpen }: { campaign: Campaign; isOpen: boolean }) {
  if (!isOpen) return null;
  return (
    <div className="border-t border-[rgba(47,102,229,0.1)] bg-[rgba(47,102,229,0.02)] px-4 pb-4 pt-4 sm:px-5 sm:pb-5">
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Metrics */}
        <div className="rounded-[12px] border border-[#dbe6f3] bg-white p-4 shadow-[0_4px_12px_rgba(15,23,42,0.04)]">
          <p className="mb-3 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Period Metrics</p>
          <div className="space-y-2.5">
            {[
              ["Total Spend", $n(campaign.insights.spend)],
              ["Impressions", n(campaign.insights.impressions)],
              ["Clicks", n(campaign.insights.clicks)],
              ["CTR", pct(campaign.insights.avg_ctr)],
              // Revenue 0 across the window means purchase values are untracked, not a 0.00x ROAS
              ["ROAS", campaign.insights.revenue > 0 ? roas(campaign.insights.avg_roas) : "-"],
              ["Conversions", n(campaign.insights.conversions)],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between border-b border-[#f1f5f9] pb-2 last:border-0 last:pb-0">
                <span className="text-[12px] text-slate-500">{label}</span>
                <span className="text-[13px] font-semibold text-slate-800">{value}</span>
              </div>
            ))}
          </div>
          {(campaign.daily_budget != null || campaign.lifetime_budget != null) && (
            <div className="mt-3 rounded-lg border border-[rgba(47,102,229,0.15)] bg-[rgba(47,102,229,0.06)] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#2f66e5]">
                {campaign.budget_type === "LIFETIME" ? "Lifetime Budget" : "Daily Budget"}
              </p>
              <p className="mt-0.5 text-[16px] font-bold text-slate-900">
                {$n((campaign.budget_type === "LIFETIME" ? campaign.lifetime_budget : campaign.daily_budget) ?? 0)}
              </p>
            </div>
          )}
        </div>
        {/* Daily chart */}
        <div className="rounded-[12px] border border-[#dbe6f3] bg-white p-4 shadow-[0_4px_12px_rgba(15,23,42,0.04)]">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Daily Spend</p>
          <CampaignDetailChart daily={campaign.insights.daily} />
        </div>
      </div>
    </div>
  );
}

// ── month picker dropdown ──────────────────────────────────────────────────

const MONTH_LABELS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function MonthPickerDropdown({
  value,
  buckets,
  onChange,
}: {
  value: string;
  buckets: MonthlyBucket[];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Derive sorted unique years from available buckets
  const years = useMemo(
    () => Array.from(new Set(buckets.map((b) => b.key.slice(0, 4)))).sort(),
    [buckets]
  );

  // Default yearTab to the selected month's year (or latest year)
  const defaultYear = useMemo(
    () => (value !== "All" ? value.slice(0, 4) : years[years.length - 1] ?? "All"),
    [value, years]
  );
  const [yearTab, setYearTab] = useState<string>(defaultYear);

  // Sync yearTab when value changes externally
  useEffect(() => {
    if (value !== "All") setYearTab(value.slice(0, 4));
  }, [value]);

  // Close on outside click
  useEffect(() => {
    function handle(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    if (open) document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [open]);

  const availableKeys = useMemo(
    () => new Set(buckets.map((b) => b.key)),
    [buckets]
  );

  const displayLabel =
    value === "All"
      ? "All Months"
      : new Date(`${value}-01T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  return (
    <div ref={ref} className="relative">
      {/* Trigger */}
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-full border border-[rgba(47,102,229,0.18)] bg-white px-5 py-2.5 text-[13px] font-semibold text-slate-700 shadow-[0_2px_8px_rgba(15,23,42,0.06)] transition hover:border-[#2f66e5] hover:text-[#2f66e5]"
      >
        {displayLabel}
        <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
      </button>

      {/* Dropdown panel */}
      {open && (
        <div
          className="absolute right-0 top-full z-50 mt-2 w-[300px] max-w-[calc(100vw-2rem)] rounded-[20px] border border-[#dbe6f3] bg-white p-5 shadow-[0_16px_48px_rgba(15,23,42,0.14)]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Year tabs */}
          <div className="mb-5 flex items-center gap-2">
            <button
              onClick={() => { onChange("All"); setOpen(false); }}
              className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition ${
                value === "All"
                  ? "bg-[#2f66e5] text-white shadow-sm"
                  : "bg-[#f1f5f9] text-slate-500 hover:bg-[#e2e8f0]"
              }`}
            >
              All
            </button>
            {years.map((yr) => (
              <button
                key={yr}
                onClick={() => setYearTab(yr)}
                className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition ${
                  yearTab === yr
                    ? "bg-[#2f66e5] text-white shadow-sm"
                    : "bg-[#f1f5f9] text-slate-600 hover:bg-[#e2e8f0]"
                }`}
              >
                {yr}
              </button>
            ))}
          </div>

          {/* Month grid */}
          <div className="grid grid-cols-4 gap-2">
            {MONTH_LABELS.map((label, idx) => {
              const monthNum = String(idx + 1).padStart(2, "0");
              const key = `${yearTab}-${monthNum}`;
              const isAvailable = availableKeys.has(key);
              const isSelected = value === key;

              return (
                <button
                  key={label}
                  disabled={!isAvailable}
                  onClick={() => { if (isAvailable) { onChange(key); setOpen(false); } }}
                  className={`rounded-[12px] py-2.5 text-[13px] font-semibold transition ${
                    isSelected
                      ? "bg-[#2f66e5] text-white shadow-sm"
                      : isAvailable
                      ? "bg-[#f1f5f9] text-slate-700 hover:bg-[#dbe6f3]"
                      : "cursor-not-allowed bg-transparent text-slate-300"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── main component ─────────────────────────────────────────────────────────

type PerfMetricSlim = { month_year: string; direct_booking_revenue: number | null };

// flohom campaign-analysis panel is not yet enabled. This flag gates BOTH the
// panel render and its data fetch so the Anthropic-backed analysis route isn't
// called while the panel is hidden. Flip to true to ship the panel.
const ANALYSIS_ENABLED = false;

export default function CampaignsDashboardView({ clientId, clientName, clientSlug }: Props) {
  const [data, setData] = useState<ApiData | null>(null);
  // LIVE promo usage from PMS booking payloads - which codes actually convert
  const [promoCodes, setPromoCodes] = useState<Array<{ code: string; uses: number; revenue: number; lastUsed: string | null }>>([]);
  const [promoOpen, setPromoOpen] = useState(false);
  useEffect(() => {
    if (!clientId) return;
    setPromoCodes([]); setPromoOpen(false);
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/coupons`, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => setPromoCodes(j?.coupons ?? []))
      .catch(() => {});
    return () => ac.abort();
  }, [clientId]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRange>("30d");  // default to 30D window
  const [hiddenChannels, setHiddenChannels] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [openChannel, setOpenChannel] = useState<CampaignTypeKey>("Discovery");
  // fbTab and openChannel are always in sync - clicking either updates both
  const [breakdown, setBreakdown] = useState<"Month over Month" | "3 Months Comparison">("3 Months Comparison");
  const [selectedMonth, setSelectedMonth] = useState<string>("All");
  const [perfMetrics, setPerfMetrics] = useState<PerfMetricSlim[]>([]);
  const [headerTip, setHeaderTip] = useState<{ text: string; x: number; y: number } | null>(null);

  // Flohom AI analysis panel
  type AnalysisResult = { takeaways: string[]; recommendations: string[]; rangeLabel: string; generatedAt: string };
  const [analysisRange, setAnalysisRange] = useState<number>(30);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [campaignsRes, perfRes] = await Promise.all([
        fetch(`/api/v1/clients/${clientId}/campaigns`, { headers: { "X-Dashboard-Session": "1" } }),
        fetch(`/api/v1/clients/${clientId}/performance-metrics`, { headers: { "X-Dashboard-Session": "1" } }),
      ]);
      if (campaignsRes.ok) setData(await campaignsRes.json());
      if (perfRes.ok) {
        const j = await perfRes.json();
        setPerfMetrics(j.metrics ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  async function syncNow() {
    if (!data?.assignment) return;
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await fetch("/api/v1/meta-ads/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
        body: JSON.stringify({ tenant_id: clientId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setSyncError(j.error ?? "Sync failed");
      } else {
        await load();
      }
    } catch {
      setSyncError("Network error - try again");
    } finally {
      setSyncing(false);
    }
  }

  // Reset month filter when range changes - the old month key won't exist in the new bucket set
  useEffect(() => { setSelectedMonth("All"); setOpenId(null); }, [range]);

  // Reset expanded campaign row when month changes
  useEffect(() => { setOpenId(null); }, [selectedMonth]);

  // Flohom AI analysis — fetch on mount and when range changes
  const fetchAnalysis = useCallback(async (days: number) => {
    if (clientSlug !== "flohom") return;
    setAnalysisLoading(true);
    setAnalysisError(null);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/campaigns-analysis?range=${days}`, {
        headers: { "X-Dashboard-Session": "1" },
      });
      if (!res.ok) throw new Error("Failed to load analysis");
      setAnalysis(await res.json());
    } catch (e) {
      setAnalysisError(e instanceof Error ? e.message : "Error loading analysis");
    } finally {
      setAnalysisLoading(false);
    }
  }, [clientId, clientSlug]);

  useEffect(() => {
    if (ANALYSIS_ENABLED && clientSlug === "flohom" && data) fetchAnalysis(analysisRange);
  }, [clientSlug, data, fetchAnalysis, analysisRange]);

  // Full dataset - used for monthly charts, calendar, and all aggregations
  const allCampaigns = useMemo(() => data?.campaigns ?? [], [data]);

  // Range-filtered dataset - used ONLY for the Campaign Performance table & KPI cards
  const filtered = useMemo(
    () => (data ? filterByRange(data.campaigns, range) : []),
    [data, range]
  );

  // Campaign Performance list: only ACTIVE campaigns (PAUSED still feed charts above)
  const activeCampaigns = useMemo(
    () => filtered.filter((c) => c.status === "ACTIVE"),
    [filtered]
  );

  const filteredSummary = useMemo(() => {
    const spend = filtered.reduce((a, c) => a + c.insights.spend, 0);
    const impressions = filtered.reduce((a, c) => a + c.insights.impressions, 0);
    const clicks = filtered.reduce((a, c) => a + c.insights.clicks, 0);
    const conversions = filtered.reduce((a, c) => a + c.insights.conversions, 0);
    const revenue = filtered.reduce((a, c) => a + c.insights.revenue, 0);
    return {
      total_spend: spend,
      total_impressions: impressions,
      total_clicks: clicks,
      total_conversions: conversions,
      avg_roas: spend > 0 ? revenue / spend : 0,
      avg_ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
    };
  }, [filtered]);

  const monthlyBuckets = useMemo<MonthlyBucket[]>(() => {
    const monthMap = new Map<string, MonthlyBucket>();

    for (const campaign of allCampaigns) {
      const type = detectCampaignType(campaign);
      for (const row of campaign.insights.daily) {
        const key = monthKeyFromDate(row.date);
        const visits = row.linkClicks ?? 0; // true link clicks, not Clicks (All)
        const leads = row.leads ?? 0; // real Meta lead actions, not pixel conversions
        const followers = row.likes ?? 0; // real Meta page-like / follow actions
        const bookings = row.conversions;

        if (!monthMap.has(key)) {
          monthMap.set(key, {
            key,
            monthShort: monthShortLabel(key),
            monthLong: monthLongLabel(key),
            spend: 0,
            revenue: 0,
            impressions: 0,
            reach: 0,
            clicks: 0,
            conversions: 0,
            cpm: 0,
            cpc: 0,
            ctr: 0,
            visits: 0,
            leads: 0,
            followers: 0,
            bookings: 0,
            bookingsEmail: 0,
            bookingsFb: 0,
            checkout: 0,
            purchases: 0,
            roas: 0,
            avgBookingValue: 0,
            costPerBooking: null,
            costPerBookingPct: 0,
            byType: {
              Discovery: emptyTypeMetrics(),
              Retargeting: emptyTypeMetrics(),
            },
          });
        }

        const bucket = monthMap.get(key)!;
        bucket.spend += row.spend;
        bucket.revenue += row.revenue;
        bucket.impressions += row.impressions;
        bucket.reach += row.reach ?? 0;
        bucket.clicks += row.clicks ?? 0;
        bucket.conversions += row.conversions ?? 0;
        bucket.visits += visits;
        bucket.leads += leads;
        bucket.followers += followers;
        bucket.bookings += bookings;
        bucket.checkout += row.checkout ?? 0;
        bucket.purchases += row.purchases ?? 0;

        const typeBucket = bucket.byType[type];
        typeBucket.spend += row.spend;
        typeBucket.revenue += row.revenue;
        typeBucket.impressions += row.impressions;
        typeBucket.clicks += row.clicks ?? 0;
        typeBucket.visits += visits;
        typeBucket.leads += leads;
        typeBucket.followers += followers;
        typeBucket.bookings += bookings;
      }
    }

    // Also seed any months present in ads_roi but absent from Meta insights
    // so the calendar shows all historical months (e.g. 2025 data)
    for (const key of Object.keys(data?.adsRoiByMonth ?? {})) {
      if (!monthMap.has(key)) {
        monthMap.set(key, {
          key,
          monthShort: monthShortLabel(key),
          monthLong: monthLongLabel(key),
          spend: 0, revenue: 0, impressions: 0, reach: 0, clicks: 0, conversions: 0,
          cpm: 0, cpc: 0, ctr: 0, visits: 0, leads: 0, followers: 0, bookings: 0,
          bookingsEmail: 0, bookingsFb: 0, checkout: 0, purchases: 0, roas: 0,
          avgBookingValue: 0, costPerBooking: null, costPerBookingPct: 0,
          byType: { Discovery: emptyTypeMetrics(), Retargeting: emptyTypeMetrics() },
        });
      }
    }

    // Report through the last COMPLETE month only - the current, partial month
    // is never shown (its numbers are incomplete and, for ads_roi, not yet in
    // the sheet). Uses UTC to match the month cutoff the server routes apply to
    // ads_roi (campaigns/tracking/leaderboard/Jarvis all use getUTC*), so client
    // and server always agree on "current month" - otherwise they diverge by a
    // month across a local/UTC boundary and a complete month's ROI renders blank.
    const now = new Date();
    const currentMonthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

    return Array.from(monthMap.values())
      .filter((bucket) => bucket.key < currentMonthKey)
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((bucket) => {
        bucket.roas = bucket.spend > 0 ? bucket.revenue / bucket.spend : 0;
        bucket.cpm = bucket.impressions > 0 ? (bucket.spend / bucket.impressions) * 1000 : 0;
        bucket.cpc = bucket.clicks > 0 ? bucket.spend / bucket.clicks : 0;
        bucket.ctr = bucket.impressions > 0 ? (bucket.clicks / bucket.impressions) * 100 : 0;
        bucket.avgBookingValue = bucket.bookings > 0 ? bucket.revenue / bucket.bookings : 0;
        bucket.costPerBooking = bucket.bookings > 0 ? bucket.spend / bucket.bookings : null;
        bucket.costPerBookingPct =
          bucket.costPerBooking && bucket.avgBookingValue > 0
            ? (bucket.costPerBooking / bucket.avgBookingValue) * 100
            : 0;

        (["Discovery", "Retargeting"] as CampaignTypeKey[]).forEach((type) => {
          const typeBucket = bucket.byType[type];
          typeBucket.roas = typeBucket.spend > 0 ? typeBucket.revenue / typeBucket.spend : 0;
          typeBucket.avgBookingValue = typeBucket.bookings > 0 ? typeBucket.revenue / typeBucket.bookings : 0;
          typeBucket.costPerBooking = typeBucket.bookings > 0 ? typeBucket.spend / typeBucket.bookings : null;
          typeBucket.cpm = typeBucket.impressions > 0 ? (typeBucket.spend / typeBucket.impressions) * 1000 : 0;
          typeBucket.cpc = typeBucket.clicks > 0 ? typeBucket.spend / typeBucket.clicks : 0;
          typeBucket.ctr = typeBucket.impressions > 0 ? (typeBucket.clicks / typeBucket.impressions) * 100 : 0;
        });

        return bucket;
      });
  }, [allCampaigns, data]);

  const recentMonths = useMemo(() => monthlyBuckets.slice(-3), [monthlyBuckets]);

  // viewMonths responds to selectedMonth + breakdown filter
  const viewMonths = useMemo(() => {
    if (selectedMonth === "All") return recentMonths;

    if (breakdown === "3 Months Comparison") {
      // Build the 3-month window ending at selectedMonth, filling missing months with zeros
      const endDate = new Date(`${selectedMonth}-01T00:00:00`);
      return [2, 1, 0].map((offset) => {
        const d = new Date(endDate.getFullYear(), endDate.getMonth() - offset, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        return monthlyBuckets.find((b) => b.key === key) ?? emptyBucket(key);
      });
    }

    // Month over Month: show [previous month, selected month]
    if (breakdown === "Month over Month") {
      const endDate = new Date(`${selectedMonth}-01T00:00:00`);
      const prevDate = new Date(endDate.getFullYear(), endDate.getMonth() - 1, 1);
      const prevKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
      const prev = monthlyBuckets.find((b) => b.key === prevKey) ?? emptyBucket(prevKey);
      const curr = monthlyBuckets.find((b) => b.key === selectedMonth) ?? emptyBucket(selectedMonth);
      return [prev, curr];
    }

    // Single (fallback)
    const found = monthlyBuckets.find((b) => b.key === selectedMonth);
    return found ? [found] : recentMonths;
  }, [selectedMonth, breakdown, recentMonths, monthlyBuckets]);

  const latestMonth = viewMonths[viewMonths.length - 1] ?? null;
  const prevMonth   = viewMonths[viewMonths.length - 2] ?? null;
  const portfolioRows = useMemo(() => [...viewMonths].reverse(), [viewMonths]);

  // displaySummary: what the top stat cards show - changes with breakdown + selectedMonth
  const displaySummary = useMemo(() => {
    const rangeLabel = (first: typeof viewMonths[0], last: typeof viewMonths[0]) => {
      const firstYear = first.key.slice(0, 4);
      const lastYear = last.key.slice(0, 4);
      return firstYear === lastYear
        ? `${first.monthShort} – ${last.monthShort} ${lastYear}`
        : `${first.monthShort} ${firstYear} – ${last.monthShort} ${lastYear}`;
    };
    if (selectedMonth !== "All") {
      if (breakdown === "3 Months Comparison") {
        const label = viewMonths.length > 0
          ? rangeLabel(viewMonths[0], viewMonths[viewMonths.length - 1])
          : latestMonth?.monthLong ?? "";
        return { months: viewMonths, label, mode: "3mc" as const };
      }
      if (breakdown === "Month over Month") {
        const label = viewMonths.length === 2
          ? rangeLabel(viewMonths[0], viewMonths[1])
          : latestMonth?.monthLong ?? "";
        return { months: [viewMonths[viewMonths.length - 1]], label, mode: "mom" as const };
      }
      return { months: viewMonths, label: latestMonth?.monthLong ?? "", mode: "single" as const };
    }
    // Month over Month → ONLY the latest month
    if (breakdown === "Month over Month") {
      const months = latestMonth ? [latestMonth] : recentMonths.slice(-1);
      return { months, label: months[0]?.monthLong ?? "", mode: "mom" as const };
    }
    // 3 Months Comparison → aggregate of last 3 months
    const months = recentMonths.slice(-3);
    return { months, label: months.length > 0 ? rangeLabel(months[0], months[months.length - 1]) : "", mode: "3mc" as const };
  }, [selectedMonth, breakdown, viewMonths, recentMonths, latestMonth]);

  // The ROI sheet stores Avg. Booking Value ONCE per client block - on the
  // Followers row (it's a client-month metric, not per-campaign). Reading it
  // off the retargeting row alone finds null and the old computed fallback
  // (ad_revenue / fb_bookings) could more than double the sheet's number.
  // This resolves the month's sheet-authored ABV regardless of which row
  // carries it. Returns null when the sheet doesn't provide one - no
  // computed substitutes.
  const monthAvgBookingValue = (monthKey: string | undefined): number | null => {
    const byType = monthKey ? data?.adsRoiByMonth?.[monthKey] : undefined;
    if (!byType) return null;
    for (const t of ["followers", "new_leads", "retargeting"]) {
      const v = byType[t]?.avg_booking_value;
      if (v != null) return Number(v);
    }
    return null;
  };

  // KPI cards always show the single reference month — the selected month, or the latest
  // available month. Sum all campaign types for that one month.
  const kpiRoi = useMemo(() => {
    const refKey = selectedMonth !== "All" ? selectedMonth : (latestMonth?.key ?? null);
    const byType = refKey ? (data?.adsRoiByMonth?.[refKey] ?? {}) : {};
    let spend = 0, rev = 0, leads = 0, followers = 0, visits = 0, bookings = 0, cpbSum = 0, cpbCount = 0;
    for (const r of Object.values(byType)) {
      spend     += Number(r.spend ?? 0);
      rev       += Number(r.ad_revenue ?? r.fb_ads_revenue ?? 0);
      leads     += Number(r.ig_bio_leads ?? 0);
      followers += Number(r.followers_leads ?? 0);
      visits    += Number(r.website_visits ?? 0);
      bookings  += Number(r.fb_bookings ?? 0) + Number(r.email_bookings ?? 0);
      if (r.cost_per_booking != null) { cpbSum += Number(r.cost_per_booking); cpbCount++; }
    }
    const roas = spend > 0 ? rev / spend : 0;
    const cpb  = cpbCount > 0 ? cpbSum / cpbCount : (bookings > 0 ? spend / bookings : null);
    return { spend, rev, leads, followers, visits, bookings, roas, cpb, hasData: spend > 0 || rev > 0 };
  }, [selectedMonth, latestMonth, data]);

  // roiTotals — multi-month aggregate used by charts only (NOT the KPI cards)
  const roiTotals = useMemo(() => {
    let spend = 0, rev = 0;
    for (const m of displaySummary.months) {
      const byType = data?.adsRoiByMonth?.[m.key] ?? {};
      for (const r of Object.values(byType)) {
        spend += Number(r.spend ?? 0);
        rev   += Number(r.ad_revenue ?? r.fb_ads_revenue ?? 0);
      }
    }
    return { spend, rev };
  }, [displaySummary.months, data]);

  // KPI display values — single month from kpiRoi, fallback to Meta insights bucket
  const kpiRefBucket = useMemo(() => {
    const refKey = selectedMonth !== "All" ? selectedMonth : (latestMonth?.key ?? null);
    return refKey ? (monthlyBuckets.find(b => b.key === refKey) ?? null) : null;
  }, [selectedMonth, latestMonth, monthlyBuckets]);

  const displaySpend    = kpiRoi.hasData ? kpiRoi.spend    : (kpiRefBucket?.spend ?? 0);
  const displayRev      = kpiRoi.hasData ? kpiRoi.rev      : (kpiRefBucket?.revenue ?? 0);
  const displayRoas     = kpiRoi.hasData ? kpiRoi.roas     : (kpiRefBucket ? (kpiRefBucket.spend > 0 ? kpiRefBucket.revenue / kpiRefBucket.spend : 0) : 0);
  const displayLeads    = kpiRoi.hasData ? kpiRoi.leads    : (kpiRefBucket?.leads ?? 0);
  const displayFollowers = kpiRoi.hasData ? kpiRoi.followers : (kpiRefBucket?.followers ?? 0);
  const displayVisits   = kpiRoi.hasData ? kpiRoi.visits   : (kpiRefBucket?.visits ?? 0);
  const displayBookings = kpiRoi.hasData ? kpiRoi.bookings : (kpiRefBucket?.bookings ?? 0);
  const displayCostPerBooking = kpiRoi.hasData ? kpiRoi.cpb : (kpiRefBucket?.costPerBooking ?? null);
  // Prefer the sheet's own Avg Booking Value for the "% avg BV" note; the
  // rev/bookings ratio is only the fallback when the sheet doesn't carry one.
  const kpiSheetAbv = monthAvgBookingValue(selectedMonth !== "All" ? selectedMonth : latestMonth?.key);
  const displayCpbPct = displayCostPerBooking
    ? (kpiSheetAbv && kpiSheetAbv > 0
        ? (displayCostPerBooking / kpiSheetAbv) * 100
        : (displayRev > 0 ? (displayCostPerBooking / (displayRev / Math.max(displayBookings, 1))) * 100 : 0))
    : 0;

  // Label shown under each KPI card — full month + year of the reference month
  const kpiMonthLabel = useMemo(() => {
    const refKey = selectedMonth !== "All" ? selectedMonth : (latestMonth?.key ?? null);
    if (!refKey) return displaySummary.label;
    return new Date(`${refKey}-01T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  }, [selectedMonth, latestMonth, displaySummary.label]);

  // MoM deltas - shown on every card in Month over Month mode.
  // Sourced from the ROI sheet (adsRoiByMonth) so the delta annotates the SAME
  // numbers the KPI cards display - the old Meta-bucket deltas could contradict
  // the sheet-sourced values right above them. Meta buckets remain the fallback
  // only when either month has no sheet rows at all.
  const isMom = breakdown === "Month over Month" && viewMonths.length >= 2;
  const curM  = viewMonths[viewMonths.length - 1];
  const prvM  = viewMonths[viewMonths.length - 2];
  function momDelta(cur: number, prv: number): string | null {
    if (!isMom || prv <= 0) return null;
    const pct = Math.round(((cur - prv) / prv) * 100);
    return `${pct > 0 ? "+" : ""}${pct}% vs ${prvM?.monthShort ?? "prior"}`;
  }
  // Sheet sums for one month - same fields/priorities as kpiRoi above
  function sheetMonthSums(key: string | undefined): { spend: number; rev: number; leads: number; visits: number } | null {
    const byType = key ? data?.adsRoiByMonth?.[key] : undefined;
    if (!byType || Object.keys(byType).length === 0) return null;
    let spend = 0, rev = 0, leads = 0, visits = 0;
    for (const r of Object.values(byType)) {
      spend  += Number(r.spend ?? 0);
      rev    += Number(r.ad_revenue ?? r.fb_ads_revenue ?? 0);
      leads  += Number(r.ig_bio_leads ?? 0);
      visits += Number(r.website_visits ?? 0);
    }
    return { spend, rev, leads, visits };
  }
  const curSheet = sheetMonthSums(curM?.key);
  const prvSheet = sheetMonthSums(prvM?.key);
  const useSheetDeltas = !!(curSheet && prvSheet);
  const momSpendDelta   = curM && prvM ? momDelta(useSheetDeltas ? curSheet!.spend  : curM.spend,   useSheetDeltas ? prvSheet!.spend  : prvM.spend)   : null;
  const momRevDelta     = curM && prvM ? momDelta(useSheetDeltas ? curSheet!.rev    : curM.revenue, useSheetDeltas ? prvSheet!.rev    : prvM.revenue) : null;
  const momLeadsDelta   = curM && prvM ? momDelta(useSheetDeltas ? curSheet!.leads  : curM.leads,   useSheetDeltas ? prvSheet!.leads  : prvM.leads)   : null;
  const momVisitsDelta  = curM && prvM ? momDelta(useSheetDeltas ? curSheet!.visits : curM.visits,  useSheetDeltas ? prvSheet!.visits : prvM.visits)  : null;

  // channelTotals, peak, efficiency - all use viewMonths so they respond to month filter
  const channelTotals = useMemo(() => {
    const totals: Record<CampaignTypeKey, TypeMetrics> = {
      Discovery: emptyTypeMetrics(),
      Retargeting: emptyTypeMetrics(),
    };

    for (const bucket of viewMonths) {
      (["Discovery", "Retargeting"] as CampaignTypeKey[]).forEach((type) => {
        const src = bucket.byType[type];
        const dst = totals[type];
        dst.spend += src.spend;
        dst.revenue += src.revenue;
        dst.impressions += src.impressions;
        dst.visits += src.visits;
        dst.leads += src.leads;
        dst.followers += src.followers;
        dst.bookings += src.bookings;
      });
    }

    (["Discovery", "Retargeting"] as CampaignTypeKey[]).forEach((type) => {
      const metric = totals[type];
      metric.roas = metric.spend > 0 ? metric.revenue / metric.spend : 0;
      metric.avgBookingValue = metric.bookings > 0 ? metric.revenue / metric.bookings : 0;
      metric.costPerBooking = metric.bookings > 0 ? metric.spend / metric.bookings : null;
    });

    return totals;
  }, [viewMonths]);

  const openChannelSeries = useMemo(
    () => viewMonths.map((bucket) => bucket.byType[openChannel]),
    [viewMonths, openChannel]
  );

  const channelPeakMonth = useMemo(() => {
    const peak = viewMonths.reduce<{ key: string; spend: number } | null>((best, bucket) => {
      const spend = bucket.byType[openChannel].spend;
      if (!best || spend > best.spend) return { key: bucket.key, spend };
      return best;
    }, null);
    return peak ? monthLongLabel(peak.key) : "No data";
  }, [viewMonths, openChannel]);

  const efficiencyRows = useMemo(
    () =>
      viewMonths
        .flatMap((bucket, monthIndex) =>
          (["Discovery", "Retargeting"] as CampaignTypeKey[]).map((type) => ({
            monthShort: bucket.monthShort,
            monthIndex,
            type,
            costPerBooking: bucket.byType[type].costPerBooking,
            roas: bucket.byType[type].roas,
          }))
        )
        .filter((row) => row.costPerBooking != null)
        .sort((a, b) => (a.costPerBooking ?? Infinity) - (b.costPerBooking ?? Infinity)),
    [viewMonths]
  );

  // activeRoi: when a specific month is selected, use that month's per-campaign-type data from
  // adsRoiByMonth; otherwise fall back to the aggregate adsRoi (all-time totals).
  const activeRoi = useMemo<Record<string, AdsRoiRow>>(() => {
    if (selectedMonth !== "All" && data?.adsRoiByMonth?.[selectedMonth]) {
      return data.adsRoiByMonth[selectedMonth] as Record<string, AdsRoiRow>;
    }
    return data?.adsRoi ?? {};
  }, [selectedMonth, data]);

  // Which campaign types have any ads_roi data across ALL months
  const presentChannels = useMemo(() => {
    const types = new Set<string>();
    // Check viewMonths for table sections
    for (const bucket of viewMonths) {
      const monthData = data?.adsRoiByMonth?.[bucket.key] ?? {};
      for (const [key, row] of Object.entries(monthData)) {
        if (row && Number(row.spend ?? 0) > 0) types.add(key);
      }
    }
    // Only keep channels that also have spend in activeRoi (what the summary card displays)
    for (const key of Array.from(types)) {
      const row = activeRoi?.[key];
      if (!row || Number(row.spend ?? 0) <= 0) types.delete(key);
    }
    return types;
  }, [data, viewMonths, activeRoi]);

  // Recommended actions / promo notes - pulled live from the ROI sheet (ads_roi.recommended_action)
  const promoActions = useMemo(() => {
    const labels: Record<string, string> = { new_leads: "New Leads", retargeting: "Retargeting", followers: "Followers" };
    return Object.entries(activeRoi)
      .map(([key, row]) => ({ type: labels[key] ?? key, text: (row?.recommended_action ?? "").trim() }))
      .filter((x) => x.text);
  }, [activeRoi]);

  // ── loading ──────────────────────────────────────────────────────────────
  if (loading) return <DashboardSkeleton variant="metrics" label="Loading Campaigns…" />;

  // ── not connected — only block if there's also no ads_roi data ───────────
  const hasAdsRoiData = Object.keys(data?.adsRoiByMonth ?? {}).length > 0;
  if (!data?.assignment && !hasAdsRoiData) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm">
          <Link2Off size={22} className="text-slate-500" strokeWidth={1.5} />
        </div>
        <div>
          <p className="text-[15px] font-semibold text-slate-800">Meta Ads not connected</p>
          <p className="mt-1 text-[14px] text-slate-500">
            Connect a Meta ad account in <span className="font-medium text-slate-700">Settings → Meta</span> to see {clientName}&apos;s campaign data.
          </p>
        </div>
      </div>
    );
  }

  const assignment = data?.assignment ?? null;

  const targetKey = selectedMonth !== "All"
    ? selectedMonth
    : (viewMonths[viewMonths.length - 1]?.key ?? "");
  const targetBucket = viewMonths.find((m) => m.key === targetKey) ?? viewMonths[viewMonths.length - 1];
  const periodLabel = targetBucket?.monthLong ?? "";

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
      {headerTip && (
        <div
          className="pointer-events-none fixed z-[9999] -translate-x-1/2 -translate-y-full rounded-[8px] border border-[#dbe6f3] bg-white px-2.5 py-1.5 text-[10px] font-medium text-slate-600 shadow-md"
          style={{ left: headerTip.x, top: headerTip.y - 6 }}
        >
          {headerTip.text}
        </div>
      )}
      <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-[38px] lg:px-[72px] xl:px-[88px]">

        {/* Header */}
        <header className="mb-8 pt-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
                  {clientName} · Meta Ads
                </h1>
                {assignment && <SyncBadge lastSyncedAt={assignment.last_sync_at} />}
              </div>
              <div className="mt-2">
                <span className="inline-flex items-center rounded-full bg-[rgba(47,102,229,0.1)] px-3 py-1 text-[13px] font-semibold tracking-[-0.01em] text-[var(--brand)]">
                  {displaySummary.label}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Breakdown</span>
                <select
                  value={breakdown}
                  onChange={(event) => setBreakdown(event.target.value as "Month over Month" | "3 Months Comparison")}
                  className="w-full min-w-0 sm:min-w-[180px] rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                >
                  <option>Month over Month</option>
                  <option>3 Months Comparison</option>
                </select>
              </div>

              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Month</span>
                <MonthPickerDropdown
                  value={selectedMonth}
                  buckets={monthlyBuckets}
                  onChange={setSelectedMonth}
                />
              </div>
            </div>
          </div>
        </header>

        {/* Promo performance - real coupon usage from PMS bookings */}
        {promoCodes.length > 0 && (
          <section className="mb-8 rounded-[18px] border border-[rgba(47,102,229,0.14)] bg-white px-5 py-4 shadow-[0_8px_24px_rgba(15,23,42,0.05)]">
            <button type="button" onClick={() => setPromoOpen((v) => !v)} className="flex w-full items-center gap-2.5 text-left">
              <span className="text-[13px] font-bold tracking-[-0.01em] text-slate-900">Promo performance</span>
              <span className="rounded-full bg-[rgba(47,102,229,0.08)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--brand)]">
                {promoCodes.reduce((s, c) => s + c.uses, 0)} redemptions · {promoCodes.length} codes
              </span>
              <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-emerald-600">Live</span>
              <span className="ml-auto text-slate-400">{promoOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</span>
            </button>
            {promoOpen && (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-[12.5px]">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500">
                      <th className="py-1.5 pr-3">Code</th>
                      <th className="py-1.5 pr-3">Uses</th>
                      <th className="py-1.5 pr-3">Booking revenue</th>
                      <th className="py-1.5">Last used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {promoCodes.slice(0, 12).map((c) => (
                      <tr key={c.code} className="border-b border-slate-50">
                        <td className="py-1.5 pr-3 font-semibold text-slate-800">{c.code}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-slate-700">{c.uses}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-slate-700">${c.revenue.toLocaleString()}</td>
                        <td className="py-1.5 tabular-nums text-slate-500">{c.lastUsed ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[11px] text-slate-400">
                  From PMS booking payloads. Booking revenue is the total value of stays that used the code, not incremental revenue.
                  Channel-specific codes (one code per campaign) make this table a clean attribution source.
                </p>
              </div>
            )}
          </section>
        )}

        {/* KPI cards + charts */}
        <section className="mb-10">
          {latestMonth && (
            <>
              <div className="overflow-hidden rounded-[32px] border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_10px_24px_rgba(15,23,42,0.04)]">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
                  {[
                    ["Ad Spend",         $n(displaySpend),                                              momSpendDelta  ?? kpiMonthLabel],
                    ["Ad Rev",           displayRev > 0 ? $n(displayRev) : "-",                         momRevDelta    ?? kpiMonthLabel],
                    ["ROAS",             displayRev > 0 ? roas(displayRoas) : "-",                      kpiMonthLabel],
                    ["Cost Per Booking", displayCostPerBooking ? $n(displayCostPerBooking) : "-",       displayCpbPct > 0 ? `${Math.round(displayCpbPct)}% avg BV` : kpiMonthLabel],
                    ["Leads",            n(displayLeads),                                               momLeadsDelta  ?? kpiMonthLabel],
                    ["Followers (est.)", n(displayFollowers),                                           kpiMonthLabel],
                    ["Website Visits",      n(displayVisits),                                              momVisitsDelta ?? kpiMonthLabel],
                  ].map(([label, value, note], index) => {
                    const isMomDelta = isMom && (note as string).includes("vs ");
                    const isUp = isMomDelta && (note as string).startsWith("+");
                    const isDown = isMomDelta && (note as string).startsWith("-");
                    const noteColor = isMomDelta
                      ? (label === "Ad Spend" || label === "Cost Per Booking"
                          ? (isUp ? "text-red-500" : isDown ? "text-[#30d158]" : "text-slate-500")  // spend up = bad
                          : (isUp ? "text-[#30d158]" : isDown ? "text-amber-500" : "text-slate-500")) // revenue/leads up = good
                      : "text-slate-500";
                    return (
                    <div key={String(label)} className={`flex min-h-[136px] flex-col justify-center px-5 py-6 text-center ${index > 0 ? "border-t border-[rgba(211,223,244,0.92)] xl:border-l xl:border-t-0 md:[&:nth-child(n+3)]:border-t lg:[&:nth-child(n+5)]:border-t" : ""}`}>
                      <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">{label}</div>
                      <div className="mt-4 text-[clamp(18px,1.3vw,24px)] font-semibold leading-none tracking-[-0.03em] text-slate-900">{value}</div>
                      <div className={`mt-4 text-[12px] font-semibold tracking-[-0.01em] ${noteColor}`}>{note as string}</div>
                    </div>
                    );
                  })}
                </div>
              </div>

              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">01</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Portfolio Snapshot</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {/* Revenue vs Spend line chart */}
              {(() => {
                // breakdown: "3 Months Comparison" = last 3, "Month over Month" = last 2
                const baseMonths = breakdown === "Month over Month"
                  ? recentMonths.slice(-2)
                  : recentMonths.slice(-3);
                const chartMonths = selectedMonth === "All" ? (baseMonths.length > 0 ? baseMonths : recentMonths) : viewMonths;
                const perfMap = new Map(perfMetrics.map(m => [m.month_year, m]));

                const spendData = chartMonths.map(b => {
                  const byType = data?.adsRoiByMonth?.[b.key];
                  if (byType) {
                    const total = Object.values(byType).reduce((s, r) => s + Number(r.spend ?? 0), 0);
                    return total > 0 ? total : (b.spend > 0 ? b.spend : null);
                  }
                  return b.spend > 0 ? b.spend : null;
                });
                const attrRevData = chartMonths.map(b => {
                  const byType = data?.adsRoiByMonth?.[b.key];
                  if (byType) {
                    const total = Object.values(byType).reduce((s, r) => s + Number(r.ad_revenue ?? r.fb_ads_revenue ?? 0), 0);
                    return total > 0 ? total : (b.revenue > 0 ? b.revenue : null);
                  }
                  return b.revenue > 0 ? b.revenue : null;
                });
                const directRevData = chartMonths.map(b => {
                  // Prefer the live figure (total_direct_booking_revenue, computed
                  // from PMS bookings by the ROI generator - sits on the primary
                  // campaign-type row so summing the month's buckets yields it).
                  // Fall back to the performance sheet for months/clients the
                  // generator doesn't own (pre-2026-06, or no live connection).
                  const byType = data?.adsRoiByMonth?.[b.key];
                  if (byType) {
                    const live = Object.values(byType).reduce((s, r) => s + Number(r.total_direct_booking_revenue ?? 0), 0);
                    if (live > 0) return live;
                  }
                  const match = perfMap.get(b.key);
                  return match?.direct_booking_revenue && match.direct_booking_revenue > 0
                    ? match.direct_booking_revenue
                    : null;
                });

                const labels       = chartMonths.map(b => monthAxisLabel(b.key));
                const seriesSpend  = spendData.map((v) => v ?? 0);
                const seriesAttr   = attrRevData.map((v) => v ?? 0);
                const seriesDirect = directRevData.map((v) => v ?? 0);

                return (
                  <>
              <style>{`
                .pf-table tr.midx-0 td.dc:hover { background-color: rgba(34,197,94,0.13); transform: scale(1.07); z-index: 1; position: relative; }
                .pf-table tr.midx-1 td.dc:hover { background-color: rgba(245,158,11,0.13); transform: scale(1.07); z-index: 1; position: relative; }
                .pf-table tr.midx-2 td.dc:hover { background-color: rgba(47,102,229,0.12); transform: scale(1.07); z-index: 1; position: relative; }
                .pf-table td.dc { transition: background-color 0.15s ease, transform 0.15s ease; cursor: default; }
              `}</style>
              <div className="mt-5 overflow-hidden rounded-[28px] border border-[#dbe6f3] bg-white shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                <div className="overflow-x-auto">
                  <table className="pf-table min-w-full border-collapse">
                    <thead>
                      <tr className="border-b-2 border-[#dbe6f3] bg-[rgba(239,246,255,0.55)]">
                        {(["Month", "Campaign", "Spend", "Revenue", "ROAS", "Impressions", "Website Visits", "Cost/Booking", "Avg Booking Value", "Bookings Email", "Bookings FB", "Followers", "IG Bio Leads", "CPM", "CPC", "CTR"] as const).map((heading) => {
                          const formula: Record<string, string> = {
                            "CPM": "spend ÷ impressions × 1000",
                            "CPC": "spend ÷ clicks",
                            "CTR": "clicks ÷ impressions × 100",
                          };
                          const tip = formula[heading];
                          const stickyClass =
                            heading === "Month" ? "sticky left-0 z-10 bg-[rgba(239,246,255,0.98)] min-w-[96px]" :
                            heading === "Campaign" ? "sticky left-[96px] z-10 bg-[rgba(239,246,255,0.98)] min-w-[140px] shadow-[2px_0_6px_rgba(15,23,42,0.06)]" : "";
                          return (
                            <th
                              key={heading}
                              className={`whitespace-nowrap px-5 py-4 text-left text-[12px] font-bold uppercase tracking-[0.14em] text-slate-500 ${stickyClass} ${tip ? "cursor-default underline decoration-dotted underline-offset-2" : ""}`}
                              onMouseEnter={tip ? (e) => { const r = e.currentTarget.getBoundingClientRect(); setHeaderTip({ text: tip, x: r.left + r.width / 2, y: r.top }); } : undefined}
                              onMouseLeave={tip ? () => setHeaderTip(null) : undefined}
                            >
                              {heading}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {portfolioRows.flatMap((bucket, index) => {
                        const roiMonth = data?.adsRoiByMonth?.[bucket.key] ?? {};
                        const campaignOrder: Array<{ key: string; label: string }> = [
                          { key: "followers",   label: "Followers"   },
                          { key: "new_leads",   label: "New Leads"   },
                          { key: "retargeting", label: "Retargeting" },
                        ];
                        const presentTypes = campaignOrder.filter((c) => roiMonth[c.key] != null);
                        const dash = <span className="text-slate-400">—</span>;
                        if (presentTypes.length === 0) {
                          return [(
                            <tr key={bucket.key} className={`border-b border-[#eef4fb] last:border-b-0 midx-${Math.min(index, 2)}`}>
                              <td className="sticky left-0 z-10 min-w-[96px] bg-white px-5 py-4"><span className={`inline-flex rounded-full px-3 py-1.5 text-[11px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span></td>
                              <td className="sticky left-[96px] z-10 min-w-[140px] bg-white px-5 py-4 text-[13px] text-slate-400 shadow-[2px_0_6px_rgba(15,23,42,0.06)]">—</td>
                              <td className="dc px-5 py-4 text-[14px] font-bold text-slate-900">{$n(bucket.spend)}</td>
                              <td className="dc px-5 py-4 text-[14px] font-bold text-slate-900">{bucket.revenue > 0 ? $n(bucket.revenue) : "-"}</td>
                              <td className="dc px-5 py-4 text-[14px] font-semibold text-slate-700">{bucket.revenue > 0 ? roas(bucket.roas) : "-"}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{n(bucket.impressions)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{n(bucket.clicks)}</td>
                              <td className="dc px-5 py-4 text-[13px] font-semibold text-slate-900">{bucket.costPerBooking ? $n(bucket.costPerBooking) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-400">—</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-400">—</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-400">—</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{n(bucket.followers)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-400">—</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{bucket.cpm > 0 ? $n(bucket.cpm) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{bucket.cpc > 0 ? $n(bucket.cpc) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{bucket.ctr > 0 ? pct(bucket.ctr) : dash}</td>
                            </tr>
                          )];
                        }
                        return presentTypes.map(({ key: ctKey, label }, ctIndex) => {
                          const r = roiMonth[ctKey];
                          const metaType = ctKey === "retargeting" ? bucket.byType.Retargeting : bucket.byType.Discovery;
                          const isLastInGroup = ctIndex === presentTypes.length - 1;
                          return (
                            <tr key={`${bucket.key}-${ctKey}`} className={`${isLastInGroup ? "border-b border-[#dbe6f3]" : "border-b border-[#eef4fb]"} midx-${Math.min(index, 2)}`}>
                              <td className="sticky left-0 z-10 min-w-[96px] bg-white px-5 py-4">
                                <span className={`inline-flex rounded-full px-3 py-1.5 text-[11px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span>
                              </td>
                              <td className="sticky left-[96px] z-10 min-w-[140px] bg-white px-5 py-4 text-[13px] font-bold text-slate-900 shadow-[2px_0_6px_rgba(15,23,42,0.06)]">{label}</td>
                              <td className="dc px-5 py-4 text-[13px] font-bold text-slate-900">{r?.spend != null ? $n(Number(r.spend)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] font-bold text-slate-900">{r?.ad_revenue != null ? $n(Number(r.ad_revenue)) : (metaType && metaType.revenue > 0 ? $n(metaType.revenue) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] font-semibold text-slate-700">{r?.roas != null ? `${Number(r.roas).toFixed(2)}x` : (metaType ? roas(metaType.roas) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.impressions != null ? n(Number(r.impressions)) : (metaType ? n(metaType.impressions) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.website_visits != null ? n(Number(r.website_visits)) : (metaType ? n(metaType.visits) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] font-semibold text-slate-900">{r?.cost_per_booking != null ? $n(Number(r.cost_per_booking)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{(() => { const abv = r?.avg_booking_value != null ? Number(r.avg_booking_value) : monthAvgBookingValue(bucket.key); return abv != null ? $n(abv) : dash; })()}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.email_bookings != null ? n(Number(r.email_bookings)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.fb_bookings != null ? n(Number(r.fb_bookings)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.followers_leads != null ? n(Number(r.followers_leads)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.ig_bio_leads != null ? n(Number(r.ig_bio_leads)) : dash}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.cpm != null ? $n(Number(r.cpm)) : (metaType && metaType.cpm > 0 ? $n(metaType.cpm) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.cpc != null ? $n(Number(r.cpc)) : (metaType && metaType.cpc > 0 ? $n(metaType.cpc) : dash)}</td>
                              <td className="dc px-5 py-4 text-[13px] text-slate-700">{r?.ctr != null ? pct(Number(r.ctr)) : (metaType && metaType.ctr > 0 ? pct(metaType.ctr) : dash)}</td>
                            </tr>
                          );
                        });
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="mt-5 grid gap-5 xl:grid-cols-2">
                {/* Left: Spend vs Revenue */}
                <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                  <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Spend vs Revenue</div>
                  <div className="mt-1 text-[12px] font-medium text-slate-500">
                    {breakdown === "Month over Month"
                      ? "Month-over-month comparison · ad spend & Meta-attributed revenue"
                      : "Ad spend & Meta-attributed revenue · direct booking rev = total portfolio (not attributed)"}
                  </div>
                  {breakdown === "Month over Month" ? (
                    <Chart type="bar" height={260} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "bar", stacked: false }, stroke: { show: false }, colors: ["#2f66e5", "#7c4df3"], plotOptions: { bar: { columnWidth: "50%", borderRadius: 6 } }, xaxis: { ...chartBase.xaxis, categories: labels }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } }, tooltip: { theme: "light", y: { formatter: (v) => $n(v) } } }} series={[{ name: "Ad Spend", data: seriesSpend }, { name: "Attributed Revenue", data: seriesAttr }]} />
                  ) : (
                    <Chart type="bar" height={260} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "bar", stacked: false }, stroke: { show: false }, colors: ["#2f66e5", "#7c4df3", "#f3b34c"], plotOptions: { bar: { columnWidth: "55%", borderRadius: 6, borderRadiusApplication: "end" } }, xaxis: { ...chartBase.xaxis, categories: labels }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } }, legend: { position: "bottom", fontSize: "12px", fontWeight: 600, markers: { size: 6 }, itemMargin: { horizontal: 12 } }, tooltip: { theme: "light", y: { formatter: (v) => $n(v) } } }} series={[{ name: "Ad Spend", data: seriesSpend }, { name: "Attributed Revenue", data: seriesAttr }, { name: "Direct Rev (portfolio total)", data: seriesDirect }]} />
                  )}
                </div>
                {/* Right: Monthly Revenue by Campaign Type */}
                {(() => {
                  const cats2 = viewMonths.map((b) => monthAxisLabel(b.key));
                  const allSeries2: { name: string; color: string; roiKey: string }[] = [
                    { name: "New Leads",   color: "#4f74e0", roiKey: "new_leads" },
                    { name: "Retargeting", color: "#f3b34c", roiKey: "retargeting" },
                    { name: "Followers",   color: "#10b981", roiKey: "followers" },
                  ];
                  const activeSeries2 = allSeries2.filter((s) => presentChannels.has(s.roiKey)).map((s) => ({ name: s.name, color: s.color, data: viewMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.[s.roiKey]?.ad_revenue ?? data?.adsRoiByMonth?.[b.key]?.[s.roiKey]?.fb_ads_revenue ?? 0)) }));
                  return (
                    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Monthly Revenue by Campaign Type</div>
                      <div className="mt-1 text-[12px] font-medium text-slate-500">How each campaign type contributed each month</div>
                      <Chart type="bar" height={260} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "bar", stacked: true }, colors: activeSeries2.map((s) => s.color), plotOptions: { bar: { columnWidth: "44%", borderRadius: 8 } }, xaxis: { ...chartBase.xaxis, categories: cats2 }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v: number) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } }, legend: { show: true, position: "bottom" as const, fontSize: "11px", labels: { colors: "#64748b" } }, tooltip: { theme: "light", y: { formatter: (v: number) => $n(v) } } }} series={activeSeries2.map((s) => ({ name: s.name, data: s.data }))} />
                    </div>
                  );
                })()}
              </div>
                  </>
                );
              })()}

              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">02</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Campaign Channels</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {/* Channel summary cards - Followers, New Leads, Retargeting */}
              <div className="mt-5 grid gap-5 xl:grid-cols-3">
                {/* Followers card */}
                {presentChannels.has("followers") && (() => {
                  const f = activeRoi?.["followers"];
                  return (
                    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-7 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="text-[20px] font-bold tracking-[-0.04em] text-slate-900">Followers</div>
                          <div className="mt-1 text-[13px] text-slate-500">New follower acquisition campaign</div>
                        </div>
                        <button
                          onClick={() => setHiddenChannels((prev) => { const next = new Set(prev); next.has("followers") ? next.delete("followers") : next.add("followers"); return next; })}
                          className="shrink-0 rounded-full bg-[#4f6ef7] px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-white shadow-[0_2px_8px_rgba(79,110,247,0.35)] hover:bg-[#3d5ce5] transition-colors"
                        >
                          {hiddenChannels.has("followers") ? "Show" : "Hide"}
                        </button>
                      </div>
                      <div className="mt-6 overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.3)] grid grid-cols-3">
                        {([
                          ["Spend", f?.spend != null ? $n(Number(f.spend)) : "-", "Ad spend"],
                          ["Followers", f?.followers_leads != null ? n(Number(f.followers_leads)) : "-", f?.cost_per_follower_lead != null ? `$${Number(f.cost_per_follower_lead).toFixed(2)} / lead` : ""],
                          ["ROAS", f?.roas != null ? `${Number(f.roas).toFixed(2)}x` : "-", f?.blended_roas != null ? `${Number(f.blended_roas).toFixed(2)}x blended` : ""],
                        ] as [string, string, string][]).map(([label, value, note], i) => (
                          <div key={`followers-stat-${i}`} className={`px-4 py-5 text-center ${i !== 0 ? "border-l border-[#dbe6f3]" : ""}`}>
                            <div className="text-[12px] font-bold uppercase tracking-[0.14em] text-slate-500 whitespace-pre-line leading-tight">{label}</div>
                            <div className="mt-3 text-[15px] font-bold tracking-[-0.03em] text-slate-900 leading-none">{value}</div>
                            {note ? <div className="mt-1.5 text-[11px] font-medium text-slate-500">{note}</div> : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {(["Discovery", "Retargeting"] as CampaignTypeKey[]).map((type) => {
                  const roiKey = type === "Discovery" ? "new_leads" : "retargeting";
                  if (!presentChannels.has(roiKey)) return null;
                  const roi = activeRoi?.[roiKey];
                  const spendVal = roi?.spend != null ? $n(Number(roi.spend)) : "-";
                  const revVal = roi?.ad_revenue != null ? $n(Number(roi.ad_revenue)) : "-";
                  const roasVal = roi?.roas != null ? `${Number(roi.roas).toFixed(2)}x` : "-";
                  const roasNote = roi?.blended_roas != null ? `${Number(roi.blended_roas).toFixed(2)}x blended` : "";
                  const spendNote = viewMonths.length === 1 ? viewMonths[0].monthLong : `${viewMonths.length}-month total`;
                  return (
                    <div key={type} className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-7 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="text-[20px] font-bold tracking-[-0.04em] text-slate-900">{type === "Discovery" ? "New Leads" : type}</div>
                          <div className="mt-1 text-[13px] text-slate-500">{type === "Discovery" ? "New lead generation campaign" : "High-intent conversion campaign"}</div>
                        </div>
                        <button
                          onClick={() => setHiddenChannels((prev) => { const next = new Set(prev); next.has(type) ? next.delete(type) : next.add(type); return next; })}
                          className="shrink-0 rounded-full bg-[#4f6ef7] px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-white shadow-[0_2px_8px_rgba(79,110,247,0.35)] hover:bg-[#3d5ce5] transition-colors"
                        >
                          {hiddenChannels.has(type) ? "Show" : "Hide"}
                        </button>
                      </div>
                      <div className="mt-6 overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.3)] grid grid-cols-3">
                        {([
                          ["Spend", spendVal, spendNote],
                          ["Revenue", revVal, "Attributed"],
                          ["ROAS", roasVal, roasNote],
                        ] as [string, string, string][]).map(([label, value, note], i) => (
                          <div key={`${type}-${i}`} className={`px-4 py-5 text-center ${i !== 0 ? "border-l border-[#dbe6f3]" : ""}`}>
                            <div className="text-[12px] font-bold uppercase tracking-[0.14em] text-slate-500 whitespace-pre-line leading-tight">{label}</div>
                            <div className="mt-3 text-[15px] font-bold tracking-[-0.03em] text-slate-900 leading-none">{value}</div>
                            {note ? <div className="mt-1.5 text-[11px] font-medium text-slate-500">{note}</div> : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Followers table - first per requested order */}
              {presentChannels.has("followers") && !hiddenChannels.has("followers") && (() => {
                const followerRows = viewMonths.map((bucket) => ({
                  bucket,
                  f: data?.adsRoiByMonth?.[bucket.key]?.["followers"] ?? null,
                })).reverse();
                const hasAny = followerRows.some((r) => r.f != null);
                if (!hasAny) return null;
                return (<>
                  <div className="mt-8 flex items-center gap-3">
                    <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Followers</span>
                    <div className="h-px flex-1 bg-[#dbe6f3]" />
                    <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
                  </div>
                  <div className="mt-4 overflow-hidden rounded-[24px] border border-[#dbe6f3] bg-white shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[980px] border-collapse">
                        <thead>
                          <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                            {["Month", "Spend", "Revenue", "ROAS", "Cost/Booking", "% Avg Booking", "Followers", "Impressions", "Email Bookings"].map((heading) => (
                              <th key={`followers-tbl-${heading}`} className="whitespace-nowrap px-6 py-3.5 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
                                {heading}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {followerRows.map(({ bucket, f }, index) => (
                            <tr key={`followers-${bucket.key}`} className="border-b border-[#eef2f7] last:border-b-0">
                              <td className="whitespace-nowrap px-6 py-4">
                                <span className={`inline-flex rounded-full px-4 py-2 text-[12px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span>
                              </td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{f?.spend != null ? $n(Number(f.spend)) : "-"}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{f?.ad_revenue != null ? $n(Number(f.ad_revenue)) : (f?.fb_ads_revenue != null ? $n(Number(f.fb_ads_revenue)) : "-")}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{f?.roas != null ? `${Number(f.roas).toFixed(2)}x` : (f?.fb_roas != null ? `${Number(f.fb_roas).toFixed(2)}x` : "-")}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{f?.cost_per_booking != null ? $n(Number(f.cost_per_booking)) : "-"}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{f?.pct_booking_value_spend != null ? `${Number(f.pct_booking_value_spend).toFixed(1)}%` : "-"}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{f?.followers_leads != null ? n(Number(f.followers_leads)) : "-"}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{f?.impressions != null ? n(Number(f.impressions)) : "-"}</td>
                              <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{f?.email_bookings != null ? n(Number(f.email_bookings)) : "-"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>);
              })()}
              {!hiddenChannels.has("followers") && (() => {
                const chartMonths = [...viewMonths];
                const cats = chartMonths.map((b) => monthAxisLabel(b.key));
                const spendData = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.["followers"]?.spend ?? 0));
                const revData   = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.["followers"]?.fb_ads_revenue ?? data?.adsRoiByMonth?.[b.key]?.["followers"]?.ad_revenue ?? 0));
                const roasData  = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.["followers"]?.roas ?? 0));
                if (!spendData.some((v) => v > 0) && !revData.some((v) => v > 0)) return null;
                return (
                  <div className="mt-5 grid gap-5 sm:grid-cols-2">
                    <div className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 pb-4 pt-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                      <div className="text-[15px] font-bold tracking-[-0.03em] text-slate-900">Spend vs attributed revenue · Followers</div>
                      <div className="mt-0.5 text-[12px] text-slate-500">Monthly spend alongside total revenue generated</div>
                      <Chart type="bar" height={220} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "bar" }, colors: ["#4f6ef7", "#f5a623"], plotOptions: { bar: { columnWidth: "50%", borderRadius: 6 } }, xaxis: { ...chartBase.xaxis, categories: cats }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v: number) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } }, legend: { show: true, position: "bottom" as const, fontSize: "11px", labels: { colors: "#64748b" } }, tooltip: { theme: "light", y: { formatter: (v: number) => $n(v) } } }} series={[{ name: "Spend", data: spendData }, { name: "Attributed revenue", data: revData }]} />
                    </div>
                    <div className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 pb-4 pt-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                      <div className="text-[15px] font-bold tracking-[-0.03em] text-slate-900">ROAS · Followers</div>
                      <div className="mt-0.5 text-[12px] text-slate-500">How efficiently spend turned into revenue each month</div>
                      <Chart type="line" height={220} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "line" }, colors: ["#f5a623"], stroke: { curve: "smooth" as const, width: 3 }, markers: { size: 5, colors: ["#f5a623"], strokeColors: "#fff", strokeWidth: 2 }, xaxis: { ...chartBase.xaxis, categories: cats }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v: number) => v.toFixed(0) + "x" } }, tooltip: { theme: "light", y: { formatter: (v: number) => v.toFixed(2) + "x" } } }} series={[{ name: "ROAS", data: roasData }]} />
                    </div>
                  </div>
                );
              })()}

              {/* Channel tables - New Leads then Retargeting */}
              {(["Discovery", "Retargeting"] as CampaignTypeKey[]).map((type) => {
                const roiKey2 = type === "Discovery" ? "new_leads" : "retargeting";
                if (!presentChannels.has(roiKey2)) return null;
                if (hiddenChannels.has(type)) return null;
                const channelRows = viewMonths.map((bucket) => ({ bucket, metrics: bucket.byType[type], roiRow: data?.adsRoiByMonth?.[bucket.key]?.[roiKey2] ?? null })).reverse();
                const chartMonths = [...viewMonths];
                const cats = chartMonths.map((b) => monthAxisLabel(b.key));
                const spendData = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.[roiKey2]?.spend ?? 0));
                const revData   = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.[roiKey2]?.ad_revenue ?? 0));
                const roasData  = chartMonths.map((b) => Number(data?.adsRoiByMonth?.[b.key]?.[roiKey2]?.roas ?? 0));
                const hasChartData = spendData.some((v) => v > 0) || revData.some((v) => v > 0);
                return (
                  <React.Fragment key={`block-${type}`}>
                    <div className="mt-8 flex items-center gap-3">
                      <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">{type === "Discovery" ? "New Leads" : type}</span>
                      <div className="h-px flex-1 bg-[#dbe6f3]" />
                      <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
                    </div>
                    <div className="mt-4 overflow-hidden rounded-[24px] border border-[#dbe6f3] bg-white shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[980px] border-collapse">
                          <thead>
                            <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                              {[
                                "Month", "Spend", "Revenue", "ROAS", "Cost/Booking", "% Avg Booking",
                                ...(type === "Discovery"
                                  ? ["Leads", "Website Visits", "Cost per Lead"]
                                  : ["Bookings FB", "Avg Booking Value"]),
                              ].map((heading) => (
                                <th key={`${type}-${heading}`} className="whitespace-nowrap px-6 py-3.5 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
                                  {heading}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {channelRows.map(({ bucket, roiRow }, index) => {
                              const r = roiRow;
                              const costPerLead = r?.spend != null && r?.followers_leads != null && Number(r.followers_leads) > 0
                                ? $n(Number(r.spend) / Number(r.followers_leads))
                                : "-";
                              return (
                                <tr key={`${type}-${bucket.key}`} className="border-b border-[#eef2f7] last:border-b-0">
                                  <td className="whitespace-nowrap px-6 py-4">
                                    <span className={`inline-flex rounded-full px-4 py-2 text-[12px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span>
                                  </td>
                                  <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{r?.spend != null ? $n(Number(r.spend)) : "-"}</td>
                                  <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{r?.ad_revenue != null ? $n(Number(r.ad_revenue)) : "-"}</td>
                                  <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{r?.roas != null ? `${Number(r.roas).toFixed(2)}x` : "-"}</td>
                                  <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{r?.cost_per_booking != null ? $n(Number(r.cost_per_booking)) : "-"}</td>
                                  <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{r?.pct_booking_value_spend != null ? `${Number(r.pct_booking_value_spend).toFixed(1)}%` : "-"}</td>
                                  {type === "Discovery" ? (<>
                                    <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{r?.followers_leads != null ? n(Number(r.followers_leads)) : "-"}</td>
                                    <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{r?.website_visits != null ? n(Number(r.website_visits)) : "-"}</td>
                                    <td className="whitespace-nowrap px-6 py-4 text-[13px] font-bold text-slate-900">{costPerLead}</td>
                                  </>) : (<>
                                    <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{r?.fb_bookings != null ? n(Number(r.fb_bookings)) : "-"}</td>
                                    <td className="whitespace-nowrap px-6 py-4 text-[13px] text-slate-700">{(() => { const abv = r?.avg_booking_value != null ? Number(r.avg_booking_value) : monthAvgBookingValue(bucket.key); return abv != null ? $n(abv) : "-"; })()}</td>
                                  </>)}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    {hasChartData && (
                      <div className="mt-5 grid gap-5 sm:grid-cols-2">
                        <div className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 pb-4 pt-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                          <div className="text-[15px] font-bold tracking-[-0.03em] text-slate-900">Spend vs attributed revenue</div>
                          <div className="mt-0.5 text-[12px] text-slate-500">Monthly spend alongside total revenue generated</div>
                          <Chart type="bar" height={220} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "bar" }, colors: ["#4f6ef7", "#f5a623"], plotOptions: { bar: { columnWidth: "50%", borderRadius: 6 } }, xaxis: { ...chartBase.xaxis, categories: cats }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v: number) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } }, legend: { show: true, position: "bottom" as const, fontSize: "11px", labels: { colors: "#64748b" } }, tooltip: { theme: "light", y: { formatter: (v: number) => $n(v) } } }} series={[{ name: "Spend", data: spendData }, { name: "Attributed revenue", data: revData }]} />
                        </div>
                        <div className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 pb-4 pt-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                          <div className="text-[15px] font-bold tracking-[-0.03em] text-slate-900">ROAS</div>
                          <div className="mt-0.5 text-[12px] text-slate-500">How efficiently spend turned into revenue each month</div>
                          <Chart type="line" height={220} width="100%" options={{ ...chartBase, chart: { ...chartBase.chart, type: "line" }, colors: ["#f5a623"], stroke: { curve: "smooth" as const, width: 3 }, markers: { size: 5, colors: ["#f5a623"], strokeColors: "#fff", strokeWidth: 2 }, xaxis: { ...chartBase.xaxis, categories: cats }, yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v: number) => v.toFixed(0) + "x" } }, tooltip: { theme: "light", y: { formatter: (v: number) => v.toFixed(2) + "x" } } }} series={[{ name: "ROAS", data: roasData }]} />
                        </div>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}

              {/* ── 04 Checkout & Purchase Funnel ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">04</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Checkout &amp; Purchase Funnel</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Initiate Checkout vs Purchases</div>
                <div className="mt-1 text-[12px] font-medium text-slate-500">Real action data from Meta Ads · checkout intent vs confirmed purchases by month</div>

                {/* Summary KPI row */}
                <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {[
                    { label: "Total Checkouts",  value: n(targetBucket?.checkout ?? 0) },
                    { label: "Total Purchases",  value: n(targetBucket?.purchases ?? 0) },
                    { label: "Conversion Rate",  value: (() => { const co = targetBucket?.checkout ?? 0; const pu = targetBucket?.purchases ?? 0; return co > 0 ? (pu / co * 100).toFixed(1) + "%" : "-"; })() },
                    { label: "Cost Per Purchase", value: (() => { const sp = targetBucket?.spend ?? 0; const pu = targetBucket?.purchases ?? 0; return pu > 0 ? $n(sp / pu) : "-"; })() },
                  ].map(({ label, value }) => (
                    <div key={label} className="rounded-[16px] border border-[#dbe6f3] bg-[#f8fafc] px-5 py-4">
                      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{label}</div>
                      <div className="mt-2 text-[20px] font-bold tracking-[-0.04em] text-slate-900">{value}</div>
                      <div className="mt-1 text-[10px] text-slate-500">({periodLabel})</div>
                    </div>
                  ))}
                </div>

                {/* Grouped bar chart */}
                <div className="mt-6">
                  <Chart
                    type="bar"
                    height={260}
                    width="100%"
                    options={{
                      ...chartBase,
                      chart: { ...chartBase.chart, type: "bar", stacked: false },
                      stroke: { show: false },
                      colors: ["#2f66e5", "#10b981"],
                      plotOptions: { bar: { columnWidth: "50%", borderRadius: 6, borderRadiusApplication: "end" } },
                      xaxis: { ...chartBase.xaxis, categories: viewMonths.map((b) => monthAxisLabel(b.key)) },
                      yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => Math.round(v).toString() } },
                      legend: { position: "bottom", fontSize: "12px", fontWeight: 600, markers: { size: 6 }, itemMargin: { horizontal: 12 } },
                      tooltip: { theme: "light", y: { formatter: (v) => Math.round(v).toLocaleString() } },
                    }}
                    series={[
                      { name: "Initiate Checkout", data: viewMonths.map((b) => b.checkout) },
                      { name: "Purchases", data: viewMonths.map((b) => b.purchases) },
                    ]}
                  />
                </div>
              </div>

              {/* ── 05 Ad Performance Metrics ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">05</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Ad Performance Metrics</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">

                {/* 6 KPI summary cards */}
                {(() => {
                  // Primary: monthly bucket from daily insights. Secondary: adsRoiByMonth fallback.
                  const bucketHasData = (targetBucket?.spend ?? 0) > 0;
                  const roiRows = bucketHasData ? [] : Object.values(data?.adsRoiByMonth?.[targetKey] ?? {});
                  const totalImpressions = bucketHasData
                    ? (targetBucket?.impressions ?? 0)
                    : roiRows.reduce((s, r) => s + Number(r.impressions ?? 0), 0);
                  const totalLinkClicks  = bucketHasData
                    ? (targetBucket?.visits ?? 0)
                    : roiRows.reduce((s, r) => s + Number(r.website_visits ?? 0), 0);
                  const totalSpend       = bucketHasData
                    ? (targetBucket?.spend ?? 0)
                    : roiRows.reduce((s, r) => s + Number(r.spend ?? 0), 0);
                  const totalReach       = targetBucket?.reach ?? 0;
                  const totalClicks      = targetBucket?.clicks ?? 0;
                  const avgCpm = totalImpressions > 0 ? (totalSpend / totalImpressions) * 1000 : 0;
                  const avgCpc = totalClicks > 0 ? totalSpend / totalClicks : 0;
                  const avgCtr = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0;

                  return (
                    <>
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                        {[
                          { label: "Website Visits", value: n(totalLinkClicks) },
                          { label: "Impressions",    value: totalImpressions >= 1000 ? (totalImpressions / 1000).toFixed(1) + "K" : n(totalImpressions) },
                          { label: "Reach",          value: totalReach >= 1000 ? (totalReach / 1000).toFixed(1) + "K" : n(totalReach) },
                          { label: "CPM",            value: avgCpm > 0 ? "$" + avgCpm.toFixed(2) : "-" },
                          { label: "CPC",            value: avgCpc > 0 ? "$" + avgCpc.toFixed(2) : "-" },
                          { label: "CTR",            value: avgCtr > 0 ? avgCtr.toFixed(2) + "%" : "-" },
                        ].map(({ label, value }) => (
                          <div key={label} className="rounded-[16px] border border-[#dbe6f3] bg-[#f8fafc] px-4 py-4">
                            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{label}</div>
                            <div className="mt-2 text-[20px] font-bold tracking-[-0.04em] text-slate-900">{value}</div>
                            <div className="mt-1 text-[10px] text-slate-500">({periodLabel})</div>
                          </div>
                        ))}
                      </div>

                      {/* Two charts side by side */}
                      <div className="mt-6 grid gap-5 xl:grid-cols-2">

                        {/* Left: Volume - Impressions, Reach, Website Visits */}
                        <div>
                          <div className="mb-2 text-[12px] font-semibold text-slate-500">Impressions · Website Visits</div>
                          <Chart
                            type="bar"
                            height={240}
                            width="100%"
                            options={{
                              ...chartBase,
                              chart: { ...chartBase.chart, type: "bar", stacked: false },
                              colors: ["#2f66e5", "#10b981"],
                              plotOptions: { bar: { columnWidth: "55%", borderRadius: 5, borderRadiusApplication: "end" } },
                              xaxis: { ...chartBase.xaxis, categories: viewMonths.map((b) => monthAxisLabel(b.key)) },
                              yaxis: { labels: { style: { fontSize: "10px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => v >= 1000 ? Math.round(v / 1000) + "K" : String(Math.round(v)) } },
                              legend: { position: "bottom", fontSize: "11px", fontWeight: 600, markers: { size: 5 }, itemMargin: { horizontal: 10 } },
                              tooltip: {
                                custom: ({ seriesIndex, dataPointIndex }: { seriesIndex: number; dataPointIndex: number }) => {
                                  const m = viewMonths[dataPointIndex];
                                  const roi = data?.adsRoiByMonth?.[m?.key ?? ""] ?? {};
                                  const isVisits = seriesIndex === 1;
                                  const field = isVisits ? "website_visits" : "impressions";
                                  const title = isVisits ? "Website Visits" : "Impressions";
                                  const followers = Number((roi["followers"] as Record<string,unknown>)?.[field]   ?? 0);
                                  const newLeads  = Number((roi["new_leads"] as Record<string,unknown>)?.[field]   ?? 0);
                                  const retarget  = Number((roi["retargeting"] as Record<string,unknown>)?.[field] ?? 0);
                                  const total     = isVisits ? (m?.visits ?? followers + newLeads + retarget) : (m?.impressions ?? followers + newLeads + retarget);
                                  const fmt = (v: number) => v >= 1000 ? (v / 1000).toFixed(1) + "K" : v.toLocaleString();
                                  const row = (dot: string, label: string, val: number) =>
                                    `<div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
                                       <span style="width:7px;height:7px;border-radius:50%;background:${dot};flex-shrink:0"></span>
                                       <span style="font-size:11px;color:#64748b;flex:1">${label}</span>
                                       <span style="font-size:11px;font-weight:700;color:#0f172a">${fmt(val)}</span>
                                     </div>`;
                                  return `<div style="padding:10px 14px;font-family:inherit;min-width:190px">
                                    <div style="font-size:11px;font-weight:600;color:#64748b;margin-bottom:8px">${m?.monthLong ?? ""} — ${title}</div>
                                    ${row("#14b8a6", "Followers",  followers)}
                                    ${row("#8b5cf6", "New Leads",  newLeads)}
                                    ${row("#f59e0b", "Retargeting",retarget)}
                                    <div style="border-top:1px solid #e2e8f0;margin:6px 0"></div>
                                    <div style="display:flex;justify-content:space-between">
                                      <span style="font-size:11px;font-weight:600;color:#334155">Total</span>
                                      <span style="font-size:11px;font-weight:700;color:#0f172a">${fmt(total)}</span>
                                    </div>
                                  </div>`;
                                },
                              },
                            }}
                            series={[
                              { name: "Impressions", data: viewMonths.map((b) => b.impressions) },
                              { name: "Website Visits", data: viewMonths.map((b) => b.visits) },
                            ]}
                          />
                        </div>

                        {/* Right: Efficiency - CPM, CPC ($/left axis), CTR (right axis %) */}
                        <div>
                          <div className="mb-2 text-[12px] font-semibold text-slate-500">CPM · CPC · CTR</div>
                          <Chart
                            type="line"
                            height={240}
                            width="100%"
                            options={{
                              ...chartBase,
                              chart: { ...chartBase.chart, type: "line" },
                              stroke: { curve: "smooth", width: [2.5, 2.5, 2] },
                              markers: { size: 4, strokeWidth: 2, strokeColors: "#fff", hover: { size: 5 } },
                              colors: ["#2f66e5", "#7c4df3", "#f59e0b"],
                              xaxis: { ...chartBase.xaxis, categories: viewMonths.map((b) => monthAxisLabel(b.key)) },
                              yaxis: [
                                { seriesName: "CPM", labels: { style: { fontSize: "10px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + v.toFixed(2) } },
                                { seriesName: "CPC", show: false },
                                { seriesName: "CTR", opposite: true, labels: { style: { fontSize: "10px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => v.toFixed(2) + "%" } },
                              ],
                              legend: { position: "bottom", fontSize: "11px", fontWeight: 600, markers: { size: 5 }, itemMargin: { horizontal: 10 } },
                              tooltip: {
                                theme: "light",
                                y: [
                                  { formatter: (v) => "$" + v.toFixed(2) },
                                  { formatter: (v) => "$" + v.toFixed(2) },
                                  { formatter: (v) => v.toFixed(2) + "%" },
                                ],
                              },
                            }}
                            series={[
                              { name: "CPM", data: viewMonths.map((b) => b.impressions > 0 ? parseFloat(((b.spend / b.impressions) * 1000).toFixed(2)) : 0) },
                              { name: "CPC", data: viewMonths.map((b) => b.clicks > 0 ? parseFloat((b.spend / b.clicks).toFixed(2)) : 0) },
                              { name: "CTR", data: viewMonths.map((b) => b.impressions > 0 ? parseFloat(((b.clicks / b.impressions) * 100).toFixed(2)) : 0) },
                            ]}
                          />
                        </div>

                      </div>
                    </>
                  );
                })()}
              </div>

            </>
          )}

        </section>

        {/* Header */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-[26px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[32px]">
              Campaign Performance
            </h1>
            {assignment ? (
              <p className="mt-1 text-[13px] text-slate-500">
                {assignment.account_name ?? assignment.ad_account_id} ·{" "}
                {assignment.last_sync_at ? (
                  <span>Last synced {relativeTime(assignment.last_sync_at)}</span>
                ) : (
                  <span>Never synced</span>
                )}
              </p>
            ) : (
              <p className="mt-1 text-[13px] text-amber-600 font-medium">Meta account not connected · showing ROI data only</p>
            )}
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            {/* Date range tabs - full width on mobile */}
            <div className="flex flex-1 rounded-xl border border-[#dbe6f3] bg-white p-1 sm:flex-none">
              {(["30d", "60d", "90d"] as DateRange[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={`flex-1 rounded-lg px-3 py-2 text-[11px] font-bold uppercase tracking-[0.06em] transition-all sm:flex-none sm:py-1.5 ${
                    range === r
                      ? "bg-[#2f66e5] text-white shadow-[0_2px_8px_rgba(47,102,229,0.3)]"
                      : "text-slate-500 hover:text-slate-600"
                  }`}
                >
                  {r === "30d" ? "30D" : r === "60d" ? "60D" : "90D"}
                </button>
              ))}
            </div>

            {/* Sync - icon-only on mobile */}
            <button
              onClick={syncNow}
              disabled={syncing}
              className="flex flex-shrink-0 items-center gap-2 rounded-xl border border-[#dbe6f3] bg-white px-3 py-2 text-[12px] font-semibold text-slate-600 shadow-[0_2px_6px_rgba(15,23,42,0.04)] transition-all hover:border-[rgba(47,102,229,0.3)] hover:text-[#2f66e5] disabled:opacity-50"
              aria-label="Sync campaigns"
            >
              <RefreshCw size={13} strokeWidth={2} className={syncing ? "animate-spin" : ""} />
              <span className="hidden sm:inline">{syncing ? "Syncing…" : "Sync"}</span>
            </button>
          </div>
        </div>

        {syncError && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-600">
            <AlertCircle size={14} strokeWidth={2} />
            {syncError}
          </div>
        )}

        {/* ── Flohom-only: AI-generated Key Takeaways + Recommendations ── */}
        {ANALYSIS_ENABLED && clientSlug === "flohom" && (
          <div className="mb-8">
            {/* Panel header: range picker + refresh */}
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[15px] font-bold tracking-[-0.03em] text-slate-900">Campaign Analysis</span>
              <div className="flex items-center gap-2">
                <select
                  value={analysisRange}
                  onChange={e => setAnalysisRange(Number(e.target.value))}
                  className="rounded-[10px] border border-[#dbe6f3] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 shadow-sm outline-none transition hover:border-blue-300 focus:border-blue-400"
                  disabled={analysisLoading}
                >
                  <option value={7}>Last 7 Days</option>
                  <option value={30}>Last 30 Days</option>
                  <option value={60}>Last 60 Days</option>
                  <option value={90}>Last 90 Days</option>
                </select>
                <button
                  onClick={() => fetchAnalysis(analysisRange)}
                  disabled={analysisLoading}
                  className="flex items-center gap-1.5 rounded-[10px] border border-[#dbe6f3] bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-600 shadow-sm transition hover:border-blue-300 hover:text-blue-600 disabled:opacity-50"
                >
                  {analysisLoading
                    ? <Loader2 size={13} className="animate-spin" />
                    : <RefreshCw size={13} />}
                  {analysisLoading ? "Analyzing…" : "Refresh"}
                </button>
              </div>
            </div>

            {/* Loading skeleton */}
            {analysisLoading && !analysis && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {[0, 1].map(i => (
                  <div key={i} className="rounded-[22px] p-6" style={{ background: "rgba(241,245,249,0.7)", border: "1px solid rgba(203,213,225,0.5)" }}>
                    <div className="mb-4 h-5 w-32 animate-pulse rounded-md bg-slate-200" />
                    <div className="space-y-3">
                      {[80, 95, 70, 85].map((w, j) => (
                        <div key={j} className="h-3 animate-pulse rounded bg-slate-200" style={{ width: `${w}%` }} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Error state */}
            {analysisError && (
              <div className="flex items-center gap-2 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-600">
                <AlertCircle size={14} />
                {analysisError}
              </div>
            )}

            {/* Results */}
            {analysis && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Left — Key Takeaways */}
                <div
                  className="rounded-[22px] p-6"
                  style={{ background: "linear-gradient(135deg, rgba(47,102,229,0.10) 0%, rgba(124,77,243,0.08) 100%)", border: "1px solid rgba(47,102,229,0.16)" }}
                >
                  <div className="mb-4 flex items-baseline gap-2">
                    <span className="text-[16px] font-bold tracking-[-0.03em] text-slate-900">Key Takeaways</span>
                    <span className="text-[13px] font-medium text-slate-500">({analysis?.rangeLabel})</span>
                  </div>
                  <div className="space-y-3">
                    {analysis?.takeaways.map((t, i) => (
                      <p key={i} className="text-[13px] leading-[1.65] text-slate-700">{t}</p>
                    ))}
                  </div>
                  {analysisLoading && (
                    <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
                      <Loader2 size={11} className="animate-spin" /> Refreshing…
                    </div>
                  )}
                </div>

                {/* Right — Recommendations */}
                <div
                  className="rounded-[22px] p-6"
                  style={{ background: "linear-gradient(135deg, rgba(16,185,129,0.08) 0%, rgba(47,102,229,0.07) 100%)", border: "1px solid rgba(16,185,129,0.18)" }}
                >
                  <div className="mb-4 flex items-baseline gap-2">
                    <span className="text-[16px] font-bold tracking-[-0.03em] text-slate-900">Recommendations</span>
                    <span className="text-[13px] font-medium text-slate-500">({analysis?.rangeLabel})</span>
                  </div>
                  <div className="space-y-3">
                    {analysis?.recommendations.map((r, i) => (
                      <p key={i} className="text-[13px] leading-[1.65] text-slate-700">{r}</p>
                    ))}
                  </div>
                  {analysisLoading && (
                    <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
                      <Loader2 size={11} className="animate-spin" /> Refreshing…
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="mb-5 rounded-[18px] border border-[#dbe6f3] bg-white/70 px-5 py-3 shadow-[0_8px_24px_rgba(15,23,42,0.03)]">
          <div className="text-[13px] font-semibold tracking-[-0.02em] text-slate-900">Campaign Details</div>
          <div className="mt-1 text-[12px] font-medium text-slate-500">Your existing campaign data stays below the Meta Ads dashboard summary.</div>
        </div>

        {/* Campaign list - active only */}
        {activeCampaigns.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-[18px] border border-[#dbe6f3] bg-white py-20 text-center shadow-[0_8px_24px_rgba(15,23,42,0.05)]">
            <p className="text-[14px] font-medium text-slate-600">No active campaigns found</p>
            <p className="text-[12px] text-slate-500">Run a sync to pull campaign data from Meta Ads.</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-white shadow-[0_8px_24px_rgba(15,23,42,0.05)]">

            {/* ── Desktop table (md+) ── */}
            <div className="hidden lg:block">
              <div className="grid grid-cols-[minmax(0,1fr)_96px_100px_100px_76px_80px_72px_40px] border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.8)] px-5 py-3 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">
                <span>Campaign</span>
                <span className="text-center">Spend</span>
                <span className="text-center">Impressions</span>
                <span className="text-center">Clicks</span>
                <span className="text-center">CTR</span>
                <span className="text-center">Purchases</span>
                <span className="text-center">ROAS</span>
                <span />
              </div>

              {activeCampaigns
                .sort((a, b) => b.insights.spend - a.insights.spend)
                .map((campaign) => {
                  const isOpen = openId === campaign.id;
                  return (
                    <div key={campaign.id} className="border-b border-[#dbe6f3] last:border-0">
                      <button
                        type="button"
                        onClick={() => setOpenId(isOpen ? null : campaign.id)}
                        className={`grid w-full grid-cols-[minmax(0,1fr)_96px_100px_100px_76px_80px_72px_40px] items-center px-5 py-3.5 text-left transition-colors ${
                          isOpen ? "bg-[rgba(47,102,229,0.04)]" : "hover:bg-[#f8fbff]"
                        }`}
                      >
                        <div className="min-w-0 pr-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-slate-900">{campaign.name}</span>
                            <StatusBadge status={campaign.status} />
                          </div>
                          {campaign.objective && (
                            <span className="mt-0.5 block text-[11px] text-slate-500">{campaign.objective.replace(/_/g, " ")}</span>
                          )}
                        </div>
                        <span className="text-center text-[13px] font-bold text-slate-800">{$n(campaign.insights.spend)}</span>
                        <span className="text-center text-[13px] text-slate-600">{n(campaign.insights.impressions)}</span>
                        <span className="text-center text-[13px] text-slate-600">{n(campaign.insights.clicks)}</span>
                        <span className="text-center text-[13px] text-slate-600">{pct(campaign.insights.avg_ctr)}</span>
                        <span className="text-center text-[13px] text-slate-600">{campaign.insights.purchases > 0 ? n(campaign.insights.purchases) : "-"}</span>
                        {/* Zero revenue across the window = purchase values untracked - neutral "-", not a red failing ROAS */}
                        <span className={`text-center text-[13px] font-bold ${campaign.insights.revenue > 0 ? (campaign.insights.avg_roas >= 2 ? "text-[#16a34a]" : campaign.insights.avg_roas >= 1 ? "text-[#ca8a04]" : "text-[#dc2626]") : "text-slate-500"}`}>
                          {campaign.insights.revenue > 0 ? roas(campaign.insights.avg_roas) : "-"}
                        </span>
                        <span className="flex justify-center text-slate-500">
                          {isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                        </span>
                      </button>
                      <ExpandedDetail campaign={campaign} isOpen={isOpen} />
                    </div>
                  );
                })}
            </div>

            {/* ── Mobile cards (< md) ── */}
            <div className="divide-y divide-[#dbe6f3] lg:hidden">
              {activeCampaigns
                .sort((a, b) => b.insights.spend - a.insights.spend)
                .map((campaign) => {
                  const isOpen = openId === campaign.id;
                  return (
                    <div key={campaign.id}>
                      <button
                        type="button"
                        onClick={() => setOpenId(isOpen ? null : campaign.id)}
                        className={`w-full px-4 py-4 text-left transition-colors ${
                          isOpen ? "bg-[rgba(47,102,229,0.04)]" : "active:bg-[#f8fbff]"
                        }`}
                      >
                        {/* Name row */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-semibold text-slate-900">{campaign.name}</span>
                              <StatusBadge status={campaign.status} />
                            </div>
                            {campaign.objective && (
                              <span className="mt-0.5 block text-[11px] text-slate-500">{campaign.objective.replace(/_/g, " ")}</span>
                            )}
                          </div>
                          <span className="mt-0.5 flex-shrink-0 text-slate-500">
                            {isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                          </span>
                        </div>
                        {/* KPI mini-row */}
                        <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {[
                            ["Spend", $n(campaign.insights.spend), "text-slate-900"],
                            ["ROAS", campaign.insights.revenue > 0 ? roas(campaign.insights.avg_roas) : "-", campaign.insights.revenue > 0 ? (campaign.insights.avg_roas >= 2 ? "text-[#16a34a]" : campaign.insights.avg_roas >= 1 ? "text-[#ca8a04]" : "text-[#dc2626]") : "text-slate-500"],
                            ["CTR", pct(campaign.insights.avg_ctr), "text-slate-700"],
                          ].map(([label, value, color]) => (
                            <div key={label} className="rounded-xl border border-[#dbe6f3] bg-white px-3 py-2">
                              <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">{label}</p>
                              <p className={`mt-0.5 text-[14px] font-bold ${color}`}>{value}</p>
                            </div>
                          ))}
                        </div>
                      </button>
                      <ExpandedDetail campaign={campaign} isOpen={isOpen} />
                    </div>
                  );
                })}
            </div>

          </div>
        )}
      </div>
    </div>
  );
}
