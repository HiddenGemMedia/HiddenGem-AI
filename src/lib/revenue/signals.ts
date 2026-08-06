// Revenue Intelligence: the weekly decision rule. A small pure function - no DB, no AI, no
// I/O - that reads the last few weekly snapshots and produces one verdict with
// the evidence behind it. Every verdict is reproducible from its inputs.
//
// The core insight (from the Taberg Falls pilot): a rising cost per booking is
// ambiguous. Calendar filling up -> raise price. Ad fatigue -> refresh creative,
// leave price alone. Telling them apart needs the PMS booking window AND Meta's
// CPM/CTR/frequency read together, week over week.

export type SnapshotRow = {
  week_start: string;
  /** True for rows backfilled as-of a past Monday (migration 00073). Reconstructed
   *  forward occupancy is slightly UNDERSTATED (post-asOf cancellations invisible),
   *  more so for older weeks - the rule must not read that gradient as compression. */
  reconstructed?: boolean;
  occ_0_30: number | null;
  occ_31_60: number | null;
  occ_61_90: number | null;
  open_nights_0_30: number | null;
  lead_share_0_30: number | null;
  pickup_bookings_7d: number | null;
  cpb_pct_abv: number | null;
  avg_booking_value: number | null;
  meta_spend_7d: number | null;
  meta_cpm_7d: number | null;
  meta_ctr_7d: number | null;
  meta_frequency_7d: number | null;
  coupon_share_pct?: number | null;
};

export type EvidenceRow = {
  label: string;
  path: number[];        // oldest -> newest across the window
  unit: "%" | "$" | "x" | "";
  direction: "up" | "down" | "flat";
};

export type Signal = {
  status: "raise_price" | "refresh_creative" | "hold" | "insufficient_history";
  confidence: "high" | "medium" | "low";
  headline: string;
  evidence: EvidenceRow[];
  weeksOfHistory: number;
  weekStart: string | null;
  metaConnected: boolean;
};

// All tunable knobs in one place. Starting values from the design doc; expected
// to be tuned as real snapshots accumulate.
export const THRESHOLDS = {
  minSnapshots: 3,          // verdicts need at least 3 weekly snapshots
  windowSnapshots: 4,       // read at most the last 4 (three week-over-week deltas)
  compressionOccPts: 8,     // occ_0_30 up >= 8 points across the window ...
  farWindowFlatPts: 3,      // ... while occ_61_90 moves less than this
  costRisingRel: 1.15,      // cpb_pct_abv up >= 15% relative vs window start
  cpbPctCeiling: 15,        // or simply above the 15% ceiling (target band 10%)
  adsStableRel: 0.15,       // CPM and CTR each within +/-15% relative = stable
  freqFatigueAbs: 3.0,      // frequency at/above 3.0 = fatigue territory
  freqFatigueRel: 1.25,     // or frequency up >= 25%
  freqStableMaxRel: 1.2,    // stable requires frequency not up more than 20%
  ctrFatigueDropRel: 0.8,   // fatigue requires CTR down >= 20% relative
  couponShareCaution: 30,   // raise-price confidence drops when >=30% of new bookings are couponed
  reconstructedOccBiasPts: 2, // extra occ margin required when the window baseline is a reconstructed row
} as const;

function relDelta(from: number, to: number): number {
  if (from === 0) return to === 0 ? 0 : Infinity;
  return to / from;
}

function direction(path: number[], flatRel = 0.05): "up" | "down" | "flat" {
  if (path.length < 2) return "flat";
  const from = path[0], to = path[path.length - 1];
  if (from === 0 && to === 0) return "flat";
  const base = Math.abs(from) || Math.abs(to);
  const change = (to - from) / base;
  if (change > flatRel) return "up";
  if (change < -flatRel) return "down";
  return "flat";
}

function series(snaps: SnapshotRow[], pick: (s: SnapshotRow) => number | null): number[] | null {
  const vals = snaps.map(pick);
  if (vals.some((v) => v === null || v === undefined || Number.isNaN(v))) return null;
  return vals as number[];
}

function round1(n: number) { return Math.round(n * 10) / 10; }

/**
 * snaps must be in ASCENDING week order. Uses at most the last
 * THRESHOLDS.windowSnapshots rows.
 */
export function computeSignal(snapsAsc: SnapshotRow[], metaConnected: boolean): Signal {
  const snaps = snapsAsc.slice(-THRESHOLDS.windowSnapshots);
  const n = snaps.length;
  const latest = snaps[n - 1] ?? null;

  const base: Omit<Signal, "status" | "confidence" | "headline"> = {
    evidence: [],
    weeksOfHistory: n,
    weekStart: latest?.week_start ?? null,
    metaConnected,
  };

  if (n < THRESHOLDS.minSnapshots) {
    return {
      ...base,
      status: "insufficient_history",
      confidence: "low",
      headline: `Signal needs ${THRESHOLDS.minSnapshots} weekly snapshots; ${n} collected so far.`,
    };
  }

  // ── Build the metric series (null when any week is missing the metric) ───
  const occ30  = series(snaps, (s) => s.occ_0_30);
  const occ90  = series(snaps, (s) => s.occ_61_90);
  const lead30 = series(snaps, (s) => s.lead_share_0_30);
  const cpbPct = series(snaps, (s) => s.cpb_pct_abv);
  const cpm    = series(snaps, (s) => s.meta_cpm_7d);
  const ctr    = series(snaps, (s) => s.meta_ctr_7d);
  const freq   = series(snaps, (s) => s.meta_frequency_7d);
  const coupon = series(snaps, (s) => s.coupon_share_pct ?? null);

  const evidence: EvidenceRow[] = [];
  const pushEv = (label: string, path: number[] | null, unit: EvidenceRow["unit"]) => {
    if (path) evidence.push({ label, path: path.map(round1), unit, direction: direction(path) });
  };
  pushEv("0-30d occupancy", occ30, "%");
  pushEv("61-90d occupancy", occ90, "%");
  pushEv("<30d share of new bookings", lead30, "%");
  pushEv("Marketing cost, % of booking value", cpbPct, "%");
  pushEv("CPM", cpm, "$");
  pushEv("CTR", ctr, "%");
  pushEv("Frequency", freq, "x");
  pushEv("Coupon share of new bookings", coupon, "%");

  // ── Conditions ────────────────────────────────────────────────────────────
  // Reconstructed history is systematically biased (older weeks understate
  // forward occupancy; meta conversions read matured), so:
  //  - the occ-compression test needs extra margin when the baseline week is
  //    reconstructed, or the bias gradient alone could fabricate compression;
  //  - the lead-share strict-increase path needs at least 2 live rows;
  //  - action verdicts on windows containing reconstructed rows cap at medium.
  const baselineReconstructed = !!snaps[0]?.reconstructed;
  const anyReconstructed = snaps.some((s) => s.reconstructed);
  const liveRows = snaps.filter((s) => !s.reconstructed).length;
  const occCompressionPts =
    THRESHOLDS.compressionOccPts + (baselineReconstructed ? THRESHOLDS.reconstructedOccBiasPts : 0);

  const compressing =
    (occ30 && occ90 &&
      occ30[occ30.length - 1] - occ30[0] >= occCompressionPts &&
      Math.abs(occ90[occ90.length - 1] - occ90[0]) < THRESHOLDS.farWindowFlatPts) ||
    (lead30 !== null && lead30.length >= 3 && liveRows >= 2 &&
      lead30.every((v, i) => i === 0 || v > lead30[i - 1]));

  const costRising = cpbPct !== null && (
    relDelta(cpbPct[0], cpbPct[cpbPct.length - 1]) >= THRESHOLDS.costRisingRel ||
    cpbPct[cpbPct.length - 1] > THRESHOLDS.cpbPctCeiling
  );

  const adsStable = cpm !== null && ctr !== null && freq !== null &&
    Math.abs(relDelta(cpm[0], cpm[cpm.length - 1]) - 1) <= THRESHOLDS.adsStableRel &&
    Math.abs(relDelta(ctr[0], ctr[ctr.length - 1]) - 1) <= THRESHOLDS.adsStableRel &&
    freq[freq.length - 1] < THRESHOLDS.freqFatigueAbs &&
    relDelta(freq[0], freq[freq.length - 1]) <= THRESHOLDS.freqStableMaxRel;

  const fatigue = freq !== null && ctr !== null &&
    (freq[freq.length - 1] >= THRESHOLDS.freqFatigueAbs ||
     relDelta(freq[0], freq[freq.length - 1]) >= THRESHOLDS.freqFatigueRel) &&
    relDelta(ctr[0], ctr[ctr.length - 1]) <= THRESHOLDS.ctrFatigueDropRel;

  // ── Verdict ───────────────────────────────────────────────────────────────
  // Fatigue wins over everything: raising price on fatigued ads compounds the
  // problem, so fix the ads first even if the calendar is also compressing.
  if (metaConnected && fatigue) {
    return {
      ...base, evidence,
      status: "refresh_creative",
      confidence: anyReconstructed ? "medium" : (n >= THRESHOLDS.windowSnapshots ? "high" : "medium"),
      headline: compressing
        ? "Ad fatigue detected while the booking window is also compressing. Refresh creative first, then reassess price."
        : "Frequency is climbing while CTR decays. This is ad fatigue, not a demand signal. Do not raise price.",
    };
  }

  if (metaConnected && compressing && costRising && adsStable) {
    // Discount-driven filling weakens the raise signal: if a large share of the
    // recent bookings used a coupon, part of the compression is price-assisted.
    const latestCouponShare = coupon ? coupon[coupon.length - 1] : null;
    const discounted = latestCouponShare !== null && latestCouponShare >= THRESHOLDS.couponShareCaution;
    const capped = discounted || anyReconstructed;
    const reconNote = anyReconstructed
      ? " Part of this window is reconstructed history, so treat the trend as directional."
      : "";
    return {
      ...base, evidence,
      status: "raise_price",
      confidence: capped ? "medium" : (n >= THRESHOLDS.windowSnapshots ? "high" : "medium"),
      headline: (discounted
        ? `Booking window compressed while ad metrics held flat, but ${latestCouponShare}% of recent bookings used a coupon - part of the fill is discount-driven, so raise with caution.`
        : "Booking window compressed while ad metrics held flat. Inventory is the constraint, not the ad account.") + reconNote,
    };
  }

  // PMS-only accounts can still see compression, but without the Meta side the
  // rule cannot separate demand from ad effects, so the verdict caps at hold.
  return {
    ...base, evidence,
    status: "hold",
    confidence: metaConnected ? "medium" : "low",
    headline: metaConnected
      ? "No actionable signal this week. Windows filling at trend, marketing cost stable."
      : (compressing
          ? "Booking window is compressing, but without a Meta connection the signal cannot rule out ad-side causes. Review manually."
          : "No actionable signal this week (PMS data only; no Meta connection)."),
  };
}
