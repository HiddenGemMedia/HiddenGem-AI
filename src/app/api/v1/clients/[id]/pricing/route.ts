import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { isRevenueStatus } from "@/lib/pms/statuses";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

type WindowKey = "30" | "60" | "90";

type BookingRow = {
  check_in: string | null;
  check_out: string | null;
  total_revenue: number | null;
  status: string | null;
  platform?: string | null;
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

// Lowercase substring patterns for OTA / non-direct channels. "str-import" and
// "import-str" are the same Guesty bulk-import-of-OTA-data channel under two
// labels; both must classify identically. whimstay/wander/capital one/third
// home/crewdogs are booking marketplaces, and google matches the canonical OTA
// list in src/lib/meta/direct-booking-platforms.ts.
const OTA_PATTERNS = [
  "airbnb", "vrbo", "homeaway", "booking.com", "expedia", "tripadvisor",
  "marriott", "str-import", "import-str", "uploaded_", "whimstay", "wander",
  "capital one", "third home", "crewdogs", "google", "agoda",
];
function isDirectBooking(platform: string | null | undefined): boolean {
  if (!platform) return true;
  const p = platform.toLowerCase();
  return !OTA_PATTERNS.some(ota => p.includes(ota));
}

function computeWindows(bookings: BookingRow[], today: Date) {
  const result = {} as Record<WindowKey, {
    totalDays: number;
    bookedNights: number;
    availableNights: number;
    occupancyRate: number;
    totalRevenue: number;
    directRevenue: number;
  }>;

  for (const days of [30, 60, 90] as const) {
    const windowEnd = new Date(today.getTime());
    windowEnd.setUTCDate(today.getUTCDate() + days);

    let bookedNights = 0;
    let totalRevenue = 0;
    let directRevenue = 0;

    for (const b of bookings) {
      if (!b.check_in || !b.check_out) continue;
      if (!isRevenueStatus(b.status)) continue;

      const bStart = parseDate(b.check_in);
      const bEnd = parseDate(b.check_out);
      if (bEnd <= bStart) continue; // guard against invalid/same-day dates

      const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime())
                      - Math.max(today.getTime(), bStart.getTime());
      if (overlapMs <= 0) continue; // no overlap with window

      const overlapNights = Math.round(overlapMs / 86400000);
      const totalNights = nightsBetween(bStart, bEnd);

      // All platforms count toward nights/occupancy/revenue - OTA bookings are
      // real occupancy. The direct-only slice is reported separately so any
      // direct-focused view can use it with an explicit "Direct" label.
      bookedNights += overlapNights;
      // Pro-rate revenue by nights within the window vs total stay nights
      const windowRevenue = (b.total_revenue ?? 0) * (overlapNights / totalNights);
      totalRevenue += windowRevenue;
      if (isDirectBooking(b.platform)) directRevenue += windowRevenue;
    }

    result[String(days) as WindowKey] = {
      totalDays: days,
      bookedNights,
      availableNights: Math.max(0, days - bookedNights),
      occupancyRate: Math.min(100, Math.round((bookedNights / days) * 100)),
      totalRevenue: Math.round(totalRevenue),
      directRevenue: Math.round(directRevenue),
    };
  }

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

  const [{ data: properties, error: propErr }, { data: bookings }] = await Promise.all([
    propsQuery,
    // Forward-looking: bookings with check_in ≤ today+90 and check_out ≥ today.
    // Filter to included property IDs first (critical for large portfolios like Paradise Pointe
    // which has 253 total properties but only 46 included - without this filter the 1000-row
    // PostgREST cap is hit before returning bookings for the displayed properties).
    // Two parallel range pages cover up to 2000 bookings, enough for any 90-day window.
    (() => {
      const future = new Date();
      future.setDate(future.getDate() + 90);
      const todayStr  = new Date().toISOString().split("T")[0];
      const futureStr = future.toISOString().split("T")[0];
      const bq = (start: number, end: number) => {
        let q = db
          .from("pms_bookings")
          .select("property_id, check_in, check_out, total_revenue, status, platform")
          .eq("tenant_id", id)
          .lte("check_in", futureStr)
          .gte("check_out", todayStr)
          .range(start, end);
        if (includedIds) q = q.in("property_id", includedIds);
        return q;
      };
      return Promise.all([bq(0, 999), bq(1000, 1999)]).then(([p0, p1]) => ({
        data: [...(p0.data ?? []), ...(p1.data ?? [])],
        error: p0.error ?? p1.error,
      }));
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

  const data = (properties ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    bedrooms: p.bedrooms,
    base_price: p.base_price,
    currency: p.currency ?? "USD",
    windows: computeWindows(byProperty[p.id] ?? [], today),
  }));

  return NextResponse.json({ properties: data, lastSyncedAt: pmsConn?.last_sync_at ?? null });
}
