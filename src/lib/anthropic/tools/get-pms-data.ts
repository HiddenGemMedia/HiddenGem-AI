import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES } from "@/lib/pms/statuses";
import { classifyChannel } from "@/lib/meta/direct-booking-platforms";

/**
 * Daily occupancy/revenue computed live from pms_bookings, scoped to the
 * tenant's included property IDs (falling back to its active properties).
 *
 * This replaces reads of the pre-aggregated performance_metrics rows, which
 * the sync RPC computes across ALL properties on the PMS account - including
 * inactive ones and properties excluded by the tenant's filter - so tenants
 * sharing a PMS account (e.g. Stay Saluda / Treetop Escapes / Paradise Pointe)
 * were all served the same portfolio-wide numbers.
 *
 * Revenue is pro-rated per night across each stay (total_revenue / nights).
 */
export async function computeScopedDailyPmsMetrics(
  db: SupabaseClient,
  tenantId: string,
  includedIds: string[] | null,
  start: string,
  end: string
): Promise<{ propertyCount: number; days: Array<{ date: string; occupiedUnits: number; revenue: number }> }> {
  // Effective scope: explicit included IDs, else the tenant's active properties
  let scopeIds = includedIds;
  if (!scopeIds) {
    const { data: props, error } = await db
      .from("pms_properties")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("is_active", true);
    if (error) throw new Error(error.message);
    scopeIds = (props ?? []).map((p: { id: string }) => p.id);
  }
  const propertyCount = Math.max(scopeIds.length, 1);
  if (scopeIds.length === 0) return { propertyCount, days: [] };

  // Bookings overlapping [start, end]: check_in <= end AND check_out > start
  const PAGE = 1000;
  const rows: Array<{ check_in: string | null; check_out: string | null; total_revenue: number | null }> = [];
  let offset = 0;
  while (true) {
    const { data, error } = await db
      .from("pms_bookings")
      .select("check_in, check_out, total_revenue")
      .eq("tenant_id", tenantId)
      .in("status", REVENUE_STATUSES)
      .in("property_id", scopeIds)
      .lte("check_in", end)
      .gt("check_out", start)
      .order("check_in", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
    offset += PAGE;
  }

  const DAY_MS = 86400000;
  const startMs = Date.parse(start.slice(0, 10) + "T00:00:00Z");
  const endMs = Date.parse(end.slice(0, 10) + "T00:00:00Z");
  if (isNaN(startMs) || isNaN(endMs) || endMs < startMs) return { propertyCount, days: [] };

  const byDay = new Map<string, { occupied: number; revenue: number }>();
  for (const b of rows) {
    if (!b.check_in || !b.check_out) continue;
    const inMs = Date.parse(String(b.check_in).slice(0, 10) + "T00:00:00Z");
    const outMs = Date.parse(String(b.check_out).slice(0, 10) + "T00:00:00Z");
    if (isNaN(inMs) || isNaN(outMs)) continue;
    const nights = Math.round((outMs - inMs) / DAY_MS);
    if (nights <= 0) continue;
    const nightlyRev = (Number(b.total_revenue) || 0) / nights;
    // A day is occupied when check_in <= day < check_out
    for (let t = Math.max(inMs, startMs); t < outMs && t <= endMs; t += DAY_MS) {
      const iso = new Date(t).toISOString().split("T")[0];
      const d = byDay.get(iso) ?? { occupied: 0, revenue: 0 };
      d.occupied += 1;
      d.revenue += nightlyRev;
      byDay.set(iso, d);
    }
  }

  const days: Array<{ date: string; occupiedUnits: number; revenue: number }> = [];
  for (let t = startMs; t <= endMs; t += DAY_MS) {
    const iso = new Date(t).toISOString().split("T")[0];
    const d = byDay.get(iso);
    days.push({
      date: iso,
      occupiedUnits: d?.occupied ?? 0,
      revenue: Math.round((d?.revenue ?? 0) * 100) / 100,
    });
  }
  return { propertyCount, days };
}

export const getPmsDataTool = {
  name: "query_pms_data",
  description:
    "Query property management data: bookings, revenue, occupancy rates, reviews, and property details. Use for questions about bookings, reservations, check-ins, check-outs, guest counts, revenue, or property performance.",
  input_schema: {
    type: "object" as const,
    properties: {
      data_type: {
        type: "string",
        enum: ["bookings", "revenue_summary", "occupancy", "reviews", "properties"],
        description: "Type of PMS data to retrieve",
      },
      date_range: {
        type: "object",
        properties: {
          start: { type: "string", description: "Start date (YYYY-MM-DD)" },
          end: { type: "string", description: "End date (YYYY-MM-DD)" },
        },
      },
      limit: {
        type: "number",
        description: "Max records to return (default 20)",
      },
    },
    required: ["data_type"],
  },
};

export async function executeGetPmsData(
  tenantId: string,
  input: {
    data_type: "bookings" | "revenue_summary" | "occupancy" | "reviews" | "properties";
    date_range?: { start: string; end: string };
    limit?: number;
  }
) {
  const db = getServiceClient();
  const limit = input.limit ?? 100;
  const includedIds = await resolvePropertyIds(db, tenantId);

  switch (input.data_type) {
    case "bookings": {
      let query = db
        .from("pms_bookings")
        .select(
          "external_id, status, check_in, check_out, guests, total_revenue, platform, property:pms_properties(name, external_id)"
        )
        .eq("tenant_id", tenantId)
        .in("status", REVENUE_STATUSES)
        .order("check_in", { ascending: false })
        .limit(limit);
      if (includedIds) query = query.in("property_id", includedIds);

      if (input.date_range) {
        query = query
          .gte("check_in", input.date_range.start)
          .lte("check_in", input.date_range.end);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return { bookings: data ?? [] };
    }

    case "revenue_summary": {
      const start = input.date_range?.start ?? new Date(Date.now() - 365 * 86400000).toISOString().split("T")[0];
      const end = input.date_range?.end ?? new Date().toISOString().split("T")[0];

      // Supabase has a server-side max_rows cap (usually 1000). Paginate in batches to get all bookings.
      const PAGE = 1000;
      const allBookings: { total_revenue: number | null; check_in: string | null; platform: string | null }[] = [];
      let offset = 0;

      while (true) {
        let revQuery = db
          .from("pms_bookings")
          .select("total_revenue, check_in, platform")
          .eq("tenant_id", tenantId)
          .in("status", REVENUE_STATUSES)
          .gte("check_in", start)
          .lte("check_in", end)
          .order("check_in", { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (includedIds) revQuery = revQuery.in("property_id", includedIds);
        const { data, error } = await revQuery;

        if (error) throw new Error(error.message);
        const page = data ?? [];
        allBookings.push(...page);
        if (page.length < PAGE) break; // last page
        offset += PAGE;
      }

      const totalRevenue = allBookings.reduce((s, b) => s + (b.total_revenue ?? 0), 0);
      const byPlatform = allBookings.reduce<Record<string, number>>((acc, b) => {
        const p = b.platform ?? "Unknown";
        acc[p] = (acc[p] ?? 0) + (b.total_revenue ?? 0);
        return acc;
      }, {});

      // Pre-computed direct/OTA split so the answer never depends on the model
      // guessing which raw channel labels are OTAs. Direct = everything that is
      // not an OTA; owner stays are excluded from both.
      const split = { direct: { bookings: 0, revenue: 0 }, ota: { bookings: 0, revenue: 0 }, owner: { bookings: 0, revenue: 0 } };
      for (const b of allBookings) {
        const bucket = split[classifyChannel(b.platform)];
        bucket.bookings += 1;
        bucket.revenue += b.total_revenue ?? 0;
      }
      for (const k of Object.keys(split) as Array<keyof typeof split>) {
        split[k].revenue = Math.round(split[k].revenue * 100) / 100;
      }
      const guestBookings = split.direct.bookings + split.ota.bookings;

      return {
        note: "Each booking's full revenue is attributed to its check-in date (the 'occupancy' data_type pro-rates revenue per night instead, so monthly totals can differ slightly between the two).",
        period: { start, end },
        total_revenue: Math.round(totalRevenue * 100) / 100,
        booking_count: allBookings.length,
        by_platform: byPlatform,
        channel_split: split,
        direct_share_pct: guestBookings > 0 ? Math.round((split.direct.bookings / guestBookings) * 1000) / 10 : null,
        channel_split_note: "Authoritative direct-vs-OTA counts - use these, do not re-classify by_platform yourself. direct = every channel that is not an OTA (client website, booking engine, phone, manual, per-property site names). owner = owner stays and calendar blocks, excluded from direct_share_pct.",
      };
    }

    case "occupancy": {
      const start = input.date_range?.start ?? new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0];
      const end   = input.date_range?.end   ?? new Date().toISOString().split("T")[0];

      // Computed live from bookings scoped to this tenant's properties - the
      // pre-aggregated performance_metrics rows span the whole PMS account.
      const { propertyCount, days } = await computeScopedDailyPmsMetrics(db, tenantId, includedIds, start, end);

      const occupiedNights = days.reduce((s, d) => s + d.occupiedUnits, 0);
      const totalRevenue = days.reduce((s, d) => s + d.revenue, 0);
      const availableNights = propertyCount * days.length;
      const round2 = (v: number) => Math.round(v * 100) / 100;

      const daily_metrics = [...days]
        .reverse()
        .slice(0, Math.max(limit, 90)) // most recent days first, bounded output
        .map(d => ({
          date: d.date,
          occupancy_rate: round2(d.occupiedUnits / propertyCount * 100),
          // null (not 0) on empty days so averages aren't dragged toward zero
          adr: d.occupiedUnits > 0 ? round2(d.revenue / d.occupiedUnits) : null,
          revpar: round2(d.revenue / propertyCount),
          total_revenue: d.revenue,
        }));

      return {
        note: "Daily metrics computed from bookings on this client's included/active properties. Revenue is pro-rated per night across each stay; ADR counts only occupied nights.",
        period: { start, end },
        property_count: propertyCount,
        summary: {
          avg_occupancy_rate: availableNights > 0 ? round2(occupiedNights / availableNights * 100) : 0,
          adr: occupiedNights > 0 ? round2(totalRevenue / occupiedNights) : null,
          revpar: availableNights > 0 ? round2(totalRevenue / availableNights) : 0,
          total_revenue: round2(totalRevenue),
        },
        daily_metrics,
      };
    }

    case "reviews": {
      const { data, error } = await db
        .from("pms_reviews")
        .select("rating, reviewer_name, review_text, review_date")
        .eq("tenant_id", tenantId)
        .order("review_date", { ascending: false })
        .limit(limit);

      if (error) throw new Error(error.message);
      return { reviews: data ?? [] };
    }

    case "properties": {
      let propQuery = db
        .from("pms_properties")
        .select("external_id, name, bedrooms, bathrooms, amenities, base_price, currency")
        .eq("tenant_id", tenantId)
        .eq("is_active", true)
        .limit(limit);
      if (includedIds) propQuery = propQuery.in("id", includedIds);
      const { data, error } = await propQuery;

      if (error) throw new Error(error.message);
      return { properties: data ?? [] };
    }

    default:
      return { error: "Unknown data_type" };
  }
}
