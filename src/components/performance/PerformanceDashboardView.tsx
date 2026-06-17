"use client";

import { useMemo, useState, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import SyncBadge from "@/components/ui/SyncBadge";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type Series = { name: string; data: number[] }[];

type PerfMetric = {
  month_year: string;
  total_booking_revenue: number | null;
  direct_booking_revenue: number | null;
  direct_booking_split: number | null;
  ly_total_booking_revenue: number | null;
  ly_direct_booking_revenue: number | null;
  new_leads: number | null;
  ttl_leads: number | null;
  lead_growth: number | null;
  website_traffic: number | null;
  ad_spend: number | null;
  ig_followers: number | null;
  fb_followers: number | null;
  tiktok_followers: number | null;
  ttl_followers: number | null;
  follower_growth: number | null;
  ig_views: number | null;
  fb_views: number | null;
  tiktok_views: number | null;
  total_views: number | null;
  total_view_growth: number | null;
};

// ── format helpers ─────────────────────────────────────────────────────────
const n = (v: number | null | undefined): number => v ?? 0;

function kFmt(v: number): string {
  return Math.round(v).toLocaleString();
}
function $fmt(v: number | null): string {
  if (v === null || v === undefined) return "-";
  return exactCurrencyFmt(n(v));
}
function pctFmt(v: number | null): string {
  if (v === null || v === undefined) return "-";
  return Math.round(n(v) * 100) + "%";
}
function numFmt(v: number | null): string {
  if (v === null || v === undefined) return "-";
  return exactNumFmt(n(v));
}
function exactNumFmt(v: number): string {
  if (Math.abs(v) >= 1000) {
    return Math.round(v).toLocaleString();
  }
  return Number.isInteger(v)
    ? v.toLocaleString()
    : v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function exactCurrencyFmt(v: number): string {
  return `$${exactNumFmt(v)}`;
}
function monthShort(my: string): string {
  const [yr, mo] = my.split("-");
  return ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][parseInt(mo)-1] + " '" + yr.slice(2);
}
function monthLong(my: string): string {
  const [yr, mo] = my.split("-");
  return ["January","February","March","April","May","June","July","August","September","October","November","December"][parseInt(mo)-1] + " " + yr;
}
const CALENDAR_MONTHS = [
  { short: "Jan", long: "January", value: "01" },
  { short: "Feb", long: "February", value: "02" },
  { short: "Mar", long: "March", value: "03" },
  { short: "Apr", long: "April", value: "04" },
  { short: "May", long: "May", value: "05" },
  { short: "Jun", long: "June", value: "06" },
  { short: "Jul", long: "July", value: "07" },
  { short: "Aug", long: "August", value: "08" },
  { short: "Sep", long: "September", value: "09" },
  { short: "Oct", long: "October", value: "10" },
  { short: "Nov", long: "November", value: "11" },
  { short: "Dec", long: "December", value: "12" },
] as const;

// ── chart base ─────────────────────────────────────────────────────────────
const chartBase = (type: NonNullable<ApexCharts.ApexChart["type"]>): ApexCharts.ApexOptions => ({
  chart: { type, toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false }, background: "transparent" },
  dataLabels: { enabled: false },
  grid: {
    show: true, borderColor: "#e2e8f0", strokeDashArray: 0,
    xaxis: { lines: { show: false } }, yaxis: { lines: { show: true } },
    padding: { left: 10, right: 14, top: 8, bottom: 0 },
  },
  tooltip: { theme: "light" },
  xaxis: {
    axisBorder: { show: true, color: "#e2e8f0" }, axisTicks: { show: true, color: "#e2e8f0" },
    labels: { style: { fontSize: "12px", colors: "#64748b", fontWeight: "700" }, offsetY: 6 },
  },
  yaxis: { labels: { style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" } } },
});

const CHART_BLUE = "#2f66e5";

// ── reusable UI ────────────────────────────────────────────────────────────
function SectionRail({ number, title, accent }: { number: string; title: string; accent: string }) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">{number}</span>
      <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">{title}</span>
      <div className="h-px flex-1 bg-[rgba(211,223,244,0.92)]" />
      <div className={`h-1 w-6 rounded-full ${accent}`} />
    </div>
  );
}
function Surface({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[22px] border border-[#dbe6f3] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)] ${className}`}>
      {children}
    </div>
  );
}

// ── chart components ───────────────────────────────────────────────────────
function BarChart({ series, categories, colors, height = 160, yFormatter, yMin, yMax, showLegend = false, tooltipFormatter }: {
  series: Series; categories: string[]; colors: string[]; height?: number; yFormatter?: (v: number) => string; yMin?: number; yMax?: number; showLegend?: boolean; tooltipFormatter?: (v: number) => string;
}) {
  const options: ApexCharts.ApexOptions = {
    ...chartBase("bar"),
    plotOptions: { bar: { borderRadius: 8, borderRadiusApplication: "end", columnWidth: "58%" } },
    colors,
    xaxis: { ...(chartBase("bar").xaxis as object), categories },
    yaxis: {
      min: yMin,
      max: yMax,
      labels: { style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" }, formatter: yFormatter ?? ((v) => String(v)) },
    },
    tooltip: {
      theme: "light",
      y: { formatter: tooltipFormatter ?? ((v) => exactNumFmt(v)) },
    },
    legend: {
      show: true,
      position: "bottom",
      horizontalAlign: "center",
      fontSize: "12px",
      fontWeight: 700,
      labels: { colors: "#64748b" },
      itemMargin: { horizontal: 14, vertical: 4 },
      onItemClick: { toggleDataSeries: true },
      onItemHover: { highlightDataSeries: true },
    },
  };
  return <Chart type="bar" options={options} series={series} height={height} width="100%" />;
}

function LineChart({ series, categories, colors, height = 250, yFormatter, dashed, showLegend = false, tooltipFormatter }: {
  series: Series; categories: string[]; colors: string[]; height?: number; yFormatter?: (v: number) => string; dashed?: boolean[]; showLegend?: boolean; tooltipFormatter?: (v: number) => string;
}) {
  const options: ApexCharts.ApexOptions = {
    ...chartBase("line"),
    stroke: { curve: "smooth", width: 3.25, lineCap: "round", dashArray: dashed ? dashed.map(d => d ? 8 : 0) : 0 },
    markers: { size: 5, strokeWidth: 3, strokeColors: "#ffffff", hover: { size: 6 } },
    colors,
    xaxis: { ...(chartBase("line").xaxis as object), categories },
    yaxis: { labels: { style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" }, formatter: yFormatter ?? ((v) => String(v)) } },
    tooltip: {
      theme: "light",
      y: { formatter: tooltipFormatter ?? ((v) => exactNumFmt(v)) },
    },
    legend: {
      show: true,
      position: "bottom",
      horizontalAlign: "center",
      fontSize: "12px",
      fontWeight: 700,
      labels: { colors: "#64748b" },
      itemMargin: { horizontal: 14, vertical: 4 },
      onItemClick: { toggleDataSeries: true },
      onItemHover: { highlightDataSeries: true },
    },
  };
  return <Chart type="line" options={options} series={series} height={height} width="100%" />;
}

function DonutChart({ series, labels, colors, height = 310, centerLabel, centerValue, showLegend = false }: {
  series: number[]; labels: string[]; colors: string[]; height?: number; centerLabel: string; centerValue: string; showLegend?: boolean;
}) {
  const cv = centerValue;
  const options: ApexCharts.ApexOptions = {
    ...chartBase("donut"),
    colors, labels,
    stroke: { colors: ["#ffffff"], width: 5 },
    tooltip: { theme: "light", y: { formatter: (v: number) => exactNumFmt(v) } },
    plotOptions: {
      pie: {
        donut: {
          size: "70%",
          labels: {
            show: true,
            value: { show: true, fontSize: "26px", fontWeight: "700", color: "#0f172a", offsetY: 8, formatter: (val: string) => exactNumFmt(Number(val)) },
            total: { show: true, label: centerLabel, fontSize: "13px", fontWeight: "700", color: "#64748b", formatter: () => cv },
          },
        },
      },
    },
    legend: {
      show: true,
      position: "bottom",
      horizontalAlign: "center",
      fontSize: "12px",
      fontWeight: 700,
      labels: { colors: "#64748b" },
      itemMargin: { horizontal: 14, vertical: 4 },
      onItemClick: { toggleDataSeries: true },
      onItemHover: { highlightDataSeries: true },
    },
    dataLabels: { enabled: false },
  };
  return <Chart type="donut" options={options} series={series} height={height} width="100%" />;
}

// ── page ───────────────────────────────────────────────────────────────────
export default function PerformanceDashboardView({ clientName, clientId }: { clientName: string; clientId: string }) {
  const [allMetrics, setAllMetrics] = useState<PerfMetric[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchErr, setFetchErr] = useState<string | null>(null);
  const [fetchAttempt, setFetchAttempt] = useState(0);
  const [selectedMonth, setSelectedMonth] = useState("All");
  const [selectedBreakdown, setSelectedBreakdown] = useState("3 Months Comparison");
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(String(new Date().getFullYear()));
  const monthPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!clientId) return;
    setFetchErr(null);
    setLoading(true);
    fetch(`/api/v1/clients/${clientId}/performance-metrics`, {
      headers: { "X-Dashboard-Session": "1" },
    })
      .then(r => r.json())
      .then(j => {
        if (j.error) throw new Error(j.error);
        const m: PerfMetric[] = j.metrics ?? [];
        setAllMetrics(m);
        if (j.lastSyncedAt) setLastSyncedAt(j.lastSyncedAt);
        if (m.length > 0) setSelectedMonth(monthLong(m[m.length - 1].month_year));
        setLoading(false);
      })
      .catch((e) => {
        setFetchErr(e instanceof Error ? e.message : "Request failed");
        setLoading(false);
      });
  }, [clientId, fetchAttempt]);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (!monthPickerRef.current?.contains(event.target as Node)) {
        setMonthPickerOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  const availableYears = useMemo(() => {
    const years = [...new Set(allMetrics.map(m => m.month_year.slice(0, 4)))].sort();
    return ["All", ...years];
  }, [allMetrics]);
  const availableMonthMap = useMemo(() => {
    const map = new Set(allMetrics.map(metric => monthLong(metric.month_year)));
    return map;
  }, [allMetrics]);

  useEffect(() => {
    if (selectedMonth === "All") {
      setPickerYear("All");
      return;
    }
    setPickerYear(selectedMonth.slice(-4));
  }, [selectedMonth]);

  // Slice 3 months ending at the selected month (or last 3 if "All")
  const metrics = useMemo(() => {
    if (allMetrics.length === 0) {
      return [];
    }

    const windowSize = selectedBreakdown === "Month over Month" ? 2 : 3;

    if (selectedMonth === "All") {
      return allMetrics.slice(-windowSize);
    }

    const idx = allMetrics.findIndex(m => monthLong(m.month_year) === selectedMonth);
    if (idx === -1) return allMetrics.slice(-windowSize);
    const end = idx + 1;
    const start = Math.max(0, end - windowSize);
    return allMetrics.slice(start, end);
  }, [selectedMonth, selectedBreakdown, allMetrics]);

  // Derived data
  const latest = metrics[metrics.length - 1] ?? null;
  const prev = metrics[metrics.length - 2] ?? null;
  const oldest = metrics[0] ?? null;

  const monthLabelsShort = metrics.map(m => monthShort(m.month_year));
  const monthLabelsLong = metrics.map(m => monthLong(m.month_year));
  const allMonthLabelsShort = allMetrics.map(m => monthShort(m.month_year));
  const chartMetrics = selectedMonth === "All" ? allMetrics : metrics;
  const chartMonthLabelsShort = chartMetrics.map(m => monthShort(m.month_year));
  const isAllSelection = selectedMonth === "All";

  // Determine which month's data to show in summary
  const displayMonth: PerfMetric | null = latest;
  const fullPeriodStart = allMetrics[0] ?? null;
  const fullPeriodEnd = allMetrics[allMetrics.length - 1] ?? null;

  const comparisonLabel = useMemo(() => {
    if (isAllSelection && allMetrics.length > 1) {
      return `${monthLong(allMetrics[0].month_year)} – ${monthLong(allMetrics[allMetrics.length - 1].month_year)}`;
    }
    if (metrics.length === 0) return "";
    if (metrics.length === 1) return monthLong(metrics[0].month_year);
    return `${monthLong(metrics[0].month_year)} – ${monthLong(metrics[metrics.length - 1].month_year)}`;
  }, [metrics, isAllSelection, allMetrics]);

  const allTotalRevenue = allMetrics.reduce((sum, metric) => sum + n(metric.total_booking_revenue), 0);
  const allDirectRevenue = allMetrics.reduce((sum, metric) => sum + n(metric.direct_booking_revenue), 0);
  const allTotalViews = allMetrics.reduce((sum, metric) => sum + n(metric.total_views), 0);
  const allIgViews = allMetrics.reduce((sum, metric) => sum + n(metric.ig_views), 0);
  const allFbViews = allMetrics.reduce((sum, metric) => sum + n(metric.fb_views), 0);
  const allTiktokViews = allMetrics.reduce((sum, metric) => sum + n(metric.tiktok_views), 0);
  const allTotalSessions = allMetrics.reduce((sum, metric) => sum + n(metric.website_traffic), 0);
  const allAdSpend = allMetrics.reduce((sum, metric) => sum + n(metric.ad_spend), 0);
  const allDirectSplitAvg = allMetrics.length > 0
    ? allMetrics.reduce((sum, metric) => sum + n(metric.direct_booking_split), 0) / allMetrics.length
    : 0;

  // Total followers for a row: prefer ttl_followers, fall back to sum of platform fields
  const rowTtlFollowers = (m: PerfMetric | null) => {
    if (!m) return null;
    if (m.ttl_followers !== null) return m.ttl_followers;
    const s = n(m.ig_followers) + n(m.fb_followers) + n(m.tiktok_followers);
    return s > 0 ? s : null;
  };

  // Total followers across the period: sum net new per month (month[i] - month[i-1])
  // Falls back to end - start when all months have data, or just the end-period total
  const netNewFollowers = (() => {
    if (isAllSelection) {
      if (allMetrics.length === 0) return null;
      // Sum monthly gains across all months
      let total = 0;
      let hasAny = false;
      for (let i = 1; i < allMetrics.length; i++) {
        const cur = rowTtlFollowers(allMetrics[i]);
        const prv = rowTtlFollowers(allMetrics[i - 1]);
        if (cur !== null && prv !== null) { total += cur - prv; hasAny = true; }
      }
      if (hasAny) return total;
      // fallback: just show the end-period total if no gain data
      return rowTtlFollowers(fullPeriodEnd);
    }
    // Single month: show total followers for the selected month
    return rowTtlFollowers(latest);
  })();

  // Audience card net new uses the same window as its Started value and the platform cards,
  // so Started + Net New = Current (netNewFollowers stays MoM for the summary and narrative)
  const windowNetNewFollowers = isAllSelection
    ? netNewFollowers
    : (latest && oldest && latest.ttl_followers !== null && oldest.ttl_followers !== null
        ? latest.ttl_followers - oldest.ttl_followers
        : null);

  // Normalize lead counts when the raw monthly field appears inflated relative to pipeline totals.
  const monthlyLeadSeries = useMemo(() => {
    return metrics.map((metric, index) => {
      const rawNewLeads = n(metric.new_leads);
      const pipelineTotal = n(metric.ttl_leads);
      const prevPipelineTotal = index > 0 ? n(metrics[index - 1]?.ttl_leads) : null;

      if (pipelineTotal > 0 && rawNewLeads > pipelineTotal) {
        if (prevPipelineTotal !== null) return Math.max(0, pipelineTotal - prevPipelineTotal);
        return pipelineTotal;
      }

      return rawNewLeads;
    });
  }, [metrics]);

  const chartMonthlyLeadSeries = useMemo(() => {
    return chartMetrics.map((metric, index) => {
      const rawNewLeads = n(metric.new_leads);
      const pipelineTotal = n(metric.ttl_leads);
      const prevPipelineTotal = index > 0 ? n(chartMetrics[index - 1]?.ttl_leads) : null;

      if (pipelineTotal > 0 && rawNewLeads > pipelineTotal) {
        if (prevPipelineTotal !== null) return Math.max(0, pipelineTotal - prevPipelineTotal);
        return pipelineTotal;
      }

      return rawNewLeads;
    });
  }, [chartMetrics]);

  const displayNewLeads = monthlyLeadSeries[monthlyLeadSeries.length - 1] ?? n(displayMonth?.new_leads);
  const allTotalNewLeads = chartMonthlyLeadSeries.reduce((sum, value) => sum + value, 0);
  const leadChartMax = useMemo(() => {
    const maxValue = Math.max(...monthlyLeadSeries, 0);
    if (maxValue <= 25) return Math.max(20, Math.ceil(maxValue / 5) * 5);
    if (maxValue <= 100) return Math.ceil(maxValue / 10) * 10;
    if (maxValue <= 500) return Math.ceil(maxValue / 50) * 50;
    return Math.ceil(maxValue / 500) * 500;
  }, [monthlyLeadSeries]);
  const chartLeadChartMax = useMemo(() => {
    const maxValue = Math.max(...chartMonthlyLeadSeries, 0);
    if (maxValue <= 25) return Math.max(20, Math.ceil(maxValue / 5) * 5);
    if (maxValue <= 100) return Math.ceil(maxValue / 10) * 10;
    if (maxValue <= 500) return Math.ceil(maxValue / 50) * 50;
    return Math.ceil(maxValue / 500) * 500;
  }, [chartMonthlyLeadSeries]);

  const funnelBaseRows = [
    { label: "Content Views", value: isAllSelection ? numFmt(allTotalViews) : numFmt(displayMonth?.total_views ?? null), raw: isAllSelection ? allTotalViews : n(displayMonth?.total_views), color: "bg-[#f5a332]" },
    { label: "Total Followers", value: numFmt(rowTtlFollowers(isAllSelection ? fullPeriodEnd : displayMonth)), raw: n(rowTtlFollowers(isAllSelection ? fullPeriodEnd : displayMonth) ?? 0), color: "bg-[#2f66e5]" },
    { label: "Sessions", value: isAllSelection ? numFmt(allTotalSessions) : numFmt(displayMonth?.website_traffic ?? null), raw: isAllSelection ? allTotalSessions : n(displayMonth?.website_traffic), color: "bg-[#75c3f7]" },
    { label: "New Leads", value: isAllSelection ? numFmt(allTotalNewLeads) : numFmt(displayNewLeads), raw: isAllSelection ? allTotalNewLeads : displayNewLeads, color: "bg-[#63d26d]" },
    { label: "Revenue", value: isAllSelection ? $fmt(allDirectRevenue) : $fmt(displayMonth?.direct_booking_revenue ?? null), raw: isAllSelection ? allDirectRevenue : n(displayMonth?.direct_booking_revenue), color: "bg-[#b260f4]" },
  ];
  const funnelWidths = ["100%", "78%", "55%", "34%", "14%"];
  const funnelRows = funnelBaseRows.map((row, index) => ({ ...row, width: funnelWidths[index] ?? "100%" }));
  const funnelTransitions = funnelBaseRows.slice(0, -1).map((row, index) => {
    const next = funnelBaseRows[index + 1];
    const ratio = row.raw > 0 && next.raw > 0 ? (next.raw / row.raw) * 100 : null;
    const destination = next.label.toLowerCase();
    return ratio !== null && Number.isFinite(ratio)
      ? `↓ ${ratio.toFixed(1)}% to ${destination} ↓`
      : `↓ ${destination} ↓`;
  });

  // ── helpers for audience card growth ───────────────────────────────────────
  // |pct| above 500 is a tiny-baseline sheet formula artifact (e.g. 142700%), not a real KPI
  function plausibleGrowthPct(pct: number | null): number | null {
    if (pct === null || !Number.isFinite(pct) || Math.abs(pct) > 500) return null;
    return pct;
  }
  function growthBadge(pct: number | null): string {
    if (pct === null) return "-";
    const arrow = pct >= 0 ? "▲" : "▼";
    return `${arrow} ${Math.abs(pct)}%`;
  }
  function netNewLabel(diff: number): string {
    return diff >= 0 ? `+${kFmt(diff)}` : `-${kFmt(Math.abs(diff))}`;
  }
  function badgeColor(pct: number | null, positiveColor: string): string {
    if (pct === null) return "text-slate-400 bg-[rgba(148,163,184,0.12)]";
    if (pct < 0) return "text-[#ef4444] bg-[rgba(239,68,68,0.10)]";
    return positiveColor;
  }

  // Pooja's rowTtlFollowers accessor + main's plausibleGrowthPct clamp (audit
  // fix that suppresses absurd >500% growth badges).
  const followerGrowthPct = plausibleGrowthPct(isAllSelection
    ? (() => {
        const s = rowTtlFollowers(fullPeriodStart), e = rowTtlFollowers(fullPeriodEnd);
        return s && e ? Math.round(((e - s) / s) * 100) : null;
      })()
    : latest?.follower_growth !== null ? Math.round(n(latest?.follower_growth) * 100) : null);
  const igGrowthPct = plausibleGrowthPct((isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) && (isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers)
    ? Math.round(((n(isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) - n(isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers)) / n(isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers)) * 100) : null);
  const fbGrowthPct = plausibleGrowthPct((isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) && (isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers)
    ? Math.round(((n(isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) - n(isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers)) / n(isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers)) * 100) : null);
  const tiktokGrowthPct = plausibleGrowthPct((isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) && (isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers)
    ? Math.round(((n(isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) - n(isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers)) / n(isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers)) * 100) : null);

  // Audience cards
  const audienceCards = [
    {
      label: "Total Followers", value: numFmt(rowTtlFollowers(isAllSelection ? fullPeriodEnd : latest)),
      netNew: windowNetNewFollowers !== null ? netNewLabel(windowNetNewFollowers) : "-",
      started: numFmt(rowTtlFollowers(isAllSelection ? fullPeriodStart : oldest)),
      growth: growthBadge(followerGrowthPct),
      badgeColor: badgeColor(followerGrowthPct, "text-[#2563eb] bg-[rgba(37,99,235,0.12)]"),
    },
    {
      label: "Instagram", value: numFmt((isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) ?? null),
      netNew: ((isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) !== null && (isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers) !== null) ? netNewLabel(n(isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) - n(isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers)) : "-",
      started: numFmt((isAllSelection ? fullPeriodStart?.ig_followers : oldest?.ig_followers) ?? null),
      growth: growthBadge(igGrowthPct),
      badgeColor: badgeColor(igGrowthPct, "text-[#7c3aed] bg-[rgba(124,58,237,0.12)]"),
    },
    {
      label: "Facebook", value: numFmt((isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) ?? null),
      netNew: ((isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) !== null && (isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers) !== null) ? netNewLabel(n(isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) - n(isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers)) : "-",
      started: numFmt((isAllSelection ? fullPeriodStart?.fb_followers : oldest?.fb_followers) ?? null),
      growth: growthBadge(fbGrowthPct),
      badgeColor: badgeColor(fbGrowthPct, "text-[#2563eb] bg-[rgba(37,99,235,0.12)]"),
    },
    {
      label: "TikTok", value: numFmt((isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) ?? null),
      netNew: ((isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) !== null && (isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers) !== null) ? netNewLabel(n(isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) - n(isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers)) : "-",
      started: numFmt((isAllSelection ? fullPeriodStart?.tiktok_followers : oldest?.tiktok_followers) ?? null),
      growth: growthBadge(tiktokGrowthPct),
      badgeColor: badgeColor(tiktokGrowthPct, "text-[#14b8a6] bg-[rgba(20,184,166,0.12)]"),
    },
  ];

  // Revenue cards
  const periodMetrics = isAllSelection ? allMetrics : metrics;
  const periodTotalRev = periodMetrics.reduce((s, m) => s + n(m.total_booking_revenue), 0);
  const periodTotalDirect = periodMetrics.reduce((s, m) => s + n(m.direct_booking_revenue), 0);
  const avgRev = periodMetrics.length > 0 ? periodTotalRev / periodMetrics.length : 0;
  const avgDirectPct = periodMetrics.length > 0
    ? periodMetrics.reduce((s, m) => s + n(m.direct_booking_split), 0) / periodMetrics.length : 0;
  const peakMonth = periodMetrics.reduce((best, m) => n(m.total_booking_revenue) > n(best.total_booking_revenue) ? m : best, periodMetrics[0] ?? {} as PerfMetric);

  const revenueCards = [
    { label: "Total Booking Revenue", value: $fmt(periodTotalRev), badge: "Period total", leftLabel: "Period Avg", leftValue: $fmt(avgRev), rightLabel: isAllSelection ? "Period End Month" : "Latest Month", rightValue: $fmt(latest?.total_booking_revenue ?? null) },
    { label: "Direct Booking Revenue", value: $fmt(periodTotalDirect), badge: `${Math.round(avgDirectPct * 100)}% avg split`, leftLabel: "Period Share", leftValue: pctFmt(avgDirectPct), rightLabel: isAllSelection ? "Period End Month" : "Latest Month", rightValue: $fmt(latest?.direct_booking_revenue ?? null) },
    { label: "Direct Split Avg", value: pctFmt(avgDirectPct), badge: `${monthShort(peakMonth?.month_year ?? "")} peak ${pctFmt(peakMonth?.direct_booking_split ?? null)}`, leftLabel: "Direct Revenue", leftValue: $fmt(periodTotalDirect), rightLabel: isAllSelection ? "Period End Month" : "Latest Month", rightValue: pctFmt(latest?.direct_booking_split ?? null) },
  ];

  // Summary stats
  const summaryStats = [
    { label: "Total Revenue", value: isAllSelection ? $fmt(allTotalRevenue) : $fmt(displayMonth?.total_booking_revenue ?? null), note: isAllSelection ? "Period total" : displayMonth ? monthLong(displayMonth.month_year) : "-" },
    { label: "Direct Revenue", value: isAllSelection ? $fmt(allDirectRevenue) : $fmt(displayMonth?.direct_booking_revenue ?? null), note: isAllSelection ? "Period total" : displayMonth ? monthLong(displayMonth.month_year) : "-" },
    { label: "Direct Split", value: isAllSelection ? pctFmt(allDirectSplitAvg) : pctFmt(displayMonth?.direct_booking_split ?? null), note: isAllSelection ? "Period avg split" : displayMonth ? monthLong(displayMonth.month_year) : "-" },
    { label: "New Leads", value: isAllSelection ? numFmt(allTotalNewLeads) : numFmt(displayNewLeads), note: isAllSelection ? "Period total" : displayMonth ? `As of ${monthLong(displayMonth.month_year)}` : "-" },
    { label: "New Followers", value: netNewFollowers !== null ? kFmt(netNewFollowers) : "-", note: isAllSelection ? "Period total" : latest ? monthLong(latest.month_year) : "-" },
    { label: "Views", value: isAllSelection ? numFmt(allTotalViews) : numFmt(displayMonth?.total_views ?? null), note: isAllSelection ? "Period total" : displayMonth ? monthLong(displayMonth.month_year) : "-" },
  ];

  // Lead cards
  const totalNewLeads = monthlyLeadSeries.reduce((sum, value) => sum + value, 0);
  const leadGrowthPct = displayMonth?.lead_growth !== null && displayMonth?.lead_growth !== undefined
    ? plausibleGrowthPct(Math.round(n(displayMonth.lead_growth) * 100))
    : null;
  const leadCards = [
    { label: "New Leads", value: isAllSelection ? numFmt(allTotalNewLeads) : numFmt(displayNewLeads), note: isAllSelection ? "Period total" : leadGrowthPct !== null ? `${leadGrowthPct >= 0 ? "↑" : "↓"} ${Math.abs(leadGrowthPct)}% growth` : "Latest month" },
    { label: "Total Pipeline", value: numFmt((isAllSelection ? fullPeriodEnd?.ttl_leads : latest?.ttl_leads) ?? null), note: isAllSelection ? "Period-end pipeline total" : latest ? `${monthLong(latest.month_year)} pipeline total` : "-" },
    { label: "Period New Leads", value: isAllSelection ? numFmt(allTotalNewLeads) : kFmt(totalNewLeads), note: isAllSelection ? `Across ${allMetrics.length} months` : `Across ${metrics.length} months` },
  ];

  // Traffic
  const totalSessions = periodMetrics.reduce((s, m) => s + n(m.website_traffic), 0);
  const totalAdSpend = periodMetrics.reduce((s, m) => s + n(m.ad_spend), 0);
  const peakTrafficMonth = periodMetrics.reduce((best, m) => n(m.website_traffic) > n(best.website_traffic) ? m : best, periodMetrics[0] ?? {} as PerfMetric);

  // Views for latest month
  const totalViewsDisplay = isAllSelection ? allTotalViews : n(latest?.total_views);
  const igViewsDisplay = isAllSelection ? allIgViews : n(latest?.ig_views);
  const fbViewsDisplay = isAllSelection ? allFbViews : n(latest?.fb_views);
  const tiktokViewsDisplay = isAllSelection ? allTiktokViews : n(latest?.tiktok_views);
  const igPct = totalViewsDisplay > 0 ? Math.round((igViewsDisplay / totalViewsDisplay) * 100) : 0;
  const fbPct = totalViewsDisplay > 0 ? Math.round((fbViewsDisplay / totalViewsDisplay) * 100) : 0;
  const tiktokPct = totalViewsDisplay > 0 ? Math.round((tiktokViewsDisplay / totalViewsDisplay) * 100) : 0;
  // Real follower counts only - the white slice stroke keeps tiny slices visible without inflating their values
  const donutSeries = [
    n((isAllSelection ? fullPeriodEnd?.ig_followers : latest?.ig_followers) ?? null),
    n((isAllSelection ? fullPeriodEnd?.fb_followers : latest?.fb_followers) ?? null),
    n((isAllSelection ? fullPeriodEnd?.tiktok_followers : latest?.tiktok_followers) ?? null),
  ];

  const $kFmt = (v: number) => exactCurrencyFmt(v);

  if (loading) return <DashboardSkeleton variant="metrics" />;

  if (fetchErr) {
    return (
      <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-slate-500">
        <p className="text-[15px]">Could not load performance data for {clientName}.</p>
        <p className="text-[12px] text-slate-400">{fetchErr}</p>
        <button
          type="button"
          onClick={() => setFetchAttempt(a => a + 1)}
          className="rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2 text-[13px] font-semibold text-slate-700 transition hover:border-[rgba(47,102,229,0.3)]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (metrics.length === 0) {
    return (
      <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-slate-500">
        <p className="text-[15px]">No performance data found for {clientName}.</p>
      </div>
    );
  }

  return (
    <div
      className="relative min-h-full overflow-y-auto"
      style={{
        background: `
          radial-gradient(circle at top right, rgba(47, 102, 229, 0.12), transparent 32%),
          radial-gradient(circle at bottom left, rgba(191, 90, 242, 0.09), transparent 28%),
          radial-gradient(circle at 72% 76%, rgba(255, 159, 10, 0.07), transparent 24%),
          #eef4fd
        `,
      }}
    >
      <div className="relative z-10 mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-[38px] lg:px-[72px] xl:px-[88px]">

        {/* Header */}
        <header className="mb-8 pt-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
                  {clientName} · Performance
                </h1>
                <SyncBadge lastSyncedAt={lastSyncedAt} />
              </div>
              <div className="mt-2">
                <span className="inline-flex items-center rounded-full bg-[rgba(47,102,229,0.1)] px-3 py-1 text-[13px] font-semibold tracking-[-0.01em] text-[var(--brand)]">
                  {comparisonLabel}
                </span>
              </div>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Breakdown</span>
                <select
                  value={selectedBreakdown}
                  onChange={e => setSelectedBreakdown(e.target.value)}
                  className="w-full min-w-0 sm:min-w-[180px] rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                >
                  {["Month over Month", "3 Months Comparison"].map(option => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Month</span>
                <div ref={monthPickerRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setMonthPickerOpen(open => !open)}
                    className="relative w-full min-w-0 sm:min-w-[150px] rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 text-center text-[13px] font-semibold text-slate-700 outline-none transition hover:border-[rgba(47,102,229,0.3)]"
                  >
                    <span className="block truncate pr-6">{selectedMonth}</span>
                    <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[14px] leading-none text-slate-500">⌄</span>
                  </button>
                  {monthPickerOpen ? (
                    <div className="absolute left-0 sm:left-auto sm:right-0 top-[calc(100%+10px)] z-30 w-[252px] max-w-[calc(100vw-2rem)] rounded-[24px] border border-[rgba(47,102,229,0.14)] bg-white p-3 shadow-[0_18px_40px_rgba(15,23,42,0.12)]">
                      <div className="mb-3 flex items-center gap-2">
                        {availableYears.map(year => (
                          <button
                            key={year}
                            type="button"
                            onClick={() => setPickerYear(year)}
                            className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition ${
                              pickerYear === year
                                ? "bg-[#2f66e5] text-white shadow-[inset_0_0_0_1px_rgba(15,23,42,0.08)]"
                                : "bg-[rgba(241,245,249,0.9)] text-slate-600 hover:bg-[rgba(226,232,240,0.95)]"
                            }`}
                          >
                            {year}
                          </button>
                        ))}
                      </div>
                      {pickerYear === "All" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMonth("All");
                            setMonthPickerOpen(false);
                          }}
                          className={`w-full rounded-[18px] border px-4 py-3 text-left text-[14px] font-semibold transition ${
                            selectedMonth === "All"
                              ? "border-[rgba(47,102,229,0.2)] bg-[rgba(47,102,229,0.08)] text-[var(--brand)]"
                              : "border-[rgba(226,232,240,0.9)] bg-white text-slate-700 hover:border-[rgba(47,102,229,0.2)]"
                          }`}
                        >
                          All
                        </button>
                      ) : (
                        <div className="grid grid-cols-4 gap-1.5">
                          {CALENDAR_MONTHS.map(month => {
                            const monthValue = `${month.long} ${pickerYear}`;
                            const isAvailable = availableMonthMap.has(monthValue);
                            const isSelected = selectedMonth === monthValue;
                            return (
                              <button
                                key={`${pickerYear}-${month.value}`}
                                type="button"
                                disabled={!isAvailable}
                                onClick={() => {
                                  setSelectedMonth(monthValue);
                                  setMonthPickerOpen(false);
                                }}
                                className={`rounded-[14px] border px-0 py-3 text-center text-[13px] font-semibold transition ${
                                  isSelected
                                    ? "border-[#1f5ed9] bg-[#2f66e5] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]"
                                    : isAvailable
                                      ? "border-transparent bg-white text-slate-800 hover:border-[rgba(47,102,229,0.2)] hover:bg-[rgba(239,246,255,0.8)]"
                                      : "cursor-not-allowed border-[rgba(226,232,240,0.7)] bg-[rgba(248,250,252,0.95)] text-slate-300"
                                }`}
                              >
                                {month.short}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Summary stats */}
        <Surface className="mb-10 overflow-hidden rounded-[32px] border-[rgba(211,223,244,0.92)] shadow-[0_10px_24px_rgba(15,23,42,0.04)]">
          <div className="grid md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {summaryStats.map((item, index) => (
              <div key={item.label} className={`flex min-h-[136px] flex-col justify-center px-5 py-6 text-center ${index > 0 ? "border-t border-[rgba(211,223,244,0.92)] xl:border-l xl:border-t-0 md:[&:nth-child(n+3)]:border-t" : ""}`}>
                <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{item.label}</div>
                <div className="mt-4 text-[clamp(18px,1.3vw,24px)] font-semibold leading-none tracking-[-0.03em] text-slate-900">{item.value}</div>
                <div className="mt-4 text-[12px] font-semibold tracking-[-0.01em] text-slate-500">{item.note}</div>
              </div>
            ))}
          </div>
        </Surface>

        {/* 01 Full Funnel */}
        <section className="mb-8">
          <SectionRail number="01" title="Full Funnel Summary" accent="bg-[#2f66e5]" />
          <div className="grid gap-3 lg:grid-cols-2">
            <Surface className="rounded-[28px] px-5 pb-9 pt-9 sm:px-9">
              <h2 className="text-[22px] font-bold tracking-[-0.03em] text-slate-900">Conversion Funnel</h2>
              <div className="mt-10 space-y-6">
                {funnelRows.map((row, index) => (
                  <div key={row.label}>
                    <div className="grid items-center gap-2 sm:gap-4 grid-cols-[88px_1fr_minmax(64px,auto)] sm:grid-cols-[160px_1fr_minmax(80px,auto)]">
                      <div className="text-right text-[13px] font-semibold text-slate-500">{row.label}</div>
                      <div className="h-[10px] overflow-hidden rounded-full bg-[rgba(148,163,184,0.14)] shadow-[inset_0_0_0_1px_rgba(148,163,184,0.08)]">
                        <div className={`h-full rounded-full ${row.color}`} style={{ width: row.width }} />
                      </div>
                      <div className={`text-right text-[14px] font-semibold ${index === funnelRows.length - 1 ? "text-[#63d26d]" : "text-slate-500"}`}>{row.value}</div>
                    </div>
                    {index < funnelRows.length - 1 && (
                      <div className="pb-1 pt-3 text-center text-[12px] font-semibold text-slate-400">
                        {funnelTransitions[index]}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Surface>

            {/* Key Takeaways */}
            <div className="rounded-[28px] border border-[rgba(41,151,255,0.2)] bg-[linear-gradient(145deg,rgba(41,151,255,0.12)_0%,rgba(191,90,242,0.08)_100%)] px-9 pb-8 pt-8 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
              <h2 className="text-[22px] font-bold tracking-[-0.03em] text-slate-900">Key Takeaways</h2>
              <div className="mt-4">
                {[
                  isAllSelection
                    ? allTotalViews > 0 ? `The full period delivered ${numFmt(allTotalViews)} total content views across all platforms.` : null
                    : latest?.total_views ? `${monthLong(latest.month_year)} delivered ${numFmt(latest.total_views)} total content views across all platforms.` : null,
                  netNewFollowers !== null && netNewFollowers > 0 ? `Social following grew by ${kFmt(netNewFollowers)} net new followers ${isAllSelection ? "across the full period" : "in the latest month"}.` : null,
                  isAllSelection
                    ? allTotalNewLeads ? `${numFmt(allTotalNewLeads)} new leads were generated across the full period.` : null
                    : displayNewLeads ? `${numFmt(displayNewLeads)} new leads generated in ${monthLong(latest.month_year)}.` : null,
                  (isAllSelection ? allAdSpend : totalAdSpend) > 0 ? `Total ad spend for the period was ${$fmt(isAllSelection ? allAdSpend : totalAdSpend)}.` : null,
                  (isAllSelection ? allDirectRevenue : periodTotalDirect) > 0 ? `Direct booking revenue totalled ${$fmt(isAllSelection ? allDirectRevenue : periodTotalDirect)} - ${Math.round((isAllSelection ? allDirectSplitAvg : avgDirectPct) * 100)}% average direct split.` : null,
                  peakMonth?.month_year ? `${monthLong(peakMonth.month_year)} was the top revenue month at ${$fmt(peakMonth.total_booking_revenue)}.` : null,
                ].filter(Boolean).map((item, i) => (
                  <div key={i} className="border-b border-[rgba(211,223,244,0.92)] py-4 text-[14px] font-medium leading-[1.5] text-slate-500 last:border-b-0">
                    {item}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 02 Awareness */}
        <section className="mb-8">
          <SectionRail number="02" title="Awareness" accent="bg-[#ff9f0a]" />
          <div className="space-y-[12px]">
            <div className="grid gap-[12px] xl:grid-cols-[1.65fr_1fr]">
              <Surface className="rounded-[28px] px-6 pb-6 pt-6">
                <div className="text-[13px] font-bold uppercase tracking-[0.04em] text-slate-400">Total Content Views</div>
                <div className="mt-2 text-[clamp(42px,6vw,72px)] font-medium leading-none tracking-[-0.05em] text-slate-900">{numFmt(totalViewsDisplay)}</div>
                <div className="mt-3 text-[15px] font-medium tracking-[-0.01em] text-slate-500">
                  {isAllSelection ? "Across all platforms, period total" : `Across all platforms, ${latest ? monthLong(latest.month_year) : "-"}`}
                </div>

                <div className="mt-6 space-y-4">
                  {[
                    { label: "Instagram", pct: igPct, color: "bg-[#2f66e5]" },
                    { label: "Facebook", pct: fbPct, color: "bg-[#f5a332]" },
                    { label: "TikTok", pct: tiktokPct, color: "bg-[#75c3f7]" },
                  ].map((item) => (
                    <div key={item.label}>
                      <div className="mb-1.5 flex items-center justify-between text-[12px] font-bold text-slate-400">
                        <span>{item.label}</span>
                        <span>{item.pct}%</span>
                      </div>
                      <div className="h-[5px] overflow-hidden rounded-full bg-[rgba(148,163,184,0.14)] shadow-[inset_0_0_0_1px_rgba(148,163,184,0.08)]">
                        <div className={`h-full rounded-full ${item.color}`} style={{ width: `${item.pct}%` }} />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <span className="inline-flex rounded-full bg-[rgba(255,159,10,0.14)] px-3 py-1 text-[12px] font-semibold text-[#f5a332]">
                    {isAllSelection ? `Period total ${numFmt(totalViewsDisplay)}` : latest ? `${monthShort(latest.month_year)} current ${numFmt(latest.total_views)}` : "Current month"}
                  </span>
                  <span className="text-[13px] font-medium text-slate-400">{isAllSelection ? "Full-period visibility" : "Current month visibility"}</span>
                </div>
              </Surface>

              <div className="space-y-[12px]">
                <Surface className="rounded-[28px] px-6 py-5">
                  <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">IG Views</div>
                  <div className="mt-2.5 text-[22px] font-medium leading-none tracking-[-0.03em] text-slate-900">{numFmt(igViewsDisplay)}</div>
                  <div className="mt-3">
                    <span className="inline-flex rounded-full bg-[rgba(41,151,255,0.15)] px-[9px] py-[3px] text-[12px] font-semibold text-[#2997ff]">{igPct}% of total</span>
                  </div>
                </Surface>
                <Surface className="rounded-[28px] px-6 py-5">
                  <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">FB Views</div>
                  <div className="mt-2.5 text-[22px] font-medium leading-none tracking-[-0.03em] text-slate-900">{numFmt(fbViewsDisplay)}</div>
                  <div className="mt-3">
                    <span className="inline-flex rounded-full bg-[rgba(255,159,10,0.15)] px-[9px] py-[3px] text-[12px] font-semibold text-[#ff9f0a]">{fbPct}% of total</span>
                  </div>
                </Surface>
                <Surface className="rounded-[28px] px-6 py-5">
                  <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">TikTok Views</div>
                  <div className="mt-2.5 text-[22px] font-medium leading-none tracking-[-0.03em] text-slate-900">{numFmt(tiktokViewsDisplay)}</div>
                  <div className="mt-3 text-[13px] font-semibold text-slate-500">{isAllSelection ? "Period total" : latest ? `${monthLong(latest.month_year)} current` : "-"}</div>
                </Surface>
              </div>
            </div>

            <Surface className="rounded-[28px] px-6 pb-6 pt-6">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Monthly Content Views</div>
              <div className="mt-1 text-[12px] font-medium text-slate-500">Platform breakdown · {isAllSelection ? "full period" : latest ? monthLong(latest.month_year) : "Selected period"}</div>
              <BarChart
                series={[
                  { name: "Instagram", data: chartMetrics.map(m => n(m.ig_views)) },
                  { name: "Facebook", data: chartMetrics.map(m => n(m.fb_views)) },
                  { name: "TikTok", data: chartMetrics.map(m => n(m.tiktok_views)) },
                ]}
                categories={chartMonthLabelsShort}
                colors={[CHART_BLUE, "#f1b34d", "#5abf84"]}
                yFormatter={kFmt}
                height={240}
                showLegend
                tooltipFormatter={exactNumFmt}
              />
            </Surface>
          </div>
        </section>

        {/* 03 Audience */}
        <section className="mb-8">
          <SectionRail number="03" title="Audience" accent="bg-[#2f66e5]" />
          <div className="grid gap-[12px] md:grid-cols-2 xl:grid-cols-4">
            {audienceCards.map(item => (
              <Surface key={item.label} className="min-h-[178px] rounded-[28px] px-6 pb-[22px] pt-[22px]">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">{item.label}</div>
                <div className="mt-[3px] text-[10px] font-bold tracking-[0.02em] text-[#a3b1c6]">{isAllSelection ? "Period end total" : latest ? monthLong(latest.month_year) : ""}</div>
                <div className="mt-4 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{item.value}</div>
                <span className={`mt-2 inline-flex rounded-full px-2.5 py-1 text-[12px] font-semibold ${item.badgeColor}`}>{item.growth}</span>
                <div className="my-3 h-px bg-[rgba(211,223,244,0.92)]" />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-bold text-slate-400">Started</div>
                    <div className="mt-1 text-[15px] font-semibold text-slate-500">{item.started}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] font-bold text-slate-400">Net New</div>
                    <div className="mt-1 text-[15px] font-semibold text-[#63d26d]">{item.netNew}</div>
                  </div>
                </div>
              </Surface>
            ))}
          </div>
          <div className="mt-[12px] grid gap-[12px] lg:grid-cols-2">
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Follower Growth</div>
              <div className="mt-1 text-[12px] font-normal text-slate-500">Monthly cumulative · all platforms</div>
              <BarChart
                series={[
                  { name: "Instagram", data: chartMetrics.map(m => n(m.ig_followers)) },
                  { name: "Facebook", data: chartMetrics.map(m => n(m.fb_followers)) },
                  { name: "TikTok", data: chartMetrics.map(m => n(m.tiktok_followers)) },
                ]}
                categories={chartMonthLabelsShort}
                colors={[CHART_BLUE, "#f1b34d", "#5abf84"]}
                yFormatter={kFmt}
                height={250}
                showLegend
                tooltipFormatter={exactNumFmt}
              />
            </Surface>
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Platform Distribution</div>
              <div className="mt-1 text-[12px] font-normal text-slate-500">{isAllSelection ? "Period-end snapshot" : latest ? `${monthLong(latest.month_year)} snapshot` : ""}</div>
              <DonutChart
                series={donutSeries}
                labels={["Instagram", "Facebook", "TikTok"]}
                colors={[CHART_BLUE, "#f1b34d", "#5abf84"]}
                centerLabel={isAllSelection ? "Period-end Followers" : latest ? monthShort(latest.month_year) + " Followers" : "Followers"}
                centerValue={numFmt((isAllSelection ? fullPeriodEnd?.ttl_followers : latest?.ttl_followers) ?? null)}
                height={310}
                showLegend
              />
            </Surface>
          </div>
        </section>

        {/* 04 Lead Generation */}
        <section className="mb-8">
          <SectionRail number="04" title="Lead Generation" accent="bg-[#63d26d]" />
          <div className="grid gap-[12px] lg:grid-cols-3">
            {leadCards.map(item => (
              <Surface key={item.label} className="rounded-[28px] px-6 pb-5 pt-5">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">{item.label}</div>
                <div className="mt-2.5 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{item.value}</div>
                <div className="mt-2.5 inline-flex rounded-full bg-[rgba(99,210,109,0.16)] px-[9px] py-[3px] text-[12px] font-semibold text-[#63d26d]">{item.note}</div>
              </Surface>
            ))}
          </div>
          <div className="mt-[12px] grid gap-[12px] lg:grid-cols-2">
            <Surface className="rounded-[28px] px-7 pb-4 pt-7">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">New Leads per Month</div>
              <div className="mt-1 text-[12px] font-normal text-slate-500">{isAllSelection ? `Full period · ${numFmt(allTotalNewLeads)} leads` : latest ? `${monthLong(latest.month_year)} · ${numFmt(displayNewLeads)} leads` : ""}</div>
              <BarChart
                series={[{ name: "New Leads", data: chartMonthlyLeadSeries }]}
                categories={chartMonthLabelsShort}
                colors={["#f1b34d"]}
                height={230}
                yMin={0}
                yMax={chartLeadChartMax}
                tooltipFormatter={exactNumFmt}
              />
            </Surface>
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Pipeline Growth</div>
              <div className="mt-1 text-[12px] font-normal text-slate-500">Cumulative leads · {numFmt((isAllSelection ? fullPeriodStart?.ttl_leads : oldest?.ttl_leads) ?? null)} → {numFmt((isAllSelection ? fullPeriodEnd?.ttl_leads : latest?.ttl_leads) ?? null)}</div>
              <LineChart
                series={[{ name: "Pipeline", data: chartMetrics.map(m => n(m.ttl_leads)) }]}
                categories={chartMonthLabelsShort}
                colors={["#56b983"]}
                tooltipFormatter={exactNumFmt}
              />
            </Surface>
          </div>
        </section>

        {/* 05 Website Traffic */}
        <section className="mb-8">
          <SectionRail number="05" title="Website Traffic" accent="bg-[#75c3f7]" />
          <div className="grid gap-[12px] lg:grid-cols-[1fr_2fr]">
            <div className="space-y-3">
              <Surface className="rounded-[28px] px-6 pb-5 pt-5">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">Total Sessions</div>
                <div className="mt-2.5 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{kFmt(totalSessions)}</div>
                <div className="mt-2.5 text-[13px] font-semibold text-slate-400">Period total</div>
              </Surface>
              <Surface className="rounded-[28px] px-6 pb-5 pt-5">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">{peakTrafficMonth?.month_year ? monthShort(peakTrafficMonth.month_year) + " Peak" : "Peak Month"}</div>
                <div className="mt-2.5 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{numFmt(peakTrafficMonth?.website_traffic ?? null)}</div>
                <div className="mt-2.5 inline-flex rounded-full bg-[rgba(99,210,109,0.16)] px-[9px] py-[3px] text-[12px] font-semibold text-[#63d26d]">Highest month</div>
              </Surface>
              <Surface className="rounded-[28px] px-6 pb-5 pt-5">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">Total Ad Spend</div>
                <div className="mt-2.5 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{totalAdSpend > 0 ? $fmt(totalAdSpend) : "-"}</div>
                <div className="mt-2.5 text-[13px] font-semibold text-slate-400">Full selected period</div>
              </Surface>
            </div>
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[16px] font-semibold tracking-[-0.02em] text-slate-900">Traffic Trend</div>
              <div className="mt-1 text-[12px] font-normal text-slate-500">Monthly sessions · {monthLabelsLong.join(" – ")}</div>
              <LineChart
                series={[{ name: "Sessions", data: chartMetrics.map(m => n(m.website_traffic)) }]}
                categories={chartMonthLabelsShort}
                colors={[CHART_BLUE]}
                yFormatter={kFmt}
                tooltipFormatter={exactNumFmt}
              />
            </Surface>
          </div>
        </section>

        {/* 06 Revenue & Bookings */}
        <section>
          <SectionRail number="06" title="Revenue & Bookings" accent="bg-[#b260f4]" />
          <div className="grid gap-[12px] lg:grid-cols-3">
            {revenueCards.map(item => (
              <Surface key={item.label} className="rounded-[28px] px-6 pb-5 pt-5">
                <div className="text-[12px] font-bold uppercase tracking-[0.04em] text-slate-400">{item.label}</div>
                <div className="mt-3 text-[29px] font-medium leading-none tracking-[-0.03em] text-slate-900">{item.value}</div>
                <div className="mt-3 inline-flex rounded-full bg-[rgba(99,210,109,0.16)] px-[9px] py-[3px] text-[12px] font-semibold text-[#63d26d]">{item.badge}</div>
                <div className="my-3 h-px bg-[rgba(211,223,244,0.92)]" />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-bold text-slate-400">{item.leftLabel}</div>
                    <div className="mt-1 text-[15px] font-semibold text-slate-500">{item.leftValue}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] font-bold text-slate-400">{item.rightLabel}</div>
                    <div className="mt-1 text-[15px] font-semibold text-slate-500">{item.rightValue}</div>
                  </div>
                </div>
              </Surface>
            ))}
          </div>
          <div className="mt-[12px] grid gap-[12px] lg:grid-cols-2">
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[15px] font-extrabold text-slate-900">Total vs Direct Revenue</div>
              <div className="mt-1 text-[12px] font-medium text-slate-500">{peakMonth?.month_year ? `${monthLong(peakMonth.month_year)} peak · ${$fmt(peakMonth.total_booking_revenue)}` : ""}</div>
              <LineChart
                series={[
                  { name: "Total Revenue", data: chartMetrics.map(m => n(m.total_booking_revenue)) },
                  { name: "Direct Revenue", data: chartMetrics.map(m => n(m.direct_booking_revenue)) },
                ]}
                categories={chartMonthLabelsShort}
                colors={[CHART_BLUE, "#7c4df3"]}
                yFormatter={$kFmt}
                dashed={[false, true]}
                showLegend
                tooltipFormatter={exactCurrencyFmt}
              />
            </Surface>
            <Surface className="rounded-[28px] px-7 pb-6 pt-7">
              <div className="text-[15px] font-extrabold text-slate-900">Direct Booking Split</div>
              <div className="mt-1 text-[12px] font-medium text-slate-500">Monthly % · direct bookings</div>
              <BarChart
                series={[{ name: "Direct %", data: chartMetrics.map(m => Math.round(n(m.direct_booking_split) * 100)) }]}
                categories={chartMonthLabelsShort}
                colors={[CHART_BLUE]}
                yFormatter={v => `${v}%`}
                height={250}
                tooltipFormatter={v => `${exactNumFmt(v)}%`}
              />
            </Surface>
          </div>
          <Surface className="mt-[12px] rounded-[28px] px-7 pb-6 pt-7">
            <div className="text-[15px] font-extrabold text-slate-900">Monthly Revenue Performance</div>
            <div className="mt-1 text-[12px] font-medium text-slate-500">Total revenue, direct booking revenue, and last year&apos;s revenue compared</div>
            <LineChart
              series={[
                { name: "Total Revenue", data: allMetrics.map(m => n(m.total_booking_revenue)) },
                { name: "Direct Revenue", data: allMetrics.map(m => n(m.direct_booking_revenue)) },
                { name: "LY Revenue", data: allMetrics.map(m => n(m.ly_total_booking_revenue)) },
              ]}
              categories={allMonthLabelsShort}
              colors={[CHART_BLUE, "#8a56f0", "#b7bdc9"]}
              yFormatter={$kFmt}
              dashed={[false, false, true]}
              height={260}
              showLegend
              tooltipFormatter={exactCurrencyFmt}
            />
          </Surface>
        </section>

      </div>
    </div>
  );
}
