import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { isRevenueStatus, clampBookingRevenue, REVENUE_STATUSES } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

type WindowKey = "30" | "60" | "90" | "mtd";

type BookingRow = {
  check_in: string | null;
  check_out: string | null;
  total_revenue: number | null;
  status: string | null;
  platform?: string | null;
};

type BookedAtRow = {
  property_id: string;
  total_revenue: number | null;
  status: string | null;
  platform: string | null;
};

// Always parse as UTC midnight so all date arithmetic is timezone-consistent.
// Netlify functions run in UTC; using local time would cause 1-day drift for
// users whose server locale differs.
function parseDate(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

// Count nights between two UTC-midnight dates without floating-point DST risk.
function nightsBetween(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / 86400000);
}

// Channel classification comes from the shared helper (isDirectPlatform), not
// a local OTA pattern list. The local list had drifted from it - it did not
// know owner stays, so an owner stay carrying a price counted as DIRECT
// revenue here while every other surface excluded it.

// Shared overlap accumulation for a single [windowStart, windowEnd) range -
// used both by the forward 30/60/90 windows and by the "month to date" window.
function accumulateWindow(bookings: BookingRow[], windowStart: Date, windowEnd: Date) {
  let bookedNights = 0;
  let directBookedNights = 0;
  let totalRevenue = 0;
  let directRevenue = 0;

  for (const b of bookings) {
    if (!b.check_in || !b.check_out) continue;
    if (!isRevenueStatus(b.status)) continue;
    // Owner stays are not bookings: no nights, no revenue, on any basis.
    if (isOwnerStay(b.platform)) continue;

    const bStart = parseDate(b.check_in);
    const bEnd = parseDate(b.check_out);
    if (bEnd <= bStart) continue; // guard against invalid/same-day dates

    const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime())
                    - Math.max(windowStart.getTime(), bStart.getTime());
    if (overlapMs <= 0) continue; // no overlap with window

    const overlapNights = Math.round(overlapMs / 86400000);
    const totalNights = nightsBetween(bStart, bEnd);

    // Every guest channel counts toward nights/occupancy - an OTA stay is real
    // occupancy. The DIRECT slice is what the dashboards show as money (the
    // team's PMS Reporting sheet, 27 Aug 2026, counts direct channels only),
    // and it carries its own nights so a direct ADR divides like by like.
    // totalRevenue stays the all-channel figure under its existing name.
    bookedNights += overlapNights;
    // Pro-rate revenue by nights within the window vs total stay nights
    // Floor refunds and adjustments at zero, as the ROI generator does
    // (clampBookingRevenue), so a negative row cannot subtract from revenue.
    const windowRevenue = clampBookingRevenue(b.total_revenue) * (overlapNights / totalNights);
    totalRevenue += windowRevenue;
    if (isDirectPlatform(b.platform)) {
      directBookedNights += overlapNights;
      directRevenue += windowRevenue;
    }
  }

  return { bookedNights, directBookedNights, totalRevenue, directRevenue };
}

// Revenue attribution convention: report MTD revenue by the date the booking
// was MADE (booked_at), not by check-in/stay date - matches the "Revenue by
// Month" chart on this dashboard, which uses the same booking-made convention.
// Occupancy/booked-nights still reflect actual stay dates (accumulateWindow
// above) - only the two revenue fields on the "mtd" window get overridden by
// this sum. The rows come from a separate query in GET below that windows on
// booked_at, falling back to check_in for rows with no booked_at (the sheet's
// rule), so every row here is already in the month and is summed as is.
function sumBookedAtRevenue(rows: BookedAtRow[]) {
  let totalRevenue = 0;
  let directRevenue = 0;
  for (const b of rows) {
    if (!isRevenueStatus(b.status)) continue;
    if (isOwnerStay(b.platform)) continue;
    const rev = clampBookingRevenue(b.total_revenue);
    totalRevenue += rev;
    if (isDirectPlatform(b.platform)) directRevenue += rev;
  }
  return { totalRevenue: Math.round(totalRevenue), directRevenue: Math.round(directRevenue) };
}

function computeWindows(bookings: BookingRow[], today: Date) {
  const result = {} as Record<WindowKey, {
    totalDays: number;
    bookedNights: number;
    directBookedNights: number; // stay-based, a subset of bookedNights
    availableNights: number;
    occupancyRate: number;
    totalRevenue: number;       // all guest channels, kept for existing readers
    directRevenue: number;      // direct channels only - the money figure to show
  }>;

  for (const days of [30, 60, 90] as const) {
    const windowEnd = new Date(today.getTime());
    windowEnd.setUTCDate(today.getUTCDate() + days);

    const { bookedNights, directBookedNights, totalRevenue, directRevenue } = accumulateWindow(bookings, today, windowEnd);

    result[String(days) as WindowKey] = {
      totalDays: days,
      bookedNights,
      directBookedNights,
      availableNights: Math.max(0, days - bookedNights),
      occupancyRate: Math.min(100, Math.round((bookedNights / days) * 100)),
      totalRevenue: Math.round(totalRevenue),
      directRevenue: Math.round(directRevenue),
    };
  }

  // Month to date: day 1 of the current month through today (inclusive) - the
  // standard MTD definition used in revenue reporting. Lets an AM see actuals
  // (booked nights, direct revenue) for the elapsed part of the month instead
  // of only the forward-looking 30/60/90-day windows above.
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const mtdEnd = new Date(today.getTime());
  mtdEnd.setUTCDate(today.getUTCDate() + 1); // include all of "today" in the range
  const daysElapsed = Math.round((mtdEnd.getTime() - monthStart.getTime()) / 86400000);

  const { bookedNights: mtdBooked, directBookedNights: mtdDirectBooked, totalRevenue: mtdRevenue, directRevenue: mtdDirect } =
    accumulateWindow(bookings, monthStart, mtdEnd);

  result.mtd = {
    totalDays: daysElapsed,
    bookedNights: mtdBooked,
    directBookedNights: mtdDirectBooked,
    availableNights: Math.max(0, daysElapsed - mtdBooked),
    occupancyRate: daysElapsed > 0 ? Math.min(100, Math.round((mtdBooked / daysElapsed) * 100)) : 0,
    totalRevenue: Math.round(mtdRevenue),
    directRevenue: Math.round(mtdDirect),
  };

  return result;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();

  const includedIds = await resolvePropertyIds(db, id);

  // Filter to the included properties in the DB (was a JS .filter after pulling
  // every active property); pushing .in() server-side returns only wanted rows.
  let propsQuery = db
    .from("pms_properties")
    .select("id, name, bedrooms, base_price, currency")
    .eq("tenant_id", id)
    .eq("is_active", true)
    .order("name", { ascending: true });
  if (includedIds) propsQuery = propsQuery.in("id", includedIds);

  // Shared month-start bound - reused by both the stay-based query below and
  // the booked_at-based revenue query.
  const now = new Date();
  const monthStartStr = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString().split("T")[0];
  const tomorrowStr = new Date(now.getTime() + 86400000).toISOString().split("T")[0];

  const [{ data: properties, error: propErr }, { data: bookings }, { data: bookedAtRows }] = await Promise.all([
    propsQuery,
    // Forward-looking: bookings with check_in ≤ today+90 and check_out ≥ today.
    // Filter to included property IDs first (critical for large portfolios like Paradise Pointe
    // which has 253 total properties but only 46 included - without this filter the 1000-row
    // PostgREST cap is hit before returning bookings for the displayed properties).
    // Two parallel range pages cover up to 2000 bookings, enough for any 90-day window.
    (() => {
      const future = new Date();
      future.setDate(future.getDate() + 90);
      // Lower bound covers day 1 of the current month, not just "today" - a
      // stay that already fully checked out earlier this month (check_out <
      // today) still needs to count toward the "mtd" window below.
      const futureStr = future.toISOString().split("T")[0];
      const bq = (start: number, end: number) => {
        let q = db
          .from("pms_bookings")
          .select("property_id, check_in, check_out, total_revenue, status, platform")
          .eq("tenant_id", id)
          // Filter at the database so the two 1000-row pages hold only rows
          // that count; inquiries and cancellations no longer use up the cap.
          .in("status", REVENUE_STATUSES)
          .lte("check_in", futureStr)
          .gte("check_out", monthStartStr)
          .range(start, end);
        if (includedIds) q = q.in("property_id", includedIds);
        return q;
      };
      return Promise.all([bq(0, 999), bq(1000, 1999)]).then(([p0, p1]) => ({
        data: [...(p0.data ?? []), ...(p1.data ?? [])],
        error: p0.error ?? p1.error,
      }));
    })(),
    // Revenue-by-booking-made-date, independent of stay dates: a booking made
    // today for a December stay must still count toward this month's revenue.
    (() => {
      let q = db
        .from("pms_bookings")
        .select("property_id, total_revenue, status, platform")
        .eq("tenant_id", id)
        .in("status", REVENUE_STATUSES)
        // The sheet dates revenue on booked_at, falling back to check_in only
        // when booked_at is null (the <3% tail of old Hospitable payloads).
        // Two bounds on booked_at alone dropped that tail outright, so the MTD
        // KPI read low against the sheet whenever a null-booked_at stay checked
        // in this month. Same two-arm filter as the pms analytics route.
        .or(
          `and(booked_at.gte.${monthStartStr},booked_at.lt.${tomorrowStr}),` +
            `and(booked_at.is.null,check_in.gte.${monthStartStr},check_in.lt.${tomorrowStr})`
        )
        .limit(2000);
      if (includedIds) q = q.in("property_id", includedIds);
      return q;
    })(),
  ]);

  if (propErr) return NextResponse.json({ error: propErr.message }, { status: 500 });

  // Fetch last sync time for the sync badge
  const { data: pmsConn } = await db
    .from("pms_connections")
    .select("last_sync_at")
    .eq("tenant_id", id)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const byProperty: Record<string, BookingRow[]> = {};
  for (const b of bookings ?? []) {
    (byProperty[b.property_id] ??= []).push(b);
  }

  const bookedAtByProperty: Record<string, BookedAtRow[]> = {};
  for (const b of bookedAtRows ?? []) {
    (bookedAtByProperty[b.property_id] ??= []).push(b);
  }

  const data = (properties ?? []).map((p) => {
    const windows = computeWindows(byProperty[p.id] ?? [], today);
    // Override mtd revenue with the booked-at-date attribution (see
    // sumBookedAtRevenue doc comment) - occupancy/nights stay stay-based, so an
    // MTD ADR built from these two is money booked this month over nights
    // stayed this month. That mixed basis predates this change and is left as is.
    const { totalRevenue, directRevenue } = sumBookedAtRevenue(bookedAtByProperty[p.id] ?? []);
    windows.mtd.totalRevenue = totalRevenue;
    windows.mtd.directRevenue = directRevenue;
    return {
      id: p.id,
      name: p.name,
      bedrooms: p.bedrooms,
      base_price: p.base_price,
      currency: p.currency ?? "USD",
      windows,
    };
  });

  return NextResponse.json({ properties: data, lastSyncedAt: pmsConn?.last_sync_at ?? null });
}
