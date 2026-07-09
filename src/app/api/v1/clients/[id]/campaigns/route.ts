import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

function getAction(actions: Array<{ action_type: string; value: string }> | null | undefined, type: string): number {
  if (!actions) return 0;
  const found = actions.find((a) => a.action_type === type);
  return found ? parseInt(found.value, 10) || 0 : 0;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();

  // Campaign ROI reports through the last COMPLETE month: the current, partial
  // month is excluded (its numbers are incomplete and not yet in the ROI sheet).
  const now = new Date();
  const currentMonthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  const [{ data: assignment }, { data: campaigns, error: campaignsErr }, { data: insights }, { data: adsRoi }] =
    await Promise.all([
      db
        .from("meta_client_assignments")
        .select("ad_account_id, account_name, last_sync_at")
        .eq("tenant_id", id)
        .eq("is_active", true)
        .maybeSingle(),
      db
        .from("meta_campaigns")
        .select("id, external_id, name, status, objective, budget_type, daily_budget, lifetime_budget, start_time, stop_time")
        .eq("tenant_id", id)
        // Include all campaigns (PAUSED included) so historical insights are captured
        .order("name", { ascending: true }),
      (() => {
        // Look back 18 months to cover all historical data
        const cutoff = new Date();
        cutoff.setDate(1); // first-of-month BEFORE month math so day 29-31 can't overflow into the next month
        cutoff.setMonth(cutoff.getMonth() - 18);
        const since = cutoff.toISOString().split("T")[0];
        // Current-month rows ARE included: the rolling 30/60/90-day windows need
        // them. The view excludes the partial month from monthly buckets/charts.
        return db
          .from("meta_ad_insights")
          .select("campaign_id, date_start, impressions, reach, clicks, spend, conversions, revenue, cpm, cpc, ctr, roas, raw_data")
          .eq("tenant_id", id)
          .gte("date_start", since)
          .order("date_start", { ascending: true })
          .limit(10000);
      })(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (db as any)
        .from("ads_roi")
        .select("campaign_type, month, spend, impressions, website_visits, followers_leads, cost_per_follower_lead, fb_bookings, fb_ads_revenue, fb_roas, roas, blended_roas, avg_booking_value, cost_per_booking, pct_booking_value_spend, ad_revenue, total_direct_booking_revenue, email_bookings, ig_bio_leads, recommended_action")
        .eq("tenant_id", id)
        .lt("month", currentMonthStart),
    ]);

  if (campaignsErr) return NextResponse.json({ error: campaignsErr.message }, { status: 500 });

  // Group insights by campaign_id
  type InsightRow = NonNullable<typeof insights>[number];
  const byId: Record<string, InsightRow[]> = {};
  for (const row of insights ?? []) {
    if (!row.campaign_id) continue;
    (byId[row.campaign_id] ??= []).push(row);
  }

  const campaignsWithInsights = (campaigns ?? []).map((c) => {
    const rows = byId[c.id] ?? [];
    const totals = rows.reduce(
      (a, r) => ({
        spend: a.spend + (r.spend ?? 0),
        impressions: a.impressions + (r.impressions ?? 0),
        reach: a.reach + (r.reach ?? 0),
        clicks: a.clicks + (r.clicks ?? 0),
        conversions: a.conversions + (r.conversions ?? 0),
        revenue: a.revenue + (r.revenue ?? 0),
      }),
      { spend: 0, impressions: 0, reach: 0, clicks: 0, conversions: 0, revenue: 0 }
    );
    return {
      ...c,
      insights: {
        ...totals,
        avg_roas: totals.spend > 0 ? totals.revenue / totals.spend : 0,
        avg_ctr: totals.impressions > 0 ? (totals.clicks / totals.impressions) * 100 : 0,
        avg_cpm: totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : 0,
        avg_cpc: totals.clicks > 0 ? totals.spend / totals.clicks : 0,
        daily: rows.map((r) => {
          const raw = r.raw_data as { actions?: Array<{ action_type: string; value: string }>; inline_link_clicks?: string | number } | null;
          const actions = raw?.actions;
          return {
            date: r.date_start,
            spend: r.spend ?? 0,
            impressions: r.impressions ?? 0,
            reach: r.reach ?? 0,
            clicks: r.clicks ?? 0,
            conversions: r.conversions ?? 0,
            revenue: r.revenue ?? 0,
            cpm: r.cpm ?? 0,
            cpc: r.cpc ?? 0,
            ctr: r.ctr ?? 0,
            roas: r.roas ?? 0,
            checkout: getAction(actions, "initiate_checkout"),
            purchases: getAction(actions, "purchase"),
            likes: getAction(actions, "like"),
            // True link clicks - "clicks" is Meta's Clicks (All), ~50% higher
            linkClicks: Number(raw?.inline_link_clicks) || getAction(actions, "link_click"),
            // "lead" is Meta's aggregate lead action - 0 when the account runs no lead ads
            leads: getAction(actions, "lead"),
          };
        }),
      },
    };
  });

  const allRows = insights ?? [];
  const totals = allRows.reduce(
    (a, r) => ({
      total_spend: a.total_spend + (r.spend ?? 0),
      total_impressions: a.total_impressions + (r.impressions ?? 0),
      total_clicks: a.total_clicks + (r.clicks ?? 0),
      total_conversions: a.total_conversions + (r.conversions ?? 0),
      total_revenue: a.total_revenue + (r.revenue ?? 0),
    }),
    { total_spend: 0, total_impressions: 0, total_clicks: 0, total_conversions: 0, total_revenue: 0 }
  );

  // Aggregate ads_roi per campaign_type. The sheet stores one row PER MONTH, so
  // we sum the additive fields and recompute rate metrics from the totals (rather
  // than showing one arbitrary month). Ratios the sheet pre-computes from data we
  // don't sum (blended_roas, avg_booking_value, pct_booking_value_spend) use the
  // most recent month's value; recommended_action uses the latest non-null.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adsRoiRows = ((adsRoi as any[]) ?? []).slice()
    .sort((a, b) => String(a.month ?? "").localeCompare(String(b.month ?? "")));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const agg: Record<string, any> = {};
  for (const row of adsRoiRows) {
    const t = row.campaign_type;
    if (!t) continue;
    const a = (agg[t] ??= { spend: 0, ad_revenue: 0, impressions: 0, website_visits: 0, followers_leads: 0, fb_bookings: 0, email_bookings: 0, ig_bio_leads: 0, spend_with_revenue: 0, spend_with_bookings: 0, spend_with_followers: 0, month_from: null, month_to: null, latest: null, latestAction: null });
    const spendNum = Number(row.spend) || 0;
    a.spend += spendNum;
    a.ad_revenue += Number(row.ad_revenue) || 0;
    a.impressions += Number(row.impressions) || 0;
    a.website_visits += Number(row.website_visits) || 0;
    a.followers_leads += Number(row.followers_leads) || 0;
    a.fb_bookings += Number(row.fb_bookings) || 0;
    a.email_bookings += Number(row.email_bookings) || 0;
    a.ig_bio_leads += Number(row.ig_bio_leads) || 0;
    // Ratio denominators only count spend from months where the sheet reported
    // the paired metric - blank/"N/A" months (stored null) otherwise deflate
    // ROAS and inflate cost-per-booking on clean rows
    if (row.ad_revenue != null) a.spend_with_revenue += spendNum;
    if (row.email_bookings != null || row.fb_bookings != null) a.spend_with_bookings += spendNum;
    if (row.followers_leads != null) a.spend_with_followers += spendNum;
    if (row.month) {
      const monthKey = String(row.month).slice(0, 7);
      a.month_from ??= monthKey; // rows are sorted ascending by month
      a.month_to = monthKey;
    }
    a.latest = row; // rows are sorted ascending, so the last seen is the latest month
    if (row.recommended_action) a.latestAction = row.recommended_action;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adsRoiByType: Record<string, any> = {};
  for (const [t, a] of Object.entries(agg)) {
    const bookings = a.email_bookings + a.fb_bookings;
    const latest = a.latest ?? {};
    adsRoiByType[t] = {
      campaign_type: t,
      spend: a.spend, ad_revenue: a.ad_revenue, impressions: a.impressions,
      website_visits: a.website_visits, followers_leads: a.followers_leads,
      fb_bookings: a.fb_bookings, email_bookings: a.email_bookings, ig_bio_leads: a.ig_bio_leads,
      // The window the sheet rows actually cover - the UI labels "Total" rows with it
      month_from: a.month_from, month_to: a.month_to,
      roas: a.spend_with_revenue > 0 ? a.ad_revenue / a.spend_with_revenue : null,
      // Auto-calculated from the formulas (the sheet doesn't store these):
      // CPM = spend / impressions × 1000; CTR = clicks / impressions × 100;
      // CPC = spend / clicks. website_visits is the click proxy the sheet provides.
      cpm: a.impressions > 0 ? (a.spend / a.impressions) * 1000 : null,
      ctr: a.impressions > 0 ? (a.website_visits / a.impressions) * 100 : null,
      cpc: a.website_visits > 0 ? a.spend / a.website_visits : null,
      cost_per_booking: bookings > 0 && a.spend_with_bookings > 0 ? a.spend_with_bookings / bookings : null,
      cost_per_follower_lead: a.followers_leads > 0 && a.spend_with_followers > 0 ? a.spend_with_followers / a.followers_leads : null,
      blended_roas: latest.blended_roas ?? null,
      avg_booking_value: latest.avg_booking_value ?? null,
      pct_booking_value_spend: latest.pct_booking_value_spend ?? null,
      recommended_action: a.latestAction ?? latest.recommended_action ?? null,
    };
  }

  // Build adsRoiByMonth: { "YYYY-MM": { followers: {...}, retargeting: {...}, new_leads: {...} } }
  // Each campaign_type row for that month is stored in full so the dashboard can render
  // per-month channel cards with real metrics when the user clicks a calendar month.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adsRoiByMonth: Record<string, Record<string, any>> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of (adsRoi as any[]) ?? []) {
    if (!row.month || !row.campaign_type) continue;
    const key = String(row.month).slice(0, 7); // YYYY-MM
    const imp = Number(row.impressions) || 0;
    const clicks = Number(row.website_visits) || 0;
    const spend = Number(row.spend) || 0;
    // Derive CPM/CTR/CPC per row from the formulas (sheet doesn't store them).
    (adsRoiByMonth[key] ??= {})[row.campaign_type] = {
      ...row,
      cpm: imp > 0 ? (spend / imp) * 1000 : null,
      ctr: imp > 0 ? (clicks / imp) * 100 : null,
      cpc: clicks > 0 ? spend / clicks : null,
    };
  }

  return NextResponse.json({
    assignment: assignment ?? null,
    campaigns: campaignsWithInsights,
    adsRoi: adsRoiByType,
    adsRoiByMonth,
    summary: {
      ...totals,
      avg_roas: totals.total_spend > 0 ? totals.total_revenue / totals.total_spend : 0,
      avg_ctr: totals.total_impressions > 0 ? (totals.total_clicks / totals.total_impressions) * 100 : 0,
    },
  });
}
