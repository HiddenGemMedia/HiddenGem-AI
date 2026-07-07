import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { DIRECT_BOOKING_OR_FILTER } from "@/lib/meta/direct-booking-platforms";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

const GRAPH = "https://graph.facebook.com/v19.0";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

async function graphGet(path: string, token: string, params: Record<string, string> = {}) {
  const url = new URL(`${GRAPH}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  // Token in the Authorization header, never the URL (keeps it out of logs).
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Meta API ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data: assignment } = await db
      .from("meta_client_assignments")
      .select("pixel_id, ad_account_id, capi_last_sent_at")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .maybeSingle();

    if (!assignment?.pixel_id) {
      return NextResponse.json({ error: "No Pixel ID configured" }, { status: 400 });
    }

    const { data: metaConn } = await db
      .from("meta_agency_tokens")
      .select("access_token")
      .limit(1)
      .maybeSingle();

    if (!metaConn) return NextResponse.json({ error: "No Meta agency token - connect Meta Ads in Settings" }, { status: 404 });
    const token = await decryptToken(metaConn.access_token);

    const since30d = Math.floor(Date.now() / 1000) - 30 * 86400;

    // 1. Pixel event stats - how many Purchase events Meta received (30d).
    // aggregation MUST be a Meta-supported value ("event_name" is rejected with
    // HTTP 400, which the .catch swallowed -> the dashboard silently showed 0).
    // event_total_counts returns cumulative per-event counts since start_time as
    // data[0].data = [{ value: <event_name>, count }].
    const pixelStats = await graphGet(`/${assignment.pixel_id}/stats`, token, {
      start_time: String(since30d),
      aggregation: "event_total_counts",
    }).catch(() => null);

    const eventCounts = (pixelStats?.data?.[0]?.data ?? []) as Array<{ value: string; count: number }>;
    const purchaseCount = eventCounts.find((e) => e.value === "Purchase")?.count ?? 0;

    // 2. Pixel info. NB: event_match_quality_score is NOT a field on the pixel
    // node (HTTP 400) - Meta only surfaces EMQ in the Events Manager UI. Read
    // last_fired_time instead, which confirms the pixel is receiving events.
    const pixelInfo = await graphGet(`/${assignment.pixel_id}`, token, {
      fields: "name,last_fired_time",
    }).catch(() => null);

    // 3. Ads Insights - attributed purchases and ROAS by campaign (last 30 days)
    let campaigns: unknown[] = [];
    if (assignment.ad_account_id) {
      const insights = await graphGet(`/act_${assignment.ad_account_id}/insights`, token, {
        fields: "campaign_name,spend,purchase_roas,actions,action_values,impressions,clicks",
        date_preset: "last_30d",
        level: "campaign",
        limit: "20",
      }).catch(() => null);

      campaigns = (insights?.data ?? []).map((row: Record<string, unknown>) => {
        const actions = (row.actions as Array<{ action_type: string; value: string }> | undefined) ?? [];
        const actionValues = (row.action_values as Array<{ action_type: string; value: string }> | undefined) ?? [];
        const purchases = actions.find((a) => a.action_type === "purchase")?.value ?? "0";
        const purchaseValue = actionValues.find((a) => a.action_type === "purchase")?.value ?? "0";
        const roas = (row.purchase_roas as Array<{ value: string }> | undefined)?.[0]?.value ?? "0";

        return {
          campaign_name: row.campaign_name,
          spend: parseFloat(String(row.spend ?? 0)),
          impressions: parseInt(String(row.impressions ?? 0)),
          clicks: parseInt(String(row.clicks ?? 0)),
          attributed_purchases: parseInt(purchases),
          attributed_revenue: parseFloat(purchaseValue),
          roas: parseFloat(roas),
        };
      }).filter((c: { attributed_purchases: number; spend: number }) => c.spend > 0);
    }

    // 4. How many bookings we've sent from our DB. Scope to the tenant's own
    // properties (shared PMS accounts sync the whole account under each
    // tenant_id) - same rule the send route (meta-capi/sync) applies.
    const includedPropertyIds = await resolvePropertyIds(db, id);

    let sentQuery = db
      .from("pms_bookings")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", id)
      .not("capi_sent_at", "is", null);
    if (includedPropertyIds) sentQuery = sentQuery.in("property_id", includedPropertyIds);
    const { count: sentCount } = await sentQuery;

    // Of those, how many were ACTUALLY delivered to Meta as a high-quality
    // purchase event (capi_status = 'sent'), vs cleared without sending
    // (skipped_stale / skipped_no_signal). Historical rows predating the
    // capi_status column are NULL and counted as delivered for back-compat.
    let deliveredQuery = db
      .from("pms_bookings")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", id)
      .not("capi_sent_at", "is", null)
      .or("capi_status.eq.sent,capi_status.is.null");
    if (includedPropertyIds) deliveredQuery = deliveredQuery.in("property_id", includedPropertyIds);
    const { count: deliveredCount } = await deliveredQuery;

    // Pending = bookings the send route would actually send: direct-booking only
    // (OTA bookings are never sent), confirmed/paid, not yet sent. Without the
    // OTA filter this badly overcounted (e.g. 3,191 vs 0 real for an OTA-heavy
    // client).
    let pendingQuery = db
      .from("pms_bookings")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", id)
      .in("status", ["confirmed", "checked_in", "checked_out"])
      .is("capi_sent_at", null)
      .not("total_revenue", "is", null)
      .gt("total_revenue", 0)
      .or(DIRECT_BOOKING_OR_FILTER);
    if (includedPropertyIds) pendingQuery = pendingQuery.in("property_id", includedPropertyIds);
    const { count: pendingCount } = await pendingQuery;

    return NextResponse.json({
      pixel_id: assignment.pixel_id,
      pixel_name: pixelInfo?.name ?? null,
      pixel_last_fired: pixelInfo?.last_fired_time ?? null,
      match_quality_score: null, // Meta does not expose EMQ via the Graph API
      last_sent: assignment.capi_last_sent_at,
      our_bookings: { sent: sentCount ?? 0, delivered: deliveredCount ?? 0, pending: pendingCount ?? 0 },
      meta_received_30d: {
        purchase_count: purchaseCount,
        total_value: 0, // event_total_counts returns counts only, not value
      },
      campaigns: campaigns.sort((a, b) => (b as { roas: number }).roas - (a as { roas: number }).roas),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meta-capi/results]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
