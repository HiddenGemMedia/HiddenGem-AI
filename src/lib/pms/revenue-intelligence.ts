import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "./property-filter";
import { isRevenueStatus } from "./statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

// Money in this file is direct-only (isDirectPlatform), the population the
// team's PMS Reporting sheet (27 Aug 2026) counts. totalRevenue has always
// carried that direct figure under an all-channel-sounding name; it stays for
// the Jarvis tool and the public API, and directRevenue is the same number
// under its honest name (the Pricing Tool reads that one). bookedNights is
// every guest channel (a stay is a stay); directBookedNights is the direct
// subset, so adr = directRevenue / directBookedNights divides like by like.
export type WindowData = {
  bookedNights: number;
  directBookedNights: number;
  availableNights: number;
  occupancyRate: number;
  totalRevenue: number;
  directRevenue: number;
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
    key: string; label: string; revenue: number; nights: number; directNights: number;
    bookings: number; guests: number; adr: number; revpar: number;
    occupancy: number; available: number; isProjected: boolean;
  }>;
  propertyBreakdown: Array<{
    id: string; name: string; bedrooms: number | null;
    revenue12m: number; nights12m: number; directNights12m: number; bookings12m: number;
    adr: number; revpar: number;
    windows: Record<"30" | "60" | "90", WindowData & { totalDays: number }>;
  }>;
  bestMonth: { key: string; label: string; revenue: number } | null;
  worstMonth: { key: string; label: string; revenue: number } | null;
  // Every adr / avgAdr above is direct revenue over direct nights. Stated in
  // the payload so a reader (Jarvis tool, public API) does not infer the basis
  // from a field name. The direct night counts are emitted next to each adr
  // so the division can be checked from the response alone.
  adrBasis: "direct";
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

  const includedIds = await resolvePropertyIds(db, tenantId);

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const twelveMonthsOut = new Date(today);
  twelveMonthsOut.setUTCFullYear(today.getUTCFullYear() + 1);

  const todayStr           = today.toISOString().split("T")[0];
  const twelveMonthsOutStr = twelveMonthsOut.toISOString().split("T")[0];

  // Supabase PostgREST caps responses at 1000 rows regardless of .limit().
  // Fetch three pages in parallel (covers up to 3000 upcoming bookings) to
  // handle large portfolios without sequential round-trips.
  // Filter by includedIds when set - critical for portfolios like Paradise Pointe
  // (253 total properties, 46 included) so pages aren't wasted on excluded properties.
  const bookingSelect = "id, property_id, check_in, check_out, total_revenue, status, guests, platform";
  const bookingFilter = (start: number, end: number) => {
    let q = db.from("pms_bookings")
      .select(bookingSelect)
      .eq("tenant_id", tenantId)
      .gte("check_out", todayStr)
      .lte("check_in", twelveMonthsOutStr)
      // Secondary sort on id makes the ordering total - without it, rows
      // sharing a check_in have no stable position and .range() pages can
      // skip or duplicate them at page boundaries.
      .order("check_in", { ascending: true })
      .order("id", { ascending: true })
      .range(start, end);
    if (includedIds) q = q.in("property_id", includedIds);
    return q;
  };

  // Properties: filter to the included IDs in the DB (was a JS filter after
  // pulling every active property).
  let propsQuery = db.from("pms_properties")
    .select("id, name, bedrooms, base_price, currency")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("name", { ascending: true });
  if (includedIds) propsQuery = propsQuery.in("id", includedIds);

  const [propsRes, page0, page1, page2] = await Promise.all([
    propsQuery,
    bookingFilter(0, 999),
    bookingFilter(1000, 1999),
    bookingFilter(2000, 2999),
  ]);

  // Continue paging ONLY if the 3rd page came back full - removes the old silent
  // 3000-row truncation (which would undercount portfolios past 3000 forward
  // bookings) without an expensive exact count or extra round-trips for the
  // common case, where virtually every tenant fits in <=3 pages today.
  const bookingPages = [page0.data ?? [], page1.data ?? [], page2.data ?? []];
  let lastPageLen = page2.data?.length ?? 0;
  let pageOffset = 3000;
  while (lastPageLen === 1000) {
    const { data } = await bookingFilter(pageOffset, pageOffset + 999);
    bookingPages.push(data ?? []);
    lastPageLen = data?.length ?? 0;
    pageOffset += 1000;
  }

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));

  // Merge pages, dedupe by the unique booking id. The old (property_id,
  // check_in) composite key silently evicted REAL bookings: a cancelled or
  // inquiry row sharing a property+check-in could win the first-seen race and
  // knock out the valid booking before the status filter below ever saw it,
  // nondeterministically undercounting occupancy and direct revenue.
  const seen = new Set<string>();
  const allBookings = bookingPages.flat().filter(b => {
    if (seen.has(b.id)) return false;
    seen.add(b.id);
    return true;
  });

  // Direct-vs-OTA classification lives in one shared helper so revenue
  // intelligence, Meta CAPI and the ROI export agree on what "direct" means.
  const isDirectBooking = isDirectPlatform;

  // Every real guest stay, all channels - the base for occupancy and nights.
  // The status allowlist is the shared one (src/lib/pms/statuses.ts, the
  // statuses the team's PMS Reporting sheet counts), not a local copy, so this
  // file cannot drift from the dashboards. Owner stays are not guest bookings:
  // they were counting as booked nights here, pushing occupancy up and the
  // direct ADR down, so they are dropped before either figure is built.
  // Revenue below stays direct-only. This forward view windows on stay dates
  // on purpose: it is pacing (what is on the books for upcoming stays), not a
  // booked-on period total, which is the sheet's basis for period revenue.
  const validBookings = allBookings.filter((b: { property_id: string; status: string | null; platform?: string | null }) => {
    if (!propIds.has(b.property_id)) return false;
    if (!isRevenueStatus(b.status)) return false;
    if (isOwnerStay(b.platform)) return false;
    return true;
  });

  // ── Monthly buckets: current month + next 11 = 12 months forward ─────────
  const monthBuckets: Record<string, { revenue: number; nights: number; directNights: number; bookings: number; guests: number }> = {};
  for (let i = 0; i <= 11; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    monthBuckets[monthKey(d)] = { revenue: 0, nights: 0, directNights: 0, bookings: 0, guests: 0 };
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
    const direct = isDirectBooking(b.platform);
    const revenue = direct ? (Number(b.total_revenue) || 0) : 0;
    const guests = Number(b.guests) || 1;
    // Pro-rate revenue across nights - only count nights inside the 12-month window
    for (let d = new Date(bStart); d < bEnd; d.setUTCDate(d.getUTCDate() + 1)) {
      const key = monthKey(d);
      if (!monthBuckets[key]) continue;
      monthBuckets[key].nights += 1;
      // Direct nights are the ADR denominator. Counted whenever the stay is
      // direct, not only when it carries revenue, so a comped direct stay
      // lowers the direct ADR here exactly as it does on the pricing route.
      if (direct) monthBuckets[key].directNights += 1;
      if (revenue > 0) monthBuckets[key].revenue += revenue / totalNights;
    }
    // Count the booking in the month it starts (clamped to window start if already in progress)
    const ck = monthKey(bStart < today ? today : bStart);
    if (monthBuckets[ck]) { monthBuckets[ck].bookings += 1; monthBuckets[ck].guests += guests; }
  }

  const monthlyTrend = Object.entries(monthBuckets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, m]) => {
      const available = availableByMonth[key] ?? 1;
      // Direct revenue over DIRECT nights. The old formula divided by all-channel
      // nights, which was neither a direct nor an all-channel rate and badly
      // understated the direct rate on OTA-heavy portfolios.
      const adr = m.directNights > 0 ? Math.round(m.revenue / m.directNights) : 0;
      const revpar = available > 0 ? Math.round(m.revenue / available) : 0;
      const occupancy = available > 0 ? Math.min(100, Math.round((m.nights / available) * 100)) : 0;
      return { key, label: monthShort(key), revenue: Math.round(m.revenue), nights: m.nights, directNights: m.directNights, bookings: m.bookings, guests: m.guests, adr, revpar, occupancy, available, isProjected: false };
    });

  // ── Per-property breakdown + 30/60/90 windows ────────────────────────────
  type PropAccum = { revenue: number; nights: number; directNights: number; bookings: number; bookedW: Record<number, number>; directBookedW: Record<number, number>; revenueW: Record<number, number> };
  const propData: Record<string, PropAccum> = {};
  for (const p of properties) propData[p.id] = { revenue: 0, nights: 0, directNights: 0, bookings: 0, bookedW: { 30: 0, 60: 0, 90: 0 }, directBookedW: { 30: 0, 60: 0, 90: 0 }, revenueW: { 30: 0, 60: 0, 90: 0 } };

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
    const direct = isDirectBooking(b.platform);
    const revenue = direct ? (Number(b.total_revenue) || 0) : 0;

    // 12-month forward totals per property
    if (revenue > 0) propData[b.property_id].revenue += revenue;
    propData[b.property_id].nights += totalNights;
    if (direct) propData[b.property_id].directNights += totalNights;
    propData[b.property_id].bookings += 1;

    // 30/60/90-day windows - pro-rate by overlap
    for (const days of [30, 60, 90]) {
      const windowEnd = windowEnds[days];
      const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
      if (overlapMs <= 0) continue;
      const overlapNights = Math.round(overlapMs / 86400000);
      propData[b.property_id].bookedW[days] += overlapNights;
      if (direct) propData[b.property_id].directBookedW[days] += overlapNights;
      if (revenue > 0) propData[b.property_id].revenueW[days] += revenue * (overlapNights / totalNights);
    }
  }

  // `revenue` is already direct-only (OTA revenue is zeroed above), so it is
  // emitted under both names: totalRevenue for existing readers, directRevenue
  // for the Pricing Tool. ADR divides it by direct nights, not all nights.
  function buildWindow(days: number, booked: number, directBooked: number, revenue: number): WindowData & { totalDays: number } {
    const available = Math.max(0, days - booked);
    const adr = directBooked > 0 ? Math.round(revenue / directBooked) : 0;
    return {
      totalDays: days,
      bookedNights: booked,
      directBookedNights: directBooked,
      availableNights: available,
      occupancyRate: Math.min(100, Math.round((booked / days) * 100)),
      totalRevenue: Math.round(revenue),
      directRevenue: Math.round(revenue),
      adr,
    };
  }

  const propertyBreakdown = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null }) => {
    const d = propData[p.id] ?? { revenue: 0, nights: 0, directNights: 0, bookings: 0, bookedW: { 30: 0, 60: 0, 90: 0 }, directBookedW: { 30: 0, 60: 0, 90: 0 }, revenueW: { 30: 0, 60: 0, 90: 0 } };
    const adr = d.directNights > 0 ? Math.round(d.revenue / d.directNights) : (Number(p.base_price) || 0);
    return {
      id: p.id, name: p.name, bedrooms: p.bedrooms,
      revenue12m: Math.round(d.revenue), nights12m: d.nights, directNights12m: d.directNights, bookings12m: d.bookings,
      adr, revpar: d.nights > 0 ? Math.round(d.revenue / 365) : 0,
      windows: {
        "30": buildWindow(30, d.bookedW[30], d.directBookedW[30], d.revenueW[30]),
        "60": buildWindow(60, d.bookedW[60], d.directBookedW[60], d.revenueW[60]),
        "90": buildWindow(90, d.bookedW[90], d.directBookedW[90], d.revenueW[90]),
      },
    };
  }).sort((a, b) => b.revenue12m - a.revenue12m);

  // ── Summary ──────────────────────────────────────────────────────────────
  const totalRevenue12m  = monthlyTrend.reduce((s, m) => s + m.revenue, 0);
  const totalNights12m   = monthlyTrend.reduce((s, m) => s + m.nights, 0);
  const totalDirectNights12m = monthlyTrend.reduce((s, m) => s + m.directNights, 0);
  const totalAvail12m    = monthlyTrend.reduce((s, m) => s + m.available, 0);
  const totalBookings12m = monthlyTrend.reduce((s, m) => s + m.bookings, 0);
  const rankedMonths     = [...monthlyTrend].sort((a, b) => b.revenue - a.revenue);

  // Portfolio-level windows (sum across all properties)
  const portfolioWindows = (["30", "60", "90"] as const).reduce((acc, w) => {
    const days = Number(w);
    const booked  = propertyBreakdown.reduce((s, p) => s + p.windows[w].bookedNights, 0);
    const directBooked = propertyBreakdown.reduce((s, p) => s + p.windows[w].directBookedNights, 0);
    const revenue = propertyBreakdown.reduce((s, p) => s + p.windows[w].totalRevenue, 0);
    acc[w] = buildWindow(days * properties.length, booked, directBooked, revenue);
    (acc[w] as { totalDays: number }).totalDays = days;
    return acc;
  }, {} as Record<"30" | "60" | "90", WindowData & { totalDays: number }>);

  return {
    summary: {
      propertyCount: properties.length,
      totalRevenue12m,
      avgAdr: totalDirectNights12m > 0 ? Math.round(totalRevenue12m / totalDirectNights12m) : 0,
      avgRevPar: totalAvail12m > 0 ? Math.round(totalRevenue12m / totalAvail12m) : 0,
      avgOccupancy: totalAvail12m > 0 ? Math.min(100, Math.round((totalNights12m / totalAvail12m) * 100)) : 0,
      alos: totalBookings12m > 0 ? Math.round((totalNights12m / totalBookings12m) * 10) / 10 : 0,
      totalBookings12m,
      ytdRevenue: monthlyTrend
        .filter(m => m.key.startsWith(String(today.getUTCFullYear())))
        .reduce((s, m) => s + m.revenue, 0),
      yoyPct: null,
      totalLostRevenue30: propertyBreakdown.reduce((s, p) => s + p.windows["30"].availableNights, 0),
      totalOpenNights30: propertyBreakdown.reduce((s, p) => s + p.windows["30"].availableNights, 0),
      forecast90Revenue: monthlyTrend.slice(0, 3).reduce((s, m) => s + m.revenue, 0),
      forecast90Nights: monthlyTrend.slice(0, 3).reduce((s, m) => s + m.nights, 0),
      forecast12mRevenue: totalRevenue12m,
      forecast12mNights: totalNights12m,
      windows: portfolioWindows,
    },
    monthlyTrend,
    propertyBreakdown,
    bestMonth: rankedMonths[0] ?? null,
    worstMonth: rankedMonths[rankedMonths.length - 1] ?? null,
    adrBasis: "direct",
  };
}
