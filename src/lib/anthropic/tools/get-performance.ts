import { getServiceClient } from "@/lib/supabase/service";

export const getPerformanceTool = {
  name: "get_performance_metrics",
  description:
    "Retrieve internal KPI metrics like occupancy rate, ADR (average daily rate), RevPAR, and total revenue. Use for occupancy/ADR/RevPAR trend questions. IMPORTANT: total_revenue here is STAY-basis (pro-rated per occupied night) - for revenue recaps, marketing/ads questions, or anything compared against the team's performance sheet, use query_pms_data revenue_summary instead, which windows by booking date.",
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
    // across occupied nights (stay basis). It will NOT match the team's
    // performance sheet or the booking-date figures from revenue_summary, and
    // that difference is a basis difference, not an error.
    basis: "stay (revenue pro-rated per occupied night). For booking-date revenue - the performance-sheet convention - use query_pms_data revenue_summary.",
    period: { start, end },
    metrics: data ?? [],
  };
}
