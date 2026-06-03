import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";

export const getRevenueIntelligenceTool = {
  name: "get_revenue_intelligence",
  description:
    "Retrieve comprehensive revenue intelligence: 24-month trend (12 past + 12 projected), ADR, RevPAR, occupancy, year-over-year growth, lost revenue opportunity, per-property breakdown, and best/worst months. Use for strategic revenue questions, forecasting, YoY comparisons, or identifying which properties have the most open nights to fill.",
  input_schema: {
    type: "object" as const,
    properties: {
      focus: {
        type: "string",
        enum: ["summary", "trend", "properties", "forecast", "all"],
        description: "Which section to focus on. 'summary' = KPIs only. 'trend' = monthly revenue chart. 'properties' = per-property breakdown. 'forecast' = next 12 months. 'all' = everything (default).",
      },
    },
    required: [],
  },
};

export async function executeGetRevenueIntelligence(
  tenantId: string,
  input: { focus?: string }
) {
  const data = await getRevenueIntelligence(tenantId);
  const focus = input.focus ?? "all";

  if (focus === "summary") return { summary: data.summary, bestMonth: data.bestMonth, worstMonth: data.worstMonth };
  if (focus === "trend") return { monthlyTrend: data.monthlyTrend };
  if (focus === "properties") return { propertyBreakdown: data.propertyBreakdown };
  if (focus === "forecast") return {
    forecast12mRevenue: data.summary.forecast12mRevenue,
    forecast12mNights: data.summary.forecast12mNights,
    projectedMonths: data.monthlyTrend.filter(m => m.isProjected),
  };

  // "all" — return everything but trim monthly trend to avoid huge payloads
  return {
    summary: data.summary,
    monthlyTrend: data.monthlyTrend,
    propertyBreakdown: data.propertyBreakdown,
    bestMonth: data.bestMonth,
    worstMonth: data.worstMonth,
  };
}
