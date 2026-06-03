import { getServiceClient } from "@/lib/supabase/service";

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
  };
  monthlyTrend: Array<{
    key: string; label: string; revenue: number; nights: number;
    bookings: number; guests: number; adr: number; revpar: number;
    occupancy: number; available: number; isProjected: boolean;
  }>;
  propertyBreakdown: Array<{
    id: string; name: string; bedrooms: number | null;
    revenue12m: number; nights12m: number; bookings12m: number;
    adr: number; revpar: number; occupancy30: number;
    openNights30: number; lostRevenue30: number;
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
  const ninetyDaysOut = new Date(today); ninetyDaysOut.setUTCDate(today.getUTCDate() + 90);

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
      .lte("check_in", ninetyDaysOut.toISOString().split("T")[0])
      .limit(10000),
  ]);

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));

  const validBookings = (bookingsRes.data ?? []).filter((b: { property_id: string; status: string | null }) => {
    if (!propIds.has(b.property_id)) return false;
    const s = (b.status ?? "").toLowerCase();
    return s !== "cancelled" && s !== "canceled" && s !== "inquiry" && s !== "declined";
  });

  // ── Monthly buckets (14 months: 12 past + current + 1 forward) ──────────
  const monthBuckets: Record<string, { revenue: number; nights: number; bookings: number; guests: number; isProjected: boolean }> = {};
  for (let i = -11; i <= 2; i++) {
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

  // ── Per-property breakdown ──────────────────────────────────────────────
  const propData: Record<string, { revenue: number; nights: number; bookings: number; booked30: number }> = {};
  for (const p of properties) propData[p.id] = { revenue: 0, nights: 0, bookings: 0, booked30: 0 };

  const thirtyDaysOut = new Date(today); thirtyDaysOut.setUTCDate(today.getUTCDate() + 30);

  for (const b of validBookings) {
    if (!b.check_in || !b.check_out || !propData[b.property_id]) continue;
    const bStart = parseUTC(b.check_in);
    const bEnd = parseUTC(b.check_out);
    // Last 12m historical
    if (bStart >= oneYearAgo) {
      const nights = nightsBetween(bStart, bEnd);
      propData[b.property_id].revenue += Number(b.total_revenue) || 0;
      propData[b.property_id].nights += nights;
      propData[b.property_id].bookings += 1;
    }
    // Next 30d occupancy
    const overlapMs = Math.min(thirtyDaysOut.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
    if (overlapMs > 0) propData[b.property_id].booked30 += Math.round(overlapMs / 86400000);
  }

  const propertyBreakdown = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null }) => {
    const d = propData[p.id] ?? { revenue: 0, nights: 0, bookings: 0, booked30: 0 };
    const adr = d.nights > 0 ? Math.round(d.revenue / d.nights) : (Number(p.base_price) || 0);
    const openNights30 = Math.max(0, 30 - d.booked30);
    return {
      id: p.id, name: p.name, bedrooms: p.bedrooms,
      revenue12m: Math.round(d.revenue), nights12m: d.nights, bookings12m: d.bookings,
      adr, revpar: d.nights > 0 ? Math.round(d.revenue / 365) : 0,
      occupancy30: Math.min(100, Math.round((d.booked30 / 30) * 100)),
      openNights30, lostRevenue30: Math.round(openNights30 * adr),
    };
  }).sort((a, b) => b.revenue12m - a.revenue12m);

  // ── Summary ─────────────────────────────────────────────────────────────
  const last12 = monthlyTrend.filter(m => !m.isProjected).slice(-12);
  const totalRevenue12m = last12.reduce((s, m) => s + m.revenue, 0);
  const totalNights12m = last12.reduce((s, m) => s + m.nights, 0);
  const totalAvail12m = last12.reduce((s, m) => s + m.available, 0);
  const totalBookings12m = last12.reduce((s, m) => s + m.bookings, 0);
  const forecast = monthlyTrend.filter(m => m.isProjected).slice(0, 3);

  const rankedMonths = [...last12].sort((a, b) => b.revenue - a.revenue);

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
      totalLostRevenue30: propertyBreakdown.reduce((s, p) => s + p.lostRevenue30, 0),
      totalOpenNights30: propertyBreakdown.reduce((s, p) => s + p.openNights30, 0),
      forecast90Revenue: forecast.reduce((s, m) => s + m.revenue, 0),
      forecast90Nights: forecast.reduce((s, m) => s + m.nights, 0),
    },
    monthlyTrend,
    propertyBreakdown,
    bestMonth: rankedMonths[0] ?? null,
    worstMonth: rankedMonths[rankedMonths.length - 1] ?? null,
  };
}
