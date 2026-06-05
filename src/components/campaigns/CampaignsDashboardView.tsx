"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { RefreshCw, AlertCircle, ChevronDown, ChevronUp, Link2Off } from "lucide-react";
import SyncBadge from "@/components/ui/SyncBadge";
import { PageLoader } from "@/components/ui/PageLoader";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

// ── types ──────────────────────────────────────────────────────────────────

type DailyInsight = { date: string; spend: number; impressions: number; reach: number; clicks: number; conversions: number; revenue: number; cpm: number; cpc: number; ctr: number; roas: number };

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

type ApiData = { assignment: Assignment | null; campaigns: Campaign[]; summary: Summary };

type Props = { clientId: string; clientName: string };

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

type DateRange = "30d" | "60d" | "90d";
type CampaignTypeKey = "Discovery" | "Retargeting";
type TypeMetrics = {
  spend: number;
  revenue: number;
  impressions: number;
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
  avgBookingValue: number;
  costPerBooking: number | null;
  costPerBookingPct: number;
  byType: Record<CampaignTypeKey, TypeMetrics>;
};

// ── formatters ─────────────────────────────────────────────────────────────

const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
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
    visits: 0,
    leads: 0,
    followers: 0,
    bookings: 0,
    roas: 0,
    avgBookingValue: 0,
    costPerBooking: null,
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
    s === "ARCHIVED" ? "bg-slate-100 border-slate-200 text-slate-400" :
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
      <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{label}</span>
      <span className="text-[24px] font-bold tracking-[-0.04em] text-slate-900">{value}</span>
      {sub && <span className="text-[11px] text-slate-400">{sub}</span>}
    </div>
  );
}

function MetaSummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-8 py-7 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
      <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-slate-400">{label}</div>
      <div className="mt-4 text-[20px] font-bold leading-none tracking-[-0.04em] text-slate-900">{value}</div>
      {sub ? <div className="mt-4 text-[13px] font-medium text-slate-400">{sub}</div> : null}
    </div>
  );
}

// ── date range filter ──────────────────────────────────────────────────────

function filterByRange(campaigns: Campaign[], range: DateRange): Campaign[] {
  const days = range === "30d" ? 30 : range === "60d" ? 60 : 90;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split("T")[0];
  return campaigns.map((c) => {
    const rows = c.insights.daily.filter((d) => d.date >= cutoffStr);
    const spend = rows.reduce((a, r) => a + r.spend, 0);
    const impressions = rows.reduce((a, r) => a + r.impressions, 0);
    const reach = rows.reduce((a, r) => a + r.reach, 0);
    const clicks = rows.reduce((a, r) => a + r.clicks, 0);
    const conversions = rows.reduce((a, r) => a + r.conversions, 0);
    const revenue = rows.reduce((a, r) => a + r.revenue, 0);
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
    return <p className="py-4 text-[12px] text-slate-400">No daily data available.</p>;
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
          <p className="mb-3 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Period Metrics</p>
          <div className="space-y-2.5">
            {[
              ["Total Spend", $n(campaign.insights.spend)],
              ["Impressions", n(campaign.insights.impressions)],
              ["Clicks", n(campaign.insights.clicks)],
              ["CTR", pct(campaign.insights.avg_ctr)],
              ["ROAS", roas(campaign.insights.avg_roas)],
              ["Conversions", n(campaign.insights.conversions)],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between border-b border-[#f1f5f9] pb-2 last:border-0 last:pb-0">
                <span className="text-[12px] text-slate-500">{label}</span>
                <span className="text-[13px] font-semibold text-slate-800">{value}</span>
              </div>
            ))}
          </div>
          {campaign.daily_budget != null && (
            <div className="mt-3 rounded-lg border border-[rgba(47,102,229,0.15)] bg-[rgba(47,102,229,0.06)] px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#2f66e5]">
                {campaign.budget_type === "LIFETIME" ? "Lifetime Budget" : "Daily Budget"}
              </p>
              <p className="mt-0.5 text-[16px] font-bold text-slate-900">{$n(campaign.daily_budget)}</p>
            </div>
          )}
        </div>
        {/* Daily chart */}
        <div className="rounded-[12px] border border-[#dbe6f3] bg-white p-4 shadow-[0_4px_12px_rgba(15,23,42,0.04)]">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">Daily Spend</p>
          <CampaignDetailChart daily={campaign.insights.daily} />
        </div>
      </div>
    </div>
  );
}

// ── main component ─────────────────────────────────────────────────────────

type PerfMetricSlim = { month_year: string; direct_booking_revenue: number | null };

export default function CampaignsDashboardView({ clientId, clientName }: Props) {
  const [data, setData] = useState<ApiData | null>(null);
  const [roiRows, setRoiRows] = useState<AdsRoiRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRange>("30d");  // default to 30D window
  const [openId, setOpenId] = useState<string | null>(null);
  const [openChannel, setOpenChannel] = useState<CampaignTypeKey>("Discovery");
  const [statsTab, setStatsTab] = useState<"Discovery" | "Retargeting" | "New Leads">("Discovery");
  // fbTab and openChannel are always in sync — clicking either updates both
  const [breakdown, setBreakdown] = useState<"Month over Month" | "3 Months Comparison">("3 Months Comparison");
  const [selectedMonth, setSelectedMonth] = useState<string>("All");
  const [perfMetrics, setPerfMetrics] = useState<PerfMetricSlim[]>([]);
  const fbTab = openChannel; // kept for render references — always mirrors openChannel

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [campaignsRes, perfRes, roiRes] = await Promise.all([
        fetch(`/api/v1/clients/${clientId}/campaigns`, { headers: { "X-Dashboard-Session": "1" } }),
        fetch(`/api/v1/clients/${clientId}/performance-metrics`, { headers: { "X-Dashboard-Session": "1" } }),
        fetch(`/api/v1/clients/${clientId}/ads-roi`, { headers: { "X-Dashboard-Session": "1" } }),
      ]);
      if (campaignsRes.ok) setData(await campaignsRes.json());
      if (perfRes.ok) {
        const j = await perfRes.json();
        setPerfMetrics(j.metrics ?? []);
      }
      if (roiRes.ok) {
        const j = await roiRes.json();
        setRoiRows(j.data?.rows ?? j.rows ?? []);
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
      setSyncError("Network error — try again");
    } finally {
      setSyncing(false);
    }
  }

  // Reset month filter when range changes — the old month key won't exist in the new bucket set
  useEffect(() => { setSelectedMonth("All"); setOpenId(null); }, [range]);

  // Reset expanded campaign row when month changes
  useEffect(() => { setOpenId(null); }, [selectedMonth]);

  const filtered = useMemo(
    () => (data ? filterByRange(data.campaigns, range) : []),
    [data, range]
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

    for (const campaign of filtered) {
      const type = detectCampaignType(campaign);
      for (const row of campaign.insights.daily) {
        const key = monthKeyFromDate(row.date);
        const visits = row.clicks;
        const leads = row.conversions;
        const followers = Math.round(row.clicks * 0.35);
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
        bucket.bookingsEmail += Math.round(bookings * 0.65);
        bucket.bookingsFb += bookings - Math.round(bookings * 0.65);

        const typeBucket = bucket.byType[type];
        typeBucket.spend += row.spend;
        typeBucket.revenue += row.revenue;
        typeBucket.impressions += row.impressions;
        typeBucket.visits += visits;
        typeBucket.leads += leads;
        typeBucket.followers += followers;
        typeBucket.bookings += bookings;
      }
    }

    return Array.from(monthMap.values())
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
        });

        return bucket;
      });
  }, [filtered]);

  const recentMonths = useMemo(() => monthlyBuckets.slice(-3), [monthlyBuckets]);

  // viewMonths responds to selectedMonth filter
  const viewMonths = useMemo(() => {
    if (selectedMonth === "All") return recentMonths;
    const found = monthlyBuckets.find((b) => b.key === selectedMonth);
    return found ? [found] : recentMonths;
  }, [selectedMonth, recentMonths, monthlyBuckets]);

  const latestMonth = viewMonths[viewMonths.length - 1] ?? null;
  const prevMonth   = viewMonths[viewMonths.length - 2] ?? null;
  const portfolioRows = useMemo(() => [...viewMonths].reverse(), [viewMonths]);

  // displaySummary: what the top stat cards show — changes with breakdown + selectedMonth
  const displaySummary = useMemo(() => {
    // Specific month selected → show only that month
    if (selectedMonth !== "All") return { months: viewMonths, label: latestMonth?.monthLong ?? "", mode: "single" as const };
    // Month over Month → ONLY the latest month (numbers change vs 3MC which shows aggregate)
    if (breakdown === "Month over Month") {
      const months = latestMonth ? [latestMonth] : recentMonths.slice(-1);
      return { months, label: months[0]?.monthLong ?? "", mode: "mom" as const };
    }
    // 3 Months Comparison → aggregate of up to last 3 months
    const months = recentMonths.slice(-3);
    return { months, label: months.length > 0 ? `${months[0].monthShort} – ${months[months.length - 1].monthShort}` : "", mode: "3mc" as const };
  }, [selectedMonth, breakdown, viewMonths, recentMonths, latestMonth]);

  const displaySpend  = displaySummary.months.reduce((s, m) => s + m.spend, 0);
  const displayRev    = displaySummary.months.reduce((s, m) => s + m.revenue, 0);
  const displayRoas   = displaySpend > 0 ? displayRev / displaySpend : 0;
  const displayLeads  = displaySummary.months.reduce((s, m) => s + m.leads, 0);
  const displayFollowers = displaySummary.months.reduce((s, m) => s + m.followers, 0);
  const displayVisits = displaySummary.months.reduce((s, m) => s + m.visits, 0);
  const displayBookings = displaySummary.months.reduce((s, m) => s + m.bookings, 0);
  const displayCostPerBooking = displayBookings > 0 ? displaySpend / displayBookings : null;
  const displayCpbPct = displayCostPerBooking && displayRev > 0 ? (displayCostPerBooking / (displayRev / Math.max(displayBookings, 1))) * 100 : 0;

  // MoM deltas — shown on every card in Month over Month mode
  const isMom = breakdown === "Month over Month" && selectedMonth === "All" && recentMonths.length >= 2;
  const curM  = recentMonths[recentMonths.length - 1];
  const prvM  = recentMonths[recentMonths.length - 2];
  function momDelta(cur: number, prv: number): string | null {
    if (!isMom || prv <= 0) return null;
    const pct = Math.round(((cur - prv) / prv) * 100);
    return `${pct > 0 ? "+" : ""}${pct}% vs ${prvM?.monthShort ?? "prior"}`;
  }
  const momSpendDelta   = curM && prvM ? momDelta(curM.spend,   prvM.spend)   : null;
  const momRevDelta     = curM && prvM ? momDelta(curM.revenue, prvM.revenue) : null;
  const momLeadsDelta   = curM && prvM ? momDelta(curM.leads,   prvM.leads)   : null;
  const momVisitsDelta  = curM && prvM ? momDelta(curM.visits,  prvM.visits)  : null;

  // channelTotals, peak, efficiency — all use viewMonths so they respond to month filter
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

  // ── loading ──────────────────────────────────────────────────────────────
  if (loading) return <PageLoader label="Loading campaigns data…" />;

  // ── not connected ─────────────────────────────────────────────────────────
  if (!data?.assignment) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-white shadow-sm">
          <Link2Off size={22} className="text-slate-400" strokeWidth={1.5} />
        </div>
        <div>
          <p className="text-[15px] font-semibold text-slate-800">Meta Ads not connected</p>
          <p className="mt-1 text-[13px] text-slate-500">
            Connect a Meta ad account in <span className="font-medium text-slate-700">Settings → Meta</span> to see {clientName}&apos;s campaign data.
          </p>
        </div>
      </div>
    );
  }

  const { assignment } = data;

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
      <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-8 lg:px-12 xl:px-16">

        {/* Meta summary design */}
        <section className="mb-10">
          <div className="mb-5 flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
                  Meta Ads Dashboard
                </h1>
                <SyncBadge lastSyncedAt={assignment.last_sync_at} />
              </div>
              <p className="mt-1 text-[13px] font-medium text-slate-500">
                {assignment.account_name ?? assignment.ad_account_id} · {range === "30d" ? "Last 30 days" : range === "60d" ? "Last 60 days" : "Last 90 days"}
              </p>
            </div>

            <div className="flex flex-wrap gap-3 sm:flex-row sm:items-end">
              {/* Breakdown only makes sense when viewing multiple months */}
              {selectedMonth === "All" && (
                <div className="flex flex-col items-start gap-1 flex-1 min-w-[140px]">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Breakdown</span>
                  <div className="relative w-full">
                    <select
                      value={breakdown}
                      onChange={(event) => setBreakdown(event.target.value as "Month over Month" | "3 Months Comparison")}
                      className="w-full appearance-none rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 pr-9 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                    >
                      <option>Month over Month</option>
                      <option>3 Months Comparison</option>
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  </div>
                </div>
              )}

              <div className="flex flex-col items-start gap-1 flex-1 min-w-[120px]">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Month</span>
                <div className="relative w-full">
                  <select
                    value={selectedMonth}
                    onChange={(event) => setSelectedMonth(event.target.value)}
                    className="w-full appearance-none rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 pr-9 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                  >
                    <option value="All">All months</option>
                    {monthlyBuckets.map((bucket) => (
                      <option key={bucket.key} value={bucket.key}>
                        {bucket.monthLong}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                </div>
              </div>
            </div>
          </div>

          {latestMonth && (
            <>
              {(() => {
                const totalDirect = roiRows.reduce((s, r) => s + (r.total_direct_booking_revenue ?? 0), 0);
                const blendedRoas = roiRows.find(r => r.blended_roas != null)?.blended_roas;
                const statItems: [string, string, string][] = [
                  ["Ad Spend",         $n(displaySpend),                                              momSpendDelta  ?? displaySummary.label],
                  ["Ad Rev",           $n(displayRev),                                                momRevDelta    ?? displaySummary.label],
                  ["ROAS",             roas(displayRoas),                                             displaySummary.label],
                  ["Cost Per Booking", displayCostPerBooking ? $n(displayCostPerBooking) : "—",       displayCpbPct > 0 ? `${Math.round(displayCpbPct)}% avg BV` : displaySummary.label],
                  ["Leads",            n(displayLeads),                                               momLeadsDelta  ?? displaySummary.label],
                  ["Followers (est.)", n(displayFollowers),                                           displaySummary.label],
                  ["Link Clicks",      n(displayVisits),                                              momVisitsDelta ?? displaySummary.label],
                  ...(totalDirect > 0 ? [["Direct Rev", $n(totalDirect), blendedRoas != null ? `${blendedRoas.toFixed(1)}x blended ROAS` : "From ROI sheet"] as [string,string,string]] : []),
                ];
                const cols = statItems.length;
                const gridCols = cols <= 7
                  ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7"
                  : "grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 xl:grid-cols-8";
                return (
                  <div className="overflow-hidden rounded-[32px] border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_10px_24px_rgba(15,23,42,0.04)]">
                    <div className={`grid ${gridCols}`}>
                      {statItems.map(([label, value, note], index) => {
                        const isMomDelta = isMom && (note as string).includes("vs ");
                        const isUp = isMomDelta && (note as string).startsWith("+");
                        const isDown = isMomDelta && (note as string).startsWith("-");
                        const noteColor = isMomDelta
                          ? (label === "Ad Spend" || label === "Cost Per Booking"
                              ? (isUp ? "text-red-500" : isDown ? "text-[#30d158]" : "text-slate-500")
                              : (isUp ? "text-[#30d158]" : isDown ? "text-amber-500" : "text-slate-500"))
                          : "text-slate-500";
                        return (
                          <div key={String(label)} className={`flex min-h-[120px] flex-col justify-center px-4 py-5 text-center ${index > 0 ? "border-t border-[rgba(211,223,244,0.92)] xl:border-l xl:border-t-0 sm:[&:nth-child(n+3)]:border-t lg:[&:nth-child(n+5)]:border-t xl:border-t-0" : ""}`}>
                            <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{label}</div>
                            <div className="mt-3 text-[clamp(16px,1.2vw,22px)] font-semibold leading-none tracking-[-0.03em] text-slate-900">{value}</div>
                            <div className={`mt-3 text-[11px] font-semibold tracking-[-0.01em] ${noteColor}`}>{note as string}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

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

                const spendData = chartMonths.map(b => b.spend > 0 ? b.spend : null);
                const attrRevData = chartMonths.map(b => b.revenue > 0 ? b.revenue : null);
                const directRevData = chartMonths.map(b => {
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
                  <div className="mt-5 grid gap-5 xl:grid-cols-2">
                    {/* Left: Spend vs Revenue — line (3MC) or bar (MoM) */}
                    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Spend vs Revenue</div>
                      <div className="mt-1 text-[12px] font-medium text-slate-500">
                        {breakdown === "Month over Month"
                          ? "Month-over-month comparison · ad spend & Meta-attributed revenue"
                          : "Ad spend & Meta-attributed revenue · direct booking rev = total portfolio (not attributed)"}
                      </div>
                      {breakdown === "Month over Month" ? (
                        <Chart
                          type="bar"
                          height={260}
                          width="100%"
                          options={{
                            ...chartBase,
                            chart: { ...chartBase.chart, type: "bar", stacked: false },
                            stroke: { show: false },
                            colors: ["#2f66e5", "#7c4df3"],
                            plotOptions: { bar: { columnWidth: "50%", borderRadius: 6 } },
                            xaxis: { ...chartBase.xaxis, categories: labels },
                            yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
                            tooltip: { theme: "light", y: { formatter: (v) => $n(v) } },
                          }}
                          series={[
                            { name: "Ad Spend", data: seriesSpend },
                            { name: "Attributed Revenue", data: seriesAttr },
                          ]}
                        />
                      ) : (
                        <Chart
                          type="line"
                          height={260}
                          width="100%"
                          options={{
                            ...chartBase,
                            chart: { ...chartBase.chart, type: "line" },
                            stroke: { curve: "smooth", width: [3, 3, 3] },
                            markers: { size: 5, strokeWidth: 3, strokeColors: "#fff", hover: { size: 6 } },
                            colors: ["#2f66e5", "#7c4df3", "#f3b34c"],
                            xaxis: { ...chartBase.xaxis, categories: labels },
                            yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
                            tooltip: { theme: "light", y: { formatter: (v) => $n(v) } },
                          }}
                          series={[
                            { name: "Ad Spend", data: seriesSpend },
                            { name: "Attributed Revenue", data: seriesAttr },
                            { name: "Direct Rev (portfolio total)", data: seriesDirect },
                          ]}
                        />
                      )}
                    </div>
                    {/* Right: Monthly Revenue by Campaign Type stacked bar */}
                    <div className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Monthly Revenue by Campaign Type</div>
                      <div className="mt-1 text-[12px] font-medium text-slate-500">How each campaign type contributed each month</div>
                      <Chart
                        type="bar"
                        height={260}
                        width="100%"
                        options={{
                          ...chartBase,
                          chart: { ...chartBase.chart, type: "bar", stacked: true },
                          colors: ["#4f74e0", "#f3b34c"],
                          plotOptions: { bar: { columnWidth: "44%", borderRadius: 8 } },
                          xaxis: { ...chartBase.xaxis, categories: viewMonths.map((b) => monthAxisLabel(b.key)) },
                          yaxis: { labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600" }, formatter: (v) => "$" + (v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v)) } },
                          tooltip: { theme: "light", y: { formatter: (v) => $n(v) } },
                        }}
                        series={[
                          { name: "Discovery", data: viewMonths.map((b) => b.byType.Discovery.revenue) },
                          { name: "Retargeting", data: viewMonths.map((b) => b.byType.Retargeting.revenue) },
                        ]}
                      />
                    </div>
                  </div>
                );
              })()}

              <div className="mt-5 overflow-hidden rounded-[28px] border border-[#dbe6f3] bg-white shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse">
                    <thead>
                      <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                        {["Month", "Campaign", "Spend", "Revenue", "ROAS", "Impressions", "Reach", "Link Clicks", "Conversions", "CPM", "CPC", "CTR", "Link Clicks", "New Leads", "Followers (est.)", "IG Bio Leads (est.)", "Bookings Email (est.)", "Bookings FB (est.)", "Cost/Booking"].map((heading) => (
                          <th key={heading} className="whitespace-nowrap px-4 py-3 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">
                            {heading}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {portfolioRows.map((bucket, index) => (
                        <tr key={bucket.key} className="border-b border-[#dbe6f3] last:border-b-0 transition-colors hover:bg-[rgba(239,246,255,0.4)]">
                          <td className="px-4 py-3">
                            <span className={`inline-flex rounded-full px-3 py-1 text-[11px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span>
                          </td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">
                            {bucket.byType.Retargeting.spend > bucket.byType.Discovery.spend ? "Retargeting" : "Discovery"}
                          </td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{$n(bucket.spend)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{$n(bucket.revenue)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{roas(bucket.roas)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.impressions)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.reach)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.clicks)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.conversions)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.cpm > 0 ? $n(bucket.cpm) : "—"}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.cpc > 0 ? $n(bucket.cpc) : "—"}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.ctr > 0 ? pct(bucket.ctr) : "—"}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.visits)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.leads)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.followers)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(Math.round(bucket.leads * 0.55))}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.bookingsEmail)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{n(bucket.bookingsFb)}</td>
                          <td className="px-4 py-3 text-[13px] font-semibold text-slate-900">{bucket.costPerBooking ? $n(bucket.costPerBooking) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* ── 02 Promo Code Analysis ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">02</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Promo Code Analysis</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {(() => {
                // Parse promo code mentions from recommended_action fields in ROI sheet
                type PromoEntry = { code: string; uses: number | null; revenue: number | null; note: string | null };
                const promos: PromoEntry[] = [];

                for (const row of roiRows) {
                  const raw = row.recommended_action?.trim();
                  if (!raw) continue;
                  // Pattern 1: "CODE N uses · $amount"  e.g. "WELCOME10 4 uses · $4,684.51"
                  const m1 = raw.match(/^([A-Z0-9_-]{3,})\s+(\d+)\s+uses?\s*[·•\-]\s*\$?([\d,]+\.?\d*)/i);
                  if (m1) {
                    promos.push({ code: m1[1].toUpperCase(), uses: parseInt(m1[2]), revenue: parseFloat(m1[3].replace(/,/g, "")), note: null });
                    continue;
                  }
                  // Pattern 2: "N CODE code usages..."  e.g. "3 VIP code usages..."
                  const m2 = raw.match(/^(\d+)\s+([A-Z0-9_-]{2,})\s+code\s+usages?/i);
                  if (m2) {
                    promos.push({ code: m2[2].toUpperCase(), uses: parseInt(m2[1]), revenue: null, note: raw });
                    continue;
                  }
                  // Pattern 3: anything with a promo-code-like ALL_CAPS word + "uses"
                  const m3 = raw.match(/\b([A-Z0-9_-]{4,})\b.*?(\d+)\s+uses?/i);
                  if (m3) {
                    promos.push({ code: m3[1].toUpperCase(), uses: parseInt(m3[2]), revenue: null, note: raw });
                  }
                }

                if (!promos.length) {
                  return (
                    <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 py-10 shadow-[0_10px_26px_rgba(15,23,42,0.04)] flex flex-col items-center justify-center text-center gap-2">
                      <div className="text-[28px]">🏷️</div>
                      <div className="text-[14px] font-semibold text-slate-700">No promo code data for this client</div>
                      <div className="text-[12px] text-slate-400 max-w-xs">Promo code usage will appear here when noted in the ROI sheet.</div>
                    </div>
                  );
                }

                return (
                  <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {promos.map((p, i) => (
                      <div key={i} className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 py-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                        <div className="flex items-center justify-between mb-4">
                          <code className="text-[15px] font-bold tracking-wide text-slate-900 bg-[rgba(47,102,229,0.08)] px-3 py-1 rounded-lg">{p.code}</code>
                          {p.uses != null && (
                            <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2 py-1 rounded-full">{p.uses} use{p.uses !== 1 ? "s" : ""}</span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Uses</div>
                            <div className="mt-1 text-[20px] font-bold tracking-[-0.03em] text-slate-900">{p.uses ?? "—"}</div>
                          </div>
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Revenue</div>
                            <div className="mt-1 text-[20px] font-bold tracking-[-0.03em] text-slate-900">
                              {p.revenue != null ? `$${p.revenue.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
                            </div>
                          </div>
                        </div>
                        {p.note && p.note !== `${p.code} ${p.uses} uses` && (
                          <p className="mt-3 text-[11px] text-slate-500 leading-relaxed border-t border-[#dbe6f3] pt-3">{p.note}</p>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })()}

              {/* ── 03 Facebook Campaign Stats ── */}
              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">03</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Facebook Campaign Stats</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                {/* Label + tabs */}
                <div className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Facebook Campaign Stats — Live from Meta Ads</div>
                <div className="mb-5 flex gap-0 border-b border-[#dbe6f3]">
                  {(["Discovery", "Retargeting", ...(roiRows.some(r => r.campaign_type === "new_leads") ? ["New Leads"] : [])] as string[]).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => {
                        setStatsTab(tab as "Discovery" | "Retargeting" | "New Leads");
                        if (tab !== "New Leads") setOpenChannel(tab as CampaignTypeKey);
                      }}
                      className={`mr-6 pb-3 pt-1 text-[14px] font-semibold transition-colors ${
                        statsTab === tab
                          ? "border-b-2 border-slate-900 text-slate-900"
                          : "text-slate-400 hover:text-slate-600"
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>

                {/* New Leads tab — ROI sheet only (no live Meta campaign data for this type) */}
                {statsTab === "New Leads" && (() => {
                  const roi = roiRows.find(r => r.campaign_type === "new_leads");
                  if (!roi) return <p className="text-[13px] text-slate-400 py-4">No New Leads data in ROI sheet.</p>;
                  const $r = (v: number | null) => v == null ? "—" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
                  const nr = (v: number | null) => v == null ? "—" : v.toLocaleString();
                  const blended = roi.blended_roas ?? roi.roas;
                  return (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                        <div className="rounded-[18px] bg-[#0f1e3c] px-5 py-5">
                          <div className="text-[11px] font-semibold text-slate-400">Spend</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-white">{$r(roi.spend)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Impressions</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{roi.impressions != null ? (roi.impressions >= 1000 ? `${Math.round(roi.impressions/1000)}K` : String(roi.impressions)) : "—"}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Leads</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{nr(roi.followers_leads)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Cost / Lead</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$r(roi.cost_per_follower_lead)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Email Bookings</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{nr(roi.email_bookings)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Ad Revenue</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$r(roi.ad_revenue)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Cost / Booking</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$r(roi.cost_per_booking)}</div>
                        </div>
                        <div className={`rounded-[18px] px-5 py-5 ${blended != null ? "bg-[#0f1e3c]" : "border border-[#dbe6f3] bg-white"}`}>
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Blended ROAS</div>
                          <div className={`mt-1.5 text-[26px] font-bold tracking-[-0.04em] ${blended != null ? "text-white" : "text-slate-900"}`}>{blended != null ? `${blended.toFixed(2)}x` : "—"}</div>
                        </div>
                      </div>
                      {roi.recommended_action && (
                        <div className="rounded-[14px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.6)] px-5 py-3">
                          <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-400">Recommended Action · </span>
                          <span className="text-[12px] font-medium text-slate-700">{roi.recommended_action}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Stats grid — sourced from channelTotals (live campaign data) */}
                {statsTab !== "New Leads" && (() => {
                  const s = channelTotals[fbTab];
                  return (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                      {/* Spend — dark card */}
                      <div className="rounded-[18px] bg-[#0f1e3c] px-5 py-5">
                        <div className="text-[11px] font-semibold text-slate-400">Spend</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-white">{$n(s.spend)}</div>
                      </div>
                      {/* Impressions */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Impressions</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{n(s.impressions)}</div>
                      </div>
                      {/* Leads */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Leads</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{n(s.leads)}</div>
                      </div>
                      {/* Followers */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Followers</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{n(s.followers)}</div>
                      </div>
                      {/* Bookings */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Bookings</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{n(s.bookings)}</div>
                      </div>
                      {/* Revenue */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Revenue</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$n(s.revenue)}</div>
                      </div>
                      {/* Cost/Booking */}
                      <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Cost / Booking</div>
                        <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{s.costPerBooking != null ? $n(s.costPerBooking) : "—"}</div>
                      </div>
                      {/* ROAS — dark card if has value */}
                      <div className={`rounded-[18px] px-5 py-5 ${s.roas > 0 ? "bg-[#0f1e3c]" : "border border-[#dbe6f3] bg-white"}`}>
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">ROAS</div>
                        <div className={`mt-1.5 text-[26px] font-bold tracking-[-0.04em] ${s.roas > 0 ? "text-white" : "text-slate-900"}`}>
                          {s.roas > 0 ? roas(s.roas) : "—"}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* ROI Sheet data — per tab (Discovery/Retargeting only) */}
                {statsTab !== "New Leads" && (() => {
                  const roiKey = fbTab === "Discovery" ? "followers" : "retargeting";
                  const roi = roiRows.find(r => r.campaign_type === roiKey);
                  if (!roi) return null;
                  const $r = (n: number | null) => n == null ? "—" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
                  const nr = (n: number | null) => n == null ? "—" : n.toLocaleString();
                  const blended = roi.blended_roas ?? roi.roas;
                  return (
                    <div className="mt-5 border-t border-[#dbe6f3] pt-5">
                      <div className="mb-3 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">ROI Sheet — Cross-referenced results</div>
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Blended ROAS</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{blended != null ? `${blended.toFixed(2)}x` : "—"}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Ad Revenue</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$r(roi.ad_revenue)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Email Bookings</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{nr(roi.email_bookings)}</div>
                        </div>
                        <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">Cost / Booking</div>
                          <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{$r(roi.cost_per_booking)}</div>
                        </div>
                        {roi.total_direct_booking_revenue != null && (
                          <div className="col-span-2 rounded-[18px] bg-[#0f1e3c] px-5 py-5">
                            <div className="text-[11px] font-semibold text-slate-400">Total Direct Booking Revenue</div>
                            <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-white">{$r(roi.total_direct_booking_revenue)}</div>
                          </div>
                        )}
                        {roi.ig_bio_leads != null && (
                          <div className="rounded-[18px] border border-[#dbe6f3] bg-white px-5 py-5">
                            <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">IG Bio Leads</div>
                            <div className="mt-1.5 text-[26px] font-bold tracking-[-0.04em] text-slate-900">{nr(roi.ig_bio_leads)}</div>
                          </div>
                        )}
                      </div>
                      {roi.recommended_action && (
                        <div className="mt-3 rounded-[14px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.6)] px-5 py-3">
                          <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-400">Recommended Action · </span>
                          <span className="text-[12px] font-medium text-slate-700">{roi.recommended_action}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="mt-10 flex items-center gap-3">
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">04</span>
                <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Campaign Channels</span>
                <div className="h-px flex-1 bg-[#dbe6f3]" />
                <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
              </div>

              {/* Channel summary cards — no table inside */}
              <div className="mt-5 grid gap-5 xl:grid-cols-2">
                {(["Discovery", "Retargeting"] as CampaignTypeKey[]).map((type) => {
                  const totals = channelTotals[type];
                  return (
                    <div key={type} className="rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-6 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
                      <div className="text-[16px] font-semibold tracking-[-0.03em] text-slate-900">{type}</div>
                      <div className="mt-1 text-[12px] font-medium text-slate-500">
                        {type === "Discovery" ? "Top-of-funnel discovery campaign" : "High-intent conversion campaign"}
                      </div>
                      <div className="mt-6 overflow-hidden rounded-[26px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.45)] sm:grid sm:grid-cols-3">
                        {[
                          ["Total Spend", $n(totals.spend), viewMonths.length === 1 ? viewMonths[0].monthLong : `${viewMonths.length}-month total`],
                          ["Revenue", $n(totals.revenue), "Attributed"],
                          ["Peak Month", channelPeakMonth, ""],
                        ].map(([label, value, note], index) => (
                          <div key={`${type}-${label}`} className={`px-6 py-5 ${index !== 0 ? "border-l border-[#dbe6f3]" : ""}`}>
                            <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">{label}</div>
                            <div className="mt-3 text-[16px] font-bold tracking-[-0.03em] text-slate-900">{value}</div>
                            {note ? <div className="mt-2 text-[11px] font-semibold text-slate-500">{note}</div> : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Channel tables — outside the cards, above impressions */}
              {(["Discovery", "Retargeting"] as CampaignTypeKey[]).map((type) => {
                const channelRows = viewMonths.map((bucket) => ({ bucket, metrics: bucket.byType[type] })).reverse();
                return (
                  <div key={`table-${type}`} className="mt-6 overflow-hidden rounded-[24px] border border-[#dbe6f3] bg-white shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                    <div className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.5)] px-5 py-3">
                      <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">{type}</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full border-collapse">
                        <thead>
                          <tr className="border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.6)]">
                            {["Month", "Spend", "Revenue", "ROAS", "Impressions", "Followers (est.)", "Link Clicks", "Bookings", "Cost/Booking", "Cost/Booking %"].map((heading) => (
                              <th key={`${type}-${heading}`} className="px-5 py-3 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">
                                {heading}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {channelRows.map(({ bucket, metrics }, index) => (
                            <tr key={`${type}-${bucket.key}`} className="border-b border-[#eef2f7] last:border-b-0">
                              <td className="px-5 py-4">
                                <span className={`inline-flex rounded-full px-4 py-2 text-[12px] font-bold ${monthPillClass(index)}`}>{bucket.monthShort}</span>
                              </td>
                              <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{$n(metrics.spend)}</td>
                              <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{$n(metrics.revenue)}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">{roas(metrics.roas)}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">{n(metrics.impressions)}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">{n(metrics.followers)}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">{n(metrics.visits)}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">{n(metrics.bookings)}</td>
                              <td className="px-5 py-4 text-[13px] font-bold text-slate-900">{metrics.costPerBooking ? $n(metrics.costPerBooking) : "—"}</td>
                              <td className="px-5 py-4 text-[13px] text-slate-700">
                                {metrics.costPerBooking && metrics.avgBookingValue > 0 ? `${Math.round((metrics.costPerBooking / metrics.avgBookingValue) * 100)}%` : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}

              <div className="mt-6">
                <div className="mb-4 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Channel view</span>
                  <div className="flex rounded-xl border border-[#dbe6f3] bg-white p-0.5">
                    {(["Discovery", "Retargeting"] as CampaignTypeKey[]).map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setOpenChannel(ch)}
                        className={`rounded-lg px-4 py-1.5 text-[12px] font-semibold transition-all ${
                          openChannel === ch
                            ? "bg-[#2f66e5] text-white shadow-[0_2px_8px_rgba(47,102,229,0.3)]"
                            : "text-slate-500 hover:text-slate-700"
                        }`}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-5 xl:grid-cols-3">
                  <MetaSummaryCard label="Total Impressions" value={n(channelTotals[openChannel].impressions)} sub={displaySummary.label} />
                  <MetaSummaryCard label="Total Followers (est.)" value={n(channelTotals[openChannel].followers)} sub={displaySummary.label} />
                  <MetaSummaryCard label="Total Link Clicks" value={n(channelTotals[openChannel].visits)} sub={displaySummary.label} />
                </div>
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
            <p className="mt-1 text-[13px] text-slate-500">
              {assignment.account_name ?? assignment.ad_account_id} ·{" "}
              {assignment.last_sync_at ? (
                <span>Last synced {relativeTime(assignment.last_sync_at)}</span>
              ) : (
                <span>Never synced</span>
              )}
            </p>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            {/* Date range tabs — full width on mobile */}
            <div className="flex flex-1 rounded-xl border border-[#dbe6f3] bg-white p-1 sm:flex-none">
              {(["30d", "60d", "90d"] as DateRange[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={`flex-1 rounded-lg px-3 py-2 text-[11px] font-bold uppercase tracking-[0.06em] transition-all sm:flex-none sm:py-1.5 ${
                    range === r
                      ? "bg-[#2f66e5] text-white shadow-[0_2px_8px_rgba(47,102,229,0.3)]"
                      : "text-slate-400 hover:text-slate-600"
                  }`}
                >
                  {r === "30d" ? "30D" : r === "60d" ? "60D" : "90D"}
                </button>
              ))}
            </div>

            {/* Sync — icon-only on mobile */}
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

        <div className="mb-5 rounded-[18px] border border-[#dbe6f3] bg-white/70 px-5 py-3 shadow-[0_8px_24px_rgba(15,23,42,0.03)]">
          <div className="text-[13px] font-semibold tracking-[-0.02em] text-slate-900">Campaign Details</div>
          <div className="mt-1 text-[12px] font-medium text-slate-500">Your existing campaign data stays below the Meta Ads dashboard summary.</div>
        </div>

        {/* Campaign list */}
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-[18px] border border-[#dbe6f3] bg-white py-20 text-center shadow-[0_8px_24px_rgba(15,23,42,0.05)]">
            <p className="text-[14px] font-medium text-slate-600">No campaigns found</p>
            <p className="text-[12px] text-slate-400">Run a sync to pull campaign data from Meta Ads.</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-white shadow-[0_8px_24px_rgba(15,23,42,0.05)]">

            {/* ── Desktop table (md+) ── */}
            <div className="hidden lg:block">
              <div className="grid grid-cols-[minmax(0,1fr)_96px_100px_100px_76px_72px_40px] border-b border-[#dbe6f3] bg-[rgba(239,246,255,0.8)] px-5 py-3 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">
                <span>Campaign</span>
                <span className="text-center">Spend</span>
                <span className="text-center">Impressions</span>
                <span className="text-center">Clicks</span>
                <span className="text-center">CTR</span>
                <span className="text-center">ROAS</span>
                <span />
              </div>

              {filtered
                .sort((a, b) => b.insights.spend - a.insights.spend)
                .map((campaign) => {
                  const isOpen = openId === campaign.id;
                  return (
                    <div key={campaign.id} className="border-b border-[#dbe6f3] last:border-0">
                      <button
                        type="button"
                        onClick={() => setOpenId(isOpen ? null : campaign.id)}
                        className={`grid w-full grid-cols-[minmax(0,1fr)_96px_100px_100px_76px_72px_40px] items-center px-5 py-3.5 text-left transition-colors ${
                          isOpen ? "bg-[rgba(47,102,229,0.04)]" : "hover:bg-[#f8fbff]"
                        }`}
                      >
                        <div className="min-w-0 pr-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-slate-900">{campaign.name}</span>
                            <StatusBadge status={campaign.status} />
                          </div>
                          {campaign.objective && (
                            <span className="mt-0.5 block text-[11px] text-slate-400">{campaign.objective.replace(/_/g, " ")}</span>
                          )}
                        </div>
                        <span className="text-center text-[13px] font-bold text-slate-800">{$n(campaign.insights.spend)}</span>
                        <span className="text-center text-[13px] text-slate-600">{n(campaign.insights.impressions)}</span>
                        <span className="text-center text-[13px] text-slate-600">{n(campaign.insights.clicks)}</span>
                        <span className="text-center text-[13px] text-slate-600">{pct(campaign.insights.avg_ctr)}</span>
                        <span className={`text-center text-[13px] font-bold ${campaign.insights.avg_roas >= 2 ? "text-[#16a34a]" : campaign.insights.avg_roas >= 1 ? "text-[#ca8a04]" : "text-[#dc2626]"}`}>
                          {roas(campaign.insights.avg_roas)}
                        </span>
                        <span className="flex justify-center text-slate-400">
                          {isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                        </span>
                      </button>
                      <ExpandedDetail campaign={campaign} isOpen={isOpen} />
                    </div>
                  );
                })}
            </div>

            {/* ── Mobile cards (< md) ── */}
            <div className="divide-y divide-[#dbe6f3] md:hidden">
              {filtered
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
                              <span className="mt-0.5 block text-[11px] text-slate-400">{campaign.objective.replace(/_/g, " ")}</span>
                            )}
                          </div>
                          <span className="mt-0.5 flex-shrink-0 text-slate-400">
                            {isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
                          </span>
                        </div>
                        {/* KPI mini-row */}
                        <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {[
                            ["Spend", $n(campaign.insights.spend), "text-slate-900"],
                            ["ROAS", roas(campaign.insights.avg_roas), campaign.insights.avg_roas >= 2 ? "text-[#16a34a]" : campaign.insights.avg_roas >= 1 ? "text-[#ca8a04]" : "text-[#dc2626]"],
                            ["CTR", pct(campaign.insights.avg_ctr), "text-slate-700"],
                          ].map(([label, value, color]) => (
                            <div key={label} className="rounded-xl border border-[#dbe6f3] bg-white px-3 py-2">
                              <p className="text-[9px] font-bold uppercase tracking-[0.1em] text-slate-400">{label}</p>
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
