"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { Loader2, RefreshCw, AlertCircle, ChevronDown, ChevronUp, Link2Off } from "lucide-react";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

// ── types ──────────────────────────────────────────────────────────────────

type DailyInsight = { date: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number; roas: number };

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
    clicks: number;
    conversions: number;
    revenue: number;
    avg_roas: number;
    avg_ctr: number;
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

type DateRange = "30d" | "60d" | "90d";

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
        clicks,
        conversions,
        revenue,
        avg_roas: spend > 0 ? revenue / spend : 0,
        avg_ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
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

export default function CampaignsDashboardView({ clientId, clientName }: Props) {
  const [data, setData] = useState<ApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [range, setRange] = useState<DateRange>("30d");  // default to 30D window
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/campaigns`, {
        headers: { "X-Dashboard-Session": "1" }, signal,
      });
      if (res.ok) setData(await res.json());
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    setData(null); setOpenId(null); setSyncError(null);
    const ac = new AbortController();
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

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

  // ── loading ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex h-full items-center justify-center py-24">
        <Loader2 size={20} className="animate-spin text-[var(--brand)]" />
      </div>
    );
  }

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

        {/* KPI strip */}
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          <KpiCard label="Total Spend" value={$n(filteredSummary.total_spend)} />
          <KpiCard label="Impressions" value={n(filteredSummary.total_impressions)} />
          <KpiCard label="Clicks" value={n(filteredSummary.total_clicks)} />
          <KpiCard label="Avg ROAS" value={roas(filteredSummary.avg_roas)} sub="return on ad spend" />
          <KpiCard label="Avg CTR" value={pct(filteredSummary.avg_ctr)} sub="click-through rate" />
          <KpiCard label="Conversions" value={n(filteredSummary.total_conversions)} />
        </div>

        {/* Spend + ROAS trend */}
        {filtered.length > 0 && (
          <div className="mb-6 rounded-[18px] border border-[#dbe6f3] bg-white p-5 shadow-[0_8px_24px_rgba(15,23,42,0.05)]">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[13px] font-semibold text-slate-800">Spend &amp; ROAS Trend</span>
              <div className="flex items-center gap-4 text-[11px] font-semibold text-slate-400">
                <span className="flex items-center gap-1.5"><span className="h-2 w-5 rounded-full bg-[#2f66e5]" /> Spend</span>
                <span className="flex items-center gap-1.5"><span className="h-2 w-5 rounded-full bg-[#10b981]" /> ROAS</span>
              </div>
            </div>
            <SpendTrendChart campaigns={filtered} />
          </div>
        )}

        {/* Campaign list */}
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-[18px] border border-[#dbe6f3] bg-white py-20 text-center shadow-[0_8px_24px_rgba(15,23,42,0.05)]">
            <p className="text-[14px] font-medium text-slate-600">No campaigns found</p>
            <p className="text-[12px] text-slate-400">Run a sync to pull campaign data from Meta Ads.</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[18px] border border-[#dbe6f3] bg-white shadow-[0_8px_24px_rgba(15,23,42,0.05)]">

            {/* ── Desktop table (md+) ── */}
            <div className="hidden md:block">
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
                        <div className="mt-3 grid grid-cols-3 gap-2">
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
