"use client";

import { useState, useMemo, useEffect } from "react";
import SyncBadge from "@/components/ui/SyncBadge";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

// ── TYPES ─────────────────────────────────────────────────────────────────────
type Row = {
  client: string; week: string; size: number;
  open: number; ctr: number; ctor: number;
  seg: string; subj: string;
  send_day: string; send_time: string; notes: string;
  /** GHL preview URL for the sent email, when the sheet has one */
  link?: string;
};
type SortField = "week" | "openRate" | "ctr" | "ctor";


const PALETTE = ["#2563EB","#D97706","#16A34A","#DC2626","#7C3AED","#0891B2","#DB2777","#65A30D","#EA580C","#0369A1","#9333EA","#B45309","#059669","#E11D48","#4F46E5"];

const SEGMENT_STYLES: Record<string, { tone: string; surface: string; border: string }> = {
  "Recent Engagers": { tone: "#2f66e5", surface: "rgba(47,102,229,0.06)", border: "rgba(47,102,229,0.18)" },
  "All Contacts":    { tone: "#7c4df3", surface: "rgba(124,77,243,0.07)", border: "rgba(124,77,243,0.16)" },
  "Past Guests":     { tone: "#5a7cf0", surface: "rgba(90,124,240,0.08)", border: "rgba(90,124,240,0.18)" },
};
const FALLBACK_TONES = ["#2f66e5", "#7c4df3", "#5a7cf0", "#4f6fe8"];

function buildClientColor(allClients: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  allClients.forEach((c, i) => { map[c] = PALETTE[i % PALETTE.length]; });
  return map;
}
const EMAIL_BLUE = "#2f66e5";
const EMAIL_BLUE_SOFT = "#5a7cf0";
const EMAIL_VIOLET = "#7c4df3";
const EMAIL_INDIGO = "#4f6fe8";

function initials(name: string) {
  return name.split(" ").slice(0, 2).map(w => w[0]).join("").toUpperCase();
}
function monthLabel(week: string) {
  // week is a date-only string ("YYYY-MM-DD") that new Date() parses as UTC midnight;
  // bucket by the raw string so the 1st of a month doesn't shift into the previous month for viewers west of UTC
  const [y, m] = week.split("-").map(Number);
  if (y && m >= 1 && m <= 12) {
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("default", { month: "long", timeZone: "UTC" }) + " " + y;
  }
  const d = new Date(week);
  return d.toLocaleString("default", { month: "long" }) + " " + d.getFullYear();
}
function openColor(v: number) {
  if (v >= 60) return "#16A34A";
  if (v >= 40) return "#d97706";
  return "#DC2626";
}
function themeScoreColor(v: number) {
  return openColor(v);
}
function classifyTheme(s: string): string {
  const sl = s.toLowerCase();
  if (/black friday|save \d+%|20% off|deal|discount/.test(sl)) return "Promo / Sale";
  if (/gift|holiday|christmas|new year/.test(sl)) return "Gift / Holiday";
  if (/summer/.test(sl)) return "Summer Escape";
  if (/fall|autumn|cozy|cabin/.test(sl)) return "Fall / Cozy";
  if (/last.?chance|limited|going fast|almost gone|don.t miss|hurry|final call|last call/.test(sl)) return "Urgency / FOMO";
  if (/review|five.star|guests.*know|obsessed/.test(sl)) return "Social Proof";
  if (/secret|shhh|only a few|only few/.test(sl)) return "Exclusivity";
  if (/spring|2026|new year|new view/.test(sl)) return "Spring / New Season";
  if (/labor day|long weekend/.test(sl)) return "Long Weekend";
  return "General";
}

function Surface({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[22px] border border-[#dbe6f3] bg-white shadow-[0_8px_22px_rgba(15,23,42,0.04)] ${className}`}>
      {children}
    </div>
  );
}

export default function EmailPerformanceDashboardView({ clientName, emailSheetClient, clientId }: { clientName: string; emailSheetClient?: string | null; clientId?: string }) {
  const [allRows, setAllRows] = useState<Row[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchErr, setFetchErr] = useState<string | null>(null);

  useEffect(() => {
    setAllRows([]); setFetchErr(null); setLoading(true);
    const ac = new AbortController();
    const url = clientId
      ? `/api/v1/email-performance?tenant_id=${clientId}`
      : "/api/v1/email-performance";
    fetch(url, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then((r) => r.json())
      .then((j) => {
        if (j.error) throw new Error(j.error);
        const rows = (j.rows ?? []).map((r: Row) => ({ ...r, client: emailSheetClient ?? clientName }));
        setAllRows(rows);
        if (j.lastSyncedAt) setLastSyncedAt(j.lastSyncedAt);
      })
      .catch((e) => { if (e.name !== "AbortError") setFetchErr(e.message); })
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, [clientId, clientName, emailSheetClient]);

  if (loading) return <DashboardSkeleton variant="metrics" label="Loading Email Performance…" />;

  if (fetchErr) {
    return (
      <div className="h-full overflow-y-auto bg-[#eef4fd]">
        <div className="mx-auto max-w-[1320px] px-4 py-5 sm:px-8 md:px-12 lg:px-16">
          <Surface className="rounded-[24px] p-8 text-center text-[13px] text-red-500">{fetchErr}</Surface>
        </div>
      </div>
    );
  }

  const allClients = [...new Set(allRows.map((d) => d.client))].sort();
  const clientColor = buildClientColor(allClients);

  // Use the explicit sheet mapping if set, otherwise fall back to fuzzy name match
  const selectedClient = emailSheetClient
    ? (allClients.find((c) => c === emailSheetClient) ?? null)
    : (
        allClients.find((c) => c.toLowerCase() === clientName.toLowerCase()) ??
        allClients.find((c) => c.toLowerCase().includes(clientName.toLowerCase())) ??
        allClients.find((c) => clientName.toLowerCase().includes(c.toLowerCase())) ??
        null
      );

  if (!selectedClient) {
    return (
      <div className="h-full overflow-y-auto bg-[#eef4fd]">
        <div className="mx-auto max-w-[1320px] px-4 py-5 sm:px-8 md:px-12 lg:px-16">
          <Surface className="rounded-[24px] p-10 text-center space-y-3">
            <div className="text-2xl">📧</div>
            <p className="text-[14px] font-semibold text-slate-800">No email data for {clientName}</p>
            <p className="text-[12px] text-slate-500 max-w-xs mx-auto">
              {allRows.length === 0
                ? "Connect a Google Sheet in Settings → Email to see campaign performance data."
                : `Client not found in sheet. Available: ${allClients.join(", ")}`}
            </p>
          </Surface>
        </div>
      </div>
    );
  }

  return (
    <EmailDashboardClientView
      key={selectedClient}
      selectedClient={selectedClient}
      clientName={clientName}
      allRows={allRows}
      clientColor={clientColor}
      lastSyncedAt={lastSyncedAt}
      clientId={clientId}
    />
  );
}

function EmailDashboardClientView({
  selectedClient,
  clientName,
  allRows,
  clientColor,
  lastSyncedAt,
  clientId,
}: {
  selectedClient: string;
  clientName: string;
  allRows: Row[];
  clientColor: Record<string, string>;
  lastSyncedAt: string | null;
  clientId?: string;
}) {
  const [activeMonth, setActiveMonth] = useState<string | null>(null);
  const [segFilter, setSegFilter] = useState<string>("all");
  const [activeTheme, setActiveTheme] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>("week");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  // All-campaigns modal
  type GhlCampaign = { clientName: string; name: string; subject: string; sentDate: string; sent: number; delivered: number; opened: number; clicked: number; unsubscribed: number; complained: number; failed: number; openRate: number; clickRate: number; unsubscribeRate: number; bounceRate: number; complaintRate: number; replyRate: number; previewUrl?: string };
  const [modalOpen, setModalOpen] = useState(false);
  const [modalData, setModalData] = useState<GhlCampaign[]>([]);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalSearch, setModalSearch] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);

  function openAllCampaigns() {
    setModalOpen(true);
    if (modalData.length) return;
    if (!clientId) return;
    setModalLoading(true);
    setModalError(null);
    fetch(`/api/v1/clients/${clientId}/ghl/email-campaigns`, { headers: { "X-Dashboard-Session": "1" } })
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j?.error) throw new Error(j?.error || `Request failed (${r.status})`);
        setModalData((j.campaigns ?? []) as GhlCampaign[]);
      })
      .catch((e) => setModalError(e instanceof Error ? e.message : "Could not load campaigns from GHL"))
      .finally(() => setModalLoading(false));
  }

  const clientRows = useMemo(
    () => (!selectedClient ? [] : allRows.filter(d => {
      if (d.client !== selectedClient) return false;
      if (d.week >= "2026-07-01") return d.size > 0; // July 2026+: just need audience
      return d.size > 0 && d.ctr > 0 && d.ctor > 0; // pre-July: require full data
    })),
    [selectedClient, allRows]
  );

  const allSegments = useMemo(() => {
    const segs = [...new Set(clientRows.map((r) => r.seg).filter(Boolean))].sort();
    return segs;
  }, [clientRows]);

  const baseRows = useMemo(() => {
    if (segFilter === "all") return clientRows;
    return clientRows.filter((d) => d.seg === segFilter);
  }, [clientRows, segFilter]);

  const monthTrend = useMemo(() => {
    const map: Record<string, { opens: number[]; date: Date }> = {};
    baseRows.forEach(d => {
      const m = monthLabel(d.week);
      if (!map[m]) map[m] = { opens: [], date: new Date(d.week) };
      map[m].opens.push(d.open);
    });
    return Object.entries(map)
      .map(([month, v]) => ({
        month,
        open: v.opens.reduce((a, b) => a + b, 0) / v.opens.length,
        date: v.date,
      }))
      .sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [baseRows]);

  const scopedRows = useMemo(() => {
    if (!activeMonth) return baseRows;
    return baseRows.filter((d) => monthLabel(d.week) === activeMonth);
  }, [baseRows, activeMonth]);

  const filteredRows = useMemo(() => {
    let rows = [...scopedRows];
    if (activeTheme) rows = rows.filter((d) => classifyTheme(d.subj) === activeTheme);
    rows.sort((a, b) => {
      const va = sortField === "week" ? new Date(a.week).getTime()
        : sortField === "openRate" ? a.open
        : sortField === "ctor" ? a.ctor
        : a.ctr;
      const vb = sortField === "week" ? new Date(b.week).getTime()
        : sortField === "openRate" ? b.open
        : sortField === "ctor" ? b.ctor
        : b.ctr;
      return sortDir === "desc" ? vb - va : va - vb;
    });
    return rows;
  }, [scopedRows, activeTheme, sortField, sortDir]);

  const stats = useMemo(() => {
    if (!baseRows.length) return null;
    const bestRow = [...baseRows].sort((a, b) => b.open - a.open)[0] ?? null;
    const ctorRows = baseRows.filter((d) => d.ctor > 0);
    return {
      avgOpen: baseRows.reduce((s, d) => s + d.open, 0) / baseRows.length,
      avgCTR: baseRows.reduce((s, d) => s + d.ctr, 0) / baseRows.length,
      avgCTOR: ctorRows.length ? ctorRows.reduce((s, d) => s + d.ctor, 0) / ctorRows.length : null,
      best: bestRow,
      delivered: baseRows.reduce((s, d) => s + d.size, 0),
      sends: baseRows.length,
    };
  }, [baseRows]);

  const color = EMAIL_BLUE;

  function toggleSort(f: SortField) {
    if (sortField === f) setSortDir(d => (d === "desc" ? "asc" : "desc"));
    else { setSortField(f); setSortDir("desc"); }
  }

  const monthBars = useMemo(() => {
    if (!monthTrend.length) return [];
    const maxV = Math.max(...monthTrend.map((m) => m.open));
    const minV = Math.min(...monthTrend.map((m) => m.open));
    const range = maxV - minV || 1;
    return monthTrend.map((m) => ({
      ...m,
      height: Math.max(((m.open - minV) / range) * 56 + 16, 8),
      short: `${m.month.slice(0, 3)} '${String(m.date.getUTCFullYear()).slice(2)}`,
    }));
  }, [monthTrend]);

  const segmentCards = useMemo(() => {
    return allSegments
      .map((seg, i) => {
        const rows = baseRows.filter((d) => d.seg === seg);
        if (!rows.length) return null;
        const style = SEGMENT_STYLES[seg] ?? {
          tone: FALLBACK_TONES[i % FALLBACK_TONES.length],
          surface: "rgba(47,102,229,0.06)",
          border: "rgba(47,102,229,0.18)",
        };
        return {
          key: seg,
          label: seg,
          ...style,
          avgOpen: rows.reduce((s, r) => s + r.open, 0) / rows.length,
          avgCTR:  rows.reduce((s, r) => s + r.ctr, 0)  / rows.length,
          avgCTOR: rows.filter((r) => r.ctor > 0).length
            ? rows.filter((r) => r.ctor > 0).reduce((s, r) => s + r.ctor, 0) / rows.filter((r) => r.ctor > 0).length
            : null,
          count: rows.length,
        };
      })
      .filter((e): e is NonNullable<typeof e> => Boolean(e))
      .sort((a, b) => b.avgOpen - a.avgOpen);
  }, [baseRows, allSegments, color]);

  const themeStats = useMemo(() => {
    const map: Record<string, { opens: number[]; ctrs: number[]; count: number }> = {};
    scopedRows.forEach((row) => {
      const theme = classifyTheme(row.subj);
      if (!map[theme]) map[theme] = { opens: [], ctrs: [], count: 0 };
      map[theme].opens.push(row.open);
      map[theme].ctrs.push(row.ctr);
      map[theme].count += 1;
    });

    return Object.entries(map)
      .map(([theme, value]) => ({
        theme,
        avgOpen: value.opens.reduce((sum, item) => sum + item, 0) / value.opens.length,
        avgCTR: value.ctrs.reduce((sum, item) => sum + item, 0) / value.ctrs.length,
        count: value.count,
      }))
      .sort((a, b) => b.avgOpen - a.avgOpen);
  }, [scopedRows]);

  const bestRows = useMemo(() => {
    const source = filteredRows.length ? filteredRows : scopedRows;
    return [...source].sort((a, b) => b.open - a.open).slice(0, 6);
  }, [filteredRows, scopedRows]);

  return (
    <div
      className="h-full overflow-y-auto"
      style={{
        background: `
          radial-gradient(circle at top right, rgba(47, 102, 229, 0.12), transparent 32%),
          radial-gradient(circle at bottom left, rgba(191, 90, 242, 0.08), transparent 28%),
          radial-gradient(circle at 72% 76%, rgba(255, 159, 10, 0.06), transparent 24%),
          #eef4fd
        `,
      }}
    >
      <div className="mx-auto max-w-[1320px] space-y-4 px-4 py-5 sm:px-8 md:px-12 lg:px-16">
        <header className="pt-2">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
              Email Performance
            </h1>
            <SyncBadge lastSyncedAt={lastSyncedAt} />
          </div>
          <div className="mt-2">
            <span className="inline-flex items-center rounded-full bg-[rgba(47,102,229,0.1)] px-3 py-1 text-[13px] font-semibold tracking-[-0.01em] text-[var(--brand)]">
              {baseRows.length} campaigns
            </span>
          </div>
        </header>

        {stats && (
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
            {[
              { label: "Avg Open Rate", value: `${stats.avgOpen.toFixed(1)}%`, note: `${baseRows.length} campaigns`, tone: openColor(stats.avgOpen) },
              { label: "Avg CTR", value: `${stats.avgCTR.toFixed(2)}%`, note: "click-through", tone: "var(--brand)" },
              ...(stats.avgCTOR !== null ? [{ label: "Avg CTOR", value: `${stats.avgCTOR.toFixed(2)}%`, note: "click-to-open", tone: EMAIL_VIOLET }] : []),
              { label: "Peak Open Rate", value: `${stats.best?.open.toFixed(1) ?? "0.0"}%`, note: stats.best?.week ?? "best month", tone: openColor(stats.best?.open ?? 0) },
              { label: "Total Delivered", value: `${(stats.delivered / 1000).toFixed(0)}K`, note: "emails sent", tone: "#64748b" },
            ].map((item) => (
              <Surface key={item.label} className="rounded-[24px] px-5 py-5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{item.label}</div>
                <div className="mt-3 text-[33px] font-semibold leading-none tracking-[-0.04em]" style={{ color: item.tone }}>
                  {item.value}
                </div>
                <div className="mt-2 text-[12px] text-slate-500">{item.note}</div>
              </Surface>
            ))}
          </div>
        )}

        <div className="space-y-4">
          <Surface className="rounded-[24px] px-5 py-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div>
                <div className="text-[22px] font-semibold tracking-[-0.03em] text-slate-900">Open Rate by Month</div>
                <div className="mt-1 text-[13px] text-slate-500">Tap a bar to filter, then refine by segment or theme below.</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(["all", ...allSegments] as string[]).map((val) => (
                  <button
                    key={val}
                    onClick={() => { setSegFilter(val); setActiveMonth(null); setActiveTheme(null); }}
                    className="rounded-full border px-3 py-1.5 text-[12px] font-semibold"
                    style={segFilter === val ? { borderColor: color, background: `${color}12`, color } : { borderColor: "#dbe6f3", color: "#64748b" }}
                  >
                    {val === "all" ? "All" : val}
                  </button>
                ))}
              </div>
            </div>

            {/* min-w-[44px] on both rows keeps bars and labels column-aligned when the shared wrapper scrolls */}
            <div className="mt-6 overflow-x-auto">
              <div className="flex h-[118px] items-end gap-2">
                {monthBars.map((month) => {
                  const active = activeMonth === month.month;
                  const barColor = activeMonth ? (active ? color : `${color}88`) : color;
                  return (
                    <button
                      key={month.month}
                      onClick={() => {
                        setActiveMonth((prev) => (prev === month.month ? null : month.month));
                        setActiveTheme(null);
                      }}
                      className="group flex min-w-[44px] flex-1 flex-col items-center justify-end"
                      title={`${month.month}: ${month.open.toFixed(1)}%`}
                    >
                      <div className="mb-2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100">
                        {month.open.toFixed(1)}%
                      </div>
                      <div
                        className={`w-full max-w-[76px] rounded-t-[10px] transition-all ${activeMonth && !active ? "opacity-35" : ""}`}
                        style={{ height: `${month.height}px`, background: barColor }}
                      />
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex gap-2">
                {monthBars.map((month) => (
                  <button
                    key={month.month}
                    onClick={() => {
                      setActiveMonth((prev) => (prev === month.month ? null : month.month));
                      setActiveTheme(null);
                    }}
                    className={`min-w-[44px] flex-1 whitespace-nowrap text-center text-[12px] font-semibold ${activeMonth === month.month ? "text-slate-900" : "text-slate-500"}`}
                  >
                    {month.short}
                  </button>
                ))}
              </div>
            </div>
          </Surface>

          <Surface className="overflow-hidden rounded-[24px]">
            <div className="flex flex-col gap-3 border-b border-[#dbe6f3] px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div>
                <div className="text-[20px] font-semibold tracking-[-0.02em] text-slate-900">
                  {activeTheme ? `${activeTheme} Emails` : activeMonth ? activeMonth : (
                    <button onClick={openAllCampaigns} className="hover:underline underline-offset-2 cursor-pointer">All Campaigns</button>
                  )}
                </div>
                <div className="mt-0.5 text-[12px] text-slate-500">{filteredRows.length} results</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {([["week", "Date"], ["openRate", "Open %"], ["ctr", "CTR %"], ["ctor", "CTOR %"]] as const).map(([field, label]) => (
                  <button
                    key={field}
                    onClick={() => toggleSort(field)}
                    className="rounded-[10px] border px-3 py-1.5 text-[12px] font-medium"
                    style={sortField === field ? { borderColor: color, background: `${color}10`, color } : { borderColor: "#dbe6f3", color: "#64748b" }}
                  >
                    {label} {sortField === field ? (sortDir === "desc" ? "↓" : "↑") : "↕"}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-b border-[#eef3fb] bg-[#fbfcff] px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Month</span>
                <button
                  onClick={() => {
                    setActiveMonth(null);
                    setActiveTheme(null);
                  }}
                  className="rounded-full border px-3 py-1 text-[12px] font-semibold"
                  style={!activeMonth ? { borderColor: color, background: `${color}12`, color } : { borderColor: "#dbe6f3", color: "#64748b" }}
                >
                  All
                </button>
                {monthTrend.map((month) => (
                  <button
                    key={month.month}
                    onClick={() => {
                      setActiveMonth((prev) => (prev === month.month ? null : month.month));
                      setActiveTheme(null);
                    }}
                    className="rounded-full border px-3 py-1 text-[12px] font-semibold"
                    style={activeMonth === month.month ? { borderColor: color, background: `${color}12`, color } : { borderColor: "#dbe6f3", color: "#64748b" }}
                  >
                    {month.month}
                  </button>
                ))}
              </div>
            </div>

            {/* Desktop table header */}
            <div className="hidden sm:grid border-b border-[#dbe6f3] px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500" style={{ gridTemplateColumns: "minmax(0,1fr) 132px 150px 76px 68px 68px" }}>
              <span>Subject Line</span>
              <span>Date · Time</span>
              <span>Segment</span>
              <span>Open %</span>
              <span>CTR %</span>
              <span>CTOR %</span>
            </div>

            <div className="max-h-[540px] overflow-y-auto">
              {filteredRows.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-slate-500">No campaigns match</div>
              ) : (
                filteredRows.map((row, index) => {
                  const tone = openColor(row.open);
                  const theme = classifyTheme(row.subj);
                  const segStyle = SEGMENT_STYLES[row.seg]
                    ? { background: `${SEGMENT_STYLES[row.seg].tone}14`, color: SEGMENT_STYLES[row.seg].tone }
                    : { background: "rgba(100,116,139,0.1)", color: "#64748b" };
                  return (
                    <div key={`${row.week}-${index}`} className="border-b border-[#eef3fb] hover:bg-[#f8fbff]">
                      {/* Mobile card */}
                      <div className="sm:hidden px-4 py-3 space-y-2">
                        <div className="text-[13px] font-medium leading-[1.45] text-slate-900">
                          {row.link ? (
                            <a href={row.link} target="_blank" rel="noopener noreferrer" className="underline decoration-slate-300 underline-offset-2 hover:text-[var(--brand)] hover:decoration-[var(--brand)]" title="View the sent email">
                              {row.subj}
                            </a>
                          ) : row.subj}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${tone}12`, color: tone }}>{theme}</span>
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={segStyle}>{row.seg}</span>
                          <span className="text-[12px] text-slate-500">{row.week}{row.send_day ? ` · ${row.send_day}` : ""}</span>
                        </div>
                        <div className="flex items-center gap-4">
                          <div>
                            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">Open</span>
                            <div className="text-[15px] font-bold" style={{ color: tone }}>{row.open.toFixed(1)}%</div>
                          </div>
                          <div>
                            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">CTR</span>
                            <div className="text-[15px] font-bold" style={{ color }}>{row.ctr.toFixed(2)}%</div>
                          </div>
                          {row.ctor > 0 && (
                            <div>
                              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">CTOR</span>
                              <div className="text-[15px] font-bold" style={{ color: EMAIL_VIOLET }}>{row.ctor.toFixed(2)}%</div>
                            </div>
                          )}
                        </div>
                        {row.notes && <div className="text-[11px] text-slate-500 italic">{row.notes}</div>}
                      </div>
                      {/* Desktop row */}
                      <div className="hidden sm:grid items-start px-5 py-3" style={{ gridTemplateColumns: "minmax(0,1fr) 132px 150px 76px 68px 68px" }}>
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium leading-[1.45] text-slate-900">
                            {row.link ? (
                              <a href={row.link} target="_blank" rel="noopener noreferrer" className="underline decoration-slate-300 underline-offset-2 hover:text-[var(--brand)] hover:decoration-[var(--brand)]" title="View the sent email">
                                {row.subj}
                              </a>
                            ) : row.subj}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${tone}12`, color: tone }}>{theme}</span>
                            {row.notes && <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">{row.notes}</span>}
                          </div>
                        </div>
                        <div className="pt-0.5">
                          <div className="text-[12px] font-medium text-slate-600">{row.week}</div>
                          {row.send_day && <div className="text-[11px] text-slate-500">{row.send_day}{row.send_time ? ` · ${row.send_time}` : ""}</div>}
                        </div>
                        <div className="pt-0.5">
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={segStyle}>{row.seg}</span>
                        </div>
                        <div>
                          <div className="text-[13px] font-bold" style={{ color: tone }}>{row.open.toFixed(1)}%</div>
                          <div className="mt-1 h-[3px] w-12 rounded-full bg-slate-100">
                            <div className="h-full rounded-full" style={{ width: `${Math.min(row.open, 100)}%`, background: tone }} />
                          </div>
                        </div>
                        <div className="pt-0.5 text-[13px] font-semibold" style={{ color }}>{row.ctr.toFixed(2)}%</div>
                        <div className="pt-0.5 text-[13px] font-semibold" style={{ color: row.ctor > 0 ? EMAIL_VIOLET : "#cbd5e1" }}>{row.ctor > 0 ? `${row.ctor.toFixed(2)}%` : "-"}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[#eef3fb] bg-[#fbfcff] px-5 py-2.5 text-[12px] text-slate-500">
              <span>
                Showing {filteredRows.length} of {scopedRows.length} campaigns
                {activeTheme ? ` · ${activeTheme}` : activeMonth ? ` · ${activeMonth}` : ""}
              </span>
              <span className="hidden sm:inline">Click headers to sort</span>
            </div>
          </Surface>

          <Surface className="rounded-[24px] p-5">
            <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Segment Performance</div>
            <div className={`grid gap-3 ${segmentCards.length === 1 ? "" : segmentCards.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
              {segmentCards.map((card) => (
                <div
                  key={card.key}
                  className="rounded-[18px] border p-4"
                  style={{ borderColor: card.border, background: card.surface }}
                >
                  <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{card.label}</div>
                  <div className="mt-3 text-[30px] font-semibold tracking-[-0.04em]" style={{ color: openColor(card.avgOpen) }}>
                    {card.avgOpen.toFixed(1)}%
                  </div>
                  <div className="mt-1 text-[12px] font-semibold text-slate-700">{card.count} sends</div>
                  <div className="text-[12px] text-slate-500">{card.avgCTR.toFixed(2)}% CTR{card.avgCTOR !== null ? ` · ${card.avgCTOR.toFixed(2)}% CTOR` : ""}</div>
                </div>
              ))}
            </div>
            {segmentCards.length > 0 && (
              <div className="mt-4 border-t border-[#eef3fb] pt-4 text-[12px] text-slate-500">
                {segmentCards[0].label} leads with a {segmentCards[0].avgOpen.toFixed(1)}% average open rate.
              </div>
            )}
          </Surface>

          <div className="grid gap-4 xl:grid-cols-[0.42fr_0.58fr]">
            <Surface className="rounded-[24px] p-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Theme Breakdown</div>
              <div className="space-y-2">
                {themeStats.map((theme, index) => (
                  <button
                    key={theme.theme}
                    onClick={() => setActiveTheme((prev) => (prev === theme.theme ? null : theme.theme))}
                    className={`flex w-full items-center gap-3 rounded-[14px] border px-3 py-3 text-left transition ${
                      index === 0 && !activeTheme
                        ? "border-slate-900 bg-slate-900"
                        : activeTheme === theme.theme
                          ? "border-[rgba(47,102,229,0.28)] bg-[rgba(47,102,229,0.06)]"
                          : "border-[#eef3fb] bg-[#fafcff]"
                    }`}
                  >
                    <div className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] text-[11px] font-bold ${
                      index === 0 && !activeTheme ? "bg-white/15 text-white" : "bg-[#e9eef8] text-slate-500"
                    }`}>
                      {index + 1}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className={`truncate text-[12px] font-semibold ${index === 0 && !activeTheme ? "text-white" : "text-slate-900"}`}>{theme.theme}</div>
                      <div className={`text-[12px] ${index === 0 && !activeTheme ? "text-white/45" : "text-slate-500"}`}>{theme.count} sends</div>
                    </div>
                    <div className="text-right">
                      <div
                        className="text-[14px] font-bold"
                        style={{ color: index === 0 && !activeTheme ? "#ffffff" : themeScoreColor(theme.avgOpen) }}
                      >
                        {theme.avgOpen.toFixed(1)}%
                      </div>
                      <div
                        className="text-[12px] font-medium"
                        style={{ color: index === 0 && !activeTheme ? "rgba(255,255,255,0.72)" : EMAIL_BLUE }}
                      >
                        {theme.avgCTR.toFixed(2)}% CTR
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </Surface>

            <Surface className="rounded-[24px] p-5">
              <div className="mb-4 text-[18px] font-semibold tracking-[-0.02em] text-slate-900">Best Subject Lines</div>
              <div className="space-y-2">
                {bestRows.map((row, index) => {
                  const tone = openColor(row.open);
                  return (
                    <div key={`${row.subj}-${index}`} className="flex items-start gap-3 rounded-[14px] border border-[#eef3fb] bg-[#fafcff] px-4 py-3">
                      <div className="min-w-[18px] pt-0.5 text-[12px] font-bold text-slate-500">{index + 1}</div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium leading-[1.45] text-slate-900">{row.subj}</div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${tone}12`, color: tone }}>
                            {classifyTheme(row.subj)}
                          </span>
                          <span className="text-[12px] text-slate-500">{row.week}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[13px] font-bold" style={{ color: tone }}>{row.open.toFixed(1)}%</div>
                        <div className="text-[12px]" style={{ color }}>{row.ctr.toFixed(2)}% CTR</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Surface>
          </div>
        </div>
      </div>

    {/* ── All Campaigns Modal ── */}
    {modalOpen && (
      <div className="fixed bottom-0 left-[220px] right-0 top-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]" onClick={() => setModalOpen(false)}>
        <div className="relative flex h-[92vh] w-[97%] flex-col rounded-[20px] bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
          {/* Header */}
          <div className="flex flex-shrink-0 items-center justify-between border-b border-slate-100 px-6 py-4">
            <div>
              <div className="text-[17px] font-bold tracking-[-0.02em] text-slate-900">{clientName} — All Campaigns</div>
              <div className="text-[12px] text-slate-500">{modalLoading ? "Loading live from GHL…" : modalError ? "Unavailable" : `${modalData.filter(c => !modalSearch || c.name?.toLowerCase().includes(modalSearch.toLowerCase()) || c.subject?.toLowerCase().includes(modalSearch.toLowerCase())).length} campaigns`}</div>
            </div>
            <div className="flex items-center gap-3">
              <input
                value={modalSearch}
                onChange={e => setModalSearch(e.target.value)}
                placeholder="Search client or campaign…"
                className="rounded-[10px] border border-slate-200 bg-slate-50 px-3 py-1.5 text-[13px] text-slate-700 outline-none placeholder:text-slate-400 focus:border-blue-300"
                style={{ width: 220 }}
              />
              <button onClick={() => setModalOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="min-h-0 flex-1 overflow-auto">
            {modalLoading ? (
              <div className="flex h-full items-center justify-center text-[13px] text-slate-400">Fetching live data from GHL…</div>
            ) : modalError ? (
              <div className="flex h-full items-center justify-center text-[13px] text-red-500">{modalError}</div>
            ) : (
              <table className="w-full border-collapse text-[12px]" style={{ minWidth: 1100 }}>
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr>
                    {["Campaign","Subject","Sent Date","Sent","Delivered","Opened","Clicked","Unsubs","Complained","Failed","Open %","Click %","Unsub %","Bounce %","Complaint %","Reply %"].map(h => (
                      <th key={h} className="whitespace-nowrap border-b border-slate-200 px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {modalData
                    .filter(c => !modalSearch || c.name?.toLowerCase().includes(modalSearch.toLowerCase()) || c.subject?.toLowerCase().includes(modalSearch.toLowerCase()))
                    .map((c, i) => (
                      <tr key={i} className={i % 2 === 0 ? "bg-white" : "bg-slate-50/60"}>
                        <td className="border-b border-slate-100 px-3 py-2 text-slate-700" style={{ maxWidth: 200 }}>
                          {c.previewUrl ? <a href={c.previewUrl} target="_blank" rel="noreferrer" className="hover:underline text-blue-600">{c.name}</a> : c.name}
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2 text-slate-500" style={{ maxWidth: 220 }}><span className="block truncate" title={c.subject}>{c.subject}</span></td>
                        <td className="whitespace-nowrap border-b border-slate-100 px-3 py-2 text-slate-600">{c.sentDate}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.sent?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.delivered?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.opened?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.clicked?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.unsubscribed?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.complained?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.failed?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right font-semibold" style={{ color: openColor(c.openRate) }}>{c.openRate?.toFixed(1)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.clickRate?.toFixed(2)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.unsubscribeRate?.toFixed(2)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.bounceRate?.toFixed(2)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.complaintRate?.toFixed(2)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.replyRate?.toFixed(2)}%</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    )}
  </div>
  );
}
