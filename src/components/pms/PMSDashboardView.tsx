"use client";

import React, { useMemo, useState, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

/* ─────────────────────── colour tokens (match Performance page) ─────────────────────── */
const C = {
  brand:      "#2f66e5",
  brandLight: "rgba(47,102,229,0.10)",
  purple:     "#7c4df3",
  emerald:    "#10b981",
  emeraldBg:  "rgba(16,185,129,0.10)",
  amber:      "#f59e0b",
  amberBg:    "rgba(245,158,11,0.10)",
  red:        "#ef4444",
  redBg:      "rgba(239,68,68,0.10)",
  ink:        "#0f172a",
  sub:        "#64748b",
  muted:      "#94a3b8",
  border:     "#dbe6f3",
  bg:         "#eef4fd",
  surface:    "#ffffff",
  offWhite:   "#f8fafc",
};

/* ─────────────────────────── DATA ─────────────────────────── */
// Static fallbacks - replaced at runtime by live API data
const PROPERTY_COLORS = [C.brand, C.purple, C.emerald, C.amber, "#06b6d4", C.red, "#ec4899", "#8b5cf6", "#14b8a6"];

// Per-property currency from the pricing API (defaults to USD)
const CURRENCY_SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", CAD: "C$", AUD: "A$", NZD: "NZ$" };
const currencySymbol = (c?: string | null) => CURRENCY_SYMBOLS[(c ?? "USD").toUpperCase()] ?? "$";



/* ─────────────────────────── SHARED STYLES ─────────────────────────── */
const card: React.CSSProperties = {
  background: C.surface,
  borderRadius: 22,
  border: `1px solid ${C.border}`,
  boxShadow: "0 8px 22px rgba(15,23,42,0.04)",
  padding: 26,
};

const sectionLabelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.14em",
  textTransform: "uppercase",
  color: C.sub,
  marginBottom: 16,
  marginTop: 36,
  display: "flex",
  alignItems: "center",
  gap: 10,
};

/* Phone-width viewport: charts thin their axis labels, drop per-point markers
   and shrink heights so 13-25 monthly categories stay legible instead of
   smearing into overlapping rotated text. */
function useCompactViewport(bp = 640): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${bp}px)`);
    const update = () => setCompact(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [bp]);
  return compact;
}

/* ─────────────────────────── ADR APEX CHART ─────────────────────────── */
function AdrChart({ adrValues, priceValues, labels, sym = "$", currentIdx = 12 }: { adrValues: number[]; priceValues: number[]; labels: string[]; sym?: string; currentIdx?: number }) {
  const compact = useCompactViewport();
  if (adrValues.length === 0) return null;
  const allVals = [...adrValues, ...priceValues].filter(v => v > 0);
  const maxV = allVals.length > 0 ? Math.ceil(Math.max(...allVals) * 1.15 / 100) * 100 : 500;

  const currentMonthLabel = labels[currentIdx] ?? "";
  // Months with no bookings/rate carry 0 from the API - that's "no data", not a
  // $0 price. Nulls make the line break into gaps instead of diving to $0.
  const adrData   = adrValues.map(v => (v > 0 ? v : null));
  const priceData = priceValues.map(v => (v > 0 ? v : null));
  // Show every Nth month label (the current month always shows): ~6 ticks fit a
  // phone, ~13 fit desktop. 25 labels rendered raw is unreadable at any size.
  const labelStep = Math.max(1, Math.ceil(labels.length / (compact ? 6 : 13)));

  const options: ApexCharts.ApexOptions = {
    chart: {
      type: "line",
      toolbar: { show: false },
      zoom: { enabled: false },
      animations: { enabled: true, speed: 400 },
      background: "transparent",
      sparkline: { enabled: false },
    },
    stroke: {
      curve: "smooth",
      width: [3, 2],
      dashArray: [0, 6],
    },
    colors: [C.brand, C.amber],
    fill: {
      type: ["gradient", "solid"],
      gradient: {
        shade: "light",
        type: "vertical",
        shadeIntensity: 0.3,
        opacityFrom: 0.18,
        opacityTo: 0,
        stops: [0, 100],
      },
    },
    markers: {
      // On phones the per-point circles just add noise on 25 dense points -
      // the crosshair tooltip carries the values.
      size: compact ? [0, 0] : [4, 0],
      colors: ["#fff"],
      strokeColors: [C.brand],
      strokeWidth: 2.5,
      hover: { size: compact ? 5 : 6 },
    },
    annotations: {
      xaxis: [{
        x: currentMonthLabel,
        borderColor: C.brand,
        borderWidth: 1.5,
        strokeDashArray: 4,
        label: {
          text: "Today",
          position: "top",
          orientation: "horizontal",
          style: {
            background: C.brand,
            color: "#fff",
            fontSize: "10px",
            fontWeight: "700",
            fontFamily: "inherit",
            padding: { top: 3, bottom: 3, left: 7, right: 7 },
          },
        },
      }],
    },
    xaxis: {
      categories: labels,
      axisBorder: { show: false },
      axisTicks: { show: false },
      labels: {
        rotate: 0,
        hideOverlappingLabels: true,
        trim: false,
        style: { fontSize: compact ? "10px" : "11px", fontWeight: "600", fontFamily: "inherit" },
        formatter: (val: string) => {
          if (val === currentMonthLabel) return `[${val}]`;
          const i = labels.indexOf(val);
          return i % labelStep === 0 ? val : "";
        },
      },
    },
    yaxis: {
      min: 0,
      max: maxV,
      tickAmount: 5,
      labels: {
        style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600", fontFamily: "inherit" },
        formatter: (v: number) => `${sym}${Math.round(v)}`,
      },
    },
    grid: {
      borderColor: "#e2e8f0",
      strokeDashArray: 4,
      xaxis: { lines: { show: false } },
      yaxis: { lines: { show: true } },
      padding: { top: 10, right: compact ? 4 : 10, bottom: 0, left: compact ? 4 : 10 },
    },
    tooltip: {
      theme: "light",
      shared: true,
      intersect: false,
      y: { formatter: (v: number) => `${sym}${Math.round(v).toLocaleString()}` },
      style: { fontSize: "12px", fontFamily: "inherit" },
    },
    legend: { show: false },
    dataLabels: { enabled: false },
  };

  const series = [
    { name: "ADR", type: "area", data: adrData },
    { name: "Est. Listed Price", type: "line", data: priceData },
  ];

  return <Chart type="line" height={compact ? 240 : 320} width="100%" options={options} series={series} />;
}

/* ─────────────────────────── STAY DONUT APEX ─────────────────────────── */
function StayDonut({ data }: { data: Array<{ label: string; pct: number; color: string }> }) {
  const options: ApexCharts.ApexOptions = {
    chart: { type: "donut", background: "transparent", animations: { enabled: true, speed: 400 } },
    labels: data.map(d => d.label),
    colors: data.map(d => d.color),
    dataLabels: { enabled: false },
    legend: { show: false },
    plotOptions: {
      pie: {
        donut: {
          size: "62%",
          labels: {
            show: true,
            name: { show: true, fontSize: "11px", fontFamily: "inherit", color: "#64748b", offsetY: 4 },
            value: { show: true, fontSize: "18px", fontWeight: "800", fontFamily: "inherit", color: "#0f172a", offsetY: -4, formatter: (v: string) => `${Math.round(Number(v))}%` },
            total: { show: true, label: "Stay Mix", fontSize: "10px", fontFamily: "inherit", color: "#94a3b8", fontWeight: "600", formatter: () => "" },
          },
        },
      },
    },
    stroke: { width: 2, colors: ["#fff"] },
    tooltip: {
      theme: "light",
      style: { fontSize: "12px", fontFamily: "inherit" },
      y: { formatter: (v: number) => `${v}%` },
    },
  };
  return <Chart type="donut" height={180} width="100%" options={options} series={data.map(d => d.pct)} />;
}

/* ─────────────────────────── CALENDAR ─────────────────────────── */
function CalendarSection({ bookedDates, gapDates }: { bookedDates: Set<string>; gapDates: Set<string> }) {
  const today = new Date();
  const startMonth = today.getMonth();
  const startYear  = today.getFullYear();
  const monthNames = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const dayNames = ["Su","Mo","Tu","We","Th","Fr","Sa"];
  const monthCount = 3; // always show next 3 months

  const bookingMaps = useMemo(() => {
    return Array.from({ length: monthCount }, (_, offset) => {
      const date = new Date(startYear, startMonth + offset, 1);
      const year  = date.getFullYear();
      const month = date.getMonth();
      const days  = new Date(year, month + 1, 0).getDate();
      const map: Record<number, string> = {};
      for (let d = 1; d <= days; d++) {
        const iso = `${year}-${String(month + 1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
        const dayDate = new Date(iso + "T00:00:00Z");
        const isPast  = dayDate < new Date(new Date().toISOString().split("T")[0] + "T00:00:00Z");
        if (bookedDates.has(iso))      map[d] = "booked";
        else if (gapDates.has(iso))    map[d] = "gap";
        else if (!isPast) {
          // Weekends with no adjacent bookings = potential peak.
          // Noon parse keeps the weekday stable across timezones - a bare
          // YYYY-MM-DD parses as UTC midnight and shifts a day for US viewers.
          const dow = new Date(iso + "T12:00:00").getDay();
          if (dow === 5 || dow === 6)  map[d] = "peak";
          else                         map[d] = "available";
        } else {
          map[d] = "available"; // past available = was open
        }
      }
      return { days, map, month, year };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookedDates, gapDates, startMonth, startYear]);

  /* Per-user spec */
  const dayStyles: Record<string, React.CSSProperties> = {
    booked:    { background: "#e2e8f0", color: "#94a3b8", fontWeight: 600 },
    available: { background: "#22c55e", color: "#ffffff", fontWeight: 700 },
    peak:      { background: "#e6a92a", color: "#ffffff", fontWeight: 700 },
    gap:       { background: "#fffbeb", color: "#d97706", fontWeight: 700, border: "1.5px dashed #f59e0b" },
  };

  return (
    <div className="
      flex gap-5 overflow-x-auto snap-x snap-mandatory scroll-smooth pb-2
      md:grid md:overflow-visible md:grid-cols-2 md:snap-none
      lg:grid-cols-3
    " style={{ WebkitOverflowScrolling: "touch" }}>
      {bookingMaps.map(({ days, map, month, year }) => {
        const firstDow = new Date(year, month, 1).getDay();
        return (
          <div key={`${year}-${month}`} className="snap-start flex-shrink-0 w-[85vw] md:w-auto">
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: C.ink, letterSpacing: "-0.02em" }}>
              {monthNames[month]} {year}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 3 }}>
              {dayNames.map(dn => (
                <div key={dn} style={{ fontSize: 9, fontWeight: 700, color: C.muted, textAlign: "center", padding: "2px 0 5px", textTransform: "uppercase", letterSpacing: "0.06em" }}>{dn}</div>
              ))}
              {Array(firstDow).fill(null).map((_, i) => <div key={`e${i}`}/>)}
              {Array.from({ length: days }, (_, i) => {
                const d = i + 1;
                const cls = map[d] || "available";
                return (
                  <div key={d} title={`${monthNames[month]} ${d}: ${cls}`}
                    style={{ aspectRatio: "1", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 600, cursor: "pointer", ...dayStyles[cls] }}>
                    {d}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ─────────────────────────── SECTION RAIL ─────────────────────────── */
function SectionRail({ num, title }: { num: string; title: string }) {
  return (
    <div style={sectionLabelStyle}>
      <span style={{ color: C.sub }}>{num}</span>
      <span style={{ color: C.sub }}>{title}</span>
      <div style={{ flex: 1, height: 1, background: C.border }}/>
      <div style={{ width: 24, height: 4, borderRadius: 99, background: C.brand }}/>
    </div>
  );
}

/* ─────────────────────────── BADGE ─────────────────────────── */
function Badge({ children, color, bg }: { children: React.ReactNode; color: string; bg: string }) {
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: "4px 12px", borderRadius: 99, color, background: bg, display: "inline-block" }}>
      {children}
    </span>
  );
}

/* ─────────────────────────── MAIN COMPONENT ─────────────────────────── */
type WindowStats = { bookedNights: number; totalDays: number; occupancyRate: number; totalRevenue: number; directRevenue?: number; directBookedNights?: number };
// "month" is present only when the request carried ?month=YYYY-MM, so it is
// optional here and every read of it goes through the same `?.` guards as the
// fixed windows.
type LiveProperty = { id: string; name: string; bedrooms: number | null; currency?: string | null; windows: Partial<Record<"30"|"60"|"90"|"mtd"|"month", WindowStats>> };

/**
 * The dashboard's period selector. The three forward windows and month-to-date
 * are fixed strings; a past month is its own YYYY-MM. Kept as a plain string
 * union + template type so it can go straight into a query param.
 */
type WindowSel = "30" | "60" | "90" | "mtd" | `${number}-${string}`;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const isMonthSel = (w: string): boolean => MONTH_RE.test(w);

const MONTH_ABBR = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
/** "2026-08" → "Aug '26" */
function monthLabel(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return `${MONTH_ABBR[mo - 1]} '${String(y).slice(2)}`;
}
/** "2026-08" → "August 2026" */
function monthLabelLong(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return `${["January","February","March","April","May","June","July","August","September","October","November","December"][mo - 1]} ${y}`;
}

type BookingEntry = { check_in: string | null; check_out: string | null; status: string | null; total_revenue: number | null; platform: string | null };

type AnalyticsData = {
  // revenueDirect / adrDirect are what the dashboard renders: direct (non-OTA)
  // bookings only, the same population the team's PMS Reporting sheet counts.
  // The AllChannels siblings are carried so nothing is lost if a card wants them.
  revenueByMonth: Array<{ key: string; monthShort: string; revenueDirect: number; revenueAllChannels: number; nights: number; nightsDirect: number; adrDirect: number; adrAllChannels: number }>;
  stayDistribution: Array<{ label: string; pct: number }>;
  leadDistribution: Array<{ label: string; pct: number }>;
  hasLeadData: boolean;
  leadMode?: "creation" | "arrival";
  leadWindow?: "all" | "mtd";
  stayWindow?: "all" | "mtd";
  stayBookingCount?: number;
  bookingCount: number;
  avgNights?: number;
};

const STAY_COLORS = ["#6366f1", "#2f66e5", "#10b981", "#f59e0b", "#f43f5e"];
const LEAD_COLORS = [C.red, C.amber, C.brand, C.emerald, C.purple];

/* ─────────────────────────── KPI CARD ─────────────────────────── */
const KPI_ICONS: Record<string, React.ReactNode> = {
  "📅": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>,
  "💰": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>,
  "🌙": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>,
  "🔓": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>,
  "⏱": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>,
  "🎯": <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>,
};

function KpiCard({ icon, value, label, delta, deltaUp, accent }: {
  icon: string; value: string; label: string; delta: string; deltaUp?: boolean | null; accent?: boolean;
}) {
  const bg = accent ? C.brand : C.surface;
  const textColor = accent ? "#fff" : C.ink;
  const labelColor = accent ? "rgba(255,255,255,0.65)" : C.sub;
  const iconBg = accent ? "rgba(255,255,255,0.15)" : C.offWhite;
  const iconColor = accent ? "#fff" : C.brand;
  let badgeBg: string, badgeColor: string;
  if (accent)              { badgeBg = "rgba(255,255,255,0.18)"; badgeColor = "#fff"; }
  else if (deltaUp === true)  { badgeBg = C.emeraldBg; badgeColor = "#059669"; }
  else if (deltaUp === false) { badgeBg = C.redBg;     badgeColor = C.red; }
  else                        { badgeBg = C.amberBg;   badgeColor = "#b45309"; }
  return (
    <div style={{ ...card, background: bg, padding: "22px 20px 18px" }}>
      <div style={{ width: 36, height: 36, borderRadius: 10, background: iconBg, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 14, color: iconColor }}>{KPI_ICONS[icon] ?? null}</div>
      <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1, letterSpacing: "-0.04em", marginBottom: 4, color: textColor }}>{value}</div>
      <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 10, color: labelColor }}>{label}</div>
      <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: badgeBg, color: badgeColor }}>{delta}</span>
    </div>
  );
}

export default function PMSDashboardView({ clientName, clientId }: { clientName?: string; clientId?: string }) {
  const compact = useCompactViewport();
  const [syncing, setSyncing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [liveProps, setLiveProps] = useState<LiveProperty[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("all");
  const [windowState, setWindowState] = useState<WindowSel>("30");
  // Earliest month this client has data for, from the pricing response - the
  // floor for the month picker.
  const [earliestMonth, setEarliestMonth] = useState<string | null>(null);
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  // Which year the month grid is showing; set when the picker opens.
  const [pickerYear, setPickerYear] = useState<number>(() => new Date().getUTCFullYear());

  // Derived from the selector, declared here because the fetch effects below
  // depend on them. A past-month selection is served under the "month" window
  // key (the API returns one month at a time); the forward windows and MTD keep
  // their own keys.
  const selMonth = isMonthSel(windowState) ? windowState : null;
  // The two "what did we sell" charts follow this selector rather than carrying
  // their own toggle: a completed period (MTD or a past month) scopes them to
  // bookings MADE in it; the forward windows leave them all-time, since "lead
  // time for stays arriving soon" is a different question from "how far ahead
  // did the bookings we took this month book".
  const chartPeriod: string | null = selMonth ?? (windowState === "mtd" ? "mtd" : null);
  const [bookings, setBookings] = useState<BookingEntry[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [fetchError, setFetchError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [adrWindow, setAdrWindow] = useState<12 | 6 | 3>(12);

  // Reset state when client changes so stale data from previous client doesn't persist
  useEffect(() => {
    setLiveProps([]);
    setSelectedPropertyId("all");
    setBookings([]);
    setAnalytics(null);
    setLastSyncAt(null);
    setFetchError(false);
    setPageLoading(true);
  }, [clientId]);

  // Fire all three fetches in parallel, but gate FIRST PAINT only on the two
  // light ones (pricing + PMS connection, which drive the property list and KPI
  // cards). The heavy analytics aggregation populates its charts behind its own
  // state, so it never holds the whole page behind a spinner.
  // Failed fetches resolve to null so one error doesn't drop the others; they
  // flag fetchError so the page shows a banner instead of silent "-" values.
  useEffect(() => {
    if (!clientId) return;
    const ac = new AbortController();
    const h = { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal };
    const propParam = "";

    const pricingP   = fetch(`/api/v1/clients/${clientId}/pricing`, h).then(r => r.json()).catch(() => null);
    const pmsP       = fetch(`/api/v1/clients/${clientId}/pms`, h).then(r => r.json()).catch(() => null);
    const analyticsP = fetch(`/api/v1/clients/${clientId}/pms?data_type=analytics${propParam}`, h).then(r => r.json()).catch(() => null);

    // Gate: page is usable as soon as pricing + connection land.
    Promise.all([pricingP, pmsP]).then(([priceJson, pmsData]) => {
      if (ac.signal.aborted) return;
      if (!priceJson || !pmsData) setFetchError(true);
      if (priceJson && Array.isArray(priceJson.properties) && priceJson.properties.length > 0) {
        setLiveProps(priceJson.properties);
        setSelectedPropertyId((cur) => cur === "all" ? priceJson.properties[0].id : cur);
      }
      if (priceJson && typeof priceJson.earliestMonth === "string") setEarliestMonth(priceJson.earliestMonth);
      if (pmsData?.connection?.last_sync_at) setLastSyncAt(pmsData.connection.last_sync_at);
      setPageLoading(false);
    }).catch(() => {});

    // Charts fill in independently when the heavy aggregation returns.
    analyticsP.then((analyticsJson) => {
      if (ac.signal.aborted) return;
      if (!analyticsJson) { setFetchError(true); return; }
      if (Array.isArray(analyticsJson.revenueByMonth)) setAnalytics(analyticsJson);
    }).catch(() => {});

    return () => ac.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, reloadKey]); // runs once on load; analytics refetches separately when property changes

  // Re-fetch analytics when the property or the selected period changes
  // (separate effect so it doesn't re-run pricing/pms). Runs for "all
  // properties" too, since changing the period needs a refetch there as well.
  // Both chart params carry the same value - the charts no longer have their
  // own toggles - but they stay separate params so the route's existing
  // contract is unchanged.
  useEffect(() => {
    if (!clientId) return;
    let cancelled = false;
    const ac = new AbortController();
    const propParam = selectedPropertyId === "all" ? "" : `&property_id=${selectedPropertyId}`;
    const periodParam = chartPeriod
      ? `&lead_window=${chartPeriod}&stay_window=${chartPeriod}`
      : "";
    fetch(`/api/v1/clients/${clientId}/pms?data_type=analytics${propParam}${periodParam}`, {
      headers: { "X-Dashboard-Session": "1" },
      signal: ac.signal,
    })
      .then(r => r.json())
      .then(j => { if (!cancelled && Array.isArray(j?.revenueByMonth)) setAnalytics(j); })
      .catch(() => {});
    return () => { cancelled = true; ac.abort(); };
  }, [clientId, selectedPropertyId, chartPeriod]);

  // Re-fetch the KPI windows when the month selection changes.
  //
  // A month-scoped pricing response bounds its booking query to that month, so
  // the 30/60/90 windows it also carries are computed from a month-only slice
  // and are meaningless. That means switching BACK to a forward window has to
  // refetch unscoped too, not just switching TO a month - otherwise "Next 30
  // days" would keep rendering numbers derived from August's bookings.
  //
  // The initial mount is already covered by the combined first-paint effect
  // above, so this skips its own first run while nothing has been scoped yet.
  const hasScopedRef = useRef(false);
  useEffect(() => {
    if (!clientId) return;
    if (!selMonth && !hasScopedRef.current) return; // first paint already fetched
    hasScopedRef.current = !!selMonth;
    const ac = new AbortController();
    const q = selMonth ? `?month=${selMonth}` : "";
    fetch(`/api/v1/clients/${clientId}/pricing${q}`, {
      headers: { "X-Dashboard-Session": "1" },
      signal: ac.signal,
    })
      .then(r => r.json())
      .then(j => {
        if (ac.signal.aborted) return;
        if (Array.isArray(j?.properties) && j.properties.length > 0) setLiveProps(j.properties);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [clientId, selMonth]);

  // Fetch bookings for calendar - only when a specific property is selected
  useEffect(() => {
    if (!clientId || selectedPropertyId === "all") { setBookings([]); return; }
    const ac = new AbortController();
    const from = new Date(); from.setDate(from.getDate() - 1);
    const to = new Date(); to.setMonth(to.getMonth() + 4);
    const url = `/api/v1/clients/${clientId}/pms?data_type=bookings_range&from=${from.toISOString().split("T")[0]}&to=${to.toISOString().split("T")[0]}&property_id=${selectedPropertyId}`;
    fetch(url, { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal })
      .then(r => r.json())
      .then(j => { if (Array.isArray(j.bookings)) setBookings(j.bookings); })
      .catch(() => {});
    return () => ac.abort();
  }, [clientId, selectedPropertyId]);

  // Map live API data to the shape Pooja's UI expects
  // Apply property filter and window selection
  const win: "30" | "60" | "90" | "mtd" | "month" = selMonth ? "month" : (windowState as "30" | "60" | "90" | "mtd");
  // "mtd" (Month to Date) reports the elapsed part of the current month
  // instead of a fixed forward day count - label it distinctly everywhere
  // the window key would otherwise render as the ugly literal "mtdD".
  const winLabel = selMonth ? monthLabel(selMonth) : win === "mtd" ? "MTD" : `${win}D`;
  const filteredProps = selectedPropertyId === "all"
    ? liveProps
    : liveProps.filter(p => p.id === selectedPropertyId);

  const selectedProperty = selectedPropertyId === "all"
    ? null
    : liveProps.find(p => p.id === selectedPropertyId) ?? null;
  const isAllProperties = selectedPropertyId === "all" || !selectedProperty;

  const properties = filteredProps.map((p, i) => ({
    name: p.name,
    booked: p.windows[win]?.bookedNights ?? 0,
    total: p.windows[win]?.totalDays ?? (win === "mtd" || win === "month" ? 0 : Number(win)),
    color: PROPERTY_COLORS[liveProps.indexOf(p) % PROPERTY_COLORS.length],
  }));

  // Aggregate KPIs from filtered live data
  const totalBooked = filteredProps.reduce((s, p) => s + (p.windows[win]?.bookedNights ?? 0), 0);
  const totalAvail  = filteredProps.reduce((s, p) => s + (p.windows[win]?.totalDays ?? 0), 0);
  const avgOcc      = filteredProps.length > 0 ? Math.round(filteredProps.reduce((s, p) => s + (p.windows[win]?.occupancyRate ?? 0), 0) / filteredProps.length) : 0;
  const openNights  = Math.max(totalAvail - totalBooked, 0);
  const totalDirectRevenue = filteredProps.reduce((s, p) => s + (p.windows[win]?.directRevenue ?? 0), 0);
  // Money is direct-only (team PMS Reporting sheet, 27 Aug 2026), so the ADR
  // divides direct revenue by direct nights - like over like, not direct money
  // spread across OTA nights.
  const totalDirectBooked = filteredProps.reduce((s, p) => s + (p.windows[win]?.directBookedNights ?? 0), 0);

  // Build a Set of booked ISO date strings from real booking data
  const bookedDates = useMemo(() => {
    const set = new Set<string>();
    for (const b of bookings) {
      if (!b.check_in || !b.check_out) continue;
      const s = (b.status ?? "").toLowerCase();
      if (s === "cancelled" || s === "canceled" || s === "inquiry") continue;
      const start = new Date(b.check_in + "T00:00:00Z");
      const end   = new Date(b.check_out + "T00:00:00Z");
      for (let d = new Date(start); d < end; d.setUTCDate(d.getUTCDate() + 1)) {
        set.add(d.toISOString().split("T")[0]);
      }
    }
    return set;
  }, [bookings]);

  // Identify gap nights: single or double available nights between booked blocks
  const gapDates = useMemo(() => {
    const gaps = new Set<string>();
    const today = new Date(); today.setUTCHours(0,0,0,0);
    const end = new Date(today); end.setUTCMonth(end.getUTCMonth() + 5);
    for (let d = new Date(today); d < end; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().split("T")[0];
      if (bookedDates.has(iso)) continue;
      // Check if both neighbours within 2 days are booked
      const prev1 = new Date(d); prev1.setUTCDate(d.getUTCDate() - 1);
      const next1 = new Date(d); next1.setUTCDate(d.getUTCDate() + 1);
      const next2 = new Date(d); next2.setUTCDate(d.getUTCDate() + 2);
      const prevBooked = bookedDates.has(prev1.toISOString().split("T")[0]);
      const nextBooked = bookedDates.has(next1.toISOString().split("T")[0]);
      const twoNextBooked = bookedDates.has(next2.toISOString().split("T")[0]);
      if (prevBooked && nextBooked) gaps.add(iso);
      else if (prevBooked && !nextBooked && twoNextBooked) gaps.add(iso);
    }
    return gaps;
  }, [bookedDates]);

  // Selected property's ADR from analytics as the base price for the pricing strip
  const selectedPropPrice = useMemo(() => {
    // Anchor to the most recent month up to and including the current one -
    // the analytics window extends 6 months ahead, and a sparse future month
    // (e.g. one 2-night booking) would make all 14 estimated prices arbitrary.
    // Prefer months with real volume (5+ nights) over thin ones.
    if (analytics?.revenueByMonth) {
      const now = new Date();
      const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      const past = analytics.revenueByMonth.filter(m => m.key <= currentKey).reverse();
      // Direct-booking ADR, per the team rule that every money figure on the
      // dashboard is direct-only; the volume gate uses direct nights to match.
      const anchor = past.find(m => m.adrDirect > 0 && m.nightsDirect >= 5) ?? past.find(m => m.adrDirect > 0);
      if (anchor) return anchor.adrDirect;
    }
    // Fallback: base_price field from property record if available
    if (selectedPropertyId === "all") {
      const prices = liveProps.map(p => p as unknown as { base_price?: number | null }).map(p => p.base_price ?? 0).filter(Boolean);
      if (prices.length) return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    } else {
      const p = liveProps.find(pr => pr.id === selectedPropertyId) as unknown as { base_price?: number | null } | undefined;
      if (p?.base_price) return p.base_price;
    }
    return null; // show "-" if genuinely unknown
  }, [analytics, liveProps, selectedPropertyId]);

  // ── Live chart data computed from analytics API ──────────────────────────
  const hasBookings = (analytics?.bookingCount ?? 0) > 0;
  // Length of Stay gates on its own count in mtd mode - bookingCount always
  // reflects the 25-month total, which would show a stale-looking chart
  // instead of "no data" when nothing's been booked yet this month.
  // In a scoped period the stay chart gates on that period's own count, not the
  // all-time booking count, so an empty month reads "no bookings" instead of
  // rendering a chart of zeroes.
  const hasStayData = chartPeriod ? (analytics?.stayBookingCount ?? 0) > 0 : hasBookings;

  const liveRevData = useMemo(() => {
    if (!analytics) return null;
    // Revenue is attributed to the month each booking was MADE, so future
    // months are structurally always empty (you can't book in the future).
    // Render the trailing window only - past months + the current month.
    const now = new Date();
    const currentKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const trailing = analytics.revenueByMonth.filter(m => m.key <= currentKey);
    // Direct (non-OTA) revenue only - what the account managers' PMS Reporting
    // sheet produces, so the bars match the numbers they pull by hand.
    const maxRev = Math.max(...trailing.map(m => m.revenueDirect), 1);
    return trailing.map(m => ({
      month: m.monthShort,
      booked: m.revenueDirect,
      potential: maxRev,
    }));
  }, [analytics]);

  const liveStayData = useMemo(() => {
    if (!analytics) return null;
    return analytics.stayDistribution.map((d, i) => ({ ...d, color: STAY_COLORS[i] ?? C.muted }));
  }, [analytics]);

  const liveLeadData = useMemo(() => {
    if (!analytics || !analytics.hasLeadData) return null;
    return analytics.leadDistribution.map((d, i) => ({ ...d, color: LEAD_COLORS[i] ?? C.brand }));
  }, [analytics]);

  // Direct-booking ADR (direct revenue over direct nights), per the team rule
  // that every money figure a team member sees is direct-only.
  const liveAdrValues = useMemo(() => analytics?.revenueByMonth.map(m => m.adrDirect) ?? null, [analytics]);
  const livePriceValues = useMemo(() => liveAdrValues?.map(v => Math.round(v * 1.08)) ?? null, [liveAdrValues]);
  const liveAdrLabels = useMemo(() => analytics?.revenueByMonth.map(m => m.monthShort) ?? null, [analytics]);

  // Sliced ADR chart data based on selected window
  // Full array: current month at index 12 (window -12 → +12, 25 data points)
  // 12 months → full (0–24), currentIdx=12
  // 6 months  → indices 6–18 (6 past + current + 6 future), currentIdx=6
  // 3 months  → indices 9–15 (3 past + current + 3 future), currentIdx=3
  const { slicedAdrValues, slicedPriceValues, slicedAdrLabels, adrCurrentIdx } = useMemo(() => {
    const pastCount = adrWindow; // same as future count (symmetric)
    const start = 12 - pastCount;
    const end = 12 + adrWindow + 1;
    const raw = liveAdrValues ?? [];
    const rawPrice = livePriceValues ?? raw.map(v => Math.round(v * 1.08));
    const rawLabels = liveAdrLabels ?? [];
    return {
      slicedAdrValues: raw.slice(start, end),
      slicedPriceValues: rawPrice.slice(start, end),
      slicedAdrLabels: rawLabels.slice(start, end),
      adrCurrentIdx: pastCount,
    };
  }, [adrWindow, liveAdrValues, livePriceValues, liveAdrLabels]);
  const maxRevPotential = liveRevData ? Math.max(...liveRevData.map(d => d.potential), 1) : 1;

  // Upcoming bookings drive the lead-time KPI; the label must branch on the
  // same condition as the value or a nights figure renders under a days label
  const upcomingBookings = bookings.filter(b => b.check_in && new Date(b.check_in + "T00:00:00") > new Date());

  // Currency symbol for all money figures (per-property from the pricing API)
  const sym = currencySymbol(selectedProperty?.currency ?? liveProps[0]?.currency);

  function triggerSync() {
    if (syncing) return; // in-flight guard - rapid clicks fired concurrent syncs
    setSyncing(true);
    fetch("/api/v1/pms/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1" },
      body: JSON.stringify({ tenant_id: clientId }),
    }).then(() => {
      // Refresh last sync time after triggering
      return fetch(`/api/v1/clients/${clientId}/pms`, { headers: { "X-Dashboard-Session": "1" } });
    }).then(r => r.json()).then(j => {
      if (j.connection?.last_sync_at) setLastSyncAt(j.connection.last_sync_at);
    }).catch(() => {}).finally(() => setSyncing(false));
  }


  if (pageLoading) return <DashboardSkeleton variant="metrics" label="Loading PMS Data…" />;

  return (
    <div style={{ fontFamily: "inherit", background: C.bg, color: C.ink, minHeight: "100vh" }}>

      {/* ── HEADER ── */}
      <header style={{ background: C.surface, borderBottom: `1px solid ${C.border}`, padding: "8px clamp(16px, 4vw, 36px)", minHeight: 64, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, boxShadow: "0 2px 12px rgba(15,23,42,0.04)", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ fontWeight: 800, fontSize: 18, letterSpacing: "-0.04em", display: "flex", alignItems: "center", gap: 10, color: C.ink }}>
          <div style={{ width: 28, height: 28, background: C.brand, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 13, fontWeight: 700 }}>✦</div>
          PMS{clientName ? ` · ${clientName}` : ""}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button type="button" onClick={triggerSync} disabled={syncing} aria-label="Sync PMS data"
            style={{ display: "flex", alignItems: "center", gap: 7, background: C.emeraldBg, color: "#059669", fontSize: 12, fontWeight: 600, fontFamily: "inherit", padding: "6px 14px", borderRadius: 99, cursor: syncing ? "default" : "pointer", border: `1px solid rgba(16,185,129,0.20)` }}>
            <div style={{ width: 7, height: 7, background: C.emerald, borderRadius: "50%", animation: "pms-pulse 2s infinite" }}/>
            {syncing ? "Syncing…" : lastSyncAt ? `Synced ${(() => { const d = Date.now() - new Date(lastSyncAt).getTime(), m = Math.floor(d/60000); return m < 2 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m/60)}h ago`; })()}` : "Sync now"}
          </button>
          {/* Property filter - live from API */}
          <select
            value={selectedPropertyId}
            onChange={e => setSelectedPropertyId(e.target.value)}
            style={{ fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${C.border}`, borderRadius: 10, padding: "7px 12px", background: C.surface, cursor: "pointer", outline: "none", color: C.ink, maxWidth: "clamp(80px, 40vw, 220px)" }}
          >
            <option value="all">🏡 All Properties ({liveProps.length})</option>
            {liveProps.map(p => <option key={p.id} value={p.id}>🏡 {p.name}</option>)}
          </select>
          {/* Period selector - forward windows, month to date, and a month grid
              for past months. A custom popover rather than a <select> because a
              native option list can't hold the calendar. */}
          <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => {
                setPeriodMenuOpen(o => !o);
                // Open the grid on the selected month's year, else this year.
                setPickerYear(selMonth ? Number(selMonth.slice(0, 4)) : new Date().getUTCFullYear());
              }}
              aria-haspopup="true"
              aria-expanded={periodMenuOpen}
              style={{ display: "flex", alignItems: "center", gap: 7, fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${periodMenuOpen ? C.brand : C.border}`, borderRadius: 10, padding: "7px 12px", background: C.surface, cursor: "pointer", outline: "none", color: C.ink }}
            >
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none" style={{ flexShrink: 0, color: C.sub }}>
                <rect x="1" y="2" width="11" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.2"/>
                <path d="M1 5h11" stroke="currentColor" strokeWidth="1.2"/>
                <path d="M4 1v2M9 1v2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
              </svg>
              {selMonth ? monthLabelLong(selMonth) : windowState === "mtd" ? "Month to Date" : `Next ${windowState} days`}
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" style={{ flexShrink: 0, color: C.muted }}>
                <path d="M2 4l3 3 3-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>

            {periodMenuOpen && (
              <>
                {/* Click-away backdrop */}
                <div onClick={() => setPeriodMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 200 }} />
                <div style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 201, width: 268, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, boxShadow: "0 18px 44px rgba(15,23,42,0.16)", padding: 8 }}>

                  {/* Rolling windows */}
                  {([["mtd", "Month to Date"], ["30", "Next 30 days"], ["60", "Next 60 days"], ["90", "Next 90 days"]] as const).map(([val, label]) => {
                    const active = windowState === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => { setWindowState(val); setPeriodMenuOpen(false); }}
                        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", fontFamily: "inherit", fontSize: 13, fontWeight: active ? 700 : 500, textAlign: "left", padding: "8px 10px", borderRadius: 9, border: "none", cursor: "pointer", background: active ? C.brandLight : "transparent", color: active ? C.brand : C.ink }}
                      >
                        {label}
                        {active && <span style={{ fontSize: 12 }}>✓</span>}
                      </button>
                    );
                  })}

                  {/* Past months */}
                  <div style={{ borderTop: `1px solid ${C.border}`, margin: "8px 2px 6px" }} />
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 6px 6px" }}>
                    <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: C.muted }}>Past month</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                      {([-1, 1] as const).map(step => {
                        // Bound the year arrows to the years that can hold data.
                        const minYear = earliestMonth ? Number(earliestMonth.slice(0, 4)) : new Date().getUTCFullYear();
                        const maxYear = new Date().getUTCFullYear();
                        const target = pickerYear + step;
                        const disabled = target < minYear || target > maxYear;
                        return (
                          <button
                            key={step}
                            type="button"
                            disabled={disabled}
                            onClick={() => setPickerYear(target)}
                            aria-label={step < 0 ? "Previous year" : "Next year"}
                            style={{ fontFamily: "inherit", fontSize: 13, lineHeight: 1, width: 22, height: 22, borderRadius: 6, border: `1px solid ${C.border}`, background: C.surface, color: disabled ? C.border : C.sub, cursor: disabled ? "default" : "pointer", padding: 0 }}
                          >
                            {step < 0 ? "‹" : "›"}
                          </button>
                        );
                      })}
                      <span style={{ fontSize: 12, fontWeight: 700, color: C.ink, minWidth: 34, textAlign: "center", fontVariantNumeric: "tabular-nums" }}>{pickerYear}</span>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4, padding: "0 2px 2px" }}>
                    {MONTH_ABBR.map((abbr, i) => {
                      const key = `${pickerYear}-${String(i + 1).padStart(2, "0")}`;
                      const nowKey = new Date().toISOString().slice(0, 7);
                      // Only completed/current months that this client can have
                      // data for. The current month is reachable via "Month to
                      // Date" instead, so it is excluded here.
                      const disabled = key >= nowKey || (earliestMonth ? key < earliestMonth : false);
                      const active = selMonth === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={disabled}
                          onClick={() => { setWindowState(key as WindowSel); setPeriodMenuOpen(false); }}
                          style={{ fontFamily: "inherit", fontSize: 12, fontWeight: active ? 700 : 500, padding: "7px 0", borderRadius: 8, border: `1px solid ${active ? C.brand : "transparent"}`, background: active ? C.brandLight : disabled ? "transparent" : C.offWhite, color: active ? C.brand : disabled ? C.border : C.ink, cursor: disabled ? "default" : "pointer" }}
                        >
                          {abbr}
                        </button>
                      );
                    })}
                  </div>

                  {earliestMonth && (
                    <div style={{ fontSize: 11, color: C.muted, padding: "8px 8px 2px", lineHeight: 1.4 }}>
                      Data from {monthLabelLong(earliestMonth)}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      <main style={{ padding: "clamp(16px, 4vw, 28px) clamp(16px, 4vw, 36px) 60px", maxWidth: 1480, margin: "0 auto" }}>

        {/* ── Fetch error banner ── */}
        {fetchError && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 18, padding: "12px 16px", background: C.redBg, border: "1px solid rgba(239,68,68,0.25)", borderRadius: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: C.red }}>Some PMS data failed to load - the figures below may be incomplete.</span>
            <button type="button"
              onClick={() => { setFetchError(false); setPageLoading(true); setReloadKey(k => k + 1); }}
              style={{ fontFamily: "inherit", fontSize: 12, fontWeight: 700, color: "#fff", background: C.red, border: "none", borderRadius: 8, padding: "6px 14px", cursor: "pointer" }}>
              Retry
            </button>
          </div>
        )}

        {/* ── Property context banner ── */}
        {!isAllProperties && selectedProperty && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18, padding: "10px 16px", background: C.brandLight, borderRadius: 12, border: `1px solid rgba(47,102,229,0.18)` }}>
            <div style={{ width: 8, height: 8, borderRadius: "50%", background: C.brand, flexShrink: 0 }}/>
            <span style={{ fontSize: 13, fontWeight: 700, color: C.brand }}>Viewing: {selectedProperty.name}</span>
            {selectedProperty.bedrooms != null && (
              <span style={{ fontSize: 12, color: C.sub }}>{selectedProperty.bedrooms} BR</span>
            )}
          </div>
        )}

        {/* ── KPIs ── */}
        <SectionRail num="01" title={isAllProperties ? "Portfolio Overview" : `${selectedProperty?.name ?? "Property"} Overview`}/>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 16 }}>
          <KpiCard icon="📅" value={filteredProps.length > 0 ? `${avgOcc}%` : "-"} label={`Occupancy (${winLabel})`} delta={filteredProps.length > 0 ? `${filteredProps.length} propert${filteredProps.length === 1 ? "y" : "ies"}` : "No data"} deltaUp={filteredProps.length > 0} accent />
          <KpiCard icon="💰" value={totalDirectBooked > 0 ? `${sym}${Math.round(totalDirectRevenue / totalDirectBooked)}` : "-"} label={`Avg Daily Rate (${winLabel})`} delta="Direct revenue ÷ direct nights" deltaUp={null} />
          <KpiCard icon="🌙" value={filteredProps.length > 0 ? String(totalBooked) : "-"} label={`Booked Nights (${winLabel})`} delta={filteredProps.length > 0 ? `of ${totalAvail} available` : "No data"} deltaUp={filteredProps.length > 0} />
          <KpiCard icon="🔓" value={filteredProps.length > 0 ? String(openNights) : "-"} label={win === "mtd" || selMonth ? `Open Nights (${winLabel})` : "Open Nights (Gap)"} delta={openNights > 0 ? (selMonth ? "Went unsold that month" : win === "mtd" ? "Unsold so far this month" : "⚡ Fill opportunity") : filteredProps.length > 0 ? "Fully booked" : "No data"} deltaUp={null} />
          <KpiCard icon="🎯" value={filteredProps.length > 0 ? `${sym}${totalDirectRevenue.toLocaleString()}` : "-"} label={`Direct Revenue (${winLabel})`} delta="Booked outside OTAs" deltaUp={null} />
          <KpiCard icon="⏱" value={(() => {
            if (upcomingBookings.length > 0) {
              const avgDays = Math.round(upcomingBookings.reduce((s, b) => s + (new Date(b.check_in! + "T00:00:00").getTime() - Date.now()) / 86400000, 0) / upcomingBookings.length);
              return avgDays > 0 ? `${avgDays}d` : "-";
            }
            // Avg length of stay from analytics when no upcoming bookings are loaded
            if (analytics && analytics.bookingCount > 0) {
              // Prefer the true average from the API; fall back to reconstructing
              // from bucket midpoints for cached responses without avgNights
              const totalNights = analytics.avgNights && analytics.avgNights > 0
                ? analytics.avgNights
                : analytics.stayDistribution.reduce((s, d) => {
                    const mid = d.label === "1 night" ? 1 : d.label === "2 nights (weekend)" ? 2 : d.label === "3–4 nights" ? 3.5 : d.label === "5–7 nights" ? 6 : 9;
                    return s + (d.pct / 100) * mid;
                  }, 0);
              return totalNights > 0 ? `${Math.round(totalNights * 10) / 10}n` : "-";
            }
            return "-";
          })()} label={upcomingBookings.length > 0 ? "Avg Days Until Check-in" : "Avg Stay Length"} delta={upcomingBookings.length > 0 ? "Upcoming bookings" : analytics?.bookingCount ? (isAllProperties ? "Portfolio avg · last 12m" : "Property avg · last 12m") : "No data"} deltaUp={null} />
        </div>

        {/* ── PERFORMANCE BREAKDOWN ── */}
        <SectionRail num="02" title="Performance Breakdown"/>

        {/* Row 1 - ADR + Dynamic Pricing Trend (full width) */}
        <div style={card}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>ADR + Dynamic Pricing Trend</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Direct-booking average daily rate vs. estimated listed price (ADR + 8%, not live PMS rates) · {adrWindow} months before &amp; after</div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
                <span style={{ fontSize: 10, color: "#94a3b8" }}>← {adrWindow} months past</span>
                <span style={{ fontSize: 10, fontWeight: 700, color: C.brand, background: "rgba(47,102,229,0.08)", border: `1px solid rgba(47,102,229,0.2)`, borderRadius: 5, padding: "1px 7px" }}>current month</span>
                <span style={{ fontSize: 10, color: "#94a3b8" }}>{adrWindow} months ahead →</span>
                <span style={{ fontSize: 10, color: "#94a3b8", marginLeft: 4 }}>· Future months show already-made bookings only</span>
              </div>
            </div>
            <select
              value={adrWindow}
              onChange={e => setAdrWindow(Number(e.target.value) as 12 | 6 | 3)}
              style={{ fontSize: 12, fontWeight: 600, fontFamily: "inherit", color: C.ink, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "5px 10px", cursor: "pointer", outline: "none", flexShrink: 0 }}
            >
              <option value={12}>12 months</option>
              <option value={6}>6 months</option>
              <option value={3}>3 months</option>
            </select>
          </div>
          {liveAdrValues && liveAdrLabels && analytics ? (
            <>
              <AdrChart adrValues={slicedAdrValues} priceValues={slicedPriceValues} labels={slicedAdrLabels} sym={sym} currentIdx={adrCurrentIdx}/>
              <div style={{ display: "flex", gap: 20, marginTop: 4, fontSize: 11, fontWeight: 600, color: C.sub, justifyContent: "center" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <div style={{ width: 20, height: 3, background: C.brand, borderRadius: 2 }}/> ADR
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <div style={{ width: 20, height: 3, background: C.amber, borderRadius: 2, borderTop: "2px dashed " + C.amber, opacity: 0.9 }}/> Est. Listed Price
                </div>
              </div>
            </>
          ) : (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 320, fontSize: 12, color: C.muted }}>
              No ADR data. Sync your PMS first.
            </div>
          )}
        </div>

        {/* Row 2 - Occupancy + Revenue by Month (two equal columns) */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 20, marginTop: 20 }}>

          {/* Occupancy by Property */}
          <div style={card}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>
                  {isAllProperties ? "Occupancy by Property" : selectedProperty?.name ?? "Occupancy"}
                </div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Booked vs. total bookable nights</div>
              </div>
              <Badge color="#059669" bg={C.emeraldBg}>{selMonth ? monthLabelLong(selMonth) : win === "mtd" ? "Month to Date" : `Next ${win}D`}</Badge>
            </div>
            <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
              {[
                { val: String(totalBooked || 0),  lbl: "Booked",   color: C.brand },
                { val: String(totalAvail  || 0),  lbl: "Bookable", color: C.ink   },
                { val: String(openNights  || 0),  lbl: "Open",     color: C.red   },
              ].map(m => (
                <div key={m.lbl} style={{ flex: 1, background: C.offWhite, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 12px", textAlign: "center" }}>
                  <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: "-0.04em", color: m.color }}>{m.val}</div>
                  <div style={{ fontSize: 10, color: C.muted, fontWeight: 600, marginTop: 2 }}>{m.lbl}</div>
                </div>
              ))}
            </div>
            {properties.length === 0 ? (
              <div style={{ fontSize: 12, color: C.muted, padding: "20px 0", textAlign: "center" }}>No properties synced yet</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 260, overflowY: "auto", paddingRight: 4 }}>
                {properties.map(p => {
                  const pct = p.total > 0 ? Math.round(p.booked / p.total * 100) : 0;
                  return (
                    <div key={p.name} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                        <span style={{ fontWeight: 600, color: C.ink, fontSize: 11 }}>{p.name}</span>
                        <span style={{ fontWeight: 700, color: C.sub }}>{pct}% <span style={{ fontSize: 10, fontWeight: 500 }}>({p.booked}/{p.total})</span></span>
                      </div>
                      <div style={{ height: 6, background: C.border, borderRadius: 99, overflow: "hidden" }}>
                        <div style={{ height: "100%", borderRadius: 99, width: `${pct}%`, background: p.color }}/>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Revenue by Month */}
          <div style={card}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Direct Revenue by Month</div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Direct (non-OTA) revenue by the month each booking was made, not check-in date · trailing 12 months</div>
              </div>
            </div>
            {liveRevData && hasBookings ? (() => {
              const revOptions: ApexCharts.ApexOptions = {
                chart: { type: "bar", toolbar: { show: false }, background: "transparent", animations: { enabled: true, speed: 400 } },
                plotOptions: { bar: { columnWidth: "55%", borderRadius: 6, borderRadiusApplication: "end" } },
                colors: [C.brand],
                dataLabels: { enabled: false },
                xaxis: {
                  categories: liveRevData.map(d => d.month),
                  axisBorder: { show: false },
                  axisTicks: { show: false },
                  labels: {
                    rotate: 0,
                    hideOverlappingLabels: true,
                    style: { fontSize: compact ? "10px" : "11px", colors: "#94a3b8", fontWeight: "600", fontFamily: "inherit" },
                    // 13 monthly labels don't fit a phone - show every other one
                    formatter: compact
                      ? (val: string) => { const i = liveRevData.findIndex(d => d.month === val); return i % 2 === 0 ? val : ""; }
                      : undefined,
                  },
                },
                yaxis: {
                  labels: {
                    style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600", fontFamily: "inherit" },
                    formatter: (v: number) => v >= 1000 ? `${sym}${Math.round(v / 1000)}k` : `${sym}${Math.round(v)}`,
                  },
                },
                grid: { borderColor: "#e2e8f0", strokeDashArray: 4, xaxis: { lines: { show: false } }, yaxis: { lines: { show: true } } },
                tooltip: {
                  theme: "light",
                  style: { fontSize: "12px", fontFamily: "inherit" },
                  y: { formatter: (v: number) => `${sym}${Math.round(v).toLocaleString()}`, title: { formatter: () => "Direct revenue" } },
                },
                legend: { show: false },
                fill: {
                  type: "gradient",
                  gradient: { shade: "light", type: "vertical", shadeIntensity: 0.2, opacityFrom: 1, opacityTo: 0.75, stops: [0, 100] },
                },
              };
              return <Chart type="bar" height={260} width="100%" options={revOptions} series={[{ name: "Direct revenue", data: liveRevData.map(d => d.booked) }]} />;
            })() : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 260, fontSize: 12, color: C.muted }}>
                No booking revenue data. Sync your PMS first.
              </div>
            )}
          </div>
        </div>

        {/* Row 3 - Length of Stay + Booking Lead Time (two equal columns) */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 20, marginTop: 20 }}>

          {/* Length of Stay */}
          <div style={card}>
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Length of Stay</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>
                {chartPeriod === "mtd"
                  ? "Of bookings made so far this month, how long are the stays?"
                  : selMonth
                    ? `Of bookings made in ${monthLabelLong(selMonth)}, how long are the stays?`
                    : "Booking duration breakdown · all time"}
              </div>
            </div>
            {liveStayData && hasStayData ? (
              <>
                <StayDonut data={liveStayData}/>
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
                  {liveStayData.map(d => (
                    <div key={d.label} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 140 }}>
                        <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: d.color, flexShrink: 0 }}/>
                        <span style={{ fontWeight: 600, color: C.ink, fontSize: 11 }}>{d.label}</span>
                      </div>
                      <div style={{ flex: 1, height: 5, background: C.border, borderRadius: 99, overflow: "hidden" }}>
                        <div style={{ height: "100%", borderRadius: 99, width: `${d.pct}%`, background: d.color, transition: "width 0.6s ease" }}/>
                      </div>
                      <span style={{ fontWeight: 700, fontSize: 12, width: 34, textAlign: "right", color: d.color }}>{d.pct}%</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 260, fontSize: 12, color: C.muted }}>
                {chartPeriod === "mtd" ? "No bookings made yet this month."
                  : selMonth ? `No bookings were made in ${monthLabelLong(selMonth)}.`
                  : "No stay data. Sync your PMS first."}
              </div>
            )}
          </div>

          {/* Booking Lead Time */}
          <div style={card}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Booking Lead Time</div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>
                  {chartPeriod === "mtd"
                    ? "Of bookings made so far this month, how far ahead do they arrive?"
                    : selMonth
                      ? `Of bookings made in ${monthLabelLong(selMonth)}, how far ahead do they arrive?`
                      : analytics?.leadMode === "arrival" ? "Days until check-in for upcoming bookings" : "When guests book before arrival"}
                </div>
              </div>
              <Badge color="#b45309" bg={C.amberBg}>Key for campaigns</Badge>
            </div>
            {liveLeadData ? (() => {
              const leadOptions: ApexCharts.ApexOptions = {
                chart: { type: "bar", toolbar: { show: false }, background: "transparent", animations: { enabled: true, speed: 400 } },
                plotOptions: { bar: { horizontal: true, barHeight: "52%", borderRadius: 6, borderRadiusApplication: "end", distributed: true } },
                colors: liveLeadData.map(d => d.color),
                dataLabels: {
                  enabled: true,
                  formatter: (v: number) => `${v}%`,
                  style: { fontSize: "11px", fontFamily: "inherit", fontWeight: "700", colors: ["#fff"] },
                  dropShadow: { enabled: false },
                },
                xaxis: {
                  max: 100,
                  categories: liveLeadData.map(d => d.label),
                  labels: { style: { fontSize: "11px", colors: "#94a3b8", fontWeight: "600", fontFamily: "inherit" }, formatter: (v: string) => `${v}%` },
                  axisBorder: { show: false },
                  axisTicks: { show: false },
                },
                yaxis: { labels: { style: { fontSize: "11px", colors: "#475569", fontWeight: "600", fontFamily: "inherit" } } },
                grid: { borderColor: "#e2e8f0", strokeDashArray: 4, xaxis: { lines: { show: true } }, yaxis: { lines: { show: false } } },
                tooltip: {
                  theme: "light",
                  style: { fontSize: "12px", fontFamily: "inherit" },
                  y: { formatter: (v: number) => `${v}% of bookings`, title: { formatter: (s: string) => s } },
                },
                legend: { show: false },
              };
              return <Chart type="bar" height={260} width="100%" options={leadOptions} series={[{ name: "Bookings", data: liveLeadData.map(d => d.pct) }]} />;
            })() : (
              <div style={{ fontSize: 12, color: C.muted, padding: "20px 0" }}>
                {chartPeriod === "mtd"
                  ? "No bookings made yet this month for this scope."
                  : selMonth
                    ? `No bookings were made in ${monthLabelLong(selMonth)} for this scope.`
                    : "Lead time data not available. Booking creation dates not found in PMS data."}
              </div>
            )}
          </div>
        </div>

        {/* ── CALENDAR ── */}
        <SectionRail num="03" title={isAllProperties ? "Availability & Pricing Calendar" : `Availability: ${selectedProperty?.name ?? "Property"}`}/>
        <div style={{ ...card, marginBottom: 20 }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 22, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Multi-Month Availability View</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>3-month rolling calendar - next 90 days</div>
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              {/* Property selector - synced with header dropdown */}
              <select
                value={selectedPropertyId}
                onChange={e => setSelectedPropertyId(e.target.value)}
                style={{ fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${C.border}`, borderRadius: 10, padding: "7px 14px", background: C.surface, cursor: "pointer", outline: "none", color: C.ink, maxWidth: "clamp(90px, 35vw, 220px)" }}
              >
                <option value="all">🏡 All Properties ({liveProps.length})</option>
                {liveProps.map(p => <option key={p.id} value={p.id}>🏡 {p.name}</option>)}
              </select>
              {selectedPropertyId !== "all" && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Badge color="#059669" bg={C.emeraldBg}>■ {avgOcc}% occupancy</Badge>
                  <Badge color={C.red} bg={C.redBg}>{openNights} open nights</Badge>
                </div>
              )}
            </div>
          </div>
          {selectedPropertyId === "all" ? (
            <div style={{ padding: "32px 0", textAlign: "center", color: C.sub, fontSize: 13, fontWeight: 500 }}>
              <div style={{ fontSize: 28, marginBottom: 10 }}>🏡</div>
              <div style={{ fontWeight: 700, color: C.ink, marginBottom: 6 }}>Select a property to view availability</div>
              <div style={{ fontSize: 12 }}>Choose a property from the dropdown above to see exact booking dates</div>
            </div>
          ) : (
            <CalendarSection key={selectedPropertyId} bookedDates={bookedDates} gapDates={gapDates} />
          )}
          <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 18, fontSize: 11, fontWeight: 600, color: C.sub }}>
            {[
              { bg: "#e2e8f0", label: "Booked",                     color: "#94a3b8", border: "none" },
              { bg: "#22c55e", label: "Available",                   color: "#16a34a", border: "none" },
              { bg: "#e6a92a", label: "Peak / High Demand",          color: "#b45309", border: "none" },
              { bg: "#fffbeb", label: "Gap Night (1-2 nights open)", color: "#d97706", border: "1.5px dashed #f59e0b" },
            ].map(l => (
              <div key={l.label} style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <div style={{ width: 12, height: 12, borderRadius: 4, background: l.bg, border: l.border ?? "none" }}/>
                <span style={{ color: l.color }}>{l.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ── DYNAMIC PRICING STRIP ── */}
        <div style={card}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Dynamic Pricing - Next 14 Nights</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Estimated nightly price from recent direct-booking ADR - not live PMS rates</div>
            </div>
            <div title="Prices are estimated from this property's recent average daily rate, with a weekend premium and gap-night discount applied. They are not pulled live from the PMS."
              style={{ display: "flex", alignItems: "center", gap: 7, background: C.amberBg, color: "#b45309", fontSize: 11, fontWeight: 600, padding: "6px 14px", borderRadius: 99, border: `1px solid rgba(245,158,11,0.25)` }}>
              Estimated
            </div>
          </div>
          {selectedPropertyId === "all" ? (
            <div style={{ padding: "20px 0", textAlign: "center", color: C.sub, fontSize: 13 }}>
              Select a specific property above to see per-night pricing and availability
            </div>
          ) : (
          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 8 }}>
            {Array.from({ length: 14 }, (_, i) => {
              const d = new Date();
              d.setUTCHours(0, 0, 0, 0);
              d.setUTCDate(d.getUTCDate() + i);
              const iso  = d.toISOString().split("T")[0];
              const date = new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
              const isBooked = bookedDates.has(iso);
              const isGap    = !isBooked && gapDates.has(iso);
              // d is UTC midnight - getUTCDay keeps Fri/Sat detection correct
              // for viewers in any timezone (getDay shifted it a day in the US)
              const dow      = d.getUTCDay();
              const isWeekend = dow === 5 || dow === 6;
              // Price logic: base + weekend premium - gap discount
              const basePrice  = selectedPropPrice ?? null;
              const price = basePrice == null ? null : isBooked ? basePrice : isGap ? Math.round(basePrice * 0.88) : isWeekend ? Math.round(basePrice * 1.18) : basePrice;
              const t     = isBooked ? "booked" : isGap ? "low" : isWeekend ? "high" : "";
              const chipBg  = isBooked ? "#e2e8f0" : t === "high" ? C.amberBg : t === "low" ? C.emeraldBg : C.offWhite;
              const chipBdr = isBooked ? `1.5px solid #e2e8f0` : t === "high" ? `1.5px solid rgba(245,158,11,0.30)` : t === "low" ? `1.5px solid rgba(16,185,129,0.25)` : `1.5px solid ${C.border}`;
              const tagColor = isBooked ? "#94a3b8" : t === "high" ? "#b45309" : t === "low" ? "#059669" : C.muted;
              const valColor = isBooked ? "#94a3b8" : t === "high" ? "#92400e" : t === "low" ? "#065f46" : C.ink;
              const tag      = isBooked ? "Booked" : isGap ? "Gap Night" : isWeekend ? "Peak" : "Open";
              return (
                <div key={iso} style={{ flexShrink: 0, background: chipBg, border: chipBdr, borderRadius: 12, padding: "10px 14px", textAlign: "center", minWidth: 72, cursor: isBooked ? "default" : "pointer" }}>
                  <div style={{ fontSize: 9, color: C.muted, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>{date}</div>
                  <div style={{ fontSize: 17, fontWeight: 800, letterSpacing: "-0.03em", color: valColor }}>{isBooked ? "-" : price != null ? `${sym}${price}` : "-"}</div>
                  <div style={{ fontSize: 9, fontWeight: 700, marginTop: 3, color: tagColor }}>{tag}</div>
                </div>
              );
            })}
          </div>
          )}
        </div>

      </main>

    </div>
  );
}
