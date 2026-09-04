import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { classifyChannel, isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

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
    "Query property management data: bookings, revenue, occupancy rates, reviews, and property details. Use for questions about bookings, reservations, check-ins, check-outs, guest counts, revenue, or property performance. revenue_summary windows by BOOKING DATE by default (the basis the team's PMS Reporting sheet and monthly reports use) and its headline figure is direct_revenue: direct channels only, owner stays excluded, refunds floored, the number that matches the sheet and the dashboards. total_revenue there is all channels and is only for questions that ask about all channels. Pass date_basis check_in only for stay-calendar questions.",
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
      date_basis: {
        type: "string",
        enum: ["booked", "check_in"],
        description:
          "revenue_summary only. 'booked' (default) windows bookings by the date the guest BOOKED - " +
          "the basis the team's PMS Reporting sheet and monthly reports use, and the right one for " +
          "marketing/ads/ROI questions. 'check_in' windows by stay date - use it only when the " +
          "question is about what a calendar period physically held (occupancy-style questions).",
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
    date_basis?: "booked" | "check_in";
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

      // BOOKING-DATE BASIS BY DEFAULT, per Shawal (24 Aug 2026). This tool
      // answered every revenue question on check-in basis, and the team's
      // convention - the AM performance sheet and the monthly client reports -
      // is the date the guest BOOKED, because that is when the marketing that
      // won the booking was running. The gap was not subtle: Feb-Jul, one
      // client's sheet said $283,954 and this tool said $335,932, and Jarvis
      // then told the team in chat that a booking date "doesn't exist in the
      // payload". It exists: pms_bookings.booked_at (migration 00069), populated
      // for 97.7-100% of rows on every active provider, measured 24 Aug. Rows
      // with no booked_at fall back to check_in, the same rule the coupon report
      // uses. The caller can still ask for check_in basis explicitly when the
      // question is about what a calendar period physically held.
      //
      // booked_at is a timestamptz: the upper bound must be EXCLUSIVE at the
      // next day, or everything booked after midnight on the last day vanishes
      // (the Guesty month-end bug, d313a42, in new clothes).
      const basis = input.date_basis === "check_in" ? "check_in" : "booked";
      const endExclusive = new Date(new Date(`${end}T00:00:00Z`).getTime() + 86400000)
        .toISOString()
        .split("T")[0];

      // Supabase has a server-side max_rows cap (usually 1000). Paginate in batches to get all bookings.
      const PAGE = 1000;
      const allBookings: { total_revenue: number | null; check_in: string | null; platform: string | null }[] = [];
      let offset = 0;

      while (true) {
        let revQuery = db
          .from("pms_bookings")
          .select("total_revenue, check_in, booked_at, platform")
          .eq("tenant_id", tenantId)
          .in("status", REVENUE_STATUSES)
          // id tiebreaker: check_in has up to 126-way ties on large tenants, and
          // range paging over a non-deterministic order can skip or duplicate
          // rows at page boundaries while the sync writes concurrently.
          .order("check_in", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + PAGE - 1);
        revQuery =
          basis === "booked"
            ? // Two-window or-group: booked_at in range, or no booked_at and
              // check_in in range. Verified against production that an .or()
              // group ANDs with the query's other filters (24 Aug).
              revQuery.or(
                `and(booked_at.gte.${start},booked_at.lt.${endExclusive}),` +
                  `and(booked_at.is.null,check_in.gte.${start},check_in.lte.${end})`
              )
            : revQuery.gte("check_in", start).lte("check_in", end);
        if (includedIds) revQuery = revQuery.in("property_id", includedIds);
        const { data, error } = await revQuery;

        if (error) throw new Error(error.message);
        const page = data ?? [];
        allBookings.push(...page);
        if (page.length < PAGE) break; // last page
        offset += PAGE;
      }

      // Money is floored per row (clampBookingRevenue): refund and adjustment
      // rows sync under real-stay statuses with a negative total_revenue and
      // would otherwise subtract from the recap. Owner stays are not guest
      // bookings and are out of every figure below except the channel_split
      // owner bucket, which exists precisely to show them.
      const guestRows = allBookings.filter((b) => !isOwnerStay(b.platform));
      const directRows = guestRows.filter((b) => isDirectPlatform(b.platform));
      const totalRevenue = guestRows.reduce((s, b) => s + clampBookingRevenue(b.total_revenue), 0);
      const directRevenue = directRows.reduce((s, b) => s + clampBookingRevenue(b.total_revenue), 0);
      const byPlatform = guestRows.reduce<Record<string, number>>((acc, b) => {
        const p = b.platform ?? "Unknown";
        acc[p] = (acc[p] ?? 0) + clampBookingRevenue(b.total_revenue);
        return acc;
      }, {});

      // Pre-computed direct/OTA split so the answer never depends on the model
      // guessing which raw channel labels are OTAs. Direct = everything that is
      // not an OTA; owner stays are excluded from both.
      const split = { direct: { bookings: 0, revenue: 0 }, ota: { bookings: 0, revenue: 0 }, owner: { bookings: 0, revenue: 0 } };
      for (const b of allBookings) {
        const bucket = split[classifyChannel(b.platform)];
        bucket.bookings += 1;
        bucket.revenue += clampBookingRevenue(b.total_revenue);
      }
      for (const k of Object.keys(split) as Array<keyof typeof split>) {
        split[k].revenue = Math.round(split[k].revenue * 100) / 100;
      }
      const guestBookings = split.direct.bookings + split.ota.bookings;

      return {
        // The basis is stated IN the answer so the model repeats it to the human.
        // Two teams spent a week comparing a check-in-basis number against a
        // booking-date sheet because neither figure said which it was.
        date_basis:
          basis === "booked"
            ? "booking date (booked_at; the <3% of rows with no booked_at fall back to check-in date). This is the basis of the team's PMS Reporting sheet and monthly reports; direct_revenue is the figure that matches them."
            : "check-in date (explicitly requested). The team's PMS Reporting sheet uses booking date, so totals will not match it.",
        note: "Each booking's full revenue is attributed to one date on the basis above (the 'occupancy' data_type pro-rates revenue per night instead, so monthly totals can differ slightly between the two).",
        period: { start, end },
        // HEADLINE. Direct channels only (everything that is not an OTA), owner
        // stays excluded, refunds floored at zero: the population the team's
        // PMS Reporting sheet counts and the dashboards show. Listed first so
        // the model reaches for it.
        direct_revenue: Math.round(directRevenue * 100) / 100,
        direct_booking_count: directRows.length,
        headline_note: "Quote direct_revenue for revenue recaps, ADR and anything compared with the team's PMS Reporting sheet or the dashboard. total_revenue below includes OTA bookings and is only for questions that explicitly ask about all channels.",
        // All guest channels (direct and OTA together, owner stays excluded),
        // kept under the original names so existing prompts keep working.
        total_revenue: Math.round(totalRevenue * 100) / 100,
        booking_count: guestRows.length,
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
