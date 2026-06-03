import { getServiceClient } from "@/lib/supabase/service";

export type WindowData = {
  bookedNights: number;
  availableNights: number;
  occupancyRate: number;
  totalRevenue: number;
  adr: number;
};

export type RevenueIntelligenceResult = {
  summary: {
    propertyCount: number;
    totalRevenue12m: number;
    avgAdr: number;
    avgRevPar: number;
    avgOccupancy: number;
    alos: number;
    totalBookings12m: number;
    ytdRevenue: number;
    yoyPct: number | null;
    totalLostRevenue30: number;
    totalOpenNights30: number;
    forecast90Revenue: number;
    forecast90Nights: number;
    forecast12mRevenue: number;
    forecast12mNights: number;
    windows: Record<"30" | "60" | "90", WindowData & { totalDays: number }>;
  };
  monthlyTrend: Array<{
    key: string; label: string; revenue: number; nights: number;
    bookings: number; guests: number; adr: number; revpar: number;
    occupancy: number; available: number; isProjected: boolean;
  }>;
  propertyBreakdown: Array<{
    id: string; name: string; bedrooms: number | null;
    revenue12m: number; nights12m: number; bookings12m: number;
    adr: number; revpar: number;
    windows: Record<"30" | "60" | "90", WindowData & { totalDays: number }>;
  }>;
  bestMonth: { key: string; label: string; revenue: number } | null;
  worstMonth: { key: string; label: string; revenue: number } | null;
};

function parseUTC(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

function nightsBetween(a: Date, b: Date) {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}

function monthKey(d: Date) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthShort(key: string) {
  const [y, m] = key.split("-");
  return new Date(Number(y), Number(m) - 1, 1)
    .toLocaleDateString("en-US", { month: "short", year: "2-digit" });
}

export async function getRevenueIntelligence(tenantId: string): Promise<RevenueIntelligenceResult> {
  const db = getServiceClient();

  const { data: tenant } = await db
    .from("tenants")
    .select("pms_property_filter")
    .eq("id", tenantId)
    .maybeSingle();
  const nameFilter = tenant?.pms_property_filter ?? null;

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const oneYearAgo = new Date(today); oneYearAgo.setUTCFullYear(today.getUTCFullYear() - 1);
  const twoYearsAgo = new Date(today); twoYearsAgo.setUTCFullYear(today.getUTCFullYear() - 2);
  const twelveMonthsOut = new Date(today); twelveMonthsOut.setUTCFullYear(today.getUTCFullYear() + 1);

  const [propsRes, bookingsRes] = await Promise.all([
    db.from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", tenantId)
      .order("name", { ascending: true })
      .then(r => nameFilter
        ? { ...r, data: (r.data ?? []).filter((p: { name: string | null }) => p.name?.toLowerCase().includes(nameFilter.toLowerCase())) }
        : r),
    db.from("pms_bookings")
      .select("property_id, check_in, check_out, total_revenue, status, guests")
      .eq("tenant_id", tenantId)
      .gte("check_in", twoYearsAgo.toISOString().split("T")[0])
      .lte("check_in", twelveMonthsOut.toISOString().split("T")[0])
      .limit(10000),
  ]);

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));

  const validBookings = (bookingsRes.data ?? []).filter((b: { property_id: string; status: string | null }) => {
    if (!propIds.has(b.property_id)) return false;
    const s = (b.status ?? "").toLowerCase();
    return s !== "cancelled" && s !== "canceled" && s !== "inquiry" && s !== "declined";
  });

  // ── Monthly buckets: 12 months past + 12 months forward = 24 total ──────
  const monthBuckets: Record<string, { revenue: number; nights: number; bookings: number; guests: number; isProjected: boolean }> = {};
  for (let i = -11; i <= 12; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    monthBuckets[monthKey(d)] = { revenue: 0, nights: 0, bookings: 0, guests: 0, isProjected: i > 0 };
  }

  const availableByMonth: Record<string, number> = {};
  for (const key of Object.keys(monthBuckets)) {
    const [y, m] = key.split("-").map(Number);
    availableByMonth[key] = new Date(Date.UTC(y, m, 0)).getUTCDate() * properties.length;
  }

  for (const b of validBookings) {
    if (!b.check_in || !b.check_out) continue;
    const bStart = parseUTC(b.check_in);
    const bEnd = parseUTC(b.check_out);
    const totalNights = nightsBetween(bStart, bEnd);
    if (totalNights <= 0) continue;
    const revenue = Number(b.total_revenue) || 0;
    const guests = Number(b.guests) || 1;
    for (let d = new Date(bStart); d < bEnd; d.setUTCDate(d.getUTCDate() + 1)) {
      const key = monthKey(d);
      if (!monthBuckets[key]) continue;
      monthBuckets[key].nights += 1;
      monthBuckets[key].revenue += revenue / totalNights;
    }
    const ck = monthKey(bStart);
    if (monthBuckets[ck]) { monthBuckets[ck].bookings += 1; monthBuckets[ck].guests += guests; }
  }

  const monthlyTrend = Object.entries(monthBuckets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, m]) => {
      const available = availableByMonth[key] ?? 1;
      const adr = m.nights > 0 ? Math.round(m.revenue / m.nights) : 0;
      const revpar = available > 0 ? Math.round(m.revenue / available) : 0;
      const occupancy = available > 0 ? Math.min(100, Math.round((m.nights / available) * 100)) : 0;
      return { key, label: monthShort(key), revenue: Math.round(m.revenue), nights: m.nights, bookings: m.bookings, guests: m.guests, adr, revpar, occupancy, available, isProjected: m.isProjected };
    });

  // ── YoY ────────────────────────────────────────────────────────────────
  const currentYear = today.getUTCFullYear();
  const todayMk = monthKey(today);
  const ytdMonths = monthlyTrend.filter(m => m.key.startsWith(`${currentYear}-`) && m.key <= todayMk && !m.isProjected);
  const priorYtdMonths = monthlyTrend.filter(m => m.key.startsWith(`${currentYear - 1}-`) && m.key.slice(5) <= todayMk.slice(5));
  const ytdRevenue = ytdMonths.reduce((s, m) => s + m.revenue, 0);
  const priorYtdRevenue = priorYtdMonths.reduce((s, m) => s + m.revenue, 0);
  const yoyPct = priorYtdRevenue > 0 ? Math.round(((ytdRevenue - priorYtdRevenue) / priorYtdRevenue) * 100) : null;

  // ── Per-property breakdown + 30/60/90 windows (same logic as pricing tool) ─
  type PropAccum = { revenue: number; nights: number; bookings: number; bookedW: Record<number, number>; revenueW: Record<number, number> };
  const propData: Record<string, PropAccum> = {};
  for (const p of properties) propData[p.id] = { revenue: 0, nights: 0, bookings: 0, bookedW: { 30: 0, 60: 0, 90: 0 }, revenueW: { 30: 0, 60: 0, 90: 0 } };

  const windowEnds: Record<number, Date> = {};
  for (const days of [30, 60, 90]) {
    const d = new Date(today); d.setUTCDate(today.getUTCDate() + days);
    windowEnds[days] = d;
  }

  for (const b of validBookings) {
    if (!b.check_in || !b.check_out || !propData[b.property_id]) continue;
    const bStart = parseUTC(b.check_in);
    const bEnd = parseUTC(b.check_out);
    const totalNights = nightsBetween(bStart, bEnd);
    if (totalNights <= 0) continue;
    const revenue = Number(b.total_revenue) || 0;

    // Historical 12m
    if (bStart >= oneYearAgo) {
      propData[b.property_id].revenue += revenue;
      propData[b.property_id].nights += totalNights;
      propData[b.property_id].bookings += 1;
    }

    // Forward windows — pro-rate exactly like pricing tool
    for (const days of [30, 60, 90]) {
      const windowEnd = windowEnds[days];
      const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
      if (overlapMs <= 0) continue;
      const overlapNights = Math.round(overlapMs / 86400000);
      propData[b.property_id].bookedW[days] += overlapNights;
      propData[b.property_id].revenueW[days] += revenue * (overlapNights / totalNights);
    }
  }

  function buildWindow(days: number, booked: number, revenue: number): WindowData & { totalDays: number } {
    const available = Math.max(0, days - booked);
    const adr = booked > 0 ? Math.round(revenue / booked) : 0;
    return {
      totalDays: days,
      bookedNights: booked,
      availableNights: available,
      occupancyRate: Math.min(100, Math.round((booked / days) * 100)),
      totalRevenue: Math.round(revenue),
      adr,
    };
  }

  const propertyBreakdown = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null }) => {
    const d = propData[p.id] ?? { revenue: 0, nights: 0, bookings: 0, bookedW: { 30: 0, 60: 0, 90: 0 }, revenueW: { 30: 0, 60: 0, 90: 0 } };
    const adr = d.nights > 0 ? Math.round(d.revenue / d.nights) : (Number(p.base_price) || 0);
    return {
      id: p.id, name: p.name, bedrooms: p.bedrooms,
      revenue12m: Math.round(d.revenue), nights12m: d.nights, bookings12m: d.bookings,
      adr, revpar: d.nights > 0 ? Math.round(d.revenue / 365) : 0,
      windows: {
        "30": buildWindow(30, d.bookedW[30], d.revenueW[30]),
        "60": buildWindow(60, d.bookedW[60], d.revenueW[60]),
        "90": buildWindow(90, d.bookedW[90], d.revenueW[90]),
      },
    };
  }).sort((a, b) => b.revenue12m - a.revenue12m);

  // ── Summary ─────────────────────────────────────────────────────────────
  const last12 = monthlyTrend.filter(m => !m.isProjected).slice(-12);
  const totalRevenue12m = last12.reduce((s, m) => s + m.revenue, 0);
  const totalNights12m = last12.reduce((s, m) => s + m.nights, 0);
  const totalAvail12m = last12.reduce((s, m) => s + m.available, 0);
  const totalBookings12m = last12.reduce((s, m) => s + m.bookings, 0);
  const forecast = monthlyTrend.filter(m => m.isProjected); // all 12 forward months
  const rankedMonths = [...last12].sort((a, b) => b.revenue - a.revenue);

  // Portfolio-level windows (sum across all properties)
  const portfolioWindows = (["30", "60", "90"] as const).reduce((acc, w) => {
    const days = Number(w);
    const booked = propertyBreakdown.reduce((s, p) => s + p.windows[w].bookedNights, 0);
    const revenue = propertyBreakdown.reduce((s, p) => s + p.windows[w].totalRevenue, 0);
    const totalDays = days * properties.length; // total available across all properties
    acc[w] = buildWindow(totalDays, booked, revenue);
    (acc[w] as { totalDays: number }).totalDays = days; // keep as per-night window, not total
    return acc;
  }, {} as Record<"30" | "60" | "90", WindowData & { totalDays: number }>);

  return {
    summary: {
      propertyCount: properties.length,
      totalRevenue12m,
      avgAdr: totalNights12m > 0 ? Math.round(totalRevenue12m / totalNights12m) : 0,
      avgRevPar: totalAvail12m > 0 ? Math.round(totalRevenue12m / totalAvail12m) : 0,
      avgOccupancy: totalAvail12m > 0 ? Math.min(100, Math.round((totalNights12m / totalAvail12m) * 100)) : 0,
      alos: totalBookings12m > 0 ? Math.round((totalNights12m / totalBookings12m) * 10) / 10 : 0,
      totalBookings12m,
      ytdRevenue,
      yoyPct,
      totalLostRevenue30: propertyBreakdown.reduce((s, p) => s + p.windows["30"].availableNights, 0),
      totalOpenNights30: propertyBreakdown.reduce((s, p) => s + p.windows["30"].availableNights, 0),
      forecast90Revenue: forecast.slice(0, 3).reduce((s, m) => s + m.revenue, 0),
      forecast90Nights: forecast.slice(0, 3).reduce((s, m) => s + m.nights, 0),
      forecast12mRevenue: forecast.reduce((s, m) => s + m.revenue, 0),
      forecast12mNights: forecast.reduce((s, m) => s + m.nights, 0),
      windows: portfolioWindows,
    },
    monthlyTrend,
    propertyBreakdown,
    bestMonth: rankedMonths[0] ?? null,
    worstMonth: rankedMonths[rankedMonths.length - 1] ?? null,
  };
}
