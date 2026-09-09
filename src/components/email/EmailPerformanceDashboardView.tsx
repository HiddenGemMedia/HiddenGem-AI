"use client";

import { useState, useMemo, useEffect } from "react";
import SyncBadge from "@/components/ui/SyncBadge";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";
import { normalizeSegment } from "@/lib/email/segments";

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

// Heatmap cell: white → medium spreadsheet green (matches Google Sheets conditional formatting)
function heatmapCell(value: number, minV: number, maxV: number): { bg: string; fg: string } {
  if (!value || value <= 0 || maxV <= minV) return { bg: "transparent", fg: "#94a3b8" };
  const t = Math.max(0, Math.min(1, (value - minV) / (maxV - minV)));
  // White (255,255,255) → #57BB8A (87,187,138) — Google Sheets green scale
  const r = Math.round(255 + (87  - 255) * t);
  const g = Math.round(255 + (187 - 255) * t);
  const b = Math.round(255 + (138 - 255) * t);
  // Text: always dark green, stronger at higher values
  const fgIntensity = 0.38 + t * 0.22; // 0.38–0.60
  return {
    bg: `rgb(${r},${g},${b})`,
    fg: `rgb(${Math.round(87 * fgIntensity)},${Math.round(187 * fgIntensity * 0.6)},${Math.round(138 * fgIntensity * 0.7)})`,
  };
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
        // Canonicalise the segment here, at the one point rows enter the
        // view, so the filter pills, the segment filter, Segment Performance
        // and the per-row badges all agree. The Sheet-era values are
        // hand-typed and include four spellings of "All Contacts", which
        // otherwise render as four separate pills with split averages.
        const rows = (j.rows ?? []).map((r: Row) => ({
          ...r,
          client: emailSheetClient ?? clientName,
          seg: normalizeSegment(r.seg),
        }));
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

  // All-campaigns modal (single client, GHL data)
  type GhlCampaign = { clientName: string; name: string; subject: string; sentDate: string; sent: number; delivered: number; opened: number; clicked: number; unsubscribed: number; complained: number; failed: number; openRate: number; clickRate: number; unsubscribeRate: number; bounceRate: number; complaintRate: number; replyRate: number; previewUrl?: string; audienceSegment?: string | null; ctr?: number | null; ctor?: number | null };
  const [modalOpen, setModalOpen] = useState(false);
  const [modalData, setModalData] = useState<GhlCampaign[]>([]);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalSearch, setModalSearch] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);

  // All Clients modal
  type AllClientsRow = { client: string; date: string; subject: string; segment: string; sent: number; openRate: number; ctr: number; ctor: number; sendDay: string; sendTime: string; link: string };
  const [acOpen, setAcOpen] = useState(false);
  const [acData, setAcData] = useState<AllClientsRow[]>([]);
  const [acLoading, setAcLoading] = useState(false);
  const [acError, setAcError] = useState<string | null>(null);
  const [acSearch, setAcSearch] = useState("");
  const [acSegFilter, setAcSegFilter] = useState("all");
  const [acMonthFilter, setAcMonthFilter] = useState("all");
  const [acView, setAcView] = useState<"data" | "performance">("data");
  const [acMenuOpen, setAcMenuOpen] = useState(false);

  function openAllClients(view: "data" | "performance" = "data") {
    setAcView(view);
    setAcOpen(true);
    setAcMenuOpen(false);
    // Always refetch on open, stale-while-revalidate. This used to return
    // early whenever acData was already populated, which cached the first
    // response for the life of the page: reopening the modal could not pick up
    // a newer sync (every 4 hours) or a change in what counts as a campaign,
    // and the only way out was a full page reload. Any rows already in hand
    // stay on screen while the refresh runs, so there is no loading flash -
    // the spinner is only for the genuine first load.
    if (!acData.length) {
      setAcLoading(true);
      setAcError(null);
    }
    fetch("/api/v1/email-performance/all-clients", { headers: { "X-Dashboard-Session": "1" } })
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j?.error) throw new Error(j?.error || `Request failed (${r.status})`);
        setAcData(j.rows ?? []);
        setAcError(null); // a good refresh clears a previous failure
      })
      // A failed BACKGROUND refresh keeps the rows already on screen rather
      // than replacing a working table with an error.
      .catch(e => { if (!acData.length) setAcError(e instanceof Error ? e.message : "Could not load data"); })
      .finally(() => setAcLoading(false));
  }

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
    () => (!selectedClient ? [] : allRows.filter(d => d.client === selectedClient)),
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
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
                Email Performance
              </h1>
              <SyncBadge lastSyncedAt={lastSyncedAt} />
            </div>
            <div className="relative flex-shrink-0 mt-1">
              <button
                onClick={() => setAcMenuOpen(v => !v)}
                className="flex items-center gap-2 rounded-[12px] border border-[rgba(47,102,229,0.25)] bg-white px-4 py-2 text-[13px] font-semibold text-[#2f66e5] shadow-sm hover:bg-[rgba(47,102,229,0.06)] transition-colors"
              >
                <svg width="15" height="15" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <circle cx="4" cy="5" r="2" fill="currentColor" opacity=".7"/>
                  <circle cx="11" cy="5" r="2" fill="currentColor" opacity=".7"/>
                  <circle cx="4" cy="10" r="2" fill="currentColor"/>
                  <circle cx="11" cy="10" r="2" fill="currentColor"/>
                </svg>
                All Clients
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className={`transition-transform duration-150 ${acMenuOpen ? "rotate-180" : ""}`}>
                  <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              {acMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setAcMenuOpen(false)} />
                  <div className="absolute right-0 top-full z-50 mt-2 w-52 rounded-[16px] border border-slate-100 bg-white py-2 shadow-xl">
                    <button
                      onClick={() => openAllClients("data")}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 transition-colors"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-blue-50">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                          <rect x="1" y="9" width="3" height="6" rx="1" fill="#2F66E5" opacity=".7"/>
                          <rect x="6" y="5" width="3" height="10" rx="1" fill="#2F66E5"/>
                          <rect x="11" y="2" width="3" height="13" rx="1" fill="#2F66E5" opacity=".5"/>
                        </svg>
                      </span>
                      <div>
                        <div className="text-[13px] font-semibold text-slate-800">Data</div>
                        <div className="text-[11px] text-slate-400">All campaigns table</div>
                      </div>
                    </button>
                    <button
                      onClick={() => openAllClients("performance")}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 transition-colors"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-green-50">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                          <polyline points="1,13 5,8 8,10 12,4 15,6" stroke="#16a34a" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
                          <polyline points="12,4 15,4 15,6" stroke="#16a34a" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
                        </svg>
                      </span>
                      <div>
                        <div className="text-[13px] font-semibold text-slate-800">Performance</div>
                        <div className="text-[11px] text-slate-400">Trends &amp; insights</div>
                      </div>
                    </button>
                  </div>
                </>
              )}
            </div>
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

    {/* ── All Clients Modal ── */}
    {acOpen && (() => {
      // Only 3 valid segments; normalize by the first word to handle any letter-swap typos
      const allSegs = ["all", ...Array.from(new Set(acData.map(r => normalizeSegment(r.segment)).filter(Boolean))).sort()];
      // Derive sorted months from data (newest first)
      const availableMonths = Array.from(new Set(acData.map(r => r.date.slice(0, 7)).filter(Boolean)))
        .sort((a, b) => b.localeCompare(a));
      function monthLabel2(ym: string): string {
        const [y, m] = ym.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("default", { month: "long", year: "numeric", timeZone: "UTC" });
      }

      const filtered = acData.filter(r => {
        const q = acSearch.toLowerCase();
        const matchQ = !q || r.client.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q);
        const matchSeg = acSegFilter === "all" || normalizeSegment(r.segment) === acSegFilter;
        const matchMonth = acMonthFilter === "all" || r.date.startsWith(acMonthFilter);
        return matchQ && matchSeg && matchMonth;
      });

      // Compute column ranges for heatmap
      const opens = filtered.map(r => r.openRate).filter(v => v > 0);
      const ctrs  = filtered.map(r => r.ctr).filter(v => v > 0);
      const ctors = filtered.map(r => r.ctor).filter(v => v > 0);
      const minOpen = Math.min(...opens), maxOpen = Math.max(...opens);
      const minCtr  = Math.min(...ctrs),  maxCtr  = Math.max(...ctrs);
      const minCtor = Math.min(...ctors), maxCtor = Math.max(...ctors);

      // Unique client list for color dots
      const allClientNames = Array.from(new Set(acData.map(r => r.client))).sort();
      const dotColor: Record<string, string> = {};
      allClientNames.forEach((c, i) => { dotColor[c] = PALETTE[i % PALETTE.length]; });

      // Group rows with month header separators
      const rows: Array<{ type: "header"; label: string } | { type: "row"; row: AllClientsRow }> = [];
      let lastMonth = "";
      for (const row of filtered) {
        const [y, m] = row.date.split("-").map(Number);
        const monthKey = `${y}-${String(m).padStart(2, "0")}`;
        if (monthKey !== lastMonth) {
          const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString("default", { month: "long", year: "numeric", timeZone: "UTC" });
          rows.push({ type: "header", label });
          lastMonth = monthKey;
        }
        rows.push({ type: "row", row });
      }

      // ── Performance analytics (computed from full acData, not filtered) ──
      function parseHour(t: string): number | null {
        const m = t?.match(/(\d+):\d+\s*(AM|PM)/i);
        if (!m) return null;
        let h = parseInt(m[1]);
        if (m[2].toUpperCase() === "PM" && h !== 12) h += 12;
        if (m[2].toUpperCase() === "AM" && h === 12) h = 0;
        return h;
      }
      function getDayFromDate(dateStr: string): string {
        if (!dateStr) return "";
        const d = new Date(dateStr + "T12:00:00");
        return ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][d.getDay()];
      }
      // Month performance
      const monthPerfMap: Record<string, { opens: number[]; ctrs: number[]; ctors: number[] }> = {};
      acData.forEach(r => {
        if (!r.date || r.openRate <= 0) return;
        const ym = r.date.slice(0, 7);
        if (!monthPerfMap[ym]) monthPerfMap[ym] = { opens: [], ctrs: [], ctors: [] };
        monthPerfMap[ym].opens.push(r.openRate);
        if (r.ctr > 0) monthPerfMap[ym].ctrs.push(r.ctr);
        if (r.ctor > 0) monthPerfMap[ym].ctors.push(r.ctor);
      });
      const monthPerf = Object.entries(monthPerfMap)
        .map(([ym, v]) => ({
          ym, label: monthLabel2(ym),
          avgOpen: v.opens.reduce((a,b) => a+b, 0) / v.opens.length,
          avgCtr:  v.ctrs.length  ? v.ctrs.reduce((a,b)  => a+b, 0) / v.ctrs.length  : 0,
          avgCtor: v.ctors.length ? v.ctors.reduce((a,b) => a+b, 0) / v.ctors.length : 0,
          count: v.opens.length,
        }))
        .sort((a, b) => b.avgOpen - a.avgOpen);
      // Time-of-day performance
      const TIME_BUCKETS = [
        { label: "Morning",         sub: "6 – 10 AM",   test: (h: number) => h >= 6  && h < 10  },
        { label: "Mid-Morning",     sub: "10 AM – 12",  test: (h: number) => h >= 10 && h < 12  },
        { label: "Afternoon",       sub: "12 – 3 PM",   test: (h: number) => h >= 12 && h < 15  },
        { label: "Late Afternoon",  sub: "3 – 6 PM",    test: (h: number) => h >= 15 && h < 18  },
        { label: "Evening",         sub: "6 PM +",      test: (h: number) => h >= 18             },
      ];
      const timePerf = TIME_BUCKETS.map(bucket => {
        const rows = acData.filter(r => { const h = parseHour(r.sendTime); return h !== null && bucket.test(h) && r.openRate > 0; });
        if (!rows.length) return null;
        const ctrR = rows.filter(r => r.ctr > 0);
        const ctorR = rows.filter(r => r.ctor > 0);
        return { label: bucket.label, sub: bucket.sub,
          avgOpen: rows.reduce((a,r) => a+r.openRate, 0) / rows.length,
          avgCtr:  ctrR.length  ? ctrR.reduce((a,r)  => a+r.ctr, 0)  / ctrR.length  : 0,
          avgCtor: ctorR.length ? ctorR.reduce((a,r) => a+r.ctor, 0) / ctorR.length : 0,
          count: rows.length };
      }).filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => b.avgOpen - a.avgOpen);
      // Day-of-week performance
      const DAY_ORDER = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
      const dayMap: Record<string, { opens: number[]; ctrs: number[]; ctors: number[] }> = {};
      acData.forEach(r => {
        if (r.openRate <= 0) return;
        const raw = r.sendDay || getDayFromDate(r.date);
        const day = DAY_ORDER.find(d => d.toLowerCase().startsWith(raw.toLowerCase().slice(0, 3)));
        if (!day) return;
        if (!dayMap[day]) dayMap[day] = { opens: [], ctrs: [], ctors: [] };
        dayMap[day].opens.push(r.openRate);
        if (r.ctr > 0)  dayMap[day].ctrs.push(r.ctr);
        if (r.ctor > 0) dayMap[day].ctors.push(r.ctor);
      });
      // Best time per day: for each day, find the time bucket with highest avg open rate
      const dayBestTime: Record<string, string> = {};
      DAY_ORDER.forEach(day => {
        const dayRows = acData.filter(r => {
          if (r.openRate <= 0) return false;
          const raw = r.sendDay || getDayFromDate(r.date);
          return DAY_ORDER.find(d => d.toLowerCase().startsWith(raw.toLowerCase().slice(0, 3))) === day;
        });
        let bestBucket: string | null = null;
        let bestBucketOpen = -1;
        TIME_BUCKETS.forEach(bucket => {
          const rows = dayRows.filter(r => { const h = parseHour(r.sendTime); return h !== null && bucket.test(h); });
          if (!rows.length) return;
          const avg = rows.reduce((a, r) => a + r.openRate, 0) / rows.length;
          if (avg > bestBucketOpen) { bestBucketOpen = avg; bestBucket = bucket.sub; }
        });
        if (bestBucket) dayBestTime[day] = bestBucket;
      });
      const dayPerf = DAY_ORDER.filter(d => dayMap[d]).map(d => ({
        label: d, short: d.slice(0, 3),
        avgOpen: dayMap[d].opens.reduce((a,b) => a+b, 0) / dayMap[d].opens.length,
        avgCtr:  dayMap[d].ctrs.length  ? dayMap[d].ctrs.reduce((a,b)  => a+b, 0) / dayMap[d].ctrs.length  : 0,
        avgCtor: dayMap[d].ctors.length ? dayMap[d].ctors.reduce((a,b) => a+b, 0) / dayMap[d].ctors.length : 0,
        count: dayMap[d].opens.length,
        bestTime: dayBestTime[d] ?? null,
      }));
      const maxDayOpen = Math.max(...dayPerf.map(d => d.avgOpen), 1);
      const bestDay = [...dayPerf].sort((a,b) => b.avgOpen - a.avgOpen)[0];
      const bestTime = timePerf[0];

      return (
        <div
          className="fixed bottom-0 right-0 top-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]"
          style={{ left: 220 }}
          onClick={() => setAcOpen(false)}
        >
          <div
            className="relative flex flex-col rounded-[20px] bg-white shadow-2xl"
            style={{ width: "97%", height: "94vh" }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex flex-shrink-0 flex-col gap-3 border-b border-slate-100 px-6 py-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-[18px] font-bold tracking-[-0.025em] text-slate-900">All Clients — Email Performance</div>
                  <div className="mt-0.5 text-[12px] text-slate-500">
                    {acLoading ? "Loading…" : acError ? "Error" : `${acData.length.toLocaleString()} campaigns · ${allClientNames.length} clients`}
                  </div>
                  {/* View tabs */}
                  <div className="mt-2 flex items-center gap-1.5">
                    {([["data","Data"], ["performance","Performance"]] as const).map(([v, label]) => (
                      <button key={v} onClick={() => setAcView(v)}
                        className="rounded-[10px] px-3.5 py-1.5 text-[12px] font-semibold transition-colors"
                        style={acView === v
                          ? { background: EMAIL_BLUE, color: "white" }
                          : { background: "rgba(47,102,229,0.07)", color: EMAIL_BLUE }
                        }
                      >{label}</button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={acSearch}
                    onChange={e => setAcSearch(e.target.value)}
                    placeholder="Search client or subject…"
                    className="rounded-[10px] border border-slate-200 bg-slate-50 px-3 py-1.5 text-[13px] text-slate-700 outline-none placeholder:text-slate-400 focus:border-blue-300"
                    style={{ width: 230 }}
                  />
                  <button onClick={() => setAcOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                  </button>
                </div>
              </div>
              {/* Filters row: segment pills + month picker + legend — data view only */}
              {acView === "data" && <div className="flex flex-wrap items-center gap-1.5">
                {/* Segment pills */}
                {allSegs.map(seg => {
                  const style = SEGMENT_STYLES[seg];
                  const active = acSegFilter === seg;
                  return (
                    <button
                      key={seg}
                      onClick={() => setAcSegFilter(seg)}
                      className="rounded-full border px-3 py-1 text-[12px] font-semibold transition-colors"
                      style={active
                        ? { borderColor: style?.tone ?? EMAIL_BLUE, background: `${style?.tone ?? EMAIL_BLUE}14`, color: style?.tone ?? EMAIL_BLUE }
                        : { borderColor: "#dbe6f3", color: "#64748b" }
                      }
                    >
                      {seg === "all" ? "All Segments" : seg}
                    </button>
                  );
                })}

                {/* Month picker */}
                <div className="flex items-center gap-1.5 rounded-full border border-[#dbe6f3] bg-white px-3 py-1" style={{ marginLeft: 4 }}>
                  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" className="shrink-0 text-slate-400">
                    <rect x="1" y="2" width="11" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.2"/>
                    <path d="M1 5h11" stroke="currentColor" strokeWidth="1.2"/>
                    <path d="M4 1v2M9 1v2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                    <rect x="3.5" y="7" width="2" height="1.5" rx="0.4" fill="currentColor" opacity=".5"/>
                    <rect x="7.5" y="7" width="2" height="1.5" rx="0.4" fill="currentColor" opacity=".5"/>
                  </svg>
                  <select
                    value={acMonthFilter}
                    onChange={e => setAcMonthFilter(e.target.value)}
                    className="bg-transparent text-[12px] font-semibold text-slate-600 outline-none cursor-pointer"
                    style={{ appearance: "none", paddingRight: 2 }}
                  >
                    <option value="all">All Months</option>
                    {availableMonths.map(ym => (
                      <option key={ym} value={ym}>{monthLabel2(ym)}</option>
                    ))}
                  </select>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="shrink-0 text-slate-400 pointer-events-none">
                    <path d="M2 4l3 3 3-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>

                {/* Color legend */}
                <div className="ml-auto flex items-center gap-3 text-[11px] text-slate-500">
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-3 w-3 rounded-sm border border-slate-200" style={{ background: "rgb(245,252,249)" }}/>Low
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-3 w-3 rounded-sm" style={{ background: "rgb(171,221,196)" }}/>Mid
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-3 w-3 rounded-sm" style={{ background: "rgb(87,187,138)" }}/>High
                  </span>
                </div>
              </div>}
            </div>

            {/* ── Performance view ── */}
            {acView === "performance" && (
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
                {acLoading ? (
                  <div className="flex h-64 items-center justify-center text-[13px] text-slate-400">Loading analytics…</div>
                ) : acError ? (
                  <div className="text-[13px] text-red-500">{acError}</div>
                ) : (
                  <div className="mx-auto max-w-[860px] space-y-8">

                    {/* Top 3 Months */}
                    <section>
                      <div className="mb-1 text-[16px] font-bold tracking-[-0.02em] text-slate-900">🏆 Top 3 Months by Open Rate</div>
                      <div className="mb-4 text-[12px] text-slate-500">Highest average open rate across all {allClientNames.length} clients</div>
                      <div className="grid grid-cols-3 gap-4">
                        {monthPerf.slice(0, 3).map((m, i) => {
                          const medals = ["🥇","🥈","🥉"];
                          return (
                            <div key={m.ym} className="rounded-[18px] border border-slate-100 bg-white p-5 shadow-[0_2px_12px_rgba(15,23,42,0.04)]">
                              <div className="mb-3 flex items-center justify-between">
                                <span className="text-[20px]">{medals[i]}</span>
                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">{m.count} campaigns</span>
                              </div>
                              <div className="mb-2 text-[13px] font-semibold text-slate-600">{m.label}</div>
                              <div className="text-[38px] font-bold leading-none tracking-[-0.04em]" style={{ color: "rgb(22,101,52)" }}>{m.avgOpen.toFixed(1)}%</div>
                              <div className="mb-3 mt-1 text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Avg Open Rate</div>
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-[12px]">
                                  <span className="text-slate-500">CTR</span>
                                  <span className="font-bold" style={{ color: EMAIL_BLUE }}>{m.avgCtr.toFixed(2)}%</span>
                                </div>
                                {m.avgCtor > 0 && (
                                  <div className="flex items-center justify-between text-[12px]">
                                    <span className="text-slate-500">CTOR</span>
                                    <span className="font-bold" style={{ color: EMAIL_VIOLET }}>{m.avgCtor.toFixed(2)}%</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>

                    {/* Best Send Time */}
                    {timePerf.length > 0 && (
                      <section>
                        <div className="mb-1 text-[16px] font-bold tracking-[-0.02em] text-slate-900">⏱ Best Time to Send</div>
                        <div className="mb-4 text-[12px] text-slate-500">Average open rate by send time slot (Eastern time)</div>
                        <div className="rounded-[18px] border border-slate-100 bg-white overflow-hidden shadow-[0_2px_12px_rgba(15,23,42,0.04)]">
                          {timePerf.map((t, i) => {
                            const maxOpen = timePerf[0].avgOpen;
                            const barW = (t.avgOpen / maxOpen) * 100;
                            const isTop = i === 0;
                            return (
                              <div key={t.label} className={`flex items-center gap-4 px-5 py-4 ${i < timePerf.length - 1 ? "border-b border-slate-50" : ""} ${isTop ? "bg-emerald-50/40" : ""}`}>
                                <div className="w-36 shrink-0">
                                  <div className="text-[13px] font-semibold text-slate-800">{t.label}</div>
                                  <div className="text-[11px] text-slate-400">{t.sub}</div>
                                </div>
                                <div className="flex-1">
                                  <div className="h-[7px] w-full rounded-full bg-slate-100 overflow-hidden">
                                    <div className="h-full rounded-full transition-all" style={{ width: `${barW}%`, background: isTop ? "rgb(87,187,138)" : "rgba(87,187,138,0.45)" }} />
                                  </div>
                                </div>
                                <div className="w-12 shrink-0 text-right text-[14px] font-bold" style={{ color: isTop ? "rgb(22,101,52)" : "#64748b" }}>{t.avgOpen.toFixed(1)}%</div>
                                <div className="w-16 shrink-0 text-right text-[12px] font-semibold" style={{ color: EMAIL_BLUE }}>{t.avgCtr.toFixed(2)}% CTR</div>
                                <div className="w-10 shrink-0 text-right text-[11px] text-slate-400">{t.count}</div>
                                {isTop && <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">Best</span>}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Best Send Day */}
                    {dayPerf.length > 0 && (
                      <section>
                        <div className="mb-1 text-[16px] font-bold tracking-[-0.02em] text-slate-900">📅 Best Day to Send</div>
                        <div className="mb-4 text-[12px] text-slate-500">Average open rate by day of week across all clients</div>
                        <div className="grid grid-cols-7 gap-2.5">
                          {dayPerf.map(d => {
                            const isTop = d.label === bestDay?.label;
                            const barH = Math.max((d.avgOpen / maxDayOpen) * 88, 12);
                            return (
                              <div key={d.label} className={`flex flex-col items-center rounded-[16px] border p-3 ${isTop ? "border-emerald-200 bg-emerald-50" : "border-slate-100 bg-slate-50/50"}`}>
                                <div className="mb-2 text-[11px] font-bold text-slate-500">{d.short}</div>
                                <div className="flex items-end justify-center" style={{ height: 88 }}>
                                  <div className="w-8 rounded-t-[8px] transition-all" style={{ height: `${barH}px`, background: isTop ? "rgb(87,187,138)" : "rgba(87,187,138,0.38)" }} />
                                </div>
                                <div className="mt-2 text-[15px] font-bold" style={{ color: isTop ? "rgb(22,101,52)" : "#64748b" }}>{d.avgOpen.toFixed(1)}%</div>
                                <div className="text-[11px] font-semibold" style={{ color: EMAIL_BLUE }}>{d.avgCtr.toFixed(2)}% CTR</div>
                                <div className="mt-1 text-[10px] text-slate-400">{d.count} campaigns</div>
                                {d.bestTime && (
                                  <div className="mt-1.5 w-full rounded-[8px] bg-white/70 px-1.5 py-1 text-center text-[9px] font-semibold leading-tight text-slate-500 border border-slate-100">
                                    ⏱ {d.bestTime}
                                  </div>
                                )}
                                {isTop && <span className="mt-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700">Best</span>}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Key Takeaways */}
                    <section>
                      <div className="mb-3 text-[16px] font-bold tracking-[-0.02em] text-slate-900">💡 Key Takeaways</div>
                      <div className="rounded-[18px] border border-slate-100 bg-white p-5 shadow-[0_2px_12px_rgba(15,23,42,0.04)]">
                        <ul className="space-y-3">
                          {[
                            `Best month: ${monthPerf[0]?.label} — ${monthPerf[0]?.avgOpen.toFixed(1)}% avg open, ${monthPerf[0]?.avgCtr.toFixed(2)}% CTR across ${monthPerf[0]?.count} campaigns`,
                            bestTime ? `Best send time: ${bestTime.label} (${bestTime.sub}) → ${bestTime.avgOpen.toFixed(1)}% avg open, ${bestTime.avgCtr.toFixed(2)}% CTR` : null,
                            bestDay ? `Best send day: ${bestDay.label} → ${bestDay.avgOpen.toFixed(1)}% avg open, ${bestDay.avgCtr.toFixed(2)}% CTR` : null,
                            monthPerf.length > 3 ? `Weakest month: ${monthPerf[monthPerf.length-1]?.label} at ${monthPerf[monthPerf.length-1]?.avgOpen.toFixed(1)}% — worth reviewing send strategy for that period` : null,
                          ].filter(Boolean).map((tip, i) => (
                            <li key={i} className="flex items-start gap-3 text-[13px] text-slate-700">
                              <span className="mt-0.5 shrink-0 text-[14px] font-bold text-emerald-500">→</span>
                              {tip}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </section>

                  </div>
                )}
              </div>
            )}

            {/* ── Data table view ── */}
            {acView === "data" && <div className="min-h-0 flex-1 overflow-auto">
              {acLoading ? (
                <div className="flex h-full items-center justify-center text-[13px] text-slate-400">Loading all clients…</div>
              ) : acError ? (
                <div className="flex h-full items-center justify-center text-[13px] text-red-500">{acError}</div>
              ) : filtered.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[13px] text-slate-400">No campaigns match</div>
              ) : (
                <table className="w-full border-collapse text-[12px]" style={{ minWidth: 1020 }}>
                  <thead className="sticky top-0 z-10 bg-slate-50">
                    <tr>
                      {["Client","Date Sent","Day","⏱ Time","Subject Line","Segment","Audience","Open %","CTR %","CTOR %",""].map((h, i) => (
                        <th
                          key={`${h}-${i}`}
                          className="border-b border-slate-200 px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 whitespace-nowrap"
                          style={i >= 7 && i <= 9 ? { textAlign: "center" } : {}}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((item, i) => {
                      if (item.type === "header") {
                        return (
                          <tr key={`mh-${i}`} className="bg-slate-50/80">
                            <td colSpan={11} className="border-b border-t border-slate-200 px-3 py-1.5">
                              <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-400">{item.label}</span>
                            </td>
                          </tr>
                        );
                      }
                      const r = item.row;
                      const openStyle = heatmapCell(r.openRate, minOpen, maxOpen);
                      const ctrStyle  = heatmapCell(r.ctr,      minCtr,  maxCtr);
                      const ctorStyle = heatmapCell(r.ctor,     minCtor, maxCtor);
                      const segNorm   = normalizeSegment(r.segment);
                      const segStyle  = SEGMENT_STYLES[segNorm];
                      return (
                        <tr key={`r-${i}`} className="border-b border-slate-100 hover:bg-blue-50/30 transition-colors">
                          {/* Client */}
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                                style={{ background: dotColor[r.client] ?? EMAIL_BLUE }}
                              >
                                {initials(r.client)}
                              </span>
                              <span className="text-[12px] font-medium text-slate-800 whitespace-nowrap">{r.client}</span>
                            </div>
                          </td>
                          {/* Date */}
                          <td className="px-3 py-2 whitespace-nowrap text-[12px] text-slate-600">{r.date}</td>
                          {/* Day */}
                          <td className="px-3 py-2 whitespace-nowrap text-[12px] text-slate-500">
                            {r.sendDay || (r.date ? new Date(r.date + "T12:00:00").toLocaleString("default", { weekday: "short" }) : "—")}
                          </td>
                          {/* Time */}
                          <td className="px-3 py-2 whitespace-nowrap text-[12px] text-slate-500">{r.sendTime || "—"}</td>
                          {/* Subject */}
                          <td className="px-3 py-2" style={{ maxWidth: 260 }}>
                            <span className="block truncate text-[12px] text-slate-700" title={r.subject}>{r.subject}</span>
                          </td>
                          {/* Segment */}
                          <td className="px-3 py-2 whitespace-nowrap">
                            {segNorm ? (
                              <span
                                className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap"
                                style={segStyle
                                  ? { background: `${segStyle.tone}14`, color: segStyle.tone }
                                  : { background: "rgba(100,116,139,0.1)", color: "#64748b" }
                                }
                              >
                                {segNorm}
                              </span>
                            ) : <span className="text-slate-300">—</span>}
                          </td>
                          {/* Audience */}
                          <td className="px-3 py-2 text-right text-[12px] text-slate-600 tabular-nums">{r.sent?.toLocaleString() ?? "—"}</td>
                          {/* Open % */}
                          <td className="px-1.5 py-1.5 text-center" style={{ minWidth: 68 }}>
                            <span
                              className="inline-block w-full rounded-[6px] px-2 py-1 text-center text-[12px] font-bold tabular-nums"
                              style={{ background: openStyle.bg, color: openStyle.fg || "#94a3b8" }}
                            >
                              {r.openRate > 0 ? `${r.openRate.toFixed(1)}%` : "—"}
                            </span>
                          </td>
                          {/* CTR % */}
                          <td className="px-1.5 py-1.5 text-center" style={{ minWidth: 62 }}>
                            <span
                              className="inline-block w-full rounded-[6px] px-2 py-1 text-center text-[12px] font-bold tabular-nums"
                              style={{ background: ctrStyle.bg, color: ctrStyle.fg || "#94a3b8" }}
                            >
                              {r.ctr > 0 ? `${r.ctr.toFixed(2)}%` : "—"}
                            </span>
                          </td>
                          {/* CTOR % */}
                          <td className="px-1.5 py-1.5 text-center" style={{ minWidth: 62 }}>
                            <span
                              className="inline-block w-full rounded-[6px] px-2 py-1 text-center text-[12px] font-bold tabular-nums"
                              style={{ background: ctorStyle.bg, color: ctorStyle.fg || "#94a3b8" }}
                            >
                              {r.ctor > 0 ? `${r.ctor.toFixed(2)}%` : "—"}
                            </span>
                          </td>
                          {/* Link */}
                          <td className="px-3 py-2 text-center">
                            {r.link ? (
                              <a href={r.link} target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-blue-500" title="View email">
                                <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
                                  <path d="M5.5 2H2a1 1 0 00-1 1v8a1 1 0 001 1h8a1 1 0 001-1V7.5M7.5 1H12m0 0v4.5M12 1L5.5 7.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
                                </svg>
                              </a>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>}

            {/* Footer — data view only */}
            {acView === "data" && !acLoading && !acError && (
              <div className="flex flex-shrink-0 items-center justify-between border-t border-slate-100 bg-slate-50/60 px-6 py-2.5 text-[12px] text-slate-500">
                <span>Showing {filtered.length.toLocaleString()} of {acData.length.toLocaleString()} campaigns</span>
                <span>Color scale: low → mid → high within visible data</span>
              </div>
            )}
          </div>
        </div>
      );
    })()}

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
                    {["Campaign","Subject","Sent Date","Segment","Sent","Delivered","Opened","Clicked","Unsubs","Complained","Failed","Open %","CTR %","CTOR %","Unsub %","Bounce %","Complaint %","Reply %"].map(h => (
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
                        <td className="border-b border-slate-100 px-3 py-2 text-slate-600">
                          {c.audienceSegment ? (
                            <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap"
                              style={SEGMENT_STYLES[c.audienceSegment]
                                ? { background: `${SEGMENT_STYLES[c.audienceSegment].tone}14`, color: SEGMENT_STYLES[c.audienceSegment].tone }
                                : { background: "rgba(100,116,139,0.1)", color: "#64748b" }}>
                              {c.audienceSegment}
                            </span>
                          ) : <span className="text-slate-300">—</span>}
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.sent?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.delivered?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.opened?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.clicked?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.unsubscribed?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.complained?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right text-slate-700">{c.failed?.toLocaleString()}</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right font-semibold" style={{ color: openColor(c.openRate) }}>{c.openRate?.toFixed(1)}%</td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right font-semibold" style={{ color: EMAIL_BLUE }}>
                          {(c.ctr ?? c.clickRate) != null ? `${(c.ctr ?? c.clickRate)!.toFixed(2)}%` : "—"}
                        </td>
                        <td className="border-b border-slate-100 px-3 py-2 text-right font-semibold" style={{ color: c.ctor != null ? EMAIL_VIOLET : "#cbd5e1" }}>
                          {c.ctor != null ? `${c.ctor.toFixed(2)}%` : "—"}
                        </td>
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
