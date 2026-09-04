/**
 * GET /api/v1/public/pricing
 *
 * Per-property occupancy windows (30/60/90 day), booked nights,
 * available nights, revenue and ADR for the authenticated tenant.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function parseDate(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

export async function GET(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized - provide a valid Bearer token" }, { status: 401, headers: CORS });
  if (!requireScope(auth, "read")) return NextResponse.json({ error: "Forbidden - key requires 'read' scope" }, { status: 403, headers: CORS });

  const db = getServiceClient();
  const tenantId = auth.tenantId;
  const includedIds = await resolvePropertyIds(db, tenantId);

  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const future = new Date(today); future.setUTCDate(today.getUTCDate() + 90);
  const todayStr = today.toISOString().split("T")[0];
  const futureStr = future.toISOString().split("T")[0];

  type BookingRow = {
    id: string; property_id: string; check_in: string | null; check_out: string | null;
    total_revenue: number | null; status: string | null; platform: string | null;
  };

  const [propsRes, bookingsRes] = await Promise.all([
    db.from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", tenantId)
      .order("name", { ascending: true })
      .then(r => includedIds ? { ...r, data: (r.data ?? []).filter((p: { id: string }) => includedIds.includes(p.id)) } : r),
    // PROPERTY SCOPED AT THE DATABASE, AND PAGED IN FULL. This read used to pull
    // every booking under the tenant_id with .limit(10000) and drop other
    // properties in JS afterwards, but this project's PostgREST clamps every
    // response to 1000 rows (measured 24 Aug 2026, see /public/pms), so for a
    // tenant sharing one PMS account (Paradise Pointe: 253 properties, 46
    // included) the 1000 rows that came back were mostly other clients' stays
    // and every window figure here - nights, occupancy, revenue, the direct
    // pair - was silently understated. Filtering by property_id server-side
    // and keyset-paging by id reads the whole 90-day window whatever the
    // tenant's size. The team's PMS Reporting sheet (27 Aug 2026) scopes to
    // the client's own properties for the same reason.
    (async (): Promise<{ data: BookingRow[]; error: unknown }> => {
      const PAGE = 1000;
      const rows: BookingRow[] = [];
      let afterId: string | null = null;
      for (;;) {
        let q = db.from("pms_bookings")
          .select("id, property_id, check_in, check_out, total_revenue, status, platform")
          .eq("tenant_id", tenantId)
          // Shared allowlist in place of the old inline "not cancelled/inquiry"
          // check, which let blocked, expired and pending rows count as booked
          // nights and carry their quote amounts into revenue. This is the set the
          // team's PMS Reporting sheet counts (27 Aug 2026).
          .in("status", REVENUE_STATUSES)
          .lte("check_in", futureStr)
          .gte("check_out", todayStr)
          .order("id", { ascending: true })
          .limit(PAGE);
        if (includedIds) q = q.in("property_id", includedIds);
        if (afterId) q = q.gt("id", afterId);
        const { data: page, error } = await q;
        if (error) return { data: rows, error };
        rows.push(...((page ?? []) as BookingRow[]));
        if ((page ?? []).length < PAGE) break;
        afterId = rows[rows.length - 1].id;
      }
      return { data: rows, error: null };
    })(),
  ]);

  // A failed page must not render as zero nights and zero revenue.
  if (bookingsRes.error) return NextResponse.json({ error: "Query failed" }, { status: 500, headers: CORS });

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));

  const byProperty: Record<string, BookingRow[]> = {};
  for (const b of bookingsRes.data) {
    if (!propIds.has(b.property_id)) continue;
    (byProperty[b.property_id] ??= []).push(b);
  }

  const data = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null; currency: string | null }) => {
    const bookings = byProperty[p.id] ?? [];
    // totalRevenue / adr / bookedNights are all guest channels (occupancy is a
    // stay-is-a-stay measure). directRevenue / directBookedNights / directAdr
    // are direct (non-OTA) bookings only - the population the team's PMS
    // Reporting sheet (27 Aug 2026) counts when it pulls revenue by hand. Same
    // naming pair as the dashboard's /clients/[id]/pricing route.
    const windows: Record<string, { totalDays: number; bookedNights: number; availableNights: number; occupancyRate: number; totalRevenue: number; adr: number; directBookedNights: number; directRevenue: number; directAdr: number }> = {};

    for (const days of [30, 60, 90]) {
      const windowEnd = new Date(today); windowEnd.setUTCDate(today.getUTCDate() + days);
      let booked = 0, revenue = 0, directBooked = 0, directRevenue = 0;
      for (const b of bookings) {
        if (!b.check_in || !b.check_out) continue;
        // Status is allowlisted in the query (REVENUE_STATUSES); owner stays
        // are not guest bookings and count toward nothing here.
        if (isOwnerStay(b.platform)) continue;
        const bStart = parseDate(b.check_in), bEnd = parseDate(b.check_out);
        if (bEnd <= bStart) continue;
        const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
        if (overlapMs <= 0) continue;
        const overlapNights = Math.round(overlapMs / 86400000);
        const totalNights = Math.round((bEnd.getTime() - bStart.getTime()) / 86400000);
        const windowRevenue = clampBookingRevenue(b.total_revenue) * (overlapNights / totalNights);
        booked += overlapNights;
        revenue += windowRevenue;
        if (isDirectPlatform(b.platform)) {
          directBooked += overlapNights;
          directRevenue += windowRevenue;
        }
      }
      windows[String(days)] = {
        totalDays: days,
        bookedNights: booked,
        availableNights: Math.max(0, days - booked),
        occupancyRate: Math.min(100, Math.round((booked / days) * 100)),
        totalRevenue: Math.round(revenue),
        adr: booked > 0 ? Math.round(revenue / booked) : 0,
        directBookedNights: directBooked,
        directRevenue: Math.round(directRevenue),
        directAdr: directBooked > 0 ? Math.round(directRevenue / directBooked) : 0,
      };
    }
    return { id: p.id, name: p.name, bedrooms: p.bedrooms, base_price: p.base_price, currency: p.currency ?? "USD", windows };
  });

  return NextResponse.json(
    {
      properties: data,
      // Which population each window figure uses, stated in the payload itself.
      basis: {
        bookedNights: "all guest channels, statuses confirmed/checked_in/checked_out/closed/booked/reserved, owner stays excluded",
        totalRevenue: "all guest channels (unchanged meaning; kept so existing consumers are not silently re-based)",
        directRevenue: "direct (non-OTA) bookings only - the population the team's PMS Reporting sheet counts",
      },
    },
    { headers: CORS }
  );
}
