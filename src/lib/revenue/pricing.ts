// Price suggestions (Revenue Intelligence Tier 1): pure math, no I/O.
// A suggestion is only accurate when anchored in (a) what the property actually
// commanded for comparable dates - the RATE BAND - and (b) how demand is pacing
// against its own booking history - the PACE SIGNAL. Everything here is a pure
// function over prepared arrays so the rules are truth-table testable, exactly
// like the weekly verdict in signals.ts.

export type RealizedStay = {
  checkIn: string;        // YYYY-MM-DD
  nights: number;
  nightlyRate: number;    // total_revenue / nights
};

export type RateBand = {
  p10: number; p25: number; p50: number; p75: number; p90: number;
  max: number;
  n: number;
  source: "property" | "fleet";
};

export type PaceSignal = {
  /** Percentile (0-100) of current on-books nights vs history at the same lead. */
  percentile: number;
  onBooksNights: number;
  leadDays: number;
  /** How many historical weeks the percentile is computed against. */
  history: number;
};

export type PriceSuggestion = {
  position: "top_of_band" | "middle" | "hold_promo" | "insufficient";
  low: number | null;
  high: number | null;
  confidence: "high" | "medium" | "low";
  reasons: string[];
};

export const PRICING = {
  minComparableStays: 12,   // below this: no number, say so
  highConfidenceStays: 25,
  minPaceHistoryWeeks: 8,
  strongPacePctile: 70,     // at/above -> price to the top of the band
  softPacePctile: 40,       // below -> hold and reach for a promo, not a cut
  comparableWindowDays: 21, // same calendar position, +/- days (any year)
  ceilingFactor: 1.15,      // never suggest above 1.15x historical max
  maxNights: 21,            // stays longer than this are outliers for nightly rates
} as const;

const DAY_MS = 86400000;

export function dayOfYear(date: string): number {
  const d = new Date(`${date}T12:00:00Z`);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - start) / DAY_MS) + 1;
}

/** Circular day-of-year distance (Dec 28 is 5 days from Jan 2). */
export function seasonalDistance(a: string, b: string): number {
  const diff = Math.abs(dayOfYear(a) - dayOfYear(b));
  return Math.min(diff, 365 - diff);
}

/** Weekend = Friday or Saturday check-in; everything else is weekday. */
export function dowKind(date: string): "weekend" | "weekday" {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  return dow === 5 || dow === 6 ? "weekend" : "weekday";
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Stays comparable to a target date: same day-of-week kind, same season
 *  (within +/- comparableWindowDays of the calendar position, any year). */
export function comparableStays(stays: RealizedStay[], targetStart: string): RealizedStay[] {
  const kind = dowKind(targetStart);
  return stays.filter(
    (s) =>
      s.nights > 0 && s.nights <= PRICING.maxNights &&
      s.nightlyRate > 0 &&
      dowKind(s.checkIn) === kind &&
      seasonalDistance(s.checkIn, targetStart) <= PRICING.comparableWindowDays
  );
}

export function computeBand(stays: RealizedStay[], source: RateBand["source"]): RateBand | null {
  if (stays.length < PRICING.minComparableStays) return null;
  const rates = stays.map((s) => s.nightlyRate).sort((a, b) => a - b);
  const r = (n: number) => Math.round(n);
  return {
    p10: r(percentile(rates, 0.10)),
    p25: r(percentile(rates, 0.25)),
    p50: r(percentile(rates, 0.50)),
    p75: r(percentile(rates, 0.75)),
    p90: r(percentile(rates, 0.90)),
    max: r(rates[rates.length - 1]),
    n: rates.length,
    source,
  };
}

/**
 * Pace percentile: where today's on-books nights for the target week sit inside
 * the distribution of on-books nights at the SAME lead across historical weeks.
 * historicalOnBooksAtLead: one number per past arrival-week = nights that were
 * already booked this many days before that week started.
 */
export function computePace(
  onBooksNights: number,
  historicalOnBooksAtLead: number[],
  leadDays: number
): PaceSignal | null {
  const history = historicalOnBooksAtLead.length;
  if (history < PRICING.minPaceHistoryWeeks) return null;
  const below = historicalOnBooksAtLead.filter((v) => v < onBooksNights).length;
  const equal = historicalOnBooksAtLead.filter((v) => v === onBooksNights).length;
  const pct = Math.round(((below + equal / 2) / history) * 100);
  return { percentile: pct, onBooksNights, leadDays, history };
}

export type AdsContext = {
  metaConnected: boolean;
  /** The weekly verdict, which already encodes fatigue / stable-ads / rising
   *  cost per booking with reconstructed-history awareness. Feeding it in here
   *  (instead of recomputing Meta math) means pricing and the verdict can
   *  never contradict each other. */
  verdict: "raise_price" | "refresh_creative" | "hold" | "insufficient_history" | null;
};

/** The suggestion rule. Pure; every branch explains itself in `reasons`. */
export function suggestPrice(
  band: RateBand | null,
  pace: PaceSignal | null,
  opts: { anyReconstructed?: boolean; ads?: AdsContext } = {}
): PriceSuggestion {
  if (!band) {
    return {
      position: "insufficient", low: null, high: null, confidence: "low",
      reasons: [`Fewer than ${PRICING.minComparableStays} comparable stays - not enough history for a defensible number.`],
    };
  }
  const ceiling = Math.round(band.max * PRICING.ceilingFactor);
  const clamp = (v: number) => Math.min(Math.max(v, band.p10), ceiling);
  const reasons: string[] = [
    `${band.n} comparable stays (${band.source === "fleet" ? "fleet-level band - property history is thin" : "this property's own history"}): $${band.p25}-$${band.p75} middle band, median $${band.p50}.`,
  ];

  let position: PriceSuggestion["position"];
  let low: number, high: number;
  if (!pace) {
    position = "middle";
    low = band.p50; high = band.p75;
    reasons.push("No reliable pace history yet - defaulting to the middle of the band.");
  } else if (pace.percentile >= PRICING.strongPacePctile) {
    position = "top_of_band";
    low = band.p75; high = band.p90;
    reasons.push(`Bookings are ahead of pace: ${pace.onBooksNights} nights already on the books, stronger than ${pace.percentile}% of comparable lead times (${pace.history} weeks of history).`);
  } else if (pace.percentile < PRICING.softPacePctile) {
    position = "hold_promo";
    low = band.p50; high = band.p50;
    reasons.push(`Bookings are behind pace (${pace.percentile}th percentile at ${pace.leadDays} days out). Hold the current price and consider a targeted promotion instead of a cut.`);
  } else {
    position = "middle";
    low = band.p50; high = band.p75;
    reasons.push(`Bookings are on pace (${pace.percentile}th percentile) - hold the middle of the band.`);
  }

  // ── Meta ads considerations ────────────────────────────────────────────────
  // Fatigue means fast bookings may be riding overheated ad frequency: that
  // demand fades when the creative does, so never price to the top on it.
  const ads = opts.ads;
  let adsCapConfidence = false;
  if (ads?.verdict === "refresh_creative" && position === "top_of_band") {
    position = "middle";
    low = band.p50; high = band.p75;
    adsCapConfidence = true;
    reasons.push("Ad fatigue detected this week (frequency up, CTR decaying) - part of the booking pace may be ad-driven and fade with the creative. Capping at the middle of the band; refresh creative first.");
  } else if (ads?.verdict === "raise_price" && position === "top_of_band") {
    reasons.push("The weekly verdict independently supports raising: booking window compressing while ad metrics held stable - the demand looks organic, not bought.");
  }
  if (ads && !ads.metaConnected) {
    adsCapConfidence = true;
    reasons.push("No Meta connection for this client - cannot rule out ad-driven demand, so pricing from PMS data alone at reduced confidence.");
  }

  low = clamp(low); high = clamp(high);
  let confidence: PriceSuggestion["confidence"] =
    band.n >= PRICING.highConfidenceStays && band.source === "property" && !!pace ? "high" : "medium";
  // Backtest (Aug 2026, 144 graded tenant-weekends): strong calls hit 73%,
  // soft calls only 32% - a behind-pace weekend often still fills at decent
  // rates. Soft calls are therefore advisory-only: never high confidence.
  if (position === "hold_promo" && confidence === "high") confidence = "medium";
  if (opts.anyReconstructed && confidence === "high") {
    confidence = "medium";
    reasons.push("Part of the demand context is reconstructed history - treat as directional.");
  }
  if (band.source === "fleet" || adsCapConfidence) {
    confidence = confidence === "high" ? "medium" : confidence;
  }
  return { position, low, high, confidence, reasons };
}
