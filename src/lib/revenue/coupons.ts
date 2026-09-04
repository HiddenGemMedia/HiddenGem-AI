// Coupon usage, extracted from the booking payloads the PMS syncs already
// store. Four providers expose it today:
//   - Hostaway:   raw_data.reservationCouponId (an ID; resolved to the coupon
//                 name via GET /v1/coupons with the client's own credentials)
//   - Uplisting:  raw_data.booking_discounts[] / booking_promotions[] (named)
//   - Hospitable: raw_data.financials.guest.discounts[] (labelled, cents)
//   - Guesty:     raw_data._discounts[] - the discount rows the sync distils out
//                 of money.invoiceItems before dropping the money object. Each
//                 row carries the coupon's NAME (title) and, when the line has
//                 one, its redeemable CODE (code, from the invoice item's
//                 `description`). guestyDiscountLabel picks the code and falls
//                 back to the name, which is what every reader here reports.
//                 Promotions type "PROMOTION", length-of-stay "AFWD"; both
//                 usually carry no code and report under their name.
// NOTE: relative imports only - bundled into the Netlify weekly cron.
// Everything is read from our own database except the one Hostaway lookup;
// nothing is written back to any PMS. Fails soft to null on any error.

import { getServiceClient } from "../supabase/service";
import { decryptCredentials } from "../crypto/credentials";
import { pmsFetch } from "../pms/safe-fetch";
import { resolvePropertyIds } from "../pms/property-filter";
import { isRevenueStatus, clampBookingRevenue } from "../pms/statuses";
import { isDirectPlatform } from "../meta/direct-booking-platforms";
// The code-or-name rule has ONE home, next to the extractor that produces
// these rows. A second copy here is exactly how a backfilled month and a
// live-synced one start disagreeing about what a coupon is called.
import { guestyDiscountLabel } from "../pms/guesty-discounts";
import { cachedJson, couponsCacheKey } from "../data-cache";

const COUPONS_TTL_SECONDS = 6 * 60 * 60; // invalidated on PMS sync anyway

export type CouponUsage = {
  code: string;
  uses: number;
  revenue: number;          // total_revenue across the DIRECT bookings that used it
  discountTotal: number | null; // summed discount amount where the PMS provides it
  lastUsed: string | null;  // most recent booked_at (or check_in fallback)
};

export type CouponReport = {
  provider: string;
  // Says what the money in `coupons` is. Every row in this report is a direct
  // booking (see computeCouponReport), so `revenue` is direct revenue - the
  // figure the team's PMS Reporting sheet (27 Aug 2026) asks for.
  channelBasis: "direct";
  coupons: CouponUsage[];
  bookingsWithCoupon: number;
  bookingsScanned: number;
  note?: string;
};

type Row = {
  status: string | null;
  platform: string | null;
  check_in: string | null;
  booked_at: string | null;
  total_revenue: number | null;
  hostaway_coupon: string | null;
  uplisting_discounts: Array<{ name?: string; amount?: number }> | null;
  uplisting_promotions: Array<{ name?: string; amount?: number }> | null;
  hospitable_discounts: Array<{ label?: string; amount?: number }> | null;
  guesty_discounts: Array<{ title?: string; code?: string | null; type?: string; amount?: number }> | null;
};

/** What one Hostaway reservationCoupons row is worth to us: the code the guest
 *  typed, and the money it took off. `couponPrice` is the DISCOUNT AMOUNT, not
 *  the resulting price - established 18 Aug 2026 by the one booking that
 *  settles it: coupon 733305 ("9OFF", reservationBasePrice 1485, couponPrice
 *  1483.52) belongs to a booking whose recorded revenue is $1.13. Read the
 *  other way that booking would have been $1,483, which it is not. */
export type HostawayCoupon = { name: string; discount: number | null };

/** Names only, for callers that never needed the money (push-reservations).
 *  A thin wrapper so there is ONE fetch implementation, not two that drift. */
export async function resolveHostawayCouponNames(tenantId: string): Promise<Map<string, string>> {
  const rich = await resolveHostawayCoupons(tenantId);
  const names = new Map<string, string>();
  for (const [id, c] of rich) names.set(id, c.name);
  return names;
}

/** Cached 6h. The uncached resolve costs a token grant plus paged reads per
 *  tenant (measured 0.5-3.8s each, 8.9s serially across the seven Hostaway
 *  accounts we hold), and the roi-export calls it for every Hostaway tenant in
 *  the window on every run. Coupon definitions change on the order of weeks, so
 *  re-fetching per export is load on the client's Hostaway account for nothing.
 *  Serialised as entries because a Map does not survive JSON. */
export async function resolveHostawayCoupons(tenantId: string): Promise<Map<string, HostawayCoupon>> {
  const { value } = await cachedJson<Array<[string, HostawayCoupon]>>(
    `hostaway-coupons:${couponsCacheKey(tenantId)}`,
    6 * 60 * 60,
    async () => [...(await resolveHostawayCouponsUncached(tenantId))],
  );
  return new Map(value);
}

async function resolveHostawayCouponsUncached(tenantId: string): Promise<Map<string, HostawayCoupon>> {
  const map = new Map<string, HostawayCoupon>();
  try {
    const db = getServiceClient();
    const { data: conn } = await db.from("pms_connections")
      .select("credentials")
      .eq("tenant_id", tenantId).eq("provider", "hostaway").eq("is_active", true)
      .limit(1).maybeSingle();
    if (!conn?.credentials) return map;
    // Credentials are stored snake_case (account_id / client_secret); older
    // rows may carry the adapter-facing camelCase names. Accept both.
    const creds = await decryptCredentials(conn.credentials) as Record<string, string | undefined>;
    const clientId = creds.account_id ?? creds.accountId;
    const clientSecret = creds.client_secret ?? creds.apiKey ?? creds.api_key;
    if (!clientId || !clientSecret) return map;

    const tokenRes = await pmsFetch("https://api.hostaway.com/v1/accessTokens", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        scope: "general",
      }),
    });
    if (!tokenRes.ok) return map;
    const { access_token } = await tokenRes.json();

    // A booking's reservationCouponId is the PK of a reservationCoupons record
    // (which carries couponName directly), NOT a coupons.id - the direct
    // /v1/coupons list does not match. Page the usage records instead.
    const LIMIT = 500;
    for (let offset = 0, pages = 0; pages < 40; pages++, offset += LIMIT) {
      const res = await pmsFetch(`https://api.hostaway.com/v1/reservationCoupons?limit=${LIMIT}&offset=${offset}`, {
        headers: { Authorization: `Bearer ${access_token}` },
      });
      if (!res.ok) break;
      const body = await res.json();
      const rows = (body?.result ?? []) as Array<Record<string, unknown>>;
      for (const c of rows) {
        const id = String(c.id ?? "");
        const name = String(c.couponName ?? "").trim();
        // couponPrice is the amount taken off; absent or unparseable stays null
        // rather than becoming 0, because "we do not know" and "no discount"
        // are different answers and this column is read as money.
        const raw = Number(c.couponPrice);
        const discount = Number.isFinite(raw) && raw !== 0 ? Math.abs(raw) : null;
        if (id && name) map.set(id, { name, discount });
      }
      if (rows.length < LIMIT) break;
    }
  } catch {
    /* resolution is best-effort; unresolved IDs display as #id */
  }
  return map;
}

/**
 * Coupon hits straight off one booking's raw_data, for callers that already hold
 * the full payload (roi-export scans windowed bookings with raw_data in memory -
 * re-projecting per tenant would add a second paged scan for nothing). Handles
 * the same four providers as the projected path above; Hostaway exposes only a
 * usage ID here, rendered "#<id>" exactly like the report's unresolved fallback,
 * because resolving names costs a per-tenant API call this path must not make.
 * KEEP THE PATHS IN SYNC with the `select` projection in computeCouponReport.
 */
export function couponHitsFromRawData(
  raw: Record<string, unknown> | null,
  /** Hostaway id -> {name, discount}. Without it a Hostaway booking can only
   *  report "#<usage id>" with no amount, because its stored payload carries
   *  the id ALONE - no name, no money (verified across every Hostaway booking
   *  we hold: reservationCouponId is the only coupon-ish key present). Pass the
   *  map and the same booking reports WELCOME10 and what it cost. */
  hostawayCoupons?: Map<string, HostawayCoupon>,
): Array<{ code: string; amount: number | null }> {
  if (!raw) return [];
  const hits: Array<{ code: string; amount: number | null }> = [];
  const hostawayId = raw.reservationCouponId != null ? String(raw.reservationCouponId) : "";
  if (hostawayId) {
    const resolved = hostawayCoupons?.get(hostawayId);
    hits.push(resolved
      ? { code: resolved.name, amount: resolved.discount }
      : { code: `#${hostawayId}`, amount: null });
  }
  for (const d of [
    ...(Array.isArray(raw.booking_discounts) ? raw.booking_discounts : []),
    ...(Array.isArray(raw.booking_promotions) ? raw.booking_promotions : []),
  ] as Array<{ name?: string; amount?: number }>) {
    if (d?.name) hits.push({ code: String(d.name), amount: d.amount != null ? Number(d.amount) : null });
  }
  const fin = (raw.financials as Record<string, unknown> | undefined)?.guest as Record<string, unknown> | undefined;
  for (const d of (Array.isArray(fin?.discounts) ? fin.discounts : []) as Array<{ label?: string; amount?: number }>) {
    if (d?.label) hits.push({ code: String(d.label), amount: d.amount != null ? Number(d.amount) / 100 : null });
  }
  for (const d of (Array.isArray(raw._discounts) ? raw._discounts : []) as Array<{ title?: string; code?: string | null; amount?: number }>) {
    const label = guestyDiscountLabel(d ?? {});
    if (label) hits.push({ code: label, amount: d.amount != null ? Number(d.amount) : null });
  }
  return hits;
}

/**
 * The report, windowed and uncached: only bookings whose booked_at (check_in
 * fallback) is on or after `sinceIso` count. Uncached BECAUSE windowed - the
 * cache key carries no window, and serving a 30-day answer from the all-time
 * entry (or vice versa) would be the exact silent mismatch the report exists to
 * avoid. The all-time getCouponReport below keeps its 6h cache untouched.
 */
export async function getCouponReportWindowed(tenantId: string, sinceIso: string): Promise<CouponReport | null> {
  return computeCouponReport(tenantId, sinceIso);
}

async function computeCouponReport(tenantId: string, sinceIso?: string): Promise<CouponReport | null> {
  const db = getServiceClient();

  const { data: conn } = await db.from("pms_connections")
    .select("provider")
    .eq("tenant_id", tenantId).eq("is_active", true)
    .limit(1).maybeSingle();
  if (!conn) return null;

  // Narrow JSON-path projection so we never pull full raw_data payloads.
  const select = [
    "status", "platform", "check_in", "booked_at", "total_revenue",
    "hostaway_coupon:raw_data->>reservationCouponId",
    "uplisting_discounts:raw_data->booking_discounts",
    "uplisting_promotions:raw_data->booking_promotions",
    "hospitable_discounts:raw_data->financials->guest->discounts",
    "guesty_discounts:raw_data->_discounts",
  ].join(",");

  // PROPERTY SCOPING. Tenants sharing one PMS account each store the WHOLE
  // account's bookings under their own tenant_id, so tenant_id alone is not a
  // client's book of business - the invariant every pms_bookings reader has to
  // apply (src/lib/pms/property-filter.ts). This report was missing it, and the
  // Guesty coupon backfill on 19 Aug 2026 made the gap loud: four tenants share
  // one 295-property account, and each was reporting all 2,561 of its coupon
  // bookings as its own. Measured against live data that day, scoping corrects
  // Stay Saluda 2561 -> 10, Inspired Retreats 2561 -> 118, Paradise Pointe
  // 2561 -> 462 and Stay With Branch 59 -> 47; every other tenant on every
  // provider is unchanged, because null means "no filter configured".
  // Treetop Escapes still reads 2,561: its pms_property_filter is "Treetop",
  // which matches no property name, so resolvePropertyIds returns null. That is
  // a tenant misconfiguration, not something this function can infer.
  const includedPropertyIds = await resolvePropertyIds(db, tenantId);

  const rows: Row[] = [];
  let offset = 0;
  for (;;) {
    let q = db.from("pms_bookings")
      .select(select)
      .eq("tenant_id", tenantId);
    if (includedPropertyIds) q = q.in("property_id", includedPropertyIds);
    const { data, error } = await q
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as Row[]));
    if (!data || data.length < 1000) break;
    offset += 1000;
  }

  type Acc = { uses: number; revenue: number; discount: number; hasDiscount: boolean; lastUsed: string | null };
  const acc = new Map<string, Acc>();
  const bump = (key: string, row: Row, discount: number | null) => {
    const a = acc.get(key) ?? { uses: 0, revenue: 0, discount: 0, hasDiscount: false, lastUsed: null };
    a.uses += 1;
    a.revenue += clampBookingRevenue(row.total_revenue); // refunds floored at 0, as in the ROI generator
    if (discount !== null && Number.isFinite(discount)) { a.discount += Math.abs(discount); a.hasDiscount = true; }
    const used = row.booked_at ?? row.check_in;
    if (used && (!a.lastUsed || used > a.lastUsed)) a.lastUsed = used;
    acc.set(key, a);
  };

  let withCoupon = 0;
  const hostawayIds = new Set<string>();

  for (const r of rows) {
    if (!isRevenueStatus(r.status)) continue;
    // Direct channels only. A coupon is redeemed on the client's own booking
    // engine, so a coupon report is a direct-booking report by construction -
    // but an OTA booking's payload can carry a coupon-LOOKING discount line, and
    // an owner stay can carry anything. The team's PMS Reporting sheet (27 Aug
    // 2026) counts direct channels only, so those rows add neither uses nor
    // revenue here. isDirectPlatform is already false for owner stays.
    if (!isDirectPlatform(r.platform)) continue;
    // Windowed callers count only usage inside their window, on the same date
    // the report itself ranks by (booked_at, check_in fallback).
    if (sinceIso) {
      const used = r.booked_at ?? r.check_in;
      if (!used || used < sinceIso) continue;
    }
    let hit = false;

    if (r.hostaway_coupon) {
      hit = true;
      hostawayIds.add(r.hostaway_coupon);
      bump(`hostaway:${r.hostaway_coupon}`, r, null);
    }
    for (const d of [...(r.uplisting_discounts ?? []), ...(r.uplisting_promotions ?? [])]) {
      if (d?.name) { hit = true; bump(`name:${d.name}`, r, Number(d.amount) || null); }
    }
    for (const d of r.hospitable_discounts ?? []) {
      // Hospitable financial amounts are integer cents
      if (d?.label) { hit = true; bump(`name:${d.label}`, r, d.amount != null ? Number(d.amount) / 100 : null); }
    }
    for (const d of r.guesty_discounts ?? []) {
      // Guesty amounts are plain currency, negative on the invoice; bump() takes
      // the absolute value. Reported under the CODE a guest actually redeems
      // when the line has one, and under the display name when it does not -
      // the promotions that carry no code belong in the report too, exactly as
      // Uplisting's already do.
      const label = guestyDiscountLabel(d ?? {});
      if (label) { hit = true; bump(`name:${label}`, r, d.amount != null ? Number(d.amount) : null); }
    }
    if (hit) withCoupon += 1;
  }

  // Resolve Hostaway IDs to names in one pass (best-effort)
  let note: string | undefined;
  const names = new Map<string, string>();
  if (hostawayIds.size > 0) {
    // Rich resolve: the report gains discount totals for Hostaway at the same
    // time it gains names, from the same single fetch.
    const rich = await resolveHostawayCoupons(tenantId);
    for (const [hid, c] of rich) {
      names.set(hid, c.name);
      if (c.discount != null) {
        const a = acc.get(`hostaway:${hid}`);
        if (a) { a.discount += c.discount * a.uses; a.hasDiscount = true; }
      }
    }
    if (names.size === 0) note = "Hostaway coupon names could not be resolved; showing coupon IDs.";
  }

  // Hostaway keys are per-USAGE ids (unique per booking), so after resolving
  // them to code names, merge rows that share the same display code.
  const merged = new Map<string, Acc>();
  for (const [key, a] of acc.entries()) {
    const code = key.startsWith("hostaway:")
      ? (names.get(key.slice("hostaway:".length)) ?? `#${key.slice("hostaway:".length)}`)
      : key.slice("name:".length);
    const m = merged.get(code) ?? { uses: 0, revenue: 0, discount: 0, hasDiscount: false, lastUsed: null };
    m.uses += a.uses;
    m.revenue += a.revenue;
    if (a.hasDiscount) { m.discount += a.discount; m.hasDiscount = true; }
    if (a.lastUsed && (!m.lastUsed || a.lastUsed > m.lastUsed)) m.lastUsed = a.lastUsed;
    merged.set(code, m);
  }

  const coupons: CouponUsage[] = [...merged.entries()].map(([code, a]) => ({
    code,
    uses: a.uses,
    revenue: Math.round(a.revenue),
    discountTotal: a.hasDiscount ? Math.round(a.discount * 100) / 100 : null,
    lastUsed: a.lastUsed ? a.lastUsed.slice(0, 10) : null,
  })).sort((x, y) => y.uses - x.uses);

  return { provider: conn.provider, channelBasis: "direct", coupons, bookingsWithCoupon: withCoupon, bookingsScanned: rows.length, note };
}

/** Cached coupon report; invalidated when a PMS sync completes. Null = error/none. */
export async function getCouponReport(tenantId: string): Promise<CouponReport | null> {
  try {
    const { value } = await cachedJson(couponsCacheKey(tenantId), COUPONS_TTL_SECONDS, () => computeCouponReport(tenantId));
    return value;
  } catch {
    return null;
  }
}

/** Coupon name straight off a booking's raw payload (Uplisting/Hospitable name
 *  it directly; Hostaway needs the resolved id->name map from
 *  resolveHostawayCouponNames). Returns undefined when the booking used none. */
export function couponCodeFromRaw(
  raw: Record<string, unknown> | null | undefined,
  hostawayNames?: Map<string, string>
): string | undefined {
  const r = raw ?? {};
  const hostawayId = r.reservationCouponId != null ? String(r.reservationCouponId) : "";
  if (hostawayId) return hostawayNames?.get(hostawayId) ?? undefined;
  const up = (r.booking_discounts as Array<{ name?: string }> | undefined)?.find((d) => d?.name)?.name;
  if (up) return up;
  const fin = (r.financials as { guest?: { discounts?: Array<{ label?: string }> } } | undefined)?.guest?.discounts?.find((d) => d?.label)?.label;
  if (fin) return fin;
  // GUESTY WAS MISSING FROM THIS ARM ENTIRELY, so every Guesty booking pushed to
  // GHL carried a null coupon code while the same booking showed one on the
  // dashboard and in the ROI export. Same rule as everywhere else: the redeemed
  // code, or the promotion's name when there is no code.
  for (const d of (Array.isArray(r._discounts) ? r._discounts : []) as Array<{ title?: string; code?: string | null }>) {
    const label = guestyDiscountLabel(d ?? {});
    if (label) return label;
  }
  return undefined;
}
