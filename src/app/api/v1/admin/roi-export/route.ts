import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { DIRECT_BOOKING_OR_FILTER } from "@/lib/meta/direct-booking-platforms";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";

// Read-only export powering the auto-generated Ads ROI report: per-tenant,
// per-campaign Meta metrics summed over an explicit date window (from the
// synced meta_ad_insights daily rows, including action breakdowns that the
// dashboard aggregates don't expose), plus direct-booking revenue from
// pms_bookings using the same status + OTA rules as revenue analytics.
//
// Auth: middleware-verified dashboard session or the CRON_SECRET grant - same
// trust model as the other /api/v1/admin/* routes.

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type ActionRow = { action_type: string; value: string };

function sumActions(actions: ActionRow[] | null | undefined, ...types: string[]): number {
  if (!actions) return 0;
  return actions
    .filter((a) => types.includes(a.action_type))
    .reduce((s, a) => s + (Number(a.value) || 0), 0);
}

// Supabase PostgREST caps responses at 1000 rows; page until exhausted.
async function fetchAll<T>(
  buildQuery: (offset: number, pageSize: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await buildQuery(offset, PAGE);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}

export async function GET(req: NextRequest) {
  if (!isDashboard(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const from = req.nextUrl.searchParams.get("from") ?? "";
  const to = req.nextUrl.searchParams.get("to") ?? "";
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json(
      { error: "from and to are required as YYYY-MM-DD with from <= to" },
      { status: 400 }
    );
  }

  const db = getServiceClient();

  try {
    const [campaigns, insights, bookings] = await Promise.all([
      fetchAll((offset, page) =>
        db
          .from("meta_campaigns")
          .select("id, tenant_id, name, objective, status")
          .order("id")
          .range(offset, offset + page - 1)
      ),
      fetchAll((offset, page) =>
        db
          .from("meta_ad_insights")
          .select("tenant_id, campaign_id, spend, impressions, clicks, conversions, revenue, raw_data")
          .gte("date_start", from)
          .lte("date_start", to)
          .order("id")
          .range(offset, offset + page - 1)
      ),
      fetchAll((offset, page) =>
        db
          .from("pms_bookings")
          .select("tenant_id, total_revenue")
          .gte("check_in", from)
          .lte("check_in", to)
          .in("status", REVENUE_STATUSES)
          .gt("total_revenue", 0)
          .or(DIRECT_BOOKING_OR_FILTER)
          .order("id")
          .range(offset, offset + page - 1)
      ),
    ]);

    const campaignById = new Map(campaigns.map((c) => [c.id, c]));

    // Per-campaign sums over the window, including raw-action breakdowns
    type CampaignAgg = {
      tenant_id: string;
      campaign_name: string | null;
      objective: string | null;
      status: string | null;
      spend: number;
      impressions: number;
      clicks: number;
      link_clicks: number;
      landing_page_views: number;
      page_likes_follows: number;
      leads: number;
      purchases: number;
      revenue: number | null; // null = value tracking absent all window
    };
    const byCampaign = new Map<string, CampaignAgg>();

    for (const row of insights) {
      if (!row.campaign_id) continue;
      const camp = campaignById.get(row.campaign_id);
      let agg = byCampaign.get(row.campaign_id);
      if (!agg) {
        agg = {
          tenant_id: row.tenant_id,
          campaign_name: camp?.name ?? null,
          objective: camp?.objective ?? null,
          status: camp?.status ?? null,
          spend: 0, impressions: 0, clicks: 0,
          link_clicks: 0, landing_page_views: 0,
          page_likes_follows: 0, leads: 0,
          purchases: 0, revenue: null,
        };
        byCampaign.set(row.campaign_id, agg);
      }
      agg.spend += row.spend ?? 0;
      agg.impressions += row.impressions ?? 0;
      agg.clicks += row.clicks ?? 0;
      agg.purchases += row.conversions ?? 0;
      if (row.revenue != null) agg.revenue = (agg.revenue ?? 0) + row.revenue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const actions = (row.raw_data as any)?.actions as ActionRow[] | undefined;
      agg.link_clicks += sumActions(actions, "link_click");
      agg.landing_page_views += sumActions(actions, "landing_page_view");
      agg.page_likes_follows += sumActions(actions, "like", "follow");
      agg.leads += sumActions(actions, "lead", "offsite_conversion.fb_pixel_lead");
    }

    // Group campaigns per tenant
    const tenants: Record<string, { campaigns: CampaignAgg[]; direct_booking_revenue: number; direct_booking_count: number }> = {};
    for (const agg of byCampaign.values()) {
      (tenants[agg.tenant_id] ??= { campaigns: [], direct_booking_revenue: 0, direct_booking_count: 0 })
        .campaigns.push(agg);
    }
    for (const b of bookings) {
      const t = (tenants[b.tenant_id] ??= { campaigns: [], direct_booking_revenue: 0, direct_booking_count: 0 });
      t.direct_booking_revenue += clampBookingRevenue(b.total_revenue);
      t.direct_booking_count += 1;
    }

    return NextResponse.json({ from, to, tenants });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[admin/roi-export]", msg);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}
