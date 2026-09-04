import { getServiceClient } from "@/lib/supabase/service";

export const getPerformanceTool = {
  name: "get_performance_metrics",
  description:
    "Retrieve internal KPI trend series: occupancy rate, ADR (average daily rate), RevPAR, and total revenue. Use for occupancy/ADR/RevPAR trend questions only. IMPORTANT: adr, revpar and total_revenue here are STAY-basis (revenue pro-rated per occupied night) and ALL-CHANNEL (direct and OTA together; owner stays excluded). They are NOT the team's direct-revenue figures. For revenue recaps, an ADR quoted to a client, marketing/ads questions, or anything compared against the team's PMS Reporting sheet, use query_pms_data revenue_summary instead and quote its direct_revenue field, which is direct-only, excludes owner stays and windows by booking date.",
  input_schema: {
    type: "object" as const,
    properties: {
      metrics: {
        type: "array",
        items: { type: "string" },
        description:
          "Metric types to retrieve (e.g. occupancy_rate, adr, total_revenue, revpar)",
      },
      date_range: {
        type: "object",
        properties: {
          start: { type: "string" },
          end: { type: "string" },
        },
      },
      group_by: {
        type: "string",
        enum: ["day", "week", "month"],
        description: "Time grouping for the results",
      },
    },
    required: ["metrics"],
  },
};

export async function executeGetPerformance(
  tenantId: string,
  input: {
    metrics: string[];
    date_range?: { start: string; end: string };
    group_by?: "day" | "week" | "month";
  }
) {
  const db = getServiceClient();

  const start =
    input.date_range?.start ??
    new Date(Date.now() - 2 * 365 * 86400000).toISOString().split("T")[0];
  const end =
    input.date_range?.end ?? new Date().toISOString().split("T")[0];

  const { data, error } = await db
    .from("performance_metrics")
    .select("metric_date, metric_type, metric_value, source")
    .eq("tenant_id", tenantId)
    .in("metric_type", input.metrics)
    .gte("metric_date", start)
    .lte("metric_date", end)
    .order("metric_date", { ascending: true });

  if (error) throw new Error(error.message);
  return {
    // Stated in the payload so the model repeats it: revenue here is pro-rated
    // across occupied nights (stay basis) and is ALL guest channels. It will
    // NOT match the team's PMS Reporting sheet or the direct-only booking-date
    // figures from revenue_summary, and that difference is a basis and channel
    // difference, not an error. The rows come from upsert_pms_derived_metrics
    // (migration 00095), which excludes owner stays and floors refunds at zero
    // but does not split direct from OTA; the SQL cannot run isDirectPlatform.
    basis: "stay (revenue pro-rated per occupied night). For booking-date revenue - the PMS Reporting sheet convention - use query_pms_data revenue_summary and quote direct_revenue.",
    channels: "all guest channels (direct and OTA together), owner stays excluded. adr, revpar and total_revenue here are NOT direct-only and must not be quoted against the PMS Reporting sheet; use query_pms_data revenue_summary and its direct_revenue field for direct figures.",
    period: { start, end },
    metrics: data ?? [],
  };
}
