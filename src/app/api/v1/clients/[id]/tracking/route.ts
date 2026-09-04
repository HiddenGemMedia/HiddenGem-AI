import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { REVENUE_STATUSES } from "@/lib/pms/statuses";
import { canSeeTracking } from "@/lib/internal-access";
import { classifyChannel, isOwnerStay } from "@/lib/meta/direct-booking-platforms";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

// Normalize the many raw PMS `platform` spellings into a handful of channels.
// Direct-vs-OTA comes from the shared classifier so this panel agrees with
// revenue intelligence, the ROI export and CAPI: direct is EVERYTHING that is
// not an OTA (team rule 2026-08-09). Previously this allowlisted a few direct
// spellings and dumped the rest into "Other", undercounting Direct by 4,651
// bookings / $4.67M fleet-wide - per-client site names like "Shawnee Forest
// Cabins" and every Hostfully channel were the bulk of it.
function normalizeChannel(platform: string | null | undefined): string {
  const channel = classifyChannel(platform);
  if (channel === "owner") return "Owner blocks"; // not guest bookings
  if (channel === "direct") return "Direct";
  const p = (platform ?? "").toLowerCase();
  if (/airbnb/.test(p)) return "Airbnb";
  if (/vrbo|homeaway|home_away/.test(p)) return "VRBO";
  if (/booking/.test(p)) return "Booking.com";
  if (/expedia/.test(p)) return "Expedia";
  if (/google/.test(p)) return "Google";
  if (/import/.test(p)) return "Imported (OTA)";
  return "Other OTA";
}

// Real Tracking data: only the two panels that have a genuine source today.
//  - CAPI: server-side Purchase events the platform sends (pms_bookings.capi_status).
//  - Channels: bookings + revenue by normalized booking platform.
// Everything else on the Tracking tab (UTM web sessions, journey, abandonment,
// promo codes, surveys) has no data source - see DYNAMIC_DATA_GAPS.md.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Internal-only dashboard - email is the middleware-verified header
  if (!canSeeTracking(req.headers.get("X-User-Email"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const db = getServiceClient();

  const since = new Date(); since.setDate(since.getDate() - 90);
  const sinceStr = since.toISOString();

  // ads_roi reports through the last COMPLETE month; exclude the current,
  // partial month so the headline banner shows last month, not a stale/partial one.
  const nowT = new Date();
  const currentMonthStart = `${nowT.getUTCFullYear()}-${String(nowT.getUTCMonth() + 1).padStart(2, "0")}-01`;

  // Property scope BEFORE the channel read. Tenants sharing one PMS account
  // sync the whole account's bookings under each tenant_id, so without
  // pms_included_property_ids / pms_property_filter this panel counted other
  // clients' stays (the pms analytics, pricing and roi-export routes already
  // scope this way). Resolved first, not inside Promise.all, because the ids
  // go into the query; the lookup is cached for 60s so it costs one cheap read.
  const includedIds = await resolvePropertyIds(db, id);

  const [capiRes, channelRes, adsRes] = await Promise.all([
    // capi_status / capi_sent_at were added in migration 00054 but aren't in the
    // generated DB types yet, so cast the builder (same workaround as meta-capi/sync).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db.from("pms_bookings") as any)
      .select("capi_status, capi_sent_at")
      .eq("tenant_id", id)
      .not("capi_status", "is", null),
    // BOOKING-DATE window (per Shawal, 24 Aug 2026): this is a marketing
    // attribution read, and the team's convention for those is the date the
    // guest booked, not the stay date - matching roi-export and the chat's
    // revenue_summary. Rows with no booked_at (<3%, old Hospitable payloads)
    // fall back to check_in, the same rule everywhere else.
    (() => {
      let q = db.from("pms_bookings")
        .select("platform, total_revenue, status, check_in, booked_at")
        .eq("tenant_id", id)
        .in("status", REVENUE_STATUSES)
        .or(
          `booked_at.gte.${since.toISOString().slice(0, 10)},` +
            `and(booked_at.is.null,check_in.gte.${since.toISOString().slice(0, 10)})`
        );
      if (includedIds) q = q.in("property_id", includedIds);
      return q;
    })(),
    db.from("ads_roi")
      .select("month, spend, ad_revenue, fb_ads_revenue, fb_bookings, email_bookings")
      .eq("tenant_id", id)
      .lt("month", currentMonthStart),
  ]);

  // ── Ad performance summary (latest month of ads_roi) for the headline banner ──
  const adsRows = adsRes.data ?? [];
  const adsMonths = [...new Set(adsRows.map((r) => r.month as string))].sort().reverse();
  const adsLatest = adsMonths[0] ?? null;
  let adSpend = 0, adRevenue = 0, adBookings = 0;
  for (const r of adsRows) {
    if (r.month !== adsLatest) continue;
    adSpend    += Number(r.spend ?? 0);
    adRevenue  += Number(r.ad_revenue ?? r.fb_ads_revenue ?? 0);
    adBookings += Number(r.fb_bookings ?? 0) + Number(r.email_bookings ?? 0);
  }
  const ads = {
    month: adsLatest,
    revenue: Math.round(adRevenue),
    spend: Math.round(adSpend),
    roas: adSpend > 0 ? Math.round((adRevenue / adSpend) * 10) / 10 : 0,
    bookings: adBookings,
    costPerBookingPct: adRevenue > 0 ? Math.round((adSpend / adRevenue) * 1000) / 10 : 0,
  };

  // ── CAPI: Purchase events sent + why others were skipped, plus a daily trend ──
  const capiRows = capiRes.data ?? [];
  const totals = { sent: 0, skipped_stale: 0, skipped_no_signal: 0 };
  const dailyMap = new Map<string, number>();
  for (const r of capiRows) {
    const st = r.capi_status as keyof typeof totals;
    if (st in totals) totals[st]++;
    if (r.capi_status === "sent" && r.capi_sent_at && (r.capi_sent_at as string) >= sinceStr) {
      const d = (r.capi_sent_at as string).slice(0, 10);
      dailyMap.set(d, (dailyMap.get(d) ?? 0) + 1);
    }
  }
  const daily = [...dailyMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count }));

  // ── Channels: bookings + revenue by normalized platform ──
  const chMap = new Map<string, { bookings: number; revenue: number }>();
  for (const b of channelRes.data ?? []) {
    // Owner stays are not guest bookings; they are out of every figure a team
    // member sees (same rule as the pms analytics and revenue snapshot), so
    // they no longer appear as an "Owner blocks" row or in the % of Rev base.
    if (isOwnerStay(b.platform)) continue;
    const ch = normalizeChannel(b.platform);
    const c = chMap.get(ch) ?? { bookings: 0, revenue: 0 };
    c.bookings++;
    c.revenue += Math.max(Number(b.total_revenue) || 0, 0);
    chMap.set(ch, c);
  }
  const channels = [...chMap.entries()]
    .map(([channel, v]) => ({ channel, bookings: v.bookings, revenue: Math.round(v.revenue) }))
    .sort((a, b) => b.revenue - a.revenue);

  return NextResponse.json({
    ads,
    capi: { totals, total: totals.sent + totals.skipped_stale + totals.skipped_no_signal, daily },
    channels,
  });
}
