"use client";

import React, { useMemo, useState, useEffect } from "react";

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
// Static fallbacks — replaced at runtime by live API data
const PROPERTY_COLORS = [C.brand, C.purple, C.emerald, C.amber, "#06b6d4", C.red, "#ec4899", "#8b5cf6", "#14b8a6"];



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

/* ─────────────────────────── ADR SVG ─────────────────────────── */
function AdrChart({ adrValues, priceValues, labels }: { adrValues: number[]; priceValues: number[]; labels: string[] }) {
  const W = 700, H = 120, pad = { t: 20, b: 30, l: 10, r: 10 };
  const allVals = [...adrValues, ...priceValues].filter(v => v > 0);
  const minV = allVals.length > 0 ? Math.max(0, Math.min(...allVals) * 0.85) : 180;
  const maxV = allVals.length > 0 ? Math.max(...allVals) * 1.1 : 360;
  const len = adrValues.length;
  const xStep = len > 1 ? (W - pad.l - pad.r) / (len - 1) : 0;
  const toY = (v: number) => pad.t + ((maxV - v) / Math.max(maxV - minV, 1)) * (H - pad.t - pad.b);
  const toX = (i: number) => pad.l + i * xStep;

  const adrPath  = adrValues.map((v, i) => `${i === 0 ? "M" : "L"}${toX(i)},${toY(v)}`).join(" ");
  const prPath   = priceValues.map((v, i) => `${i === 0 ? "M" : "L"}${toX(i)},${toY(v)}`).join(" ");
  const areaPath = len > 0 ? adrPath + ` L${toX(len - 1)},${H - pad.b} L${toX(0)},${H - pad.b} Z` : "";

  if (len === 0) return null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: 120 }}>
      <defs>
        <linearGradient id="adrAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={C.brand} stopOpacity="0.12"/>
          <stop offset="100%" stopColor={C.brand} stopOpacity="0"/>
        </linearGradient>
        <linearGradient id="adrLineGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={C.brand}/>
          <stop offset="100%" stopColor={C.purple}/>
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#adrAreaGrad)"/>
      <path d={prPath}   fill="none" stroke={C.amber} strokeWidth={2} strokeDasharray="5,4" opacity={0.8}/>
      <path d={adrPath}  fill="none" stroke="url(#adrLineGrad)" strokeWidth={2.5} strokeLinecap="round"/>
      {adrValues.map((v, i) => (
        <circle key={i} cx={toX(i)} cy={toY(v)} r={3.5} fill="white" stroke={C.brand} strokeWidth={2.5}/>
      ))}
      {labels.map((m, i) => (
        <text key={m} x={toX(i)} y={H - 6} textAnchor="middle" fontSize={9} fill={C.muted} fontFamily="inherit">{m}</text>
      ))}
    </svg>
  );
}

/* ─────────────────────────── STAY DONUT SVG ─────────────────────────── */
function StayDonut({ data }: { data: Array<{ label: string; pct: number; color: string }> }) {
  const cx = 40, cy = 40, r = 32;
  const total = Math.max(data.reduce((s, d) => s + d.pct, 0), 1);
  let angle = -90;
  const slices = data.map(d => {
    const sweep = (d.pct / total) * 360;
    const rad1 = (angle * Math.PI) / 180;
    const rad2 = ((angle + sweep) * Math.PI) / 180;
    const x1 = cx + r * Math.cos(rad1), y1 = cy + r * Math.sin(rad1);
    const x2 = cx + r * Math.cos(rad2), y2 = cy + r * Math.sin(rad2);
    const large = sweep > 180 ? 1 : 0;
    const path = `M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large},1 ${x2},${y2} Z`;
    angle += sweep;
    return { path, color: d.color };
  });
  return (
    <svg width="100%" height={80} viewBox="0 0 200 80">
      {slices.map((s, i) => <path key={i} d={s.path} fill={s.color} opacity={0.85}/>)}
      <circle cx={cx} cy={cy} r={r - 8} fill="white"/>
      <text x={cx} y={cy + 1} textAnchor="middle" dominantBaseline="middle" fontFamily="inherit" fontSize={11} fontWeight={700} fill={C.ink}>Stay</text>
      <text x={cx} y={cy + 12} textAnchor="middle" dominantBaseline="middle" fontFamily="inherit" fontSize={8} fill={C.muted}>Mix</text>
    </svg>
  );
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
          // Weekends with no adjacent bookings = potential peak
          const dow = new Date(iso).getDay();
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
type LiveProperty = { id: string; name: string; bedrooms: number | null; windows: Record<"30"|"60"|"90", { bookedNights: number; totalDays: number; occupancyRate: number; totalRevenue: number }> };

type BookingEntry = { check_in: string | null; check_out: string | null; status: string | null; total_revenue: number | null; platform: string | null };

type AnalyticsData = {
  revenueByMonth: Array<{ key: string; monthShort: string; revenue: number; nights: number; adr: number }>;
  stayDistribution: Array<{ label: string; pct: number }>;
  leadDistribution: Array<{ label: string; pct: number }>;
  hasLeadData: boolean;
  leadMode?: "creation" | "arrival";
  bookingCount: number;
};

const STAY_COLORS = [C.muted, C.brand, C.emerald, C.purple, C.amber];
const LEAD_COLORS = [C.red, C.amber, C.brand, C.emerald, C.purple];

/* ─────────────────────────── KPI CARD ─────────────────────────── */
function KpiCard({ icon, value, label, delta, deltaUp, accent }: {
  icon: string; value: string; label: string; delta: string; deltaUp?: boolean | null; accent?: boolean;
}) {
  const bg = accent ? C.brand : C.surface;
  const textColor = accent ? "#fff" : C.ink;
  const labelColor = accent ? "rgba(255,255,255,0.65)" : C.sub;
  const iconBg = accent ? "rgba(255,255,255,0.15)" : C.offWhite;
  let badgeBg: string, badgeColor: string;
  if (accent)              { badgeBg = "rgba(255,255,255,0.18)"; badgeColor = "#fff"; }
  else if (deltaUp === true)  { badgeBg = C.emeraldBg; badgeColor = "#059669"; }
  else if (deltaUp === false) { badgeBg = C.redBg;     badgeColor = C.red; }
  else                        { badgeBg = C.amberBg;   badgeColor = "#b45309"; }
  return (
    <div style={{ ...card, background: bg, padding: "22px 20px 18px" }}>
      <div style={{ width: 36, height: 36, borderRadius: 10, background: iconBg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, marginBottom: 14 }}>{icon}</div>
      <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1, letterSpacing: "-0.04em", marginBottom: 4, color: textColor }}>{value}</div>
      <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 10, color: labelColor }}>{label}</div>
      <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: badgeBg, color: badgeColor }}>{delta}</span>
    </div>
  );
}

export default function PMSDashboardView({ clientName, clientId }: { clientName?: string; clientId?: string }) {
  const [syncing, setSyncing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [liveProps, setLiveProps] = useState<LiveProperty[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("all");
  const [windowState, setWindowState] = useState<"30"|"60"|"90">("30");
  const [bookings, setBookings] = useState<BookingEntry[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [pageLoading, setPageLoading] = useState(true);

  // Reset state when client changes so stale data from previous client doesn't persist
  useEffect(() => {
    setLiveProps([]);
    setSelectedPropertyId("all");
    setBookings([]);
    setAnalytics(null);
    setLastSyncAt(null);
    setPageLoading(true);
  }, [clientId]);

  // Single effect: fire all three data fetches in parallel on load
  useEffect(() => {
    if (!clientId) return;
    const ac = new AbortController();
    const h = { headers: { "X-Dashboard-Session": "1" }, signal: ac.signal };

    // Fire pricing, PMS connection, and analytics all at once
    const propParam = "";
    Promise.all([
      fetch(`/api/v1/clients/${clientId}/pricing`, h).then(r => r.json()).catch(() => ({})),
      fetch(`/api/v1/clients/${clientId}/pms`, h).then(r => r.json()).catch(() => ({})),
      fetch(`/api/v1/clients/${clientId}/pms?data_type=analytics${propParam}`, h).then(r => r.json()).catch(() => null),
    ]).then(([priceJson, pmsData, analyticsJson]) => {
      if (Array.isArray(priceJson.properties) && priceJson.properties.length > 0) {
        setLiveProps(priceJson.properties);
        setSelectedPropertyId((cur) => cur === "all" ? priceJson.properties[0].id : cur);
      }
      setPageLoading(false);
      if (pmsData.connection?.last_sync_at) setLastSyncAt(pmsData.connection.last_sync_at);
      if (Array.isArray(analyticsJson?.revenueByMonth)) setAnalytics(analyticsJson);
    }).catch(() => {});
    return () => ac.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]); // runs once on load; analytics refetches separately when property changes

  // Re-fetch analytics when property changes (separate effect so it doesn't re-run pricing/pms)
  useEffect(() => {
    if (!clientId || selectedPropertyId === "all") return;
    let cancelled = false;
    const ac = new AbortController();
    fetch(`/api/v1/clients/${clientId}/pms?data_type=analytics&property_id=${selectedPropertyId}`, {
      headers: { "X-Dashboard-Session": "1" },
      signal: ac.signal,
    })
      .then(r => r.json())
      .then(j => { if (!cancelled && Array.isArray(j?.revenueByMonth)) setAnalytics(j); })
      .catch(() => {});
    return () => { cancelled = true; ac.abort(); };
  }, [clientId, selectedPropertyId]);

  // Fetch bookings for calendar — only when a specific property is selected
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
  const win = windowState;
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
    total: p.windows[win]?.totalDays ?? Number(win),
    color: PROPERTY_COLORS[liveProps.indexOf(p) % PROPERTY_COLORS.length],
  }));

  // Aggregate KPIs from filtered live data
  const totalBooked = filteredProps.reduce((s, p) => s + (p.windows[win]?.bookedNights ?? 0), 0);
  const totalAvail  = filteredProps.reduce((s, p) => s + (p.windows[win]?.totalDays ?? 0), 0);
  const avgOcc      = filteredProps.length > 0 ? Math.round(filteredProps.reduce((s, p) => s + (p.windows[win]?.occupancyRate ?? 0), 0) / filteredProps.length) : 0;
  const openNights  = Math.max(totalAvail - totalBooked, 0);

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
    // Use last month's ADR from analytics as the most accurate nightly rate
    if (analytics?.revenueByMonth) {
      const last = [...analytics.revenueByMonth].reverse().find(m => m.adr > 0);
      if (last) return last.adr;
    }
    // Fallback: base_price field from property record if available
    if (selectedPropertyId === "all") {
      const prices = liveProps.map(p => p as unknown as { base_price?: number | null }).map(p => p.base_price ?? 0).filter(Boolean);
      if (prices.length) return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    } else {
      const p = liveProps.find(pr => pr.id === selectedPropertyId) as unknown as { base_price?: number | null } | undefined;
      if (p?.base_price) return p.base_price;
    }
    return null; // show "—" if genuinely unknown
  }, [analytics, liveProps, selectedPropertyId]);

  // ── Live chart data computed from analytics API ──────────────────────────
  const hasBookings = (analytics?.bookingCount ?? 0) > 0;

  const liveRevData = useMemo(() => {
    if (!analytics) return null;
    const maxRev = Math.max(...analytics.revenueByMonth.map(m => m.revenue), 1);
    return analytics.revenueByMonth.map(m => ({
      month: m.monthShort,
      booked: m.revenue,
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

  const liveAdrValues = useMemo(() => analytics?.revenueByMonth.map(m => m.adr) ?? null, [analytics]);
  const livePriceValues = useMemo(() => liveAdrValues?.map(v => Math.round(v * 1.08)) ?? null, [liveAdrValues]);
  const liveAdrLabels = useMemo(() => analytics?.revenueByMonth.map(m => m.monthShort) ?? null, [analytics]);
  const maxRevPotential = liveRevData ? Math.max(...liveRevData.map(d => d.potential), 1) : 1;

  function triggerSync() {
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


  if (pageLoading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", minHeight: 300, flexDirection: "column", gap: 12, color: C.sub }}>
        <div style={{ width: 32, height: 32, background: C.brand, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 16 }}>✦</div>
        <div style={{ fontSize: 13, fontWeight: 600 }}>Loading StayMetrics…</div>
      </div>
    );
  }

  return (
    <div style={{ fontFamily: "inherit", background: C.bg, color: C.ink, minHeight: "100vh" }}>

      {/* ── HEADER ── */}
      <header style={{ background: C.surface, borderBottom: `1px solid ${C.border}`, padding: "0 clamp(16px, 4vw, 36px)", height: 64, display: "flex", alignItems: "center", justifyContent: "space-between", boxShadow: "0 2px 12px rgba(15,23,42,0.04)", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ fontWeight: 800, fontSize: 18, letterSpacing: "-0.04em", display: "flex", alignItems: "center", gap: 10, color: C.ink }}>
          <div style={{ width: 28, height: 28, background: C.brand, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 13, fontWeight: 700 }}>✦</div>
          StayMetrics{clientName ? ` · ${clientName}` : ""}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div onClick={triggerSync}
            style={{ display: "flex", alignItems: "center", gap: 7, background: C.emeraldBg, color: "#059669", fontSize: 12, fontWeight: 600, padding: "6px 14px", borderRadius: 99, cursor: "pointer", border: `1px solid rgba(16,185,129,0.20)` }}>
            <div style={{ width: 7, height: 7, background: C.emerald, borderRadius: "50%", animation: "pms-pulse 2s infinite" }}/>
            {syncing ? "Syncing…" : lastSyncAt ? `Synced ${(() => { const d = Date.now() - new Date(lastSyncAt).getTime(), m = Math.floor(d/60000); return m < 2 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m/60)}h ago`; })()}` : "Sync now"}
          </div>
          {/* Property filter — live from API */}
          <select
            value={selectedPropertyId}
            onChange={e => setSelectedPropertyId(e.target.value)}
            style={{ fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${C.border}`, borderRadius: 10, padding: "7px 14px", background: C.surface, cursor: "pointer", outline: "none", color: C.ink, maxWidth: "clamp(80px, 35vw, 220px)" }}
          >
            <option value="all">🏡 All Properties ({liveProps.length})</option>
            {liveProps.map(p => <option key={p.id} value={p.id}>🏡 {p.name}</option>)}
          </select>
          {/* Window selector — controls 30/60/90D view */}
          <select
            value={windowState}
            onChange={e => setWindowState(e.target.value as "30"|"60"|"90")}
            style={{ fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${C.border}`, borderRadius: 10, padding: "7px 14px", background: C.surface, cursor: "pointer", outline: "none", color: C.ink }}
          >
            <option value="30">Next 30 days</option>
            <option value="60">Next 60 days</option>
            <option value="90">Next 90 days</option>
          </select>
        </div>
      </header>

      <main style={{ padding: "clamp(16px, 4vw, 28px) clamp(16px, 4vw, 36px) 60px", maxWidth: 1480, margin: "0 auto" }}>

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
          <KpiCard icon="📅" value={filteredProps.length > 0 ? `${avgOcc}%` : "—"} label={`Occupancy (${win}D)`} delta={filteredProps.length > 0 ? `${filteredProps.length} propert${filteredProps.length === 1 ? "y" : "ies"}` : "Loading…"} deltaUp={filteredProps.length > 0} accent />
          <KpiCard icon="💰" value={totalBooked > 0 ? `$${Math.round(filteredProps.reduce((s,p) => s + (p.windows[win]?.totalRevenue ?? 0), 0) / totalBooked)}` : "—"} label={`Avg Daily Rate (${win}D)`} delta="Revenue ÷ booked nights" deltaUp={null} />
          <KpiCard icon="🌙" value={filteredProps.length > 0 ? String(totalBooked) : "—"} label={`Booked Nights (${win}D)`} delta={filteredProps.length > 0 ? `of ${totalAvail} available` : "Loading…"} deltaUp={filteredProps.length > 0} />
          <KpiCard icon="🔓" value={filteredProps.length > 0 ? String(openNights) : "—"} label="Open Nights (Gap)" delta={openNights > 0 ? "⚡ Fill opportunity" : filteredProps.length > 0 ? "Fully booked" : "Loading…"} deltaUp={null} />
          <KpiCard icon="⏱" value={(() => {
            const upcoming = bookings.filter(b => b.check_in && new Date(b.check_in + "T00:00:00") > new Date());
            if (upcoming.length > 0) {
              const avgDays = Math.round(upcoming.reduce((s, b) => s + (new Date(b.check_in! + "T00:00:00").getTime() - Date.now()) / 86400000, 0) / upcoming.length);
              return avgDays > 0 ? `${avgDays}d` : "—";
            }
            // Compute avg length of stay from analytics when no property-specific bookings loaded
            if (analytics && analytics.bookingCount > 0) {
              const totalNights = analytics.stayDistribution.reduce((s, d) => {
                const mid = d.label === "1 night" ? 1 : d.label === "2 nights (weekend)" ? 2 : d.label === "3–4 nights" ? 3.5 : d.label === "5–7 nights" ? 6 : 9;
                return s + (d.pct / 100) * mid;
              }, 0);
              return totalNights > 0 ? `${Math.round(totalNights * 10) / 10}n` : "—";
            }
            return "—";
          })()} label={bookings.length > 0 ? "Avg Days Until Check-in" : "Avg Stay Length"} delta={bookings.length > 0 ? "Upcoming bookings" : analytics?.bookingCount ? "Portfolio avg · last 12m" : "Loading…"} deltaUp={null} />
        </div>

        {/* ── PERFORMANCE BREAKDOWN ── */}
        <SectionRail num="02" title="Performance Breakdown"/>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 20 }}>

          {/* Occupancy by Property */}
          <div style={card}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>
                  {isAllProperties ? "Occupancy by Property" : selectedProperty?.name ?? "Occupancy"}
                </div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Booked vs. total bookable nights</div>
              </div>
              <Badge color="#059669" bg={C.emeraldBg}>{`Next ${win}D`}</Badge>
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
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Revenue by Month</div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Monthly booked revenue · 6 months back to 6 months ahead</div>
              </div>
            </div>
            {liveRevData && hasBookings ? (
              <>
                <div style={{ display: "flex", gap: 14, marginBottom: 12, fontSize: 12, fontWeight: 600, color: C.sub }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ width: 10, height: 10, borderRadius: 3, background: C.brand }}/> Revenue
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ width: 10, height: 10, borderRadius: 3, background: C.border }}/> Peak month
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 140, paddingBottom: 22 }}>
                  {liveRevData.map(d => {
                    const bH = Math.round(d.booked / maxRevPotential * 110);
                    const pH = 110; // ceiling bar always full height
                    return (
                      <div key={d.month} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end" }}>
                        <div style={{ width: "100%", display: "flex", alignItems: "flex-end", gap: 2, height: 110 }}>
                          <div style={{ flex: 1, height: pH, background: C.border, borderRadius: "5px 5px 0 0", opacity: 0.35 }}/>
                          <div style={{ flex: 1, height: Math.max(bH, 2), background: d.booked > 0 ? C.brand : C.border, borderRadius: "5px 5px 0 0", opacity: 0.9 }}/>
                        </div>
                        <div style={{ fontSize: 9, color: C.muted, fontWeight: 600 }}>{d.month}</div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 120, fontSize: 12, color: C.muted }}>
                No booking revenue data. Sync your PMS first.
              </div>
            )}
          </div>

          {/* Length of Stay */}
          <div style={card}>
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Length of Stay</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Booking duration breakdown</div>
            </div>
            {liveStayData && hasBookings ? (
              <>
                <div style={{ marginBottom: 16 }}>
                  <StayDonut data={liveStayData}/>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {liveStayData.map(d => (
                    <div key={d.label} style={{ display: "flex", alignItems: "center", fontSize: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 120 }}>
                        <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: d.color, flexShrink: 0 }}/>
                        <span style={{ fontWeight: 600, color: C.ink, fontSize: 11 }}>{d.label}</span>
                      </div>
                      <div style={{ flex: 1, margin: "0 10px", height: 5, background: C.border, borderRadius: 99, overflow: "hidden" }}>
                        <div style={{ height: "100%", borderRadius: 99, width: `${d.pct}%`, background: d.color }}/>
                      </div>
                      <span style={{ fontWeight: 700, fontSize: 12, width: 30, textAlign: "right", color: d.color }}>{d.pct}%</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 120, fontSize: 12, color: C.muted }}>
                No stay data. Sync your PMS first.
              </div>
            )}
          </div>
        </div>

        {/* ── LEAD TIME + ADR ── */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 20, marginTop: 20 }}>
          {/* Lead Time */}
          <div style={card}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Booking Lead Time</div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>
                  {analytics?.leadMode === "arrival" ? "Days until check-in for upcoming bookings" : "When guests book before arrival"}
                </div>
              </div>
              <Badge color="#b45309" bg={C.amberBg}>Key for campaigns</Badge>
            </div>
            {liveLeadData ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {liveLeadData.map(d => (
                  <div key={d.label} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                      <span style={{ fontWeight: 600, color: C.ink }}>{d.label}</span>
                      <span style={{ fontWeight: 700, color: d.color }}>{d.pct}%</span>
                    </div>
                    <div style={{ height: 6, background: C.border, borderRadius: 99, overflow: "hidden" }}>
                      <div style={{ height: "100%", borderRadius: 99, width: `${d.pct}%`, background: d.color }}/>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: C.muted, padding: "20px 0" }}>
                Lead time data not available. Booking creation dates not found in PMS data.
              </div>
            )}
          </div>

          {/* ADR Trend — spans 2 cols */}
          <div style={{ ...card, gridColumn: "span 2" }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>ADR + Dynamic Pricing Trend</div>
                <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Average daily rate vs. estimated listed price · rolling 12 months</div>
              </div>
            </div>
            {liveAdrValues && liveAdrLabels && analytics ? (
              <>
                <AdrChart adrValues={liveAdrValues} priceValues={livePriceValues ?? liveAdrValues.map(v => Math.round(v * 1.08))} labels={liveAdrLabels}/>
                <div style={{ display: "flex", gap: 20, marginTop: 10, fontSize: 11, fontWeight: 600, color: C.sub }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ width: 20, height: 3, background: C.brand, borderRadius: 2 }}/> ADR
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ width: 20, height: 3, background: C.amber, borderRadius: 2, opacity: 0.8 }}/> Est. Listed Price
                  </div>
                </div>
              </>
            ) : (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 120, fontSize: 12, color: C.muted }}>
                No ADR data. Sync your PMS first.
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
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>3-month rolling calendar — next 90 days</div>
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              {/* Property selector — synced with header dropdown */}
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
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Dynamic Pricing — Next 14 Nights</div>
              <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Real-time price per available night</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 7, background: C.emeraldBg, color: "#059669", fontSize: 11, fontWeight: 600, padding: "6px 14px", borderRadius: 99, border: `1px solid rgba(16,185,129,0.20)` }}>
              <div style={{ width: 7, height: 7, background: C.emerald, borderRadius: "50%", animation: "pms-pulse 2s infinite" }}/>
              Real-time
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
              const dow      = d.getDay();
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
                  <div style={{ fontSize: 17, fontWeight: 800, letterSpacing: "-0.03em", color: valColor }}>{isBooked ? "—" : price != null ? `$${price}` : "—"}</div>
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
