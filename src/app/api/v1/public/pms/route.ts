/**
 * GET /api/v1/public/pms
 *
 * PMS analytics for the authenticated tenant.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Query params:
 *   ?type=analytics   - revenue by month, stay distribution, ADR (default)
 *   ?type=connection  - PMS connection status and last sync time
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

export const maxDuration = 60; // full keyset paging over a 12-month window can exceed the 30s default on the largest tenants

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized - provide a valid Bearer token" }, { status: 401, headers: CORS });
  if (!requireScope(auth, "read")) return NextResponse.json({ error: "Forbidden - key requires 'read' scope" }, { status: 403, headers: CORS });

  const db = getServiceClient();
  const type = req.nextUrl.searchParams.get("type") ?? "analytics";

  if (type === "connection") {
    const { data } = await db.from("pms_connections")
      .select("provider, last_sync_at, sync_status, is_active")
      .eq("tenant_id", auth.tenantId)
      .maybeSingle();
    return NextResponse.json({ connection: data ?? null }, { headers: CORS });
  }

  // analytics
  const includedIds = await resolvePropertyIds(db, auth.tenantId);

  // Rolling 12-month window: 6 back, 6 forward
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const months12 = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(today); d.setDate(1); d.setMonth(d.getMonth() - 5 + i);
    return {
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      monthShort: d.toLocaleDateString("en-US", { month: "short" }),
    };
  });
  const windowStart = `${months12[0].key}-01`;
  const [wy, wm] = months12[11].key.split("-").map(Number);
  const windowEnd = new Date(Date.UTC(wy, wm, 0)).toISOString().split("T")[0];
  // Exclusive bound for the timestamptz arm: first day of the month after today.
  const bookedEndExclusive = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1))
    .toISOString()
    .split("T")[0];

  // PAGED IN FULL, and this is not an optimisation. The old query asked for
  // .limit(5000) and this project's PostgREST clamps every response to 1000
  // rows - measured 24 Aug 2026: limit(5000) and range(0,4999) both return
  // exactly 1000. Ordered by check_in DESC, the cap filled up with far-future
  // stays, so on the largest tenant every displayed month understated revenue
  // by 51-95% (March 2026 showed $126,668 against a true $2,765,191). Keyset
  // pagination by id - the roi-export pattern - reads the whole window, and
  // the window is bounded to the months this endpoint actually renders.
  //
  // The or-group pulls BOTH populations in one pass: rows whose STAY falls in
  // the window (they feed nights/ADR/stay buckets) and rows BOOKED in the
  // window (they feed the booked-basis revenue series, even when their stay is
  // beyond it). The loop below routes each row to the series it belongs to.
  type BookingRow = {
    id: string; check_in: string | null; check_out: string | null;
    total_revenue: number | null; booked_at: string | null; platform: string | null;
  };
  const bookings: BookingRow[] = [];
  {
    const PAGE = 1000;
    let afterId: string | null = null;
    for (;;) {
      let q = db.from("pms_bookings")
        .select("id, check_in, check_out, total_revenue, booked_at, platform")
        .eq("tenant_id", auth.tenantId)
        // Allowlist, not blocklist: the old not-in(cancelled,canceled,inquiry,
        // declined) let blocked, expired, pending and inquiryNotPossible rows
        // through, and those carry quote amounts in total_revenue. The shared
        // list is the set the team's PMS Reporting sheet counts (27 Aug 2026).
        .in("status", REVENUE_STATUSES)
        .or(
          `and(check_in.gte.${windowStart},check_in.lte.${windowEnd}),` +
            `and(booked_at.gte.${windowStart},booked_at.lt.${bookedEndExclusive})`
        )
        .order("id", { ascending: true })
        .limit(PAGE);
      if (includedIds) q = q.in("property_id", includedIds);
      if (afterId) q = q.gt("id", afterId);
      const { data: page, error } = await q;
      if (error) return NextResponse.json({ error: "Query failed" }, { status: 500, headers: CORS });
      bookings.push(...((page ?? []) as BookingRow[]));
      if ((page ?? []).length < PAGE) break;
      afterId = bookings[bookings.length - 1].id;
    }
  }
  // Owner stays are not guest bookings: out of revenue, nights and the count
  // alike (same rule as the revenue snapshot and the dashboard analytics).
  const guestBookings = bookings.filter((b) => !isOwnerStay(b.platform));

  // Each month carries an all-channel and a direct-only pair. Direct is the
  // figure the team's PMS Reporting sheet (27 Aug 2026) produces by hand -
  // OTA bookings excluded via the shared classifier - while nights and
  // occupancy-type counts stay all-channel because a stay is a stay whatever
  // channel sold it. Direct ADR divides direct revenue by direct nights so it
  // is a real per-night rate rather than direct money over everyone's nights.
  type MonthAgg = { revenue: number; nights: number; revenueDirect: number; nightsDirect: number };
  const monthMap = new Map<string, MonthAgg>();
  const stayBuckets = [0, 0, 0, 0, 0];

  // BOOKED-BASIS revenue per month, alongside the stay-basis series. The stay
  // series (check-in month) is what nights and ADR belong to and stays as it
  // was; this one is what the team's performance sheet and monthly reports use
  // (the date the guest booked), added per Shawal (24 Aug 2026) so an API
  // consumer can match the sheet without re-deriving the convention. Bookings
  // with no booked_at (<3%, old payloads) fall back to their check-in month.
  // Forward months are omitted: revenue cannot be booked in a month that has
  // not happened, so a booked-basis figure only exists for past months.
  const bookedMonthMap = new Map<string, { revenue: number; revenueDirect: number }>();
  const currentKey = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}`;
  for (const b of guestBookings) {
    if (!b.check_in || !b.check_out) continue;
    const rev = clampBookingRevenue(b.total_revenue); // refunds floored at 0, as everywhere else
    const direct = isDirectPlatform(b.platform);
    const bookedKey = String(b.booked_at ?? b.check_in).slice(0, 7);
    if (bookedKey <= currentKey) {
      const bm = bookedMonthMap.get(bookedKey) ?? { revenue: 0, revenueDirect: 0 };
      bm.revenue += rev;
      if (direct) bm.revenueDirect += rev;
      bookedMonthMap.set(bookedKey, bm);
    }
    // Stay metrics only for stays inside the rendered window - the widened pull
    // also carries rows merely BOOKED in the window whose stays are far out.
    if (b.check_in < windowStart || b.check_in > windowEnd) continue;
    const nights = Math.round((new Date(b.check_out).getTime() - new Date(b.check_in).getTime()) / 86400000);
    if (nights <= 0) continue;
    const key = String(b.check_in).slice(0, 7);
    const ex = monthMap.get(key) ?? { revenue: 0, nights: 0, revenueDirect: 0, nightsDirect: 0 };
    ex.revenue += rev;
    ex.nights += nights;
    if (direct) { ex.revenueDirect += rev; ex.nightsDirect += nights; }
    monthMap.set(key, ex);
    if (nights === 1) stayBuckets[0]++;
    else if (nights === 2) stayBuckets[1]++;
    else if (nights <= 4) stayBuckets[2]++;
    else if (nights <= 7) stayBuckets[3]++;
    else stayBuckets[4]++;
  }

  // Field naming: revenue / nights / adr keep their original all-channel
  // meaning so an existing API consumer never sees a number silently change
  // under an old name; the Direct siblings are new and say what they are.
  const revenueByMonth = months12.map(({ key, monthShort }) => {
    const m = monthMap.get(key) ?? { revenue: 0, nights: 0, revenueDirect: 0, nightsDirect: 0 };
    return {
      key,
      monthShort,
      revenue: Math.round(m.revenue),
      nights: m.nights,
      adr: m.nights > 0 ? Math.round(m.revenue / m.nights) : 0,
      revenueDirect: Math.round(m.revenueDirect),
      nightsDirect: m.nightsDirect,
      adrDirect: m.nightsDirect > 0 ? Math.round(m.revenueDirect / m.nightsDirect) : 0,
    };
  });

  const totalStay = Math.max(stayBuckets.reduce((a, b) => a + b, 0), 1);
  const stayDistribution = [
    { label: "1 night", pct: Math.round(stayBuckets[0] / totalStay * 100) },
    { label: "2 nights", pct: Math.round(stayBuckets[1] / totalStay * 100) },
    { label: "3–4 nights", pct: Math.round(stayBuckets[2] / totalStay * 100) },
    { label: "5–7 nights", pct: Math.round(stayBuckets[3] / totalStay * 100) },
    { label: "7+ nights", pct: Math.round(stayBuckets[4] / totalStay * 100) },
  ];

  const revenueByMonthBooked = months12
    .filter(({ key }) => key <= currentKey)
    .map(({ key, monthShort }) => {
      const bm = bookedMonthMap.get(key) ?? { revenue: 0, revenueDirect: 0 };
      return { key, monthShort, revenue: Math.round(bm.revenue), revenueDirect: Math.round(bm.revenueDirect) };
    });

  return NextResponse.json(
    {
      // Which convention each series and field uses, stated in the payload itself.
      basis: {
        revenueByMonth: "stay (check-in month; nights and ADR belong to this basis)",
        revenueByMonthBooked: "booking date (booked_at, check-in fallback; matches the team's PMS Reporting sheet and monthly reports)",
        statuses: "confirmed, checked_in, checked_out, closed, booked, reserved; owner stays excluded",
        channels: "revenue / nights / adr = all guest channels (unchanged meaning); revenueDirect / nightsDirect / adrDirect = direct (non-OTA) bookings only, the population the team's PMS Reporting sheet counts",
      },
      revenueByMonth,
      revenueByMonthBooked,
      stayDistribution,
      bookingCount: guestBookings.length,
    },
    { headers: CORS }
  );
}
