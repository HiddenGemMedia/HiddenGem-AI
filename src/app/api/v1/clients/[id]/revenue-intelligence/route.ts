import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

function parseDate(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

function nightsBetween(a: Date, b: Date) {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}

function monthKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthShort(key: string) {
  const [y, m] = key.split("-");
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();

  // Respect the property name filter (Paradise Pointe uses "AL (PP)")
  const { data: tenant } = await db
    .from("tenants")
    .select("pms_property_filter")
    .eq("id", id)
    .maybeSingle();
  const nameFilter = tenant?.pms_property_filter ?? null;

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  // Date boundaries
  const oneYearAgo = new Date(today); oneYearAgo.setUTCFullYear(today.getUTCFullYear() - 1);
  const oneYearAgoLastYear = new Date(oneYearAgo); oneYearAgoLastYear.setUTCFullYear(oneYearAgo.getUTCFullYear() - 1);
  const ninetyDaysOut = new Date(today); ninetyDaysOut.setUTCDate(today.getUTCDate() + 90);

  // Fetch properties and all relevant bookings in parallel
  const [propsRes, bookingsRes] = await Promise.all([
    db
      .from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", id)
      .order("name", { ascending: true })
      .then(r => nameFilter
        ? { ...r, data: (r.data ?? []).filter((p: { name: string | null }) => p.name?.toLowerCase().includes(nameFilter.toLowerCase())) }
        : r),
    db
      .from("pms_bookings")
      .select("property_id, check_in, check_out, total_revenue, status, guests")
      .eq("tenant_id", id)
      // Last 2 years + next 90 days
      .gte("check_in", oneYearAgoLastYear.toISOString().split("T")[0])
      .lte("check_in", ninetyDaysOut.toISOString().split("T")[0])
      .limit(10000),
  ]);

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));
  const allBookings = (bookingsRes.data ?? []).filter((b: { property_id: string }) => propIds.has(b.property_id));

  // Filter out cancellations
  const validBookings = allBookings.filter((b: { status: string | null }) => {
    const s = (b.status ?? "").toLowerCase();
    return s !== "cancelled" && s !== "canceled" && s !== "inquiry" && s !== "declined";
  });

  // ── Build monthly buckets ────────────────────────────────────────────────
  // 14 months: 12 past + current + 1 forward (for forecast bleed)
  const monthBuckets: Record<string, {
    revenue: number; nights: number; bookings: number; guests: number;
    isProjected: boolean;
  }> = {};

  // Initialise 14 months: 12 past + 2 future
  for (let i = -11; i <= 2; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    const key = monthKey(d);
    monthBuckets[key] = { revenue: 0, nights: 0, bookings: 0, guests: 0, isProjected: i > 0 };
  }

  // Count available nights per month (every property contributes 30/31 days)
  const availableByMonth: Record<string, number> = {};
  for (const key of Object.keys(monthBuckets)) {
    const [y, m] = key.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    availableByMonth[key] = daysInMonth * properties.length;
  }

  // Accumulate booking data into month buckets
  for (const b of validBookings) {
    if (!b.check_in || !b.check_out) continue;
    const bStart = parseDate(b.check_in);
    const bEnd = parseDate(b.check_out);
    const totalNights = nightsBetween(bStart, bEnd);
    if (totalNights <= 0) continue;

    const revenue = Number(b.total_revenue) || 0;
    const guests = Number(b.guests) || 1;

    // Distribute revenue pro-rata across the months the booking spans
    for (let d = new Date(bStart); d < bEnd; d.setUTCDate(d.getUTCDate() + 1)) {
      const key = monthKey(d);
      if (!monthBuckets[key]) continue;
      monthBuckets[key].nights += 1;
      monthBuckets[key].revenue += revenue / totalNights;
    }

    // Count bookings and guests in the check-in month
    const checkInKey = monthKey(bStart);
    if (monthBuckets[checkInKey]) {
      monthBuckets[checkInKey].bookings += 1;
      monthBuckets[checkInKey].guests += guests;
    }
  }

  // ── Build month trend array ──────────────────────────────────────────────
  const monthlyTrend = Object.entries(monthBuckets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, m]) => {
      const available = availableByMonth[key] ?? 1;
      const adr = m.nights > 0 ? Math.round(m.revenue / m.nights) : 0;
      const revpar = available > 0 ? Math.round(m.revenue / available) : 0;
      const occupancy = available > 0 ? Math.min(100, Math.round((m.nights / available) * 100)) : 0;
      return {
        key,
        label: monthShort(key),
        revenue: Math.round(m.revenue),
        nights: m.nights,
        bookings: m.bookings,
        guests: m.guests,
        adr,
        revpar,
        occupancy,
        available,
        isProjected: m.isProjected,
      };
    });

  // ── YoY comparison ───────────────────────────────────────────────────────
  const currentYear = today.getUTCFullYear();
  const ytdMonths = monthlyTrend.filter(m => m.key.startsWith(`${currentYear}-`) && m.key <= monthKey(today) && !m.isProjected);
  const priorYtdMonths = monthlyTrend.filter(m => m.key.startsWith(`${currentYear - 1}-`) && m.key.slice(5) <= monthKey(today).slice(5));

  const ytdRevenue = ytdMonths.reduce((s, m) => s + m.revenue, 0);
  const priorYtdRevenue = priorYtdMonths.reduce((s, m) => s + m.revenue, 0);
  const yoyPct = priorYtdRevenue > 0 ? Math.round(((ytdRevenue - priorYtdRevenue) / priorYtdRevenue) * 100) : null;

  // ── Per-property revenue breakdown ──────────────────────────────────────
  const byProperty: Record<string, { revenue: number; nights: number; bookings: number; occupancy30: number; adr: number; lostRevenue: number }> = {};
  for (const p of properties) {
    byProperty[p.id] = { revenue: 0, nights: 0, bookings: 0, occupancy30: 0, adr: 0, lostRevenue: 0 };
  }

  // Last 12 months historical per property
  for (const b of validBookings) {
    if (!b.check_in || !b.check_out) continue;
    const bStart = parseDate(b.check_in);
    if (bStart < oneYearAgo) continue; // last 12 months only
    const bEnd = parseDate(b.check_out);
    const nights = nightsBetween(bStart, bEnd);
    if (nights <= 0) continue;
    if (!byProperty[b.property_id]) continue;
    byProperty[b.property_id].revenue += Number(b.total_revenue) || 0;
    byProperty[b.property_id].nights += nights;
    byProperty[b.property_id].bookings += 1;
  }

  // Forward 30-day occupancy per property (for lost revenue calc)
  const thirtyDaysOut = new Date(today); thirtyDaysOut.setUTCDate(today.getUTCDate() + 30);
  for (const b of validBookings) {
    if (!b.check_in || !b.check_out) continue;
    const bStart = parseDate(b.check_in);
    const bEnd = parseDate(b.check_out);
    const overlapMs = Math.min(thirtyDaysOut.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
    if (overlapMs <= 0) continue;
    const nights = Math.round(overlapMs / 86400000);
    if (byProperty[b.property_id]) byProperty[b.property_id].occupancy30 += nights;
  }

  const propertyBreakdown = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null }) => {
    const d = byProperty[p.id] ?? { revenue: 0, nights: 0, bookings: 0, occupancy30: 0, adr: 0, lostRevenue: 0 };
    const adr = d.nights > 0 ? Math.round(d.revenue / d.nights) : (p.base_price ?? 0);
    const openNights30 = Math.max(0, 30 - d.occupancy30);
    const lostRevenue = Math.round(openNights30 * adr);
    return {
      id: p.id,
      name: p.name,
      bedrooms: p.bedrooms,
      revenue12m: Math.round(d.revenue),
      nights12m: d.nights,
      bookings12m: d.bookings,
      adr,
      revpar: d.nights > 0 ? Math.round(d.revenue / 365) : 0,
      occupancy30: Math.min(100, Math.round((d.occupancy30 / 30) * 100)),
      openNights30,
      lostRevenue30: lostRevenue,
    };
  }).sort((a, b) => b.revenue12m - a.revenue12m);

  // ── Portfolio summary ────────────────────────────────────────────────────
  const last12Months = monthlyTrend.filter(m => !m.isProjected).slice(-12);
  const totalRevenue12m = last12Months.reduce((s, m) => s + m.revenue, 0);
  const totalNights12m = last12Months.reduce((s, m) => s + m.nights, 0);
  const totalAvailable12m = last12Months.reduce((s, m) => s + m.available, 0);
  const avgAdr = totalNights12m > 0 ? Math.round(totalRevenue12m / totalNights12m) : 0;
  const avgRevPar = totalAvailable12m > 0 ? Math.round(totalRevenue12m / totalAvailable12m) : 0;
  const avgOccupancy = totalAvailable12m > 0 ? Math.min(100, Math.round((totalNights12m / totalAvailable12m) * 100)) : 0;

  // Average length of stay
  const totalBookings12m = last12Months.reduce((s, m) => s + m.bookings, 0);
  const alos = totalBookings12m > 0 ? Math.round((totalNights12m / totalBookings12m) * 10) / 10 : 0;

  // Total lost revenue opportunity (next 30 days)
  const totalLostRevenue30 = propertyBreakdown.reduce((s, p) => s + p.lostRevenue30, 0);
  const totalOpenNights30 = propertyBreakdown.reduce((s, p) => s + p.openNights30, 0);

  // Best and worst months
  const rankedMonths = [...last12Months].sort((a, b) => b.revenue - a.revenue);
  const bestMonth = rankedMonths[0] ?? null;
  const worstMonth = rankedMonths[rankedMonths.length - 1] ?? null;

  // Next 90-day forecast (confirmed bookings only)
  const forecastMonths = monthlyTrend.filter(m => m.isProjected || m.key >= monthKey(today));
  const forecast90Revenue = forecastMonths.slice(0, 3).reduce((s, m) => s + m.revenue, 0);
  const forecast90Nights = forecastMonths.slice(0, 3).reduce((s, m) => s + m.nights, 0);

  return NextResponse.json({
    summary: {
      propertyCount: properties.length,
      totalRevenue12m,
      avgAdr,
      avgRevPar,
      avgOccupancy,
      alos,
      totalBookings12m,
      ytdRevenue,
      yoyPct,
      totalLostRevenue30,
      totalOpenNights30,
      forecast90Revenue,
      forecast90Nights,
    },
    monthlyTrend,
    propertyBreakdown,
    bestMonth,
    worstMonth,
  });
}
