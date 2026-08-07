import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";
import { getRevenueSignal } from "@/lib/revenue/signal-service";
import { getCouponReport } from "@/lib/revenue/coupons";

export const getRevenueIntelligenceTool = {
  name: "get_revenue_intelligence",
  description:
    "Retrieve comprehensive revenue intelligence: 24-month trend (12 past + 12 projected), ADR, RevPAR, occupancy, year-over-year growth, lost revenue opportunity, per-property breakdown, and best/worst months. Use for strategic revenue questions, forecasting, YoY comparisons, or identifying which properties have the most open nights to fill. Use focus='signal' for the weekly Revenue Intelligence verdict (raise price / refresh creative / hold) with its week-over-week evidence - the right tool for 'should we raise prices?' questions.",
  input_schema: {
    type: "object" as const,
    properties: {
      focus: {
        type: "string",
        enum: ["summary", "trend", "properties", "forecast", "signal", "coupons", "all"],
        description: "Which section to focus on. 'summary' = KPIs only. 'trend' = monthly revenue chart. 'properties' = per-property breakdown. 'forecast' = next 12 months. 'signal' = the weekly raise-price/refresh-creative/hold verdict with evidence. 'coupons' = coupon/promo-code usage extracted from bookings (codes, uses, revenue, last used). 'all' = everything (default).",
      },
    },
    required: [],
  },
};

export async function executeGetRevenueIntelligence(
  tenantId: string,
  input: { focus?: string }
) {
  const focus = input.focus ?? "all";

  // The signal is snapshot-based, not live-computed - answer it without the
  // heavy live recompute. Null means the snapshot table has no history yet.
  if (focus === "signal") {
    const signal = await getRevenueSignal(tenantId);
    return signal ?? {
      signal: null,
      note: "Revenue Intelligence has no weekly snapshots yet for this client. Snapshots are collected every Monday; the first verdict needs three weeks of history.",
    };
  }

  if (focus === "pricing") {
    const { getPricingReport } = await import("@/lib/revenue/pricing-service");
    const report = await getPricingReport(tenantId);
    if (!report) return { error: "Pricing suggestions unavailable right now." };
    return {


      pricing: report,


      notes: [


        "Suggestions are nightly-rate ranges in USD for the next 4 weekends (Fri+Sat), anchored in this client's own realized rates and booking pace.",


        "position=hold_promo means: do not cut price; consider a targeted promotion instead.",


        "NEVER state a price without the band/pace evidence; if position=insufficient, say there is not enough history.",


      ],


    };


  }


  if (focus === "coupons") {
    const report = await getCouponReport(tenantId);
    if (!report) return { coupons: null, note: "No coupon data available for this client (no active PMS connection or the report failed)." };
    return {
      ...report,
      note: report.coupons.length === 0
        ? "This client's PMS payloads contain no coupon or discount usage. Hostaway, Uplisting and Hospitable expose it; other PMSs may not."
        : "Coupon usage extracted from PMS booking payloads. Revenue = total booking revenue of stays that used the code, not incremental revenue.",
    };
  }

  const data = await getRevenueIntelligence(tenantId);

  if (focus === "summary") return { summary: data.summary, bestMonth: data.bestMonth, worstMonth: data.worstMonth };
  if (focus === "trend") return { monthlyTrend: data.monthlyTrend };
  if (focus === "properties") return { propertyBreakdown: data.propertyBreakdown };
  if (focus === "forecast") return {
    forecast12mRevenue: data.summary.forecast12mRevenue,
    forecast12mNights: data.summary.forecast12mNights,
    projectedMonths: data.monthlyTrend.filter(m => m.isProjected),
  };

  // "all" - return everything but trim monthly trend to avoid huge payloads
  return {
    summary: data.summary,
    monthlyTrend: data.monthlyTrend,
    propertyBreakdown: data.propertyBreakdown,
    bestMonth: data.bestMonth,
    worstMonth: data.worstMonth,
    signal: await getRevenueSignal(tenantId),
  };
}
