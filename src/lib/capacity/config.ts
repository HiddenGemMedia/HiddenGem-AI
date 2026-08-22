// Capacity: every tunable in one place. Same pattern as src/lib/revenue/signals.ts,
// where the whole decision rule reads its knobs from one exported const so a tuning
// change is one diff and never a hunt through the maths.
//
// NOTE: relative imports only inside src/lib/capacity/ - these modules are pure and
// are meant to be bundled into the Netlify sweep function, whose esbuild pass does
// not resolve "@/" aliases.
//
// Nothing in this folder reads a clock, a database or the network. The reference
// week is always an argument. That is what makes scripts/capacity-calibration-proof.ts
// possible at all.
//
// PROVENANCE OF THE NUMBERS BELOW. Three groups, and they are not equally solid:
//   1. Read straight off PLAN section 3's live table and 4c's verdict column
//      (the health thresholds). Solid.
//   2. Reverse-engineered from the six hand-authored ceilings in the approved mockup
//      (Nicole 25, Makenna 37, Charlotte 45, Alicia 42, Anna 38, Chiara 36) against
//      the loads and overdue shares in PLAN 4a. Five of the six reproduce exactly
//      from the constants here; see band.ts and the proof script. Good, but it is a
//      fit to six points.
//   3. Guessed, and labelled as guessed: the weight coefficients. Nobody has ever
//      computed a per-client weight in this codebase, so there is no observed data
//      to fit them to beyond the six per-AM totals in 4a.
//      The business type table used to sit in this group and no longer does: its
//      keys are now the sheet's actual distinct values and its ordering is fitted
//      to Monthly Fee from the same 47 rows. See businessTypePoints.

export const CAPACITY_THRESHOLDS = {
  // ---- Health of a single week -------------------------------------------------
  // Overdue share of DATED work, 0..1. Boundaries chosen so PLAN 4c's verdict column
  // reproduces: Alicia 11% healthy, Charlotte 21% stretched, Makenna 38% over.
  healthyMaxOverdueShare: 0.15,
  // "Strained" in the PLAN 4d clamp means OVER, not stretched. This is forced: the
  // amendment states the clamp changes none of the six managers calibrated today,
  // and Charlotte (43 at 21% overdue, ceiling 45) is only unchanged if 21% does not
  // count as strained. See the six-manager case in the proof.
  strainedOverdueShare: 0.30,

  // ---- Where a load sits inside its own band -----------------------------------
  // utilisation = load / ceiling. Alicia 38/42 = 0.905 reads healthy, Charlotte
  // 43/45 = 0.956 reads stretched, so the boundary sits between them.
  stretchedUtilisation: 0.92,
  overUtilisation: 1.0,

  // ---- Calibration window ------------------------------------------------------
  // Weeks are supplied ascending and the window is the tail of that array, so no
  // date arithmetic happens in here. 12 weeks: long enough to see a climb, short
  // enough that a failure from three months ago stops holding somebody down.
  calibrationWindowWeeks: 12,
  // PLAN 4d: w = min(weeks_observed / 8, 1).
  fullyCalibratedWeeks: 8,
  // A week only informs the ceiling if its overdue share means anything. Both gates
  // must pass. PLAN 12: no rate without its denominator.
  minDatedTasksForUsableWeek: 5,
  minDatedCoverageForUsableWeek: 0.5,

  // ---- PLAN 4e's rule, and where its tuning actually lives ---------------------
  // "The ceiling is not the highest load they have held. It is the load at which their
  // overdue share starts to climb." That rule is unchanged and non-negotiable, and it is
  // implemented in band.ts by the corroboration ladder (section 4) and PLAN 4d's clamp
  // (section 5), not by a separate inflection search. An earlier round wrote one, found
  // that a split-the-window mean-overdue test read a steady book as an inflection, and
  // deleted it.
  //
  // FOUR CONSTANTS USED TO SIT HERE - minWeeksForInflection, minSideWeeksForInflection,
  // minLoadSpreadForInflection and minInflectionStep - and they are DELETED rather than
  // read, because nothing in src, netlify or scripts ever read one of them: a repo wide
  // grep for each returned zero hits outside this file, and band.ts's destructure never
  // named them. That is the same failure this file already paid for once with
  // minDatedTasksForUsableWeek, which sat here declared and documented while the code
  // read only the coverage ratio. Dead config is a lie: it publishes tuning knobs for a
  // detector nobody built, so the next person to tune this would change 0.10 to 0.15 and
  // measure no effect at all. The knobs that DO move PLAN 4e's answer are
  // healthyHeadroom (the ladder's climb margin), strainedOverdueShare (what counts as a
  // climb) and strainedDegradePerOverduePoint (how far below a failing load to sit).

  // ---- Bracket fallback (PLAN 4c) ----------------------------------------------
  // Applied to the highest load a person has actually carried. A healthy load is a
  // floor on capacity, so the estimate sits above it; a stretched load sits nearly
  // at the edge, so barely above it; a strained load sits below it.
  // Fitted: Alicia 38 x 1.10 = 42, Charlotte 43 x 1.05 = 45. Both exact vs mockup.
  healthyHeadroom: 1.10,
  stretchedHeadroom: 1.05,
  // ceiling = load x (1 - strainedDegradePerOverduePoint x overdue_share).
  // Fitted: Makenna 43 at 38% -> 37.3 -> 37, Nicole 32 at 65% -> 24.7 -> 25. Both
  // exact vs mockup. Two points, so this is the weakest constant in the file.
  strainedDegradePerOverduePoint: 0.35,

  // ---- The clamp, PLAN 4d as amended 12 Aug ------------------------------------
  anyStrainedWeekMargin: 1,
  allStrainedClampFactor: 0.9,

  // ---- Floors and seeds --------------------------------------------------------
  // Used only when there is no history AND no team median, i.e. the very first
  // person on the board. 38 is the team median on PLAN 4d's numbers.
  seedCeiling: 38,
  minCeiling: 1,

  // ---- The hours gate, PLAN 8b -------------------------------------------------
  hoursCoverageGate: 0.95,
  // The sweep is scheduled at :09 and :39 (netlify.toml), so two clear hours with
  // no run at all means it stopped rather than slipped. Measured over 432 runs
  // between 2026-08-13 and 2026-08-22 the only gaps ever recorded were 4h21m on
  // deploy day and 2h00m the day after, so this fires on those and on nothing a
  // healthy cron does.
  staleSweepHours: 2,
} as const;

export const WEIGHT_TUNABLES = {
  // Weight per client = clientBase
  //                   + perActiveService x services
  //                   + portfolio band points
  //                   + tier points
  //                   + business type points
  //
  // Additive, not multiplicative, for one specific reason: PLAN 13 says six Business
  // Tier cells in the sheet hold DATES where a tier number belongs. A null tier has
  // to contribute exactly zero and must never be coerced into a number. Zero is a
  // safe additive identity; with multipliers the same requirement reads as "1", and
  // a coercion bug turns a missing tier into a client weighing nothing at all.
  //
  // Calibrated against PLAN 4a's weight-per-client column (2.8 for Anna's book up to
  // 6.1 for Makenna's) using the average services per client in that same table.
  // Per-client inputs were not available to me, so treat these as a scale that lands
  // in the observed range rather than a fit.
  clientBase: 1.0,
  perActiveService: 0.6,

  // Portfolio size from pms_properties. Ordered, first match wins, upTo is inclusive.
  portfolioBands: [
    { upTo: 5, points: 0 },
    { upTo: 20, points: 0.5 },
    { upTo: 50, points: 1.0 },
    { upTo: null, points: 1.5 },
  ] as ReadonlyArray<{ upTo: number | null; points: number }>,

  // Business Tier from the CRM sheet. 1 is the largest. Anything that is not
  // literally 1, 2 or 3 is null and adds nothing (see normalizeTier in weight.ts).
  //
  // THIS TABLE SETS POINTS. IT DOES NOT SET THE VOCABULARY. normalizeTier() in
  // weight.ts hard-codes the literal set 1, 2, 3, returns 1|2|3|null, and
  // computeClientWeight only reaches this table after normalizeTier has returned
  // non-null. A key added here that normalizeTier does not accept is therefore DEAD:
  // never read, and the client it was meant for still scores 0 and still reports
  // tierRecognised:false. See RECOGNISED_TIERS below.
  //
  // Known cost of that, measured on the live sheet 12 Aug 2026: a null tier scores
  // 0, which is identical to tier 3, the lightest tier in the book. Five of the 47
  // rows (FLOHOM, Paradise Pointe, Taberg Falls, Ponderosa Pines Resort, The
  // Outpost) hold the literal text "**0**" rather than a tier, and two more are
  // genuinely blank, so those seven are currently weighted as the smallest
  // accounts in the company on an unverified assumption. The sync now stores each
  // cell verbatim in tenants.business_tier_raw so "held a bold zero" and "was
  // empty" are distinguishable with one query, and migration 00084 allows tier 0
  // through its CHECK.
  //
  // WHAT IT ACTUALLY TAKES TO HONOUR A "YES, TIER 0 IS REAL" FROM GILLIAN. An earlier
  // version of this comment said "an UPDATE plus one line here". That was wrong, and
  // it was wrong in the direction that matters, because it made a cross-file change
  // read like a config tweak. Measured by running computeClientWeight with
  // tierPoints[0] set to 0.9 and an input tier of 0 (scratchpad harness, 12 Aug 2026):
  //   tier=0  -> points 3.8, components.tier 0, tier null, tierRecognised false
  //   tier=3  -> points 3.8, components.tier 0, tier 3,    tierRecognised true
  //   tier=1  -> points 4.55
  // The added line changed nothing. Tier 0 is FOUR edits, three of them in weight.ts:
  //   1. normalizeTier(): accept 0 and "0" and return it.
  //   2. normalizeTier()'s return type: 0|1|2|3|null.
  //   3. ClientWeight.tier: the same union.
  //   4. this table: add a 0 key, and RECOGNISED_TIERS below.
  // plus the UPDATE that sets business_tier = 0 where business_tier_raw = '**0**'.
  // Do 4 without 1 to 3 and the five clients are still scored as the lightest tier in
  // the company AND still counted in clientsWithUnrecognisedTier, so the board raises
  // a data-quality alarm on data that has just been corrected. weight.ts is not this
  // track's file: schedule the change there, do not assume this one covers it.
  tierPoints: { 1: 0.75, 2: 0.25, 3: 0 } as Readonly<Record<number, number>>,

  // Business Type from the CRM sheet. MEASURED, not guessed. The previous table
  // here held a vocabulary nobody had checked against the sheet ("hotel",
  // "boutique hotel", "single property", "restaurant"), and the sheet contains
  // none of those words, so every client the sync writes missed the table, the
  // business-type component was 0 for all 47 rows and the board's
  // clientsWithUnrecognisedBusinessType alarm read 47 of 47.
  //
  // The whole column, read off the live CSV export on 12 Aug 2026 with the sync
  // route's own parser (records=51, typeCol=15, 47 client rows):
  //   "Micro-Resort"     x27
  //   "Vacation Rentals" x10
  //   "Property Manager" x8
  //   ""                 x2   <- genuinely not recorded, stays unrecognised
  // Those four are the entire vocabulary. Nothing else appears.
  //
  // The POINTS are ordered by the one size signal that sits in the same sheet
  // next to the type, Monthly Fee (column 12), rather than by intuition:
  //   Micro-Resort     n=27  median fee 2800  mean 2507
  //   Property Manager n= 8  median fee 2550  mean 2488
  //   Vacation Rentals n=10  median fee 1800  mean 2090
  // The top two are 9% apart on the median and 1% apart on the mean, which is
  // one bucket, not two. Vacation Rentals sits 36% below the top median, which
  // is a real step. Hence 0.5 / 0.5 / 0.25 on the same 0..0.5 range the earlier
  // table used, so the overall weight scale and every calibrated ceiling stay
  // where they were.
  //
  // This is an ordering fitted to 45 fee observations, not a workload
  // measurement. It gets refitted against real hours the day the estimates land
  // (see defaultHoursPerPoint below).
  //
  // Keys are compared trimmed and lowercased by businessTypeLookup in weight.ts,
  // which does an exact match on that key, so each observed value is listed with
  // its obvious punctuation and singular/plural variants. Anything outside this
  // list adds nothing AND is reported as businessTypeRecognised: false, so a new
  // value Gillian starts typing surfaces as a data-quality flag on the board
  // instead of silently shaving load off a client. That alarm is only worth
  // anything while these keys match the sheet: re-measure the column before
  // changing them.
  businessTypePoints: {
    "micro-resort": 0.5,
    "micro resort": 0.5,
    "microresort": 0.5,
    "property manager": 0.5,
    "property management": 0.5,
    "vacation rentals": 0.25,
    "vacation rental": 0.25,
    "vacation rental management": 0.25,
  } as Readonly<Record<string, number>>,

  // Hours mode has to land on the SAME scale as proxy mode or every ceiling resets
  // the day the estimates arrive (PLAN 8b). points = hours / hoursPerPoint.
  // 1.0 is a placeholder consistent with PLAN 4e's own example, where a load of 32
  // reads as "about 34 hours of work this week". The real value is measured with
  // calibrateHoursPerPoint() over a week where both numbers exist, then stored and
  // passed in. Until that happens hours are reported 1:1 as points.
  defaultHoursPerPoint: 1.0,
  /**
   * THE MEASURED conversion, or null while nobody has measured it. This is the
   * "then stored and passed in" the note above promises, and until it holds a
   * number the reader REFUSES to switch a load into hours at all
   * (src/components/capacity/read.ts). That refusal is the point.
   *
   * The comment above said hours would be "reported 1:1 as points" until the real
   * value arrived, and nothing enforced it. Measured on the live week of
   * 2026-08-17, the switch was one empty client row from firing on Nicole Araya
   * (38 of 38 open tasks priced, against a 0.95 gate) and defaultHoursPerPoint of
   * 1.0 was roughly five times too large: calibrateHoursPerPoint over the clients
   * whose every open task is priced returned about 0.2. At 1.0 her load would have
   * fallen 27.2 -> 8.6 against an unchanged ceiling of 38, turning a manager at
   * 72% of her ceiling into one reading 23%, with no visible cause.
   *
   * To set it: run calibrateHoursPerPoint over a week where both numbers exist for
   * a decent share of clients, sanity-check that loads do not jump on switchover,
   * and put the number here. Setting it opens the gate; leaving it null keeps every
   * load on the proxy scale the seeded ceilings were fitted on.
   */
  calibratedHoursPerPoint: null as number | null,
  // calibrateHoursPerPoint drops any client whose own hours-per-point ratio is more
  // than this factor away from the median in either direction before it takes the
  // ratio of sums. One mis-keyed 400 hour estimate must not rescale the company.
  hoursPerPointOutlierFactor: 3,
} as const;

/**
 * The tier values the weight function actually scores.
 *
 * This is a COPY, and it is labelled as one. The authority is the literal set inside
 * normalizeTier() in weight.ts (`t === "1" || t === "2" || t === "3"`) together with
 * the 1|2|3|null union on ClientWeight.tier; nothing here can widen it. It exists
 * because three layers currently hold three different tier vocabularies and until
 * this the third had no way to see the first:
 *
 *   writer  /api/v1/admin/sync-sheet  accepts and stores 0..9
 *   schema  migration 00084 CHECK     accepts 0..9
 *   reader  weight.ts                 scores 1, 2, 3 and zeroes everything else
 *
 * The widths are deliberate - the sync must record what the sheet says, and the CHECK
 * must not decide an open question by rejecting it - but a tier that is stored and
 * not scored is invisible unless somebody publishes the reader's list. The sync
 * imports this to report those rows as capacityFields.tierOutsideWeightScale instead
 * of storing a number that quietly weighs nothing.
 *
 * Changing this list alone changes NO behaviour. It moves with edits 1 to 4 in the
 * tierPoints comment above, in the same commit, or it is a lie.
 */
export const RECOGNISED_TIERS = [1, 2, 3] as const;

// PLAN 8b: weekly snapshots persist these INPUTS per client per week, never the
// weight they produced. Storing the derived number puts every pre-estimates week in
// a different unit from every post-estimates week, which resets every ceiling to
// zero weeks of history. Exported so the schema and the sweep can assert against one
// list rather than three copies of it.
export const WEIGHT_INPUT_FIELDS = [
  "active_services",
  "properties",
  "tier",
  "business_type",
  "estimated_hours",
] as const;

// PLAN 8b: the task-type mapper must roll up to this many types or the estimates
// form never gets filled in and coverage never crosses the gate.
export const MAPPER_TYPE_TARGET = { min: 15, max: 30 } as const;
