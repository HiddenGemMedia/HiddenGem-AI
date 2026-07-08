import { getServiceClient } from "@/lib/supabase/service";

// On-demand reader for the Campaigns page ROI data (ads_roi table). The
// context assembler injects the last 12 months; this tool answers precise
// questions ("ROAS in March", "blended ROAS trend all year", a specific
// campaign-type breakdown) across the full history.
export const getCampaignRoiTool = {
  name: "get_campaign_roi",
  description:
    "Retrieve the client's Campaign ROI data (the Campaigns page): monthly spend, ad revenue, ROAS, blended ROAS, FB bookings, cost per booking, direct booking revenue, and Instagram bio leads, broken down by campaign type (new_leads, retargeting, followers). All months come from the manually-maintained ROI tracking sheet (the ROI workbook); the Campaigns page reports through the last complete month (the current, partial month is not shown). Use this for any ad-performance, ROAS, blended-ROAS, or ad-attributed-revenue question, especially about a specific past month or a multi-month trend.",
  input_schema: {
    type: "object" as const,
    properties: {
      months: {
        type: "array",
        items: { type: "string" },
        description: "Specific months to retrieve as YYYY-MM (e.g. [\"2026-03\", \"2026-04\"]). Omit to return all available months.",
      },
    },
  },
};

export async function executeGetCampaignRoi(
  tenantId: string,
  input: { months?: string[] }
) {
  const db = getServiceClient();
  // ads_roi is small per tenant (a few rows per month), so fetch all and
  // filter months in JS - avoids fragile date-prefix OR filters in PostgREST.
  // Reports through the last COMPLETE month (matches the Campaigns page); the
  // current, partial month is excluded.
  const now = new Date();
  const currentMonthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (db as any)
    .from("ads_roi")
    .select("month, campaign_type, spend, impressions, website_visits, followers_leads, cost_per_follower_lead, fb_bookings, fb_ads_revenue, roas, ad_revenue, blended_roas, avg_booking_value, cost_per_booking, pct_booking_value_spend, total_direct_booking_revenue, ig_bio_leads, recommended_action")
    .eq("tenant_id", tenantId)
    .lt("month", currentMonthStart)
    .order("month", { ascending: false })
    .order("campaign_type", { ascending: true });
  if (error) throw new Error(error.message);

  const wanted = (input.months ?? []).filter((m) => /^\d{4}-\d{2}$/.test(m));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rows = (data ?? []) as any[];
  if (wanted.length > 0) {
    const set = new Set(wanted);
    rows = rows.filter((r) => set.has(String(r.month).slice(0, 7)));
  }

  const months = [...new Set(rows.map((r) => String(r.month).slice(0, 7)))].sort().reverse();
  return {
    source: "ads_roi (Campaigns page)",
    note: "All months come from the manually-maintained ROI tracking sheet (the ROI workbook); the Campaigns page reports through the last complete month. Client-level metrics (blended_roas, total_direct_booking_revenue, avg_booking_value, ig_bio_leads) appear on one campaign-type row per month.",
    months_available: months,
    rows,
  };
}
