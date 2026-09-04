// Price suggestions service: prepares real data for the pure rules in
// pricing.ts, persists every suggestion (self-calibration later), and caches.
// Suggestions target the next 4 weekends (Fri + Sat nights) per property - the
// unit AMs actually price. Pace is computed at tenant level (demand waves are
// market-level; single-property weekly counts are too sparse) while bands are
// per-property with a fleet fallback for thin history.

import { getServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/types/database";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { isRevenueStatus } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";
import { getRevenueSignal } from "./signal-service";
import { cachedJson, pricingCacheKey } from "@/lib/data-cache";
import {
  comparableStays, computeBand, computePace, suggestPrice,
  type RealizedStay, type RateBand, type PaceSignal, type PriceSuggestion,
} from "./pricing";

const PRICING_TTL_SECONDS = 12 * 60 * 60;
const PACE_HISTORY_WEEKS = 26;
const TARGET_WEEKENDS = 4;
const DAY_MS = 86400000;

type BookingRow = {
  property_id: string;
  status: string | null;
  platform: string | null;
  check_in: string | null;
  check_out: string | null;
  total_revenue: number | null;
  booked_at: string | null;
};

export type PropertyPricing = {
  propertyId: string;
  propertyName: string;
  weekends: Array<{
    start: string;         // Friday
    nights: 2;
    band: RateBand | null;
    pace: PaceSignal | null;
    suggestion: PriceSuggestion;
  }>;
};

export type PricingReport = {
  weekStart: string | null;   // verdict week for context
  verdict: string | null;
  metaConnected: boolean;
  // Says what the bands are built from: DIRECT stays only, per the team's PMS
  // Reporting sheet (27 Aug 2026). Pace still counts every guest channel.
  rateBasis: "direct";
  properties: PropertyPricing[];
  notes: string[];
};

const iso = (d: Date) => d.toISOString().slice(0, 10);

function nextFridays(count: number, from = new Date()): string[] {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const out: string[] = [];
  while (out.length < count) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() === 5) out.push(iso(d));
  }
  return out;
}

/** Nights a booking contributes inside [start, start+nights). */
function overlapNights(checkIn: string, checkOut: string, start: string, nights: number): number {
  const s = new Date(`${start}T00:00:00Z`).getTime();
  const e = s + nights * DAY_MS;
  const ci = new Date(`${checkIn}T00:00:00Z`).getTime();
  const co = new Date(`${checkOut}T00:00:00Z`).getTime();
  const ov = Math.min(e, co) - Math.max(s, ci);
  return ov > 0 ? Math.round(ov / DAY_MS) : 0;
}

async function pageBookings(tenantId: string, includedIds: string[] | null, sinceCheckout: string): Promise<BookingRow[]> {
  const db = getServiceClient();
  const rows: BookingRow[] = [];
  let offset = 0;
  for (;;) {
    let q = db.from("pms_bookings")
      .select("property_id, status, platform, check_in, check_out, total_revenue, booked_at")
      .eq("tenant_id", tenantId)
      .gte("check_out", sinceCheckout)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (includedIds) q = q.in("property_id", includedIds);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as BookingRow[]));
    if (!data || data.length < 1000) break;
    offset += 1000;
  }
  return rows;
}

async function computePricingReport(tenantId: string): Promise<PricingReport> {
  const db = getServiceClient();
  const includedIds = await resolvePropertyIds(db, tenantId);
  const today = iso(new Date());
  const since = iso(new Date(Date.now() - 730 * DAY_MS)); // 24 months of stays feed the bands

  const [bookings, propsRes, signal, reconRes] = await Promise.all([
    pageBookings(tenantId, includedIds, since),
    (async () => {
      let q = db.from("pms_properties").select("id, name").eq("tenant_id", tenantId).eq("is_active", true);
      if (includedIds) q = q.in("id", includedIds);
      return q;
    })(),
    getRevenueSignal(tenantId),
    db.from("revenue_snapshots").select("reconstructed").eq("tenant_id", tenantId)
      .order("week_start", { ascending: false }).limit(4),
  ]);
  if (propsRes.error) throw new Error(propsRes.error.message);
  const properties = propsRes.data ?? [];
  const anyReconstructed = (reconRes.data ?? []).some((r) => r.reconstructed);

  // Real stays only, from the shared allowlist, and never owner stays: an owner
  // block is not a booking, so it neither sets a rate nor counts as demand.
  const valid = bookings.filter((b) => isRevenueStatus(b.status) && b.check_in && b.check_out && !isOwnerStay(b.platform));
  // Money comes from DIRECT stays only. The team's PMS Reporting sheet (27 Aug
  // 2026) defines revenue as direct-channel revenue, and a rate band is money,
  // so an OTA stay must not set the price an AM is told to charge. OTA stays
  // still count as occupied nights for pace below - a stay is a stay.
  const directStays = valid.filter((b) => isDirectPlatform(b.platform));

  // Realized DIRECT stays -> per-property nightly rates
  const staysByProperty = new Map<string, RealizedStay[]>();
  const fleetStays: RealizedStay[] = [];
  for (const b of directStays) {
    if (b.check_out! >= today) continue; // realized only
    const nights = Math.round((new Date(`${b.check_out}T00:00:00Z`).getTime() - new Date(`${b.check_in}T00:00:00Z`).getTime()) / DAY_MS);
    const rev = Number(b.total_revenue) || 0;
    if (nights <= 0 || rev <= 0) continue;
    const stay: RealizedStay = { checkIn: b.check_in!, nights, nightlyRate: rev / nights };
    fleetStays.push(stay);
    const arr = staysByProperty.get(b.property_id) ?? [];
    arr.push(stay);
    staysByProperty.set(b.property_id, arr);
  }

  // Tenant-level pace: for each target weekend, current on-books nights vs the
  // same-lead on-books nights across the past PACE_HISTORY_WEEKS weekends.
  const targets = nextFridays(TARGET_WEEKENDS);
  const paceByTarget = new Map<string, PaceSignal | null>();
  const nowMs = Date.now();
  for (const target of targets) {
    const leadDays = Math.max(0, Math.round((new Date(`${target}T00:00:00Z`).getTime() - nowMs) / DAY_MS));
    const onBooksNow = valid
      .filter((b) => b.check_out! > today)
      .reduce((sum, b) => sum + overlapNights(b.check_in!, b.check_out!, target, 2), 0);
    const history: number[] = [];
    for (let w = 1; w <= PACE_HISTORY_WEEKS; w++) {
      const past = iso(new Date(new Date(`${target}T00:00:00Z`).getTime() - w * 7 * DAY_MS));
      if (past >= today) continue;
      const cutoff = new Date(new Date(`${past}T00:00:00Z`).getTime() - leadDays * DAY_MS).toISOString();
      const nights = valid
        .filter((b) => b.booked_at !== null && b.booked_at <= cutoff)
        .reduce((sum, b) => sum + overlapNights(b.check_in!, b.check_out!, past, 2), 0);
      history.push(nights);
    }
    paceByTarget.set(target, computePace(onBooksNow, history, leadDays));
  }

  const ads = { metaConnected: signal?.metaConnected ?? false, verdict: signal?.status ?? null };
  const notes: string[] = [];
  if (anyReconstructed) notes.push("Demand context includes reconstructed history weeks - directional.");
  if (!ads.metaConnected) notes.push("No Meta connection: ad-driven demand cannot be ruled out.");

  const result: PropertyPricing[] = [];
  type SuggestionInsert = Database["public"]["Tables"]["price_suggestions"]["Insert"];
  const upserts: SuggestionInsert[] = [];
  for (const p of properties) {
    const propStays = staysByProperty.get(p.id) ?? [];
    const weekends: PropertyPricing["weekends"] = [];
    for (const target of targets) {
      const own = comparableStays(propStays, target);
      let band = computeBand(own, "property");
      if (!band) band = computeBand(comparableStays(fleetStays, target), "fleet");
      const pace = paceByTarget.get(target) ?? null;
      const suggestion = suggestPrice(band, pace, { anyReconstructed, ads });
      weekends.push({ start: target, nights: 2, band, pace, suggestion });
      upserts.push({
        tenant_id: tenantId, property_id: p.id,
        target_start: target, target_end: iso(new Date(new Date(`${target}T00:00:00Z`).getTime() + 2 * DAY_MS)),
        band: (band ?? {}) as unknown as Database["public"]["Tables"]["price_suggestions"]["Insert"]["band"],
        pace: (pace ?? {}) as unknown as Database["public"]["Tables"]["price_suggestions"]["Insert"]["pace"],
        suggestion_low: suggestion.low, suggestion_high: suggestion.high,
        position: suggestion.position, confidence: suggestion.confidence,
        reasons: suggestion.reasons as unknown as Database["public"]["Tables"]["price_suggestions"]["Insert"]["reasons"],
      });
    }
    result.push({ propertyId: p.id, propertyName: p.name, weekends });
  }

  // Persist for later grading; capped chunks, best-effort (a storage error must
  // not take down the read path - the suggestions themselves are still valid).
  for (let i = 0; i < upserts.length; i += 200) {
    const { error } = await db.from("price_suggestions")
      .upsert(upserts.slice(i, i + 200), { onConflict: "tenant_id,property_id,target_start" });
    if (error) { notes.push("Suggestion storage failed this run."); break; }
  }

  return {
    weekStart: signal?.weekStart ?? null,
    verdict: signal?.status ?? null,
    metaConnected: ads.metaConnected,
    rateBasis: "direct",
    properties: result,
    notes,
  };
}

/** Cached pricing report; invalidated when a PMS sync completes. Null = error. */
export async function getPricingReport(tenantId: string): Promise<PricingReport | null> {
  try {
    const { value } = await cachedJson(pricingCacheKey(tenantId), PRICING_TTL_SECONDS, () => computePricingReport(tenantId));
    return value;
  } catch {
    return null;
  }
}
