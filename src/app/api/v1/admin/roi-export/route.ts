import { NextRequest, NextResponse } from "next/server";
import { couponHitsFromRawData, resolveHostawayCoupons, type HostawayCoupon } from "@/lib/revenue/coupons";
import { getServiceClient } from "@/lib/supabase/service";
import { DIRECT_BOOKING_OR_FILTER, isDirectPlatform } from "@/lib/meta/direct-booking-platforms";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { extractGuestData } from "@/lib/meta/guest-data";

// Read-only export powering the auto-generated Ads ROI report: per-tenant,
// per-campaign Meta metrics summed over an explicit date window (from the
// synced meta_ad_insights daily rows, including action breakdowns that the
// dashboard aggregates don't expose), plus direct-booking revenue from
// pms_bookings using the same status + OTA rules as revenue analytics.
//
// Auth: middleware-verified dashboard session or the CRON_SECRET grant - same
// trust model as the other /api/v1/admin/* routes.

// Paged reads across three tables can exceed the default serverless budget
// on cold starts as data grows.
export const maxDuration = 60;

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
// Keyset pagination (order by id, resume after the last id) instead of
// offset/range: a concurrent sync inserting/deleting rows shifts offsets and
// silently skips or double-counts rows, while a keyset cursor stays stable.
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
    // Exclusive upper bound for timestamp columns (from/to are inclusive dates)
    const toExclusive = new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000)
      .toISOString()
      .split("T")[0];

    const [campaigns, insights, bookings, igLeads] = await Promise.all([
      fetchAll((afterId, page) => {
        let q = db
          .from("meta_campaigns")
          .select("id, tenant_id, name, objective, status")
          .order("id")
          .limit(page);
        if (afterId) q = q.gt("id", afterId);
        return q;
      }),
      fetchAll((afterId, page) => {
        let q = db
          .from("meta_ad_insights")
          .select("id, tenant_id, campaign_id, spend, impressions, clicks, conversions, revenue, raw_data")
          .gte("date_start", from)
          .lte("date_start", to)
          .order("id")
          .limit(page);
        if (afterId) q = q.gt("id", afterId);
        return q;
      }),
      fetchAll((afterId, page) => {
        // BOOKING-DATE BASIS, per Shawal (24 Aug 2026). This windowed on check_in,
        // and the team's convention - the performance sheet the AMs fill, and the
        // monthly reports built from it - windows on the date the guest BOOKED,
        // because that is when the marketing that won the booking was running. The
        // mismatch was visible: Feb-Jul sheet $283,954 vs check-in-basis $335,932.
        //
        // booked_at (migration 00069) is populated for 97.7-100% of rows on every
        // active provider, measured 24 Aug. The null remainder falls back to
        // check_in rather than vanishing - same rule getCouponReportWindowed has
        // used since it shipped, so the export and the coupon report agree on
        // which bookings a month owns.
        //
        // booked_at is a timestamptz, so the upper bound is EXCLUSIVE at the next
        // day (toExclusive) - `lte` against a bare date resolves to midnight and
        // drops everything booked later that day. That is the same off-by-one that
        // silently starved Guesty month-ends (fixed in d313a42); not reintroducing
        // it here is the point of the comment.
        //
        // Two .or() groups on one query AND together - verified empirically
        // against production on 24 Aug (PostgREST count 909 = SQL truth 909, with
        // the date-only and platform-only counts at 17,768 and 14,057 proving
        // neither group swallowed the other).
        let q = db
          .from("pms_bookings")
          .select("id, tenant_id, property_id, total_revenue, platform, check_in, booked_at, raw_data")
          .or(
            `and(booked_at.gte.${from},booked_at.lt.${toExclusive}),` +
              `and(booked_at.is.null,check_in.gte.${from},check_in.lte.${to})`
          )
          .in("status", REVENUE_STATUSES)
          .gt("total_revenue", 0)
          .or(DIRECT_BOOKING_OR_FILTER)
          .order("id")
          .limit(page);
        if (afterId) q = q.gt("id", afterId);
        return q;
      }),
      // Instagram-bio leads: GHL-synced contacts tagged "instagram lead"
      // (tags land in client_contacts.role). created_at approximates the lead
      // date - exact for contacts synced by the 4-hourly GHL sync after the
      // initial import; the initial bulk import stamps its own sync date.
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

    // Apply per-tenant property scoping. Tenants sharing one PMS account sync
    // the whole account's bookings under each tenant_id; pms_included_property_ids
    // / pms_property_filter narrow reads to the tenant's own properties (same
    // rule as pms analytics and meta-capi/sync). Without this, shared-account
    // bookings are multi-counted across tenants. A booking with no property_id
    // is dropped when a filter exists - it cannot be attributed to the tenant.
    const bookingTenantIds = [...new Set(bookings.map((b) => b.tenant_id))];
    const propertyScope = new Map<string, string[] | null>(
      await Promise.all(
        bookingTenantIds.map(async (tid): Promise<[string, string[] | null]> => [
          tid,
          await resolvePropertyIds(db, tid),
        ])
      )
    );
    const scopedBookings = bookings.filter((b) => {
      // Authoritative direct check on top of the DB pre-filter - catches the
      // per-PMS case/spelling variants of OTA labels the exact list misses.
      if (!isDirectPlatform(b.platform)) return false;
      const scope = propertyScope.get(b.tenant_id);
      if (!scope) return true; // no filter configured - all properties belong to the tenant
      return b.property_id != null && scope.includes(b.property_id);
    });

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
      // "lead" is Meta's aggregate lead action; it already includes the
      // granular offsite_conversion.fb_pixel_lead - counting both would
      // double-count (see campaigns route, which reads the aggregate alone).
      agg.leads += sumActions(actions, "lead");
    }

    // Group campaigns per tenant
    type DirectBooking = {
      check_in: string | null;
      /** The date the guest booked - the date this row was WINDOWED by. Null only
       *  on the <3% of rows whose provider payload had no booking timestamp, which
       *  were windowed by check_in instead. */
      booked_at: string | null;
      revenue: number; guest: string | null; email: string | null;
      /** The code on THIS booking, and what it took off. Null when the booking
       *  carries no coupon. Per-row rather than only per-tenant because the
       *  report needs to know WHICH guest redeemed WHICH code - an aggregate
       *  says "WELCOME10: 2 uses, $1,070" and cannot answer that. Multiple
       *  codes on one booking join with " + "; discount_amount sums them. */
      coupon_code: string | null; discount_amount: number | null;
    };
    type CouponAgg = {
      code: string; uses: number; revenue: number; discount_total: number | null;
      /** False when `code` is a bare "#<id>" reference we could not turn into a
       *  real coupon name. Explicit rather than leaving the consumer to sniff a
       *  leading "#": these rows can never be mapped to a campaign and want
       *  filtering out, and a flag says so without a regex on a money report.
       *  Measured 18 Aug: every unresolved id belongs to Best Texas Travel and
       *  Hostaway answers GET /reservationCoupons/<id> with a 404 - the usage
       *  records were deleted upstream, so they are permanently unresolvable
       *  rather than merely unfetched. That also explains why the export showed
       *  12 coupon rows where the account manager sheet has 2 real promo
       *  bookings: the other ten are dead references, not agency codes. */
      resolved: boolean;
    };
    type TenantAgg = { campaigns: CampaignAgg[]; direct_booking_revenue: number; direct_booking_count: number; ig_bio_leads: number; direct_bookings: DirectBooking[]; coupons: CouponAgg[] };
    const emptyTenant = (): TenantAgg => ({ campaigns: [], direct_booking_revenue: 0, direct_booking_count: 0, ig_bio_leads: 0, direct_bookings: [], coupons: [] });
    const tenants: Record<string, TenantAgg> = {};
    for (const agg of byCampaign.values()) {
      (tenants[agg.tenant_id] ??= emptyTenant()).campaigns.push(agg);
    }
    // HOSTAWAY NAME + AMOUNT RESOLUTION, once per tenant, before aggregating.
    // A Hostaway booking stores its coupon as reservationCouponId and nothing
    // else - no name, no money - so without this pass 92% of exported coupon
    // rows read "#734168" with a null discount, which is unmappable to a
    // campaign and was the blocker reported 18 Aug. The resolve is scoped to
    // tenants that actually HAVE a coupon-bearing booking in this window, so a
    // window with no Hostaway coupons costs nothing, and it is bounded: one
    // token call plus paged reads per such tenant, in parallel, each failing
    // soft to an empty map (the row then falls back to "#id" exactly as before
    // - degraded, never broken, and never blocking the export).
    const hostawayTenants = new Set<string>();
    for (const b of scopedBookings) {
      const raw = b.raw_data as Record<string, unknown> | null;
      if (raw?.reservationCouponId != null) hostawayTenants.add(b.tenant_id);
    }
    const hostawayMaps = new Map<string, Map<string, HostawayCoupon>>();
    if (hostawayTenants.size > 0) {
      const resolved = await Promise.all(
        [...hostawayTenants].map(async (tid) => [tid, await resolveHostawayCoupons(tid).catch(() => new Map<string, HostawayCoupon>())] as const),
      );
      for (const [tid, map] of resolved) hostawayMaps.set(tid, map);
    }

    for (const b of scopedBookings) {
      const t = (tenants[b.tenant_id] ??= emptyTenant());
      t.direct_booking_revenue += clampBookingRevenue(b.total_revenue);
      t.direct_booking_count += 1;
      // Coupon/promo usage on the SAME windowed direct bookings the revenue
      // above counts - no second scan, the raw_data is already in hand. Guesty
      // codes arrive via raw_data._discounts (the slice the sync distils from
      // money.invoiceItems); Hostaway shows as "#<usage id>" because resolving
      // names would cost a per-tenant API call this export must not make.
      const hits = couponHitsFromRawData(b.raw_data as Record<string, unknown> | null, hostawayMaps.get(b.tenant_id));
      for (const hit of hits) {
        let c = t.coupons.find((x) => x.code === hit.code);
        if (!c) { c = { code: hit.code, uses: 0, revenue: 0, discount_total: null, resolved: !/^#\d+$/.test(hit.code) }; t.coupons.push(c); }
        c.uses += 1;
        c.revenue += clampBookingRevenue(b.total_revenue);
        if (hit.amount != null && Number.isFinite(hit.amount)) c.discount_total = (c.discount_total ?? 0) + Math.abs(hit.amount);
      }
      // Guest identity for the report's Bookings (Email) column - same
      // extraction the CAPI sender uses, so coverage matches what Meta gets.
      const g = b.raw_data ? extractGuestData(b.raw_data as Record<string, unknown>) : null;
      const rowAmounts = hits.filter((h) => h.amount != null && Number.isFinite(h.amount));
      t.direct_bookings.push({
        coupon_code: hits.length > 0 ? hits.map((h) => h.code).join(" + ") : null,
        discount_amount: rowAmounts.length > 0 ? Math.round(rowAmounts.reduce((sum, h) => sum + Math.abs(h.amount as number), 0) * 100) / 100 : null,
        check_in: b.check_in ?? null,
        booked_at: b.booked_at ? String(b.booked_at).slice(0, 10) : null,
        revenue: clampBookingRevenue(b.total_revenue),
        guest: g?.name ?? null,
        email: g?.email ?? null,
      });
    }
    for (const t of Object.values(tenants)) {
      t.direct_bookings.sort((a, b) =>
        (a.booked_at ?? a.check_in ?? "").localeCompare(b.booked_at ?? b.check_in ?? "")
      );
    }
    for (const lead of igLeads) {
      (tenants[lead.tenant_id] ??= emptyTenant()).ig_bio_leads += 1;
    }

    // The basis is stated rather than implied: the whole reason this field exists
    // is that two teams were comparing a check-in-basis number against a
    // booking-date sheet without either one saying so.
    return NextResponse.json({ from, to, window_basis: "booked_at (check_in when booked_at is null)", tenants });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[admin/roi-export]", msg);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}
