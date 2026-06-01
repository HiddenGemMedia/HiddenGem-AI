"use client";

import { useState, useEffect, useMemo } from "react";
import { Loader2, RefreshCw } from "lucide-react";

const C = {
  brand: "#2f66e5", brandLight: "rgba(47,102,229,0.10)",
  emerald: "#10b981", amber: "#f59e0b", red: "#ef4444",
  border: "#dbe6f3", bg: "#eef4fd", surface: "#ffffff",
  ink: "#0f172a", sub: "#64748b", muted: "#94a3b8",
};

type PropertyWindow = { totalDays: number; bookedNights: number; occupancyRate: number; totalRevenue: number; availableNights: number };
type Property = { id: string; name: string; bedrooms: number | null; base_price: number | null; currency: string; windows: Record<"30"|"60"|"90", PropertyWindow> };
type DailyMetric = { date: string; occupancy_rate?: number | null; adr?: number | null; revpar?: number | null; total_revenue?: number | null };

function Surface({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-[22px] border border-[#dbe6f3] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)] ${className}`}>{children}</div>;
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Surface className="px-5 py-4">
      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{label}</div>
      <div className="mt-2 text-[24px] font-bold tracking-[-0.04em] text-slate-900">{value}</div>
      {sub && <div className="mt-1 text-[11px] text-slate-400">{sub}</div>}
    </Surface>
  );
}

function OccupancyBar({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-100">
      <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(pct, 100)}%`, background: color }} />
    </div>
  );
}

function occColor(pct: number) {
  if (pct >= 80) return C.emerald;
  if (pct >= 60) return C.brand;
  if (pct >= 40) return C.amber;
  return C.red;
}

function $n(v: number) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v); }

export default function PMSDashboardView({ clientId, clientName }: { clientId?: string; clientName?: string }) {
  const [properties, setProperties] = useState<Property[]>([]);
  const [metrics, setMetrics] = useState<DailyMetric[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [window, setWindow] = useState<"30"|"60"|"90">("30");

  useEffect(() => {
    if (!clientId) { setLoading(false); return; }
    setLoading(true); setProperties([]); setMetrics([]);
    const h = { headers: { "X-Dashboard-Session": "1" } };
    Promise.all([
      fetch(`/api/v1/clients/${clientId}/pricing`, h).then(r => r.json()).catch(() => ({ properties: [] })),
      fetch(`/api/v1/clients/${clientId}/performance-data`, h).then(r => r.json()).catch(() => ({ rows: [] })),
    ]).then(([priceData, occData]) => {
      setProperties(priceData.properties ?? []);
      // Use monthly performance for ADR/RevPAR if available
      const perfRows = occData.rows ?? [];
      setMetrics(perfRows.map((r: Record<string, unknown>) => ({
        date: String(r.month_date ?? ""),
        adr: r.base_price as number | null,
        revpar: null,
        occupancy_rate: null,
        total_revenue: r.total_booking_revenue as number | null,
      })));
    }).finally(() => setLoading(false));
  }, [clientId]);

  async function triggerSync() {
    if (!clientId) return;
    setSyncing(true);
    await fetch("/api/v1/pms/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ tenant_id: clientId }),
    }).catch(() => {});
    setSyncing(false);
  }

  const summary = useMemo(() => {
    const props = properties;
    if (!props.length) return null;
    const totalOcc = props.reduce((s, p) => s + (p.windows[window]?.occupancyRate ?? 0), 0);
    const totalRev = props.reduce((s, p) => s + (p.windows[window]?.totalRevenue ?? 0), 0);
    const totalBooked = props.reduce((s, p) => s + (p.windows[window]?.bookedNights ?? 0), 0);
    const totalNights = props.reduce((s, p) => s + (p.windows[window]?.totalDays ?? 0), 0);
    const avgAdr = metrics.length > 0
      ? metrics.filter(m => m.adr).reduce((s, m) => s + (m.adr ?? 0), 0) / metrics.filter(m => m.adr).length
      : 0;
    const avgRevPar = metrics.length > 0
      ? metrics.filter(m => m.revpar).reduce((s, m) => s + (m.revpar ?? 0), 0) / metrics.filter(m => m.revpar).length
      : 0;
    return {
      avgOcc: props.length > 0 ? Math.round(totalOcc / props.length) : 0,
      totalRev,
      bookedNights: totalBooked,
      availableNights: totalNights - totalBooked,
      avgAdr: Math.round(avgAdr),
      avgRevPar: Math.round(avgRevPar),
    };
  }, [properties, metrics, window]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center" style={{ background: C.bg }}>
        <Loader2 size={20} className="animate-spin text-[var(--brand)]" />
      </div>
    );
  }

  if (!clientId || properties.length === 0) {
    return (
      <div className="h-full flex items-center justify-center" style={{ background: C.bg }}>
        <div className="text-center space-y-2">
          <p className="text-[18px] font-semibold text-slate-800">No PMS data available</p>
          <p className="text-[13px] text-slate-500">Connect a PMS in Settings → PMS Data to see live property data.</p>
        </div>
      </div>
    );
  }

  const win = window;

  return (
    <div className="h-full overflow-y-auto" style={{ background: C.bg }}>
      <div className="mx-auto max-w-[1320px] px-4 py-6 space-y-5 sm:px-8 md:px-12">

        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-bold tracking-[-0.04em] text-slate-900">{clientName} · PMS</h1>
            <p className="mt-1 text-[13px] text-slate-500">Live occupancy and revenue from your property management system</p>
          </div>
          <div className="flex items-center gap-3">
            {/* Window selector */}
            <div className="flex rounded-xl border border-[var(--border)] bg-white overflow-hidden">
              {(["30","60","90"] as const).map(w => (
                <button key={w} onClick={() => setWindow(w)}
                  className={`px-4 py-2 text-[12px] font-semibold transition-colors ${win === w ? "bg-[var(--brand)] text-white" : "text-slate-500 hover:text-slate-800"}`}>
                  {w}D
                </button>
              ))}
            </div>
            <button onClick={triggerSync} disabled={syncing}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[var(--border)] text-[12px] font-semibold text-slate-600 hover:text-slate-800 transition-colors disabled:opacity-50">
              <RefreshCw size={12} className={syncing ? "animate-spin" : ""} strokeWidth={2.5} />
              {syncing ? "Syncing…" : "Sync now"}
            </button>
          </div>
        </div>

        {/* Summary KPIs */}
        {summary && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Properties" value={String(properties.length)} sub="active" />
            <StatCard label={`Avg Occupancy (${win}D)`} value={`${summary.avgOcc}%`} sub="next period" />
            <StatCard label={`Revenue (${win}D)`} value={$n(summary.totalRev)} sub="projected" />
            <StatCard label="Booked Nights" value={String(summary.bookedNights)} sub={`of ${summary.bookedNights + summary.availableNights} available`} />
            <StatCard label="Avg ADR" value={summary.avgAdr > 0 ? $n(summary.avgAdr) : "—"} sub="last 90 days" />
            <StatCard label="Avg RevPAR" value={summary.avgRevPar > 0 ? $n(summary.avgRevPar) : "—"} sub="last 90 days" />
          </div>
        )}

        {/* Portfolio Occupancy */}
        <Surface className="px-6 py-5">
          <div className="mb-4">
            <h2 className="text-[18px] font-semibold text-slate-900">Portfolio Occupancy</h2>
            <p className="text-[12px] text-slate-500 mt-0.5">Next {win} days — booked nights vs. available</p>
          </div>
          <div className="space-y-4">
            {properties
              .slice()
              .sort((a, b) => (b.windows[win]?.occupancyRate ?? 0) - (a.windows[win]?.occupancyRate ?? 0))
              .map((p, i) => {
                const w = p.windows[win];
                const occ = w?.occupancyRate ?? 0;
                return (
                  <div key={p.id} className="grid grid-cols-[1fr_80px_120px] items-center gap-4">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-slate-800 truncate">{p.name}</p>
                      <OccupancyBar pct={occ} color={occColor(occ)} />
                    </div>
                    <span className="text-[13px] font-bold text-right" style={{ color: occColor(occ) }}>{occ}%</span>
                    <span className="text-[12px] text-slate-500 text-right">{$n(w?.totalRevenue ?? 0)}</span>
                  </div>
                );
              })}
          </div>
        </Surface>

        {/* Property detail table */}
        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-[var(--border)]">
            <h2 className="text-[18px] font-semibold text-slate-900">Property Breakdown</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse">
              <thead>
                <tr className="bg-[#f8faff]">
                  <th className="px-5 py-3 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Property</th>
                  <th className="px-4 py-3 text-center text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Beds</th>
                  <th className="px-4 py-3 text-center text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Occ %</th>
                  <th className="px-4 py-3 text-center text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Booked</th>
                  <th className="px-4 py-3 text-center text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Available</th>
                  <th className="px-4 py-3 text-right text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {properties.map((p) => {
                  const w = p.windows[win];
                  const occ = w?.occupancyRate ?? 0;
                  return (
                    <tr key={p.id} className="border-t border-[var(--border)] hover:bg-slate-50">
                      <td className="px-5 py-3 text-[13px] font-medium text-slate-800 max-w-[200px] truncate">{p.name}</td>
                      <td className="px-4 py-3 text-center text-[12px] text-slate-500">{p.bedrooms ?? "—"}</td>
                      <td className="px-4 py-3 text-center">
                        <span className="text-[13px] font-bold" style={{ color: occColor(occ) }}>{occ}%</span>
                      </td>
                      <td className="px-4 py-3 text-center text-[12px] text-slate-600">{w?.bookedNights ?? 0}d</td>
                      <td className="px-4 py-3 text-center text-[12px] text-slate-600">{w?.availableNights ?? 0}d</td>
                      <td className="px-4 py-3 text-right text-[13px] font-semibold text-slate-800">{$n(w?.totalRevenue ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Surface>

      </div>
    </div>
  );
}
