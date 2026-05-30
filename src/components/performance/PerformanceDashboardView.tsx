"use client";

import { useMemo, useState, useEffect } from "react";
import dynamic from "next/dynamic";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

type Series = { name: string; data: number[] }[];

const chartBase = (
  type: NonNullable<ApexCharts.ApexChart["type"]>
): ApexCharts.ApexOptions => ({
  chart: {
    type,
    toolbar: { show: false },
    fontFamily: "inherit",
    animations: { enabled: false },
    background: "transparent",
  },
  dataLabels: { enabled: false },
  grid: {
    show: true,
    borderColor: "#e2e8f0",
    strokeDashArray: 0,
    xaxis: { lines: { show: false } },
    yaxis: { lines: { show: true } },
    padding: { left: 10, right: 14, top: 8, bottom: 0 },
  },
  tooltip: { theme: "light" },
  xaxis: {
    axisBorder: { show: true, color: "#e2e8f0" },
    axisTicks: { show: true, color: "#e2e8f0" },
    labels: {
      style: { fontSize: "12px", colors: "#64748b", fontWeight: "700" },
      offsetY: 6,
    },
  },
  yaxis: {
    labels: {
      style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" },
    },
  },
});

const revenueAxisLabel = {
  fontSize: "12px",
  colors: "#94a3b8",
  fontWeight: 700,
} as const;

const CHART_BLUE = "#2f66e5";
const CHART_BLUE_DARK = "#2558cf";

// ── data ──────────────────────────────────────────────────────────────────
const summaryStats = [
  { label: "Total Revenue", value: "$264.8K", note: "April 2026" },
  { label: "Direct Revenue", value: "$73.1K", note: "April 2026" },
  { label: "Direct Split", value: "28%", note: "April 2026" },
  { label: "New Leads", value: "196", note: "As of April 2026" },
  { label: "New Followers", value: "615", note: "April 2026" },
  { label: "Views", value: "318.6K", note: "April 2026" },
];

const funnelRows = [
  { label: "Content Views", value: "318.6K", width: "100%", color: "bg-[#f5a332]" },
  { label: "Total Followers", value: "7.4K", width: "78%", color: "bg-[#2f66e5]" },
  { label: "Sessions", value: "4.3K", width: "55%", color: "bg-[#75c3f7]" },
  { label: "New Leads", value: "196", width: "34%", color: "bg-[#63d26d]" },
  { label: "Revenue", value: "$73.1K", width: "14%", color: "bg-[#b260f4]" },
];

const takeaways = [
  "April 2026 delivered the strongest visibility with 318,640 total views.",
  "Social following grew from 6,280 to 7,410, adding 1,130 net new followers.",
  "The selected range generated 465 new leads with an average cost per lead of $18.77.",
  "Website traffic totaled 11,063 sessions while ad spend reached $8,802.",
  "Direct booking revenue totaled $179,220, representing a 27% direct split.",
  "April 2026 was the top revenue month at $264,780.",
];

const audienceCards = [
  { label: "Total Followers", sub: "(April 2026)", value: "7,410", badge: "▲ 18%", footerA: "Started", footerB: "Net New", valueA: "6,280", valueB: "+1,130", badgeColor: "text-[#2563eb] bg-[rgba(37,99,235,0.12)]" },
  { label: "Instagram", sub: "(April 2026)", value: "4,890", badge: "▲ 16%", footerA: "Start", footerB: "Net New", valueA: "4,200", valueB: "+690", badgeColor: "text-[#7c3aed] bg-[rgba(124,58,237,0.12)]" },
  { label: "Facebook", sub: "(April 2026)", value: "2,230", badge: "▲ 17%", footerA: "Start", footerB: "Net New", valueA: "1,900", valueB: "+330", badgeColor: "text-[#2563eb] bg-[rgba(37,99,235,0.12)]" },
  { label: "TikTok", sub: "(April 2026)", value: "290", badge: "▲ 61%", footerA: "Started", footerB: "Net New", valueA: "180", valueB: "+110", badgeColor: "text-[#14b8a6] bg-[rgba(20,184,166,0.12)]" },
];

const leadCards = [
  { label: "New Leads", value: "465", note: "↑ 20% growth" },
  { label: "Total Pipeline", value: "1189", note: "April 2026 pipeline total" },
  { label: "Current Lead", value: "196", note: "▲ 69%" },
];

const revenueCards = [
  { label: "Total Booking Revenue", value: "$675.5K", badge: "Period total", leftLabel: "Period Avg", leftValue: "$225.2K", rightLabel: "Current Month", rightValue: "$264.8K" },
  { label: "Direct Booking Revenue", value: "$179.2K", badge: "27% direct split", leftLabel: "Period Share", leftValue: "27%", rightLabel: "Current Month", rightValue: "$73.1K" },
  { label: "Direct Split Avg", value: "26%", badge: "Apr peak 28%", leftLabel: "Direct Revenue", leftValue: "$179.2K", rightLabel: "Current Month", rightValue: "28%" },
];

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

// ── chart helpers ──────────────────────────────────────────────────────────
function BarChart({ series, categories, colors, height = 160, yFormatter }: {
  series: Series;
  categories: string[];
  colors: string[];
  height?: number;
  yFormatter?: (v: number) => string;
}) {
  const options: ApexCharts.ApexOptions = {
    ...chartBase("bar"),
    plotOptions: { bar: { borderRadius: 8, borderRadiusApplication: "end", columnWidth: "58%" } },
    colors,
    xaxis: { ...(chartBase("bar").xaxis as object), categories },
    yaxis: {
      labels: {
        style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" },
        formatter: yFormatter ?? ((v) => String(v)),
      },
    },
    legend: { show: false },
  };
  return <Chart type="bar" options={options} series={series} height={height} width="100%" />;
}

function LineAreaChart({ series, categories, colors, height = 160, yFormatter, curve = "smooth", markers = true }: {
  series: Series;
  categories: string[];
  colors: string[];
  height?: number;
  yFormatter?: (v: number) => string;
  curve?: "smooth" | "straight" | "stepline";
  markers?: boolean;
}) {
  const options: ApexCharts.ApexOptions = {
    ...chartBase("line"),
    stroke: { curve, width: 3.25, lineCap: "round" },
    markers: {
      size: markers ? 4.5 : 0,
      strokeWidth: 3,
      strokeColors: "#ffffff",
      hover: { size: markers ? 6 : 0 },
    },
    colors,
    xaxis: { ...(chartBase("line").xaxis as object), categories },
    yaxis: {
      labels: {
        style: { fontSize: "12px", colors: "#94a3b8", fontWeight: "700" },
        formatter: yFormatter ?? ((v) => String(v)),
      },
    },
    legend: { show: false },
  };
  return <Chart type="line" options={options} series={series} height={height} width="100%" />;
}

function TrafficTrendChart() {
  const options: ApexCharts.ApexOptions = {
    chart: {
      type: "line",
      toolbar: { show: false },
      fontFamily: "inherit",
      animations: { enabled: false },
      background: "transparent",
    },
    dataLabels: { enabled: false },
    stroke: {
      curve: "smooth",
      width: 4,
      lineCap: "round",
    },
    colors: [CHART_BLUE],
    markers: {
      size: 5.5,
      strokeWidth: 3,
      strokeColors: "#ffffff",
      hover: { size: 6.5 },
    },
    grid: {
      show: true,
      borderColor: "#e2e8f0",
      strokeDashArray: 0,
      xaxis: { lines: { show: false } },
      yaxis: { lines: { show: true } },
      padding: { left: 10, right: 12, top: 6, bottom: 0 },
    },
    legend: { show: false },
    tooltip: { theme: "light" },
    xaxis: {
      categories: ["Feb '26", "Mar '26", "Apr '26"],
      axisBorder: { show: true, color: "#e2e8f0" },
      axisTicks: { show: true, color: "#e2e8f0" },
      labels: {
        style: {
          fontSize: "12px",
          colors: "#64748b",
          fontWeight: 700,
        },
        offsetY: 6,
      },
    },
    yaxis: {
      min: 3000,
      max: 4400,
      tickAmount: 7,
      labels: {
        style: {
          fontSize: "12px",
          colors: "#94a3b8",
          fontWeight: 700,
        },
        formatter: (value) => `${(value / 1000).toFixed(1)}K`,
      },
    },
  };

  return (
    <Chart
      type="line"
      options={options}
      series={[{ name: "Sessions", data: [3100, 3660, 4288] }]}
      height={250}
      width="100%"
    />
  );
}

function RevenueComparisonChart() {
  const options: ApexCharts.ApexOptions = {
    chart: {
      type: "line",
      toolbar: { show: false },
      fontFamily: "inherit",
      animations: { enabled: false },
      background: "transparent",
    },
    dataLabels: { enabled: false },
    stroke: {
      curve: "smooth",
      width: [3.5, 3.5],
      dashArray: [0, 8],
      lineCap: "round",
    },
    colors: [CHART_BLUE, "#7c4df3"],
    markers: {
      size: 5,
      strokeWidth: 3,
      strokeColors: "#ffffff",
      hover: { size: 6 },
    },
    grid: {
      show: true,
      borderColor: "#e2e8f0",
      strokeDashArray: 0,
      xaxis: { lines: { show: false } },
      yaxis: { lines: { show: true } },
      padding: { left: 14, right: 18, top: 10, bottom: 0 },
    },
    legend: { show: false },
    tooltip: { theme: "light" },
    xaxis: {
      categories: ["Feb 2026", "Mar 2026", "Apr 2026"],
      axisBorder: { show: true, color: "#e2e8f0" },
      axisTicks: { show: true, color: "#e2e8f0" },
      labels: {
        style: {
          fontSize: "12px",
          colors: "#64748b",
          fontWeight: 700,
        },
        offsetY: 6,
      },
    },
    yaxis: {
      min: 0,
      max: 300000,
      tickAmount: 3,
      labels: {
        style: revenueAxisLabel,
        formatter: (value) => {
          if (value === 0) return "$0";
          return `$${Math.round(value / 1000)}K`;
        },
      },
    },
    series: [
      { name: "Total Revenue", data: [180000, 230000, 264800] },
      { name: "Direct Revenue", data: [45000, 61100, 73100] },
    ],
  };

  return <Chart type="line" options={options} series={options.series ?? []} height={250} width="100%" />;
}

function RevenueSplitChart() {
  const options: ApexCharts.ApexOptions = {
    chart: {
      type: "bar",
      toolbar: { show: false },
      fontFamily: "inherit",
      animations: { enabled: false },
      background: "transparent",
    },
    dataLabels: { enabled: false },
    colors: [CHART_BLUE],
    plotOptions: {
      bar: {
        borderRadius: 8,
        borderRadiusApplication: "end",
        columnWidth: "44%",
      },
    },
    grid: {
      show: true,
      borderColor: "#e2e8f0",
      strokeDashArray: 0,
      xaxis: { lines: { show: false } },
      yaxis: { lines: { show: true } },
      padding: { left: 16, right: 24, top: 8, bottom: 4 },
    },
    legend: { show: false },
    tooltip: { theme: "light" },
    xaxis: {
      categories: ["Feb '26", "Mar '26", "Apr '26"],
      axisBorder: { show: true, color: "#e2e8f0" },
      axisTicks: { show: true, color: "#e2e8f0" },
      labels: {
        style: {
          fontSize: "12px",
          colors: "#64748b",
          fontWeight: 700,
        },
        offsetY: 6,
      },
    },
    yaxis: {
      min: 0,
      max: 30,
      tickAmount: 3,
      labels: {
        style: revenueAxisLabel,
        formatter: (value) => `${Math.round(value)}%`,
      },
    },
  };

  return (
    <Chart
      type="bar"
      options={options}
      series={[{ name: "Direct %", data: [24, 26, 28] }]}
      height={250}
      width="100%"
    />
  );
}

function MonthlyRevenuePerformanceChart() {
  const options: ApexCharts.ApexOptions = {
    chart: {
      type: "line",
      toolbar: { show: false },
      fontFamily: "inherit",
      animations: { enabled: false },
      background: "transparent",
    },
    dataLabels: { enabled: false },
    stroke: {
      curve: "smooth",
      width: [3.5, 3.5, 3],
      dashArray: [0, 0, 8],
      lineCap: "round",
    },
    colors: [CHART_BLUE, "#8a56f0", "#b7bdc9"],
    markers: {
      size: 4,
      strokeWidth: 3,
      strokeColors: "#ffffff",
      hover: { size: 5 },
    },
    grid: {
      show: true,
      borderColor: "#e2e8f0",
      strokeDashArray: 0,
      xaxis: { lines: { show: false } },
      yaxis: { lines: { show: true } },
      padding: { left: 14, right: 18, top: 8, bottom: 0 },
    },
    legend: { show: false },
    tooltip: { theme: "light" },
    xaxis: {
      categories: ["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026"],
      axisBorder: { show: true, color: "#e2e8f0" },
      axisTicks: { show: true, color: "#e2e8f0" },
      labels: {
        style: {
          fontSize: "12px",
          colors: "#64748b",
          fontWeight: 700,
        },
        offsetY: 6,
      },
    },
    yaxis: {
      min: 0,
      max: 300000,
      tickAmount: 4,
      labels: {
        style: revenueAxisLabel,
        formatter: (value) => {
          if (value === 0) return "$0";
          return `$${Math.round(value / 1000)}K`;
        },
      },
    },
  };

  return (
    <Chart
      type="line"
      options={options}
      series={[
        { name: "Total Revenue", data: [150000, 180000, 230000, 264800] },
        { name: "Direct Revenue", data: [38000, 45000, 61100, 73100] },
        { name: "LY Revenue", data: [140000, 165000, 200000, 230000] },
      ]}
      height={260}
      width="100%"
    />
  );
}

function DonutChart({ series, labels, colors, height = 220 }: {
  series: number[];
  labels: string[];
  colors: string[];
  height?: number;
}) {
  const options: ApexCharts.ApexOptions = {
    ...chartBase("donut"),
    colors,
    labels,
    stroke: { colors: ["#ffffff"], width: 5 },
    plotOptions: {
      pie: {
        donut: {
          size: "70%",
          labels: {
            show: true,
            value: {
              show: true,
              fontSize: "30px",
              fontWeight: "700",
              color: "#0f172a",
              offsetY: 10,
            },
            total: {
              show: true,
              label: "Apr Followers",
              fontSize: "16px",
              fontWeight: "700",
              color: "#64748b",
              formatter: () => "7,410",
            },
          },
        },
      },
    },
    legend: { show: false },
    dataLabels: { enabled: false },
  };
  return <Chart type="donut" options={options} series={series} height={height} width="100%" />;
}


// ── page (dynamic) ─────────────────────────────────────────────────────────
type PerfRow = {
  id: string; tenant_id: string; month_date: string;
  ly_total_booking_revenue: number | null; ly_direct_booking_revenue: number | null; ly_direct_booking_split_pct: number | null;
  total_booking_revenue: number | null; direct_booking_revenue: number | null; direct_booking_split_pct: number | null;
  website_traffic: number | null; ad_spend: number | null; cost_per_follower: number | null;
  cost_per_lead: number | null; cost_per_booking: number | null;
  new_leads: number | null; ttl_leads: number | null; lead_growth_pct: number | null;
  ig_followers: number | null; fb_followers: number | null; tiktok_followers: number | null; ttl_followers: number | null; follower_growth_pct: number | null;
  ig_views: number | null; fb_views: number | null; tiktok_views: number | null; total_views: number | null; total_view_growth: number | null;
  notes: string | null;
};

function fmt(v: number | null | undefined, prefix = "", suffix = "", decimals = 0): string {
  if (v == null) return "—";
  // Always use toLocaleString so thousands separators are consistent regardless of decimals
  const n = v.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${prefix}${n}${suffix}`;
}
function fmtK(v: number | null | undefined): string {
  if (v == null) return "—";
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(1) + "M";
  if (v >= 1000) return (v / 1000).toFixed(1) + "K";
  return Math.round(v).toLocaleString("en-US");
}
function monthLabel(d: string): string {
  const dt = new Date(d + "T00:00:00");
  return dt.toLocaleString("default", { month: "long", year: "numeric" });
}
function shortMonth(d: string): string {
  const dt = new Date(d + "T00:00:00");
  return dt.toLocaleString("default", { month: "short" }) + " \'" + String(dt.getFullYear()).slice(2);
}

export default function PerformanceDashboardView({ clientName, clientId }: { clientName: string; clientId?: string }) {
  const [rows, setRows] = useState<PerfRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState("All");

  useEffect(() => {
    setRows([]); setSelectedMonth("All"); setLoading(true);
    if (!clientId) { setLoading(false); return; }
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/performance-data`, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => { setRows(j.rows ?? []); })
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, [clientId]);

  const monthOptions = useMemo(() => ["All", ...rows.map((r) => monthLabel(r.month_date))], [rows]);

  const filtered = useMemo(() => {
    if (selectedMonth === "All") return rows;
    return rows.filter((r) => monthLabel(r.month_date) === selectedMonth);
  }, [rows, selectedMonth]);

  // Use the most recent row that has at least one meaningful value.
  // The current month is often in the sheet as a template with all nulls —
  // fall back through rows in reverse until we find populated data.
  const hasData = (r: PerfRow) =>
    r.total_booking_revenue != null || r.new_leads != null ||
    r.ttl_followers != null || r.total_views != null;

  const source = filtered.length > 0 ? filtered : rows;
  const latest = [...source].reverse().find(hasData) ?? source[source.length - 1] ?? null;

  const kpis = latest ? [
    { label: "Total Revenue", value: fmt(latest.total_booking_revenue, "$"), note: monthLabel(latest.month_date) },
    { label: "Direct Revenue", value: fmt(latest.direct_booking_revenue, "$"), note: monthLabel(latest.month_date) },
    { label: "Direct Split", value: fmt(latest.direct_booking_split_pct, "", "%"), note: "of total bookings" },
    { label: "New Leads", value: fmt(latest.new_leads), note: monthLabel(latest.month_date) },
    { label: "TTL Followers", value: fmtK(latest.ttl_followers), note: "total audience" },
    { label: "Total Views", value: fmtK(latest.total_views), note: monthLabel(latest.month_date) },
  ] : [];

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-[#eef4fd]">
        <div className="flex items-center gap-2 text-[13px] text-slate-500">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--brand)] border-t-transparent inline-block" />
          Loading performance data…
        </div>
      </div>
    );
  }

  // Rows exist but no metric values have been filled in the sheet yet
  const hasRealData = rows.some(
    (r) => r.total_booking_revenue != null || r.new_leads != null || r.ttl_followers != null || r.total_views != null
  );

  if (!clientId || rows.length === 0 || !hasRealData) {
    return (
      <div className="h-full overflow-y-auto bg-[#eef4fd]">
        <div className="mx-auto max-w-2xl px-6 py-16 text-center space-y-4">
          <p className="text-[22px] font-semibold text-slate-800">
            {rows.length > 0 && !hasRealData ? "Metrics not filled in yet" : "No performance data yet"}
          </p>
          {rows.length > 0 && !hasRealData && (
            <p className="text-[13px] text-slate-500 leading-relaxed">
              This client's tab in the performance spreadsheet has been set up but no metric values have been entered yet.
              Once the team fills in revenue, leads, and follower data, it will appear here automatically.
            </p>
          )}
          {(!rows.length || !clientId) && (
            <p className="text-[13px] text-slate-500 leading-relaxed">
              To enable this dashboard, go to <strong>Settings → this client → Performance</strong> and select the client&apos;s sheet tab.
            </p>
          )}
        </div>
      </div>
    );
  }

  const months = filtered.map((r) => shortMonth(r.month_date));

  return (
    <div
      className="relative min-h-full overflow-y-auto"
      style={{
        background: `
          radial-gradient(circle at top right, rgba(47, 102, 229, 0.12), transparent 32%),
          radial-gradient(circle at bottom left, rgba(191, 90, 242, 0.09), transparent 28%),
          #eef4fd`,
      }}
    >
      <div className="relative z-10 mx-auto max-w-[1320px] px-4 pb-16 pt-6 sm:px-8 md:px-12">
        {/* Header */}
        <header className="mb-6 pt-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900">{clientName} — Performance</h1>
            <span className="mt-2 inline-flex items-center rounded-full bg-[rgba(47,102,229,0.1)] px-3 py-1 text-[13px] font-semibold text-[var(--brand)]">
              {selectedMonth === "All"
                ? `${rows[0] ? monthLabel(rows[0].month_date) : ""} – ${latest ? monthLabel(latest.month_date) : ""}`
                : selectedMonth}
            </span>
            {latest && monthLabel(latest.month_date) !== monthLabel(rows[rows.length - 1]?.month_date ?? "") && (
              <p className="mt-1 text-[12px] text-slate-400">KPIs from {monthLabel(latest.month_date)} — current month data not yet available</p>
            )}
          </div>
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Month</span>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="min-w-[180px] rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2 text-[13px] font-semibold text-slate-700 outline-none focus:border-[var(--brand)]">
              {monthOptions.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        </header>

        {/* KPI grid */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6 mb-6">
          {kpis.map((k) => (
            <Surface key={k.label} className="rounded-[20px] px-4 py-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">{k.label}</div>
              <div className="mt-2 text-[26px] font-semibold leading-none tracking-[-0.03em] text-[var(--brand)]">{k.value}</div>
              <div className="mt-1.5 text-[11px] text-slate-500">{k.note}</div>
            </Surface>
          ))}
        </div>

        <div className="space-y-4">
          {/* Revenue */}
          <Surface className="rounded-[24px] px-5 py-5">
            <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Booking Revenue</div>
            <LineAreaChart
              series={[
                { name: "Total Revenue", data: filtered.map((r) => r.total_booking_revenue ?? 0) },
                { name: "Direct Revenue", data: filtered.map((r) => r.direct_booking_revenue ?? 0) },
              ]}
              categories={months}
              colors={["#2f66e5", "#8a56f0"]}
              yFormatter={(v) => `$${Math.round(v).toLocaleString()}`}
              height={200}
            />
          </Surface>

          {/* Direct split + Leads side by side */}
          <div className="grid gap-4 md:grid-cols-2">
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Direct Booking Split %</div>
              <LineAreaChart
                series={[{ name: "Direct Split", data: filtered.map((r) => r.direct_booking_split_pct ?? 0) }]}
                categories={months}
                colors={["#30d158"]}
                yFormatter={(v) => `${v.toFixed(0)}%`}
                height={160}
                markers
              />
            </Surface>
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">New Leads</div>
              <BarChart
                series={[{ name: "New Leads", data: filtered.map((r) => r.new_leads ?? 0) }]}
                categories={months}
                colors={["#2f66e5"]}
                yFormatter={(v) => String(Math.round(v))}
                height={160}
              />
            </Surface>
          </div>

          {/* Followers + Views side by side */}
          <div className="grid gap-4 md:grid-cols-2">
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Total Followers</div>
              <LineAreaChart
                series={[
                  { name: "IG", data: filtered.map((r) => r.ig_followers ?? 0) },
                  { name: "FB", data: filtered.map((r) => r.fb_followers ?? 0) },
                  { name: "TikTok", data: filtered.map((r) => r.tiktok_followers ?? 0) },
                ]}
                categories={months}
                colors={["#2f66e5", "#3b82f6", "#8a56f0"]}
                yFormatter={(v) => fmtK(v)}
                height={160}
                markers={false}
              />
            </Surface>
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Content Views</div>
              <BarChart
                series={[
                  { name: "IG", data: filtered.map((r) => r.ig_views ?? 0) },
                  { name: "FB", data: filtered.map((r) => r.fb_views ?? 0) },
                ]}
                categories={months}
                colors={["#2f66e5", "#93c5fd"]}
                yFormatter={(v) => fmtK(v)}
                height={160}
              />
            </Surface>
          </div>

          {/* Ad efficiency */}
          {filtered.some((r) => r.ad_spend) && (
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Ad Efficiency</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {[
                  { label: "Ad Spend", value: fmt(filtered.reduce((s, r) => s + (r.ad_spend ?? 0), 0), "$") },
                  { label: "Cost / Follower", value: fmt(latest?.cost_per_follower, "$", "", 2) },
                  { label: "Cost / Lead", value: fmt(latest?.cost_per_lead, "$", "", 2) },
                  { label: "Cost / Booking", value: fmt(latest?.cost_per_booking, "$", "", 0) },
                ].map((s) => (
                  <div key={s.label}>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">{s.label}</p>
                    <p className="mt-1.5 text-[22px] font-semibold tracking-[-0.03em] text-slate-800">{s.value}</p>
                  </div>
                ))}
              </div>
            </Surface>
          )}

          {/* Notes */}
          {filtered.filter((r) => r.notes).length > 0 && (
            <Surface className="rounded-[24px] px-5 py-5">
              <div className="mb-3 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Notes & Insights</div>
              <div className="space-y-3">
                {filtered.filter((r) => r.notes).map((r) => (
                  <div key={r.id} className="flex gap-3">
                    <span className="text-[11px] font-semibold text-slate-400 flex-shrink-0 pt-0.5 min-w-[80px]">{shortMonth(r.month_date)}</span>
                    <p className="text-[13px] text-slate-700 leading-relaxed">{r.notes}</p>
                  </div>
                ))}
              </div>
            </Surface>
          )}
        </div>
      </div>
    </div>
  );
}
