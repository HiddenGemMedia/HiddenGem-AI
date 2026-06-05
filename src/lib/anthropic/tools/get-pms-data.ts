import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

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
        .in("status", ["confirmed", "checked_in", "checked_out"])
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
          .eq("status", "confirmed")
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

      return {
        period: { start, end },
        total_revenue: Math.round(totalRevenue * 100) / 100,
        booking_count: allBookings.length,
        by_platform: byPlatform,
      };
    }

    case "occupancy": {
      const start = input.date_range?.start ?? new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0];
      const end   = input.date_range?.end   ?? new Date().toISOString().split("T")[0];

      const { data, error } = await db
        .from("performance_metrics")
        .select("metric_date, metric_type, metric_value")
        .eq("tenant_id", tenantId)
        .in("metric_type", ["occupancy_rate", "adr", "revpar", "total_revenue"])
        .gte("metric_date", start)
        .lte("metric_date", end)
        .order("metric_date", { ascending: false })
        .limit(Math.max(limit, 400)); // 90 days × 4 metrics = 360 rows minimum

      if (error) throw new Error(error.message);

      // Reshape flat rows into per-day objects
      const byDay: Record<string, Record<string, number | null>> = {};
      for (const row of data ?? []) {
        if (!byDay[row.metric_date]) byDay[row.metric_date] = {};
        byDay[row.metric_date][row.metric_type] = row.metric_value;
      }

      const daily_metrics = Object.entries(byDay)
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([date, metrics]) => ({ date, ...metrics }));

      return {
        note: "Daily metrics computed from confirmed bookings.",
        period: { start, end },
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
