// Revenue Intelligence: weekly snapshot computation. Reads pms_bookings and
// meta_ad_insights "as of now" and upserts one row per tenant per week into
// revenue_snapshots. Booking rules (status allowlist, direct-vs-OTA, property
// inclusion) are identical to revenue intelligence so the two never disagree.

// NOTE: relative imports only - this file is bundled into the Netlify cron
// (revenue-snapshot.mts), whose esbuild pass does not resolve "@/" aliases.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/database";
import { resolvePropertyIds } from "../pms/property-filter";
import { isDirectPlatform, isOwnerStay } from "../meta/direct-booking-platforms";
// Shared allowlist; it has no "@/" import of its own, so it bundles into the cron.
import { isRevenueStatus } from "../pms/statuses";

type Db = SupabaseClient<Database>;

function parseUTC(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}
function nightsBetween(a: Date, b: Date) {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}
function iso(d: Date) { return d.toISOString().split("T")[0]; }
function r1(n: number) { return Math.round(n * 10) / 10; }
function r2(n: number) { return Math.round(n * 100) / 100; }

/** Monday (UTC) of the week containing `d`. */
export function weekStartOf(d = new Date()): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = x.getUTCDay(); // 0 = Sunday
  x.setUTCDate(x.getUTCDate() - ((dow + 6) % 7));
  return iso(x);
}

type BookingLite = {
  id: string; property_id: string; status: string | null; platform: string | null;
  check_in: string | null; check_out: string | null; total_revenue: number | null;
  booked_at: string | null;
  hostaway_coupon?: string | null;
  uplisting_discounts?: Array<{ name?: string }> | null;
  hospitable_discounts?: Array<{ label?: string }> | null;
};

const hasCoupon = (b: BookingLite) =>
  !!b.hostaway_coupon ||
  (b.uplisting_discounts ?? []).some((d) => d?.name) ||
  (b.hospitable_discounts ?? []).some((d) => d?.label);

async function pageBookings(
  db: Db, tenantId: string, includedIds: string[] | null,
  build: (q: ReturnType<Db["from"]>) => unknown
): Promise<BookingLite[]> {
  const rows: BookingLite[] = [];
  const seen = new Set<string>();
  let offset = 0;
  // Loop pages of 1000 until a short page (PostgREST caps at 1000 per request).
  for (;;) {
    let q = db.from("pms_bookings")
      .select("id, property_id, status, platform, check_in, check_out, total_revenue, booked_at, hostaway_coupon:raw_data->>reservationCouponId, uplisting_discounts:raw_data->booking_discounts, hospitable_discounts:raw_data->financials->guest->discounts")
      .eq("tenant_id", tenantId)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (includedIds) q = q.in("property_id", includedIds);
    build(q as unknown as ReturnType<Db["from"]>);
    const { data, error } = await (q as unknown as PromiseLike<{ data: BookingLite[] | null; error: { message: string } | null }>);
    if (error) throw new Error(error.message);
    for (const b of data ?? []) {
      if (!seen.has(b.id)) { seen.add(b.id); rows.push(b); }
    }
    if (!data || data.length < 1000) break;
    offset += 1000;
  }
  return rows;
}

// The same status allowlist every dashboard reads (src/lib/pms/statuses.ts),
// so a snapshot and the live view can never disagree on what counts as a stay.
const valid = (b: BookingLite) => isRevenueStatus(b.status);

/**
 * opts.asOf reconstructs the snapshot AS OF a past date (YYYY-MM-DD, normally a
 * Monday): every window is anchored there, and bookings are restricted to those
 * that already existed (booked_at <= asOf 10:30 UTC, mirroring the cron's run
 * time; bookings with no booked_at are kept - they are 0.5% of rows and almost
 * all predate any asOf we use). Known, documented approximations:
 *  - bookings cancelled AFTER asOf are excluded (status is current), so
 *    reconstructed forward occupancy is slightly UNDERSTATED;
 *  - cancellations_fwd counts currently-cancelled bookings, so it is slightly
 *    OVERSTATED for past asOf dates.
 * Rows written with asOf are marked reconstructed=true. A reconstruction NEVER
 * overwrites a live-captured (reconstructed=false) row unless opts.overwriteLive
 * is explicitly true - live rows are ground truth.
 * opts.store=false computes without writing (used to validate reconstruction
 * against live-captured rows).
 */
export async function computeAndStoreSnapshot(
  db: Db, tenantId: string, weekStart?: string,
  opts: { asOf?: string; store?: boolean; overwriteLive?: boolean } = {}
): Promise<{ stored: boolean; reason?: string; row?: Record<string, unknown> }> {
  const week = weekStart ?? weekStartOf(opts.asOf ? parseUTC(opts.asOf) : new Date());
  const asOfTs = opts.asOf ? `${opts.asOf}T10:30:00Z` : null;

  if (opts.asOf && opts.store !== false && opts.overwriteLive !== true) {
    const { data: existing, error: exErr } = await db.from("revenue_snapshots")
      .select("reconstructed")
      .eq("tenant_id", tenantId).eq("week_start", week)
      .maybeSingle();
    if (exErr) throw new Error(exErr.message);
    if (existing && existing.reconstructed === false) {
      return { stored: false, reason: "live-captured row exists; refusing to overwrite with reconstruction" };
    }
  }

  const includedIds = await resolvePropertyIds(db, tenantId);

  const today = opts.asOf ? parseUTC(opts.asOf) : new Date(); today.setUTCHours(0, 0, 0, 0);
  const plus = (days: number) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + days); return d; };
  const minus = (days: number) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() - days); return d; };
  // Restrict to bookings that existed at asOf. PostgREST or() keeps null
  // booked_at rows in (see doc comment above).
  const existedAtAsOf = (q: unknown) =>
    asOfTs
      ? (q as { or: (f: string) => unknown }).or(`booked_at.lte.${asOfTs},booked_at.is.null`)
      : q;

  let propsQ = db.from("pms_properties").select("id").eq("tenant_id", tenantId).eq("is_active", true);
  if (includedIds) propsQ = propsQ.in("id", includedIds);
  const { data: props, error: propsErr } = await propsQ;
  if (propsErr) throw new Error(propsErr.message);
  const propCount = (props ?? []).length;
  if (propCount === 0) return { stored: false, reason: "no active properties" };
  const propIds = new Set((props ?? []).map((p) => p.id));

  // ── Forward 90 days: occupancy windows, ALOS ──────────────────────────────
  const fwd = (await pageBookings(db, tenantId, includedIds, (q) =>
    existedAtAsOf(
      (q as unknown as { gte: (c: string, v: string) => { lte: (c: string, v: string) => unknown } })
        .gte("check_out", iso(today)).lte("check_in", iso(plus(90)))
    )
  )).filter((b) => valid(b) && propIds.has(b.property_id));

  const winDefs: Array<[keyof WindowsAcc, number, number]> = [["w30", 0, 30], ["w60", 30, 60], ["w90", 60, 90]];
  type WindowsAcc = { w30: number; w60: number; w90: number };
  const bookedNights: WindowsAcc = { w30: 0, w60: 0, w90: 0 };
  let fwdNights = 0, fwdBookings = 0;

  for (const b of fwd) {
    if (!b.check_in || !b.check_out) continue;
    const s = parseUTC(b.check_in), e = parseUTC(b.check_out);
    const total = nightsBetween(s, e);
    if (total <= 0) continue;
    // Owner stays still block the calendar (they count toward booked nights)
    // but they are not guest bookings, so they stay out of ALOS.
    if (!isOwnerStay(b.platform)) { fwdNights += total; fwdBookings += 1; }
    for (const [key, fromD, toD] of winDefs) {
      const winStart = plus(fromD), winEnd = plus(toD);
      const overlap = Math.min(winEnd.getTime(), e.getTime()) - Math.max(winStart.getTime(), s.getTime());
      if (overlap > 0) bookedNights[key] += Math.round(overlap / 86400000);
    }
  }

  const windowStats = winDefs.map(([key, fromD, toD]) => {
    const days = (toD - fromD) * propCount;
    const booked = Math.min(bookedNights[key], days);
    return { occ: days > 0 ? r1((booked / days) * 100) : 0, open: Math.max(0, days - booked) };
  });

  // ── Created-recently cohort: pickup, lead-time mix, ABV, direct share ────
  const created28 = (await pageBookings(db, tenantId, includedIds, (q) => {
    const g = (q as unknown as { gte: (c: string, v: string) => { lte: (c: string, v: string) => unknown } })
      .gte("booked_at", minus(28).toISOString());
    // lte, matching existedAtAsOf's inclusive "booked_at <= asOf 10:30 UTC" bound
    return asOfTs ? g.lte("booked_at", asOfTs) : g;
  })).filter((b) => valid(b) && propIds.has(b.property_id));

  // Guest bookings only: owner stays and calendar blocks are not bookings, so
  // they never enter pickup, lead-time mix, direct share or coupon share
  // (team decision 2026-08-09 - they were inflating counts by ~1,000 fleet-wide).
  const guestCreated28 = created28.filter((b) => !isOwnerStay(b.platform));

  const cutoff7 = minus(7).getTime();
  let pickupB = 0, pickupN = 0, couponBookings = 0;
  const leadBuckets = [0, 0, 0]; // <30 / 30-60 / >60 days
  let leadTotal = 0;
  const directValues: number[] = [];
  let directCount = 0;

  for (const b of guestCreated28) {
    if (hasCoupon(b)) couponBookings += 1;
    const bookedAt = b.booked_at ? new Date(b.booked_at) : null;
    if (!bookedAt) continue;
    const nights = b.check_in && b.check_out ? nightsBetween(parseUTC(b.check_in), parseUTC(b.check_out)) : 0;
    if (bookedAt.getTime() >= cutoff7) { pickupB += 1; pickupN += nights; }
    if (b.check_in) {
      const lead = nightsBetween(bookedAt, parseUTC(b.check_in));
      leadTotal += 1;
      if (lead < 30) leadBuckets[0] += 1;
      else if (lead <= 60) leadBuckets[1] += 1;
      else leadBuckets[2] += 1;
    }
    if (isDirectPlatform(b.platform)) {
      directCount += 1;
      const v = Number(b.total_revenue) || 0;
      if (v > 0) directValues.push(v);
    }
  }
  const hasLead = leadTotal > 0;

  // Average booking value: prefer the created-recently direct cohort; fall back
  // to forward direct bookings when booked_at coverage is still thin.
  let abvPool = directValues;
  if (abvPool.length < 3) {
    abvPool = fwd.filter((b) => isDirectPlatform(b.platform))
      .map((b) => Number(b.total_revenue) || 0).filter((v) => v > 0);
  }
  const avgBookingValue = abvPool.length ? r2(abvPool.reduce((s, v) => s + v, 0) / abvPool.length) : null;

  // ── Realized ADR: direct stays that arrived in the last 28 days ──────────
  const past28 = (await pageBookings(db, tenantId, includedIds, (q) =>
    (q as unknown as { gte: (c: string, v: string) => { lt: (c: string, v: string) => unknown } })
      .gte("check_in", iso(minus(28))).lt("check_in", iso(today))
  )).filter((b) => valid(b) && propIds.has(b.property_id));
  let realRev = 0, realNights = 0;
  for (const b of past28) {
    if (!b.check_in || !b.check_out || !isDirectPlatform(b.platform)) continue;
    const n = nightsBetween(parseUTC(b.check_in), parseUTC(b.check_out));
    const v = Number(b.total_revenue) || 0;
    if (n > 0 && v > 0) { realRev += v; realNights += n; }
  }

  // ── Forward cancellations on the books ────────────────────────────────────
  // Not reconstructable as-of a past date (status is CURRENT, so past-asOf runs
  // would count cancellations that had not happened yet) - store null instead
  // of a number that is knowably wrong.
  let cancelledFwd: number | null = null;
  if (!opts.asOf) {
    let cancQ = db.from("pms_bookings")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("status", "cancelled").gte("check_in", iso(today));
    if (includedIds) cancQ = cancQ.in("property_id", includedIds);
    ({ count: cancelledFwd } = await cancQ);
  }

  // ── Meta, last 7 days ─────────────────────────────────────────────────────
  let metaQ = db.from("meta_ad_insights")
    .select("spend, conversions, impressions, reach, clicks")
    .eq("tenant_id", tenantId)
    .gte("date_start", iso(minus(7)));
  // As-of runs cap the window at asOf (.lt). Live runs have no upper bound and
  // typically INCLUDE a partial asOf-day row: meta-sync (0 */4 UTC) runs before
  // the 10:30 Monday cron and upserts a few hours of Monday delivery.
  // Reconstruction therefore slightly understates meta_* vs a live capture, and
  // conversions read at matured values (Meta restates attribution) - another
  // reason reconstructed rows must not anchor high-confidence verdicts.
  if (opts.asOf) metaQ = metaQ.lt("date_start", opts.asOf);
  const { data: meta } = await metaQ;
  let spend = 0, purchases = 0, impressions = 0, reach = 0, clicks = 0;
  for (const m of meta ?? []) {
    spend += Number(m.spend) || 0;
    purchases += Number(m.conversions) || 0;
    impressions += Number(m.impressions) || 0;
    reach += Number(m.reach) || 0;
    clicks += Number(m.clicks) || 0;
  }
  const hasMeta = (meta ?? []).length > 0 && impressions > 0;
  const cpb = purchases > 0 ? r2(spend / purchases) : null;
  const cpbPct = cpb !== null && avgBookingValue ? r2((cpb / avgBookingValue) * 100) : null;

  const row = {
    tenant_id: tenantId,
    week_start: week,
    occ_0_30: windowStats[0].occ, occ_31_60: windowStats[1].occ, occ_61_90: windowStats[2].occ,
    open_nights_0_30: windowStats[0].open, open_nights_31_60: windowStats[1].open, open_nights_61_90: windowStats[2].open,
    pickup_bookings_7d: pickupB, pickup_nights_7d: pickupN,
    lead_share_0_30: hasLead ? r1((leadBuckets[0] / leadTotal) * 100) : null,
    lead_share_31_60: hasLead ? r1((leadBuckets[1] / leadTotal) * 100) : null,
    lead_share_61_90: hasLead ? r1((leadBuckets[2] / leadTotal) * 100) : null,
    realized_adr: realNights > 0 ? r2(realRev / realNights) : null,
    avg_booking_value: avgBookingValue,
    direct_share_pct: guestCreated28.length > 0 ? r1((directCount / guestCreated28.length) * 100) : null,
    coupon_share_pct: guestCreated28.length > 0 ? r1((couponBookings / guestCreated28.length) * 100) : null,
    alos: fwdBookings > 0 ? r1(fwdNights / fwdBookings) : null,
    cancellations_fwd: opts.asOf ? null : (cancelledFwd ?? 0),
    meta_spend_7d: hasMeta ? r2(spend) : null,
    meta_purchases_7d: hasMeta ? purchases : null,
    cpb,
    cpb_pct_abv: cpbPct,
    meta_cpm_7d: hasMeta && impressions > 0 ? r2((spend / impressions) * 1000) : null,
    meta_ctr_7d: hasMeta && impressions > 0 ? r2((clicks / impressions) * 100) : null,
    meta_frequency_7d: hasMeta && reach > 0 ? r2(impressions / reach) : null,
    reconstructed: !!opts.asOf,
  };

  if (opts.store === false) return { stored: false, reason: "dry run", row };

  const { error } = await db.from("revenue_snapshots").upsert(row, { onConflict: "tenant_id,week_start" });
  if (error) throw new Error(error.message);
  return { stored: true, row };
}
