import type { SupabaseClient } from "@supabase/supabase-js";
import { DIRECT_BOOKING_OR_FILTER, isDirectPlatform } from "@/lib/meta/direct-booking-platforms";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { bucketForCampaign, isCanonicalBucket, type CampaignBucket } from "@/lib/meta/campaign-buckets";

// The ROI generator computes ads_roi rows from live connections (Meta daily
// insights + property-scoped PMS bookings + GHL lead tags) - the same math as
// the verified monthly ROI workbook. When enabled it OWNS months >=
// GENERATED_MONTHS_FROM; the sheet scrape (sync-ads-roi) owns older months.
export const GENERATED_MONTHS_FROM = "2026-06-01";

// 2026-07: the team asked for ALL months on the Campaigns page to come from the
// manual ROI sheet, not the live generator. Setting this false makes the sheet
// scrape own every month (it cedes nothing) and turns the roi-generate cron into
// a no-op. Flip back to true to restore the live generator for recent months.
// Typed as boolean (not the literal `false`) so the guarded code below doesn't
// read as statically unreachable.
export const GENERATOR_ENABLED: boolean = false;

type ActionRow = { action_type: string; value: string };

function sumActions(actions: ActionRow[] | null | undefined, ...types: string[]): number {
  if (!actions) return 0;
  return actions.filter((a) => types.includes(a.action_type)).reduce((s, a) => s + (Number(a.value) || 0), 0);
}

// Supabase PostgREST caps responses at 1000 rows; keyset-paginate on id.
async function fetchAll<T extends { id: string }>(
  buildQuery: (afterId: string | null, pageSize: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  let afterId: string | null = null;
  for (;;) {
    const { data, error } = await buildQuery(afterId, PAGE);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
    afterId = batch[batch.length - 1].id;
  }
}

function monthBounds(monthStart: string): { from: string; to: string; toExclusive: string } {
  const d = new Date(`${monthStart}T00:00:00Z`);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  const last = new Date(next.getTime() - 86400000);
  const iso = (x: Date) => x.toISOString().split("T")[0];
  return { from: iso(d), to: iso(last), toExclusive: iso(next) };
}

export type GenerateResult = { month: string; tenants: number; rows_upserted: number; rows_pruned: number };

export async function generateRoiMonth(db: SupabaseClient, monthStart: string): Promise<GenerateResult> {
  if (!GENERATOR_ENABLED) {
    throw new Error("ROI generator is disabled - all months are sourced from the manual ROI sheet (see GENERATOR_ENABLED)");
  }
  if (monthStart < GENERATED_MONTHS_FROM) {
    throw new Error(`Month ${monthStart} is owned by the legacy sheet scrape (generator starts ${GENERATED_MONTHS_FROM})`);
  }
  const { from, to, toExclusive } = monthBounds(monthStart);

  const [campaigns, insights, bookings, igLeads] = await Promise.all([
    fetchAll((afterId, page) => {
      let q = db.from("meta_campaigns").select("id, tenant_id, name").order("id").limit(page);
      if (afterId) q = q.gt("id", afterId);
      return q;
    }),
    fetchAll((afterId, page) => {
      // Select only the actions array out of raw_data - the full JSONB is
      // tens of KB per row and a month of rows blows the statement timeout.
      let q = db
        .from("meta_ad_insights")
        .select("id, tenant_id, campaign_id, spend, impressions, conversions, revenue, actions:raw_data->actions")
        .gte("date_start", from)
        .lte("date_start", to)
        .order("id")
        .limit(page);
      if (afterId) q = q.gt("id", afterId);
      return q;
    }),
    fetchAll((afterId, page) => {
      // BOOKING-DATE basis, matching roi-export (24 Aug 2026). This generator is
      // DISABLED (the roi-generate cron is a no-op; ads_roi comes from the manual
      // sheet), but if it is ever re-enabled it must not disagree with the live
      // export about which bookings a month owns. `to` needs an exclusive next-day
      // bound because booked_at is a timestamptz; from/to here are YYYY-MM-DD.
      const toEx = new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000).toISOString().split("T")[0];
      let q = db
        .from("pms_bookings")
        .select("id, tenant_id, property_id, total_revenue, platform")
        .or(`and(booked_at.gte.${from},booked_at.lt.${toEx}),and(booked_at.is.null,check_in.gte.${from},check_in.lte.${to})`)
        .in("status", REVENUE_STATUSES)
        .gt("total_revenue", 0)
        .or(DIRECT_BOOKING_OR_FILTER)
        .order("id")
        .limit(page);
      if (afterId) q = q.gt("id", afterId);
      return q;
    }),
    fetchAll((afterId, page) => {
      let q = db
        .from("client_contacts")
        .select("id, tenant_id")
        .ilike("role", "%instagram lead%")
        .gte("created_at", from)
        .lt("created_at", toExclusive)
        .order("id")
        .limit(page);
      if (afterId) q = q.gt("id", afterId);
      return q;
    }),
  ]);

  const campaignById = new Map(campaigns.map((c) => [c.id, c]));

  // Aggregate per CAMPAIGN first, then bucket. A campaign only counts when it
  // has spend in the month, but zero-spend DAYS within a spending campaign
  // still contribute (late-attributed purchases land on days after a campaign
  // pauses) - same semantics as the verified ROI workbook.
  type Agg = {
    spend: number; impressions: number; link_clicks: number;
    likes: number; leads: number; purchases: number;
    revenue: number | null; // null = value tracking absent all month
  };
  const emptyAgg = (): Agg => ({ spend: 0, impressions: 0, link_clicks: 0, likes: 0, leads: 0, purchases: 0, revenue: null });
  const addRow = (a: Agg, row: (typeof insights)[number]) => {
    a.spend += row.spend ?? 0;
    a.impressions += row.impressions ?? 0;
    a.purchases += row.conversions ?? 0;
    if (row.revenue != null) a.revenue = (a.revenue ?? 0) + row.revenue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actions = (row as any).actions as ActionRow[] | undefined;
    a.link_clicks += sumActions(actions, "link_click");
    a.likes += sumActions(actions, "like", "follow");
    a.leads += sumActions(actions, "lead");
  };
  const perCampaign = new Map<string, Agg>();
  for (const row of insights) {
    if (!row.campaign_id || !campaignById.has(row.campaign_id)) continue;
    const a = perCampaign.get(row.campaign_id) ?? emptyAgg();
    addRow(a, row);
    perCampaign.set(row.campaign_id, a);
  }
  const byTenant = new Map<string, Map<string, Agg>>();
  for (const [cid, a] of perCampaign) {
    if (!(a.spend > 0)) continue; // campaign inactive this month
    const camp = campaignById.get(cid)!;
    const rawBucket = bucketForCampaign(camp.name);
    // Only roll canonical buckets into ads_roi; custom-named campaigns (e.g. "Video Views")
    // are visible in the Ad Performance section via meta_campaigns and are not rolled up here.
    const bucket: CampaignBucket = isCanonicalBucket(rawBucket) ? rawBucket : "new_leads";
    const buckets = byTenant.get(camp.tenant_id) ?? new Map<string, Agg>();
    const b = buckets.get(bucket) ?? emptyAgg();
    b.spend += a.spend;
    b.impressions += a.impressions;
    b.link_clicks += a.link_clicks;
    b.likes += a.likes;
    b.leads += a.leads;
    b.purchases += a.purchases;
    if (a.revenue != null) b.revenue = (b.revenue ?? 0) + a.revenue;
    buckets.set(bucket, b);
    byTenant.set(camp.tenant_id, buckets);
  }

  // Client-level: property-scoped direct booking revenue + count
  const bookingTenantIds = [...new Set(bookings.map((b) => b.tenant_id))];
  const propertyScope = new Map<string, string[] | null>(
    await Promise.all(
      bookingTenantIds.map(async (tid): Promise<[string, string[] | null]> => [tid, await resolvePropertyIds(db, tid)])
    )
  );
  const direct = new Map<string, { rev: number; count: number }>();
  for (const b of bookings) {
    if (!isDirectPlatform(b.platform)) continue;
    const scope = propertyScope.get(b.tenant_id);
    if (scope && (b.property_id == null || !scope.includes(b.property_id))) continue;
    const d = direct.get(b.tenant_id) ?? { rev: 0, count: 0 };
    d.rev += clampBookingRevenue(b.total_revenue);
    d.count += 1;
    direct.set(b.tenant_id, d);
  }
  const igByTenant = new Map<string, number>();
  for (const l of igLeads) igByTenant.set(l.tenant_id, (igByTenant.get(l.tenant_id) ?? 0) + 1);

  // Build ads_roi rows. Client-level metrics (ig_bio_leads, blended_roas,
  // total_direct_booking_revenue, avg_booking_value) go on exactly ONE row per
  // tenant-month (the highest-spend bucket) - the leaderboard SUMS across a
  // tenant's rows, so replicating them would multi-count.
  const syncedAt = new Date().toISOString();
  const tenantIds = new Set([...byTenant.keys(), ...direct.keys()]);
  const rows: Record<string, unknown>[] = [];
  for (const tid of tenantIds) {
    const buckets = byTenant.get(tid) ?? new Map<CampaignBucket, Agg>();
    const d = direct.get(tid);
    const abv = d && d.count > 0 ? d.rev / d.count : null;
    const bucketList = [...buckets.entries()].sort((x, y) => y[1].spend - x[1].spend);
    // A tenant with direct bookings but no ad spend still gets one carrier row
    if (bucketList.length === 0 && d) {
      rows.push({
        tenant_id: tid, campaign_type: "new_leads", month: monthStart,
        spend: null, ig_bio_leads: igByTenant.get(tid) ?? null,
        avg_booking_value: abv, blended_roas: null,
        total_direct_booking_revenue: Math.round(d.rev * 100) / 100,
        synced_at: syncedAt,
      });
      continue;
    }
    const totalSpend = bucketList.reduce((s, [, a]) => s + a.spend, 0);
    bucketList.forEach(([bucket, a], i) => {
      const primary = i === 0;
      const rev = a.revenue;
      const cpb = a.purchases > 0 ? a.spend / a.purchases : null;
      rows.push({
        tenant_id: tid,
        campaign_type: bucket,
        month: monthStart,
        spend: Math.round(a.spend * 100) / 100,
        impressions: a.impressions,
        website_visits: a.link_clicks,
        followers_leads: bucket === "followers" ? a.likes : a.leads,
        cost_per_follower_lead: (bucket === "followers" ? a.likes : a.leads) > 0
          ? a.spend / (bucket === "followers" ? a.likes : a.leads) : null,
        fb_bookings: a.purchases,
        fb_ads_revenue: rev != null ? Math.round(rev * 100) / 100 : null,
        fb_roas: rev != null && a.spend > 0 ? rev / a.spend : null,
        ad_revenue: rev != null ? Math.round(rev * 100) / 100 : null,
        roas: rev != null && a.spend > 0 ? rev / a.spend : null,
        cost_per_booking: cpb,
        pct_booking_value_spend: cpb != null && abv ? (cpb / abv) * 100 : null,
        ig_bio_leads: primary ? (igByTenant.get(tid) ?? null) : null,
        avg_booking_value: primary ? abv : null,
        blended_roas: primary && d && totalSpend > 0 ? d.rev / totalSpend : null,
        total_direct_booking_revenue: primary && d ? Math.round(d.rev * 100) / 100 : null,
        synced_at: syncedAt,
      });
    });
  }
  // Upsert. recommended_action is intentionally NOT in the payload: on
  // conflict only provided columns are updated, so analyst notes survive.
  let upserted = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (db as any)
      .from("ads_roi")
      .upsert(batch, { onConflict: "tenant_id,campaign_type,month" });
    if (error) throw new Error(`ads_roi upsert failed: ${error.message}`);
    upserted += batch.length;
  }

  // Prune generator-owned rows whose bucket disappeared this month (campaign
  // renamed/reclassified). Scope strictly to tenants the generator computed:
  // clients WITHOUT live connections may have analyst/sheet rows in this
  // month, and those are their only data source - never touch them. Rows
  // carrying an analyst note are also preserved.
  const keep = new Set(rows.map((r) => `${r.tenant_id}|${r.campaign_type}`));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: existing } = await (db as any)
    .from("ads_roi")
    .select("id, tenant_id, campaign_type, recommended_action")
    .eq("month", monthStart);
  const stale = (existing ?? []).filter(
    (r: { tenant_id: string; campaign_type: string; recommended_action: string | null }) =>
      tenantIds.has(r.tenant_id) &&
      !keep.has(`${r.tenant_id}|${r.campaign_type}`) &&
      !r.recommended_action
  );
  if (stale.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (db as any).from("ads_roi").delete().in("id", stale.map((r: { id: string }) => r.id));
  }

  return { month: monthStart, tenants: tenantIds.size, rows_upserted: upserted, rows_pruned: stale.length };
}

/** First days of the current month and the previous `back` months (UTC). */
export function recentMonthStarts(back: number): string[] {
  // Generator disabled -> no months to generate (the roi-generate cron becomes a
  // no-op and the sheet scrape owns every month).
  if (!GENERATOR_ENABLED) return [];
  const now = new Date();
  const out: string[] = [];
  for (let i = 0; i <= back; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const iso = d.toISOString().split("T")[0];
    if (iso >= GENERATED_MONTHS_FROM) out.push(iso);
  }
  return out;
}
