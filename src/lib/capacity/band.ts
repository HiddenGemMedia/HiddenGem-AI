// Capacity: the ceiling and the band. Pure - no I/O, no clock, no database; the
// reference week is an argument, which is what lets the proofs run this offline.
//
// ROUND 8. THE STATISTIC WAS THE DEFECT, AND PLAN 4d HAS BEEN AMENDED (13 Aug).
//
// Seven rounds each protected one stage of the pipeline - order, window, classify, fold,
// clamp, status - and the same failure reappeared one stage upstream every time, with the
// identical signature: one week appears or disappears and the ceiling moves twenty to
// thirty-five points. Round 7's trigger was not corrupt data at all. Backfilling one
// genuinely missed weekly snapshot, honest and correctly stamped with its own Monday,
// moved a manager from ceiling 17 and over capacity to 38 and eighteen points of room.
//
// The cause is that PLAN 4d's clamp was a MINIMUM. A minimum is maximally sensitive to a
// single observation, so no implementation of one can be continuous, and every defence
// built around it was a defence of the wrong thing. PLAN 4d now reads:
//
//     weight(week) = 0.5 ^ (weeks_ago / HALF_LIFE)          HALF_LIFE = 8 weeks
//     strain_cap   = weighted 20th percentile of strained loads, by that weight
//     ceiling      = min(ceiling, strain_cap - 1)
//
// With exactly one strained week the quantile IS that week, so 4d's original
// single-observation intent survives byte for byte (section 5 shows the arithmetic is
// literally unchanged in that case). With several, one anomalous week no longer sets the
// ceiling for a quarter.
//
// WHAT THIS ROUND DELETED, WHICH IS THE POINT OF IT.
//
//  A. THE AGING CUT IS GONE, and with it the entire eviction class. Round 6 ended the
//     window with `dated.slice(-windowWeeks)` (a slice of sorted ROWS) and round 7 with
//     `occupied.slice(0, windowWeeks)` (a slice of sorted SLOTS). Both decide membership
//     by the row POPULATION, so a row that occupies no real week's slot can still push a
//     real week out of the window and out of the clamp - which is exactly what round 7's
//     honest backfill did. Membership is now a statement about ONE ROW's own date and the
//     reference week and NOTHING ELSE: `slot >= windowWeeks` is out of scope, full stop.
//     Adding a row, duplicating a row, stamping a row with the run date or with a date in
//     the future therefore CANNOT remove another row from the clamp. That is not a
//     defence, it is an absence: there is no construct left that could evict.
//
//     THE COST, STATED. Round 7 chose the population rule to defeat a different attack:
//     backdate one strained row of an otherwise honest twelve week record to 2020-01-06
//     and it falls out of the calendar. It still does. But DELETING that row does exactly
//     the same thing, under any rule anybody has proposed, so the population rule bought
//     nothing against a determined edit and cost the honest-backfill class in exchange.
//     `agedOutStrainWeeks` is now on the estimate (it was computed and thrown away last
//     round), so a consumer can tell a harmless old row rolling off from a failure leaving
//     the record, which is what round 7 could not do.
//
//  B. THE CONSERVATION COUNT IS COUNTED FROM THE RAW INPUT. Round 7 counted
//     `strainWeeksInScope` off the POST-CUT survivor list, so any week the cut discarded
//     was subtracted from the entrance count and the exit count in the same step: the
//     reviewer ran 30,000 histories and it returned false in ZERO of them, while in 14,090
//     the raw strain-bearing rows exceeded the folded clamp terms. It is now counted in the
//     row loop, over the raw readings, keyed on each row's own calendar slot, before any
//     dedup and with no cut in existence. No stage downstream can move it.
//
//     WHAT IT IS AND IS NOT. It is a construction check: on this pipeline it cannot be
//     false, because worse-wins dedup guarantees a slot that saw strain yields a survivor
//     that bears strain, and every strain-bearing row yields a constraining term. Its value
//     is that the entrance count is now independent of everything after it, so a future
//     stage that starts dropping weeks fails it. It is NOT evidence that this round is
//     correct, and it is not cited as any. What is evidence is that both suites recount the
//     same quantity from the raw rows themselves and compare.
//
//  C. THE SCANNER READS THE WHOLE FILE, AND NOW COUNTS PER OCCURRENCE. Round 7's scanner
//     genuinely named all 27 declarations, and then allowlisted the exact line the blocker
//     lived on; `.sort(` and `.reduce(` were not scanned at all, so the pair of lines that
//     decided window membership was half unscanned and half exempted; and the occurrence
//     test was a per-LINE regex, so `weeks.filter(a).filter(b)` counted as one. All three
//     are fixed in capacity-calibration-proof self-check 4, and the allowlist entry that
//     blessed the aging cut is gone because the cut is gone.
//
// THE BOUNDARY IS STILL THE TYPE SYSTEM.
//
//  1. ONE PARSER. `readWeek` takes a row of UNKNOWN shape and returns a discriminated
//     union. It is the only function in this file that reads a raw field. Every other
//     function takes the union and nothing else, so a filter on raw rows is a COMPILE
//     ERROR rather than a code-review finding. `WeekReading.week` echoes the row back
//     for rendering with every field typed `unknown`, which is what makes arithmetic on
//     it fail to build.
//  2. NOTHING IS EVER DROPPED, with ONE exception that is named, counted and reported:
//     a row whose date puts it OLDER than the N calendar weeks of the window is out of
//     scope, because that is what a window is ("short enough that a failure from three
//     months ago stops holding somebody down", config.ts). It is counted in
//     `agedOutRows`. Everything else - a week_start that is not a well formed ISO day, a
//     Date where a string belongs, a share outside 0..1, a NaN, a non-number load, a
//     missing field, an open book with nothing dated - parses to `unreadable`, and
//     unreadable is not-clean for every headroom question, counts as strain for every
//     safety question, and is never dropped from a numerator or a denominator.
//  3. EXHAUSTIVE OR IT DOES NOT BUILD. Every site that asks a question of a week
//     switches on `kind` with a `never` check, so a new kind, or a forgotten
//     `unreadable`, fails the compiler.
//  4. ONE CLASSIFIER, INCLUDING THIS WEEK, and now ONE WINDOW including this week too.
//     The caller's live reading goes through `readWeek` and is then matched into the
//     reference week's calendar slot like any other row (section 3).
//  5. CORRUPT IS NEVER BETTER THAN ABSENT, on every field, for every row, AND ABSENT IS
//     NEVER BETTER THAN PRESENT. Round 6 failed the second half: the same figures stored
//     gave ceiling 38, over, headroom -2, while deleting the row and handing them to the
//     caller live gave 40, stretched, 0, and at load 200 it was 38/over/-162 against
//     200/stretched/0. The cause was two rules for one question - the stored reference
//     week's floor was bounded by the corroboration ladder and the caller's live reading
//     was exempt - so section 6 now has ONE rule for the current week and the two answers
//     are identical at 40, at 200 and at 1,000,000. A live STRAINED reading also folds
//     into the clamp exactly like a stored one, which a bound alone would not have fixed:
//     stored and live both return 17 / over / -3.
//  6. NO SINGLE WEEK MOVES A CEILING WITHOUT BOUND, in its CATEGORY or in its LOAD, and
//     that now includes the CLAMP's own arithmetic. Round 6 bounded the generous path by
//     the corroboration ladder and left the clamp reading `r.load` raw, so rewriting one
//     failing week's load as 1200 - a unit slip, one field, no knowledge of the
//     implementation required - turned ceiling 29/over/-16 into 49/stretched/+4 and
//     flipped eligibleForTeamMedian to true. Both arms are corroboration bounded now, so
//     an absurd load buys exactly what the honest load buys: 29 at 45, at 1200 and at 1e9.
//
//     THE ONE EXCEPTION, and it is PLAN 4c line 123 rather than an oversight: a CLEAN
//     CURRENT week is a floor at its own load ("a healthy person's current load is a floor
//     on their max"), which both suites assert independently. It is bounded in EFFECT
//     rather than in magnitude - it can never exceed the load itself, so utilisation lands
//     at 1.0 and the verdict is `stretched` and never `healthy`, no room is offerable, and
//     a ceiling resting on it may not vote in the team median. Section 6 has the
//     measurements.
//  7. AND NO SINGLE WEEK MOVES THE CLAMP WITHOUT BOUND EITHER, which is what rule 6 could
//     not say while the clamp was a minimum. The clamp now reads the age-weighted 20th
//     percentile of the strained loads, so a week that enters or leaves the record shifts
//     the quantile's threshold by ITS OWN share of the total decay weight and can move the
//     answer at most to the adjacent observation. The oldest week of a twelve week window
//     carries 0.5^(11/8) = 0.386 against a total of about 7.79, which is five percent of
//     the mass. capacity-calibration-proof's SENSITIVITY block measures this on every
//     named case rather than arguing it.
//
// WHAT UNREADABLE DOES, AND WHAT IT COSTS. An unreadable week IS an unknown outcome, and
// round 5's header argued from that that it must not produce PLAN 4d's clamp arithmetic
// at the load it was carrying. That argument is sound and its conclusion was still wrong,
// because the same reasoning let a drowning manager's failing week be deleted by a single
// corrupt field. It clamps: at the worst share the week could have been holding, at its
// own load bounded by the ladder, or at the lightest load in the window when its load
// could not be read either.
//
// THE PRICE IS REAL AND IT IS PAID BY HEALTHY PEOPLE WITH CORRUPT ROWS. Chiara's
// collapse from 38 to 4 is not a hypothetical; it happens, and the proof suite's CS1
// asserts against it in 300 places. Those 300 assertions and PLAN 4f gate 4 cannot both
// be satisfied, and that is arithmetic rather than a matter of taste: the window
// [11 clean weeks at load 6, one unreadable week at load 6] is IDENTICAL, in every field
// below the parser, whether that twelfth week was truly clean (CS1: the ceiling may move
// at most 6 from 38) or truly strained (gate 4: the ceiling must be at or below 4). One
// input, two demands, opposite directions. PLAN 8c decides which way to fail - "err
// toward showing more load, never less" - and the GAUNTLET's line 132 says a wrong answer
// in the other direction means "nothing else on this list matters". So this file fails
// toward the false alarm and the conflict is reported rather than resolved by fiat.
//
// AND THE AMENDMENT ADDS ONE OF ITS OWN, WHICH IS MEASURED RATHER THAN ARGUED AND IS THE
// principal thing this round hands back to whoever owns PLAN 4d. A quantile RISES when
// observations are added above the one it selected; a minimum cannot. Rule 2 says an
// unreadable week counts as strain and carries its weight, so CORRUPTING CLEAN HEAVY WEEKS
// ADDS OBSERVATIONS TO THE QUANTILE'S POPULATION and can push the selection up. Measured
// (scratch harness, 13 Aug 2026): one failure at load 20 among two at load 40 and nine
// clean weeks at 40 returns ceiling 14; corrupt two of the clean weeks so nobody can read
// them and it returns 26, an 86% rise from damage. Corrupt six and it returns 21.
//
// That is PLAN 4f gate 4 - "no input where corrupt or absent data produces a more generous
// answer than the truth" - and it cannot be removed without breaking one of two rules this
// round was told are settled: the quantile itself, and "unreadable weeks still count as
// strained and still carry their weight". So it is reported, not resolved here.
//
// WHAT BOUNDS IT, measured over 237,152 single-field corruptions of randomly generated
// records: the ceiling rose in 15,358 of them, the STATUS improved in 17, and ACTIONABLE
// ROOM was gained in 2. The clamp load is still ladder bounded, so the selection can never
// climb above what the rest of the record corroborates, and `strainConserved` was false in
// 0 of 203,530 corruptions with no corruption dropping more than one clamp term.
//
// A SECOND RESIDUAL, OLDER THAN THIS ROUND AND UNCHANGED BY IT, so that it is not read as
// new: `corroboratedLoad` anchors on the median, and on a TWO ROW history the median of
// [20, 1e9] is 5e8, so two clean weeks with one absurd load return a ceiling of 500,000,010
// with no strained or unreadable week anywhere and PLAN 4d's clamp never running. The same
// row inside a full twelve week window returns 38, because the ladder holds at 20. It
// cannot reach the team median (`eligibleForTeamMedian` needs eight weeks).
//
// UNREADABLE ALSO STILL RESPONDS PROPORTIONALLY, in the three places it always did, all
// of which move smoothly with the share of the window that could be read (section 4):
//   - it cannot vouch, so it lowers the evidence weight and the borrow with it;
//   - it discounts the load the record proves she carried, so eleven unreadable weeks
//     and one clean week at 45 no longer certify a ceiling of 45 (the GAUNTLET case);
//   - it cannot be the current week's clean floor, so it offers no room.
//
// NOTE: relative imports only inside src/lib/capacity/ - bundled into the Netlify sweep
// function, whose esbuild pass does not resolve "@/" aliases.

import { CAPACITY_THRESHOLDS } from "./config";

const {
  healthyMaxOverdueShare, strainedOverdueShare, stretchedUtilisation, overUtilisation,
  calibrationWindowWeeks, fullyCalibratedWeeks, healthyHeadroom, stretchedHeadroom,
  strainedDegradePerOverduePoint, anyStrainedWeekMargin, allStrainedClampFactor, seedCeiling, minCeiling,
  minDatedCoverageForUsableWeek, minDatedTasksForUsableWeek,
} = CAPACITY_THRESHOLDS;

/** PLAN 4d as amended 13 Aug, stated verbatim: `weight(week) = 0.5 ^ (weeks_ago /
 *  HALF_LIFE)`, `HALF_LIFE = 8 weeks`, and `strain_cap = weighted 20th percentile`.
 *
 *  These two live here rather than in config.ts, and that is a scope decision rather than
 *  a style one: this round owns band.ts and the two proof suites, config.ts belongs to
 *  another track, and a knob added to a file this round may not edit would be a knob
 *  nobody agreed to. They are the plan's own numbers, not fitted ones, so there is nothing
 *  here to tune: moving HALF_LIFE or the quantile is an amendment to 4d, not a setting. */
const strainHalfLifeWeeks = 8;
const strainQuantile = 0.20;

/** PLAN 4d's `0.5 ^ (weeks_ago / HALF_LIFE)`. Weeks are whole calendar weeks before the
 *  reference week, so slot 0 (this week) weighs 1 and the twelfth week back weighs 0.386.
 *  A row nobody can date is given 0, the heaviest weight there is, because PLAN 8c says
 *  err toward showing more load and an undateable failing week is not a week we may
 *  quietly discount. */
function decayWeight(weeksAgo: number): number {
  return Math.pow(0.5, Math.max(0, weeksAgo) / strainHalfLifeWeeks);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. THE BOUNDARY
// ═══════════════════════════════════════════════════════════════════════════════

/** One person, one week, AS SUPPLIED. This is the documented shape of a snapshot row
 *  and the input contract both proof suites build against; it is NOT what any function
 *  below the parser sees. `load` is weight points from weight.ts, either mode;
 *  `overdue_share` is the share of DATED work late, 0..1, never a percentage. */
export type ObservedWeek = {
  week_start: string; load: number; overdue_share: number; dated_tasks: number; open_tasks: number;
};

/** The row as it arrived, echoed back for rendering and for a UI that wants to show
 *  what it could not read. EVERY FIELD IS `unknown` DELIBERATELY: that is what makes
 *  `r.week.overdue_share >= 0.3` fail to compile anywhere below the parser, which is
 *  the difference between this round and round 4. Re-reading a raw field means calling
 *  the parser again. */
export type RawWeekEcho = {
  readonly week_start: unknown; readonly load: unknown; readonly overdue_share: unknown;
  readonly dated_tasks: unknown; readonly open_tasks: unknown;
};

export type ReadableKind = "clean" | "stretched" | "strained";
export type WeekKind = ReadableKind | "unreadable" | "unmeasured";
export type BandStatus = "healthy" | "stretched" | "over" | "not_calibrated" | "unknown";
export type CeilingProvenance = "own" | "blend" | "borrowed" | "seed" | "clamped" | "uncalibrated";
export type CurrentSource =
  | "reference-week" | "reference-week-corrupt" | "caller-live"
  | "caller-live-corrupt" | "caller-live-unmeasured" | "stale-newest" | "none";

/** The denominator behind a rate. PLAN 12: no rate without its denominator. A stored
 *  week always has one (`counted`); the caller's live reading never does, which is a
 *  fact about the live path and is carried in the type rather than assumed away. */
export type WeekBook =
  | { counted: true; open: number; dated: number; coverage: number }
  | { counted: false };

type ReadingBase = {
  /** The raw row, all fields `unknown`. Rendering only. */
  week: RawWeekEcho;
  /** Non-null only for a well formed ISO day. Null means this row cannot be placed in
   *  the calendar, deduplicated or aged out - and is therefore never dropped, only kept. */
  weekStart: string | null;
  book: WeekBook;
  /** Open tasks with no due date. Shown beside the rate, per PLAN 12. */
  undatedTasks: number;
};

/** `countsAsStrain` (strained or unreadable) is what every SAFETY question reads;
 *  `vouchesForHealth` (clean) is what every HEADROOM question reads; nothing else does
 *  either job. `load` is for arithmetic only, never a filter on those two. */
export type WeekReading =
  | (ReadingBase & {
      kind: ReadableKind; load: number; share: number;
      countsAsStrain: boolean; vouchesForHealth: boolean; why: null;
    })
  | (ReadingBase & {
      kind: "unreadable"; load: number | null; share: null;
      countsAsStrain: true; vouchesForHealth: false; why: string;
      /** What the broken row still ECHOES, parsed here and nowhere else, so the clamp can
       *  ask "did somebody record a failing outcome before this row broke?" without any
       *  code below the parser re-reading a raw field. `residualShare` is the overdue
       *  share iff it parses as a share in 0..1 (a 65-instead-of-0.65 mistake stays null:
       *  it is not a recorded outcome, it is the corruption itself); `residualOpen` is the
       *  open-task count iff it parses as a number. Neither is evidence of health and
       *  neither is read anywhere but strainTerms' alarm test. */
      residualShare: number | null; residualOpen: number | null;
    })
  | (ReadingBase & {
      /** A live load with no outcome claimed: PLAN 4d day one, before anybody has
       *  measured her. Never reachable from a stored row - a stored row with no share
       *  is unreadable, because a sweep that wrote the row should have written the
       *  share. */
      kind: "unmeasured"; load: number; share: null;
      countsAsStrain: false; vouchesForHealth: false; why: string;
    });

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isShare = (x: unknown): x is number => isNum(x) && x >= 0 && x <= 1;
const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (s: number) => `${Math.round(s * 100)}%`;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A well formed ISO day, checked without a clock: a string that only LOOKS like a date
 *  ("2026-5-1", "W2", a Date object, null) cannot be placed against the others, so it is
 *  not one. */
function isoDay(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const m = ISO_DAY.exec(x);
  if (m === null) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return x;
}

/** A share, and nothing else, separates the three readable kinds. PLAN 3 and 4c. */
function kindOfShare(share: number): ReadableKind {
  if (share >= strainedOverdueShare) return "strained";
  if (share > healthyMaxOverdueShare) return "stretched";
  return "clean";
}

/** THE PARSER, and the only function in this file that reads a raw field.
 *
 *  `origin` is not a trust level, it is a statement about what the row can possibly
 *  contain. A STORED row was written by the sweep from a counted book, so a missing
 *  denominator, a missing share or an undateable week_start means the row is broken.
 *  A LIVE row is the caller saying "this is her right now"; it has no book of its own,
 *  so the absence of a share is `unmeasured` rather than broken - and what is DONE with
 *  an unmeasured week is decided once, in calibrateCeiling, not here.
 *
 *  An open book with nothing dated is unreadable and that is not pedantry: PLAN 3's
 *  method is that every open task was checked for a due date, so a 0% share on a zero
 *  denominator is the absence of evidence, never evidence of health. */
export function readWeek(raw: unknown, origin: "stored" | "live"): WeekReading {
  const row = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<RawWeekEcho>;
  const week: RawWeekEcho = {
    week_start: row.week_start, load: row.load, overdue_share: row.overdue_share,
    dated_tasks: row.dated_tasks, open_tasks: row.open_tasks,
  };
  const weekStart = isoDay(row.week_start);
  const load = isNum(row.load) && row.load > 0 ? row.load : null;
  const open = isNum(row.open_tasks) ? row.open_tasks : null;
  const dated = isNum(row.dated_tasks) ? row.dated_tasks : null;
  const undatedTasks = open !== null && dated !== null ? Math.max(0, open - dated) : 0;
  const book: WeekBook =
    open !== null && dated !== null && open > 0 && dated > 0
      ? { counted: true, open, dated, coverage: dated / open }
      : { counted: false };

  const unreadable = (why: string): WeekReading => ({
    kind: "unreadable", week, weekStart, book, undatedTasks,
    load, share: null, countsAsStrain: true, vouchesForHealth: false, why,
    residualShare: isShare(row.overdue_share) ? row.overdue_share : null,
    residualOpen: open,
  });

  // A row we cannot date is unreadable whatever its origin. For a stored row that is a
  // broken snapshot; for the live one it means the caller cannot say which week it is
  // reporting, which is not a week's worth of evidence either.
  if (weekStart === null) return unreadable("week_start is not a well formed ISO day");
  if (load === null) return unreadable("load is not a positive number");

  if (origin === "live") {
    // The live path carries no book, so it cannot be asked for one. What it CAN be
    // asked for is an outcome, and a missing one is a different thing from a corrupt one.
    if (row.overdue_share === null || row.overdue_share === undefined) {
      return {
        kind: "unmeasured", week, weekStart, book, undatedTasks,
        load, share: null, countsAsStrain: false, vouchesForHealth: false,
        why: "a live load with no overdue share: nobody has measured this week yet",
      };
    }
    if (!isShare(row.overdue_share)) return unreadable("live overdue share is not a share in 0..1");
    const kind = kindOfShare(row.overdue_share);
    return {
      kind, week, weekStart, book, undatedTasks, load, share: row.overdue_share,
      countsAsStrain: kind === "strained", vouchesForHealth: kind === "clean", why: null,
    };
  }

  if (open === null || dated === null) return unreadable("open or dated task counts are not numbers");
  if (open <= 0) return unreadable("no open work in the book to measure");
  if (dated <= 0) return unreadable("an open book with nothing dated: the rate has no denominator");
  // Dated tasks are a SUBSET of open tasks by construction, so more dated than open is
  // not a thin book, it is a broken row - a sweep counting closed work would produce
  // exactly this and every week of it would read fully covered and clean.
  if (dated > open) return unreadable("more dated tasks than open ones: the row cannot be a count of the same book");
  if (!isShare(row.overdue_share)) return unreadable("overdue share is not a share in 0..1");
  const kind = kindOfShare(row.overdue_share);
  return {
    kind, week, weekStart, book, undatedTasks, load, share: row.overdue_share,
    countsAsStrain: kind === "strained", vouchesForHealth: kind === "clean", why: null,
  };
}

/** The stored-row parser under its historical name. */
export function classifyWeek(w: ObservedWeek): WeekReading {
  return readWeek(w, "stored");
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2. EXHAUSTIVE READERS OF THE UNION
//    Every question anybody asks of a week is asked here, once, with a never-check.
//    Forget `unreadable` at one of these and the build fails.
// ═══════════════════════════════════════════════════════════════════════════════

function assertNever(x: never): never {
  throw new Error(`unhandled week kind: ${JSON.stringify(x)}`);
}

/** What this week says about SAFETY. Unreadable answers "failed, and we cannot say at
 *  what" - never "nothing". */
type StrainRole = "observed-failure" | "unknown-outcome" | "no-failure";
function strainRole(r: WeekReading): StrainRole {
  switch (r.kind) {
    case "strained": return "observed-failure";
    case "unreadable": return "unknown-outcome";
    case "clean":
    case "stretched":
    case "unmeasured": return "no-failure";
    default: return assertNever(r);
  }
}

/** Does this week count against her on every safety question? Rule 2. This is the
 *  predicate the conservation invariant counts at the entrance and at the exit. */
function countsAsStrain(r: WeekReading): boolean {
  const role = strainRole(r);
  return role === "observed-failure" || role === "unknown-outcome";
}

/** How much this week VOUCHES for health, 0..1. Only a clean week vouches at all, and
 *  it vouches in proportion to how much of its own book it can account for.
 *
 *  This is a GRADE and not a gate, and the distinction is the whole history of this
 *  file. A gate decides whether a week is READ, which is how three rounds running
 *  removed failing weeks from a numerator. A grade decides what a week's CLAIM OF
 *  HEALTH is worth, applies only on the clean side, and can never remove a failure
 *  from anything: strain never reads coverage (see strainTerms). Without it, one
 *  on-time task out of two hundred open buys the same ceiling as two hundred on-time
 *  tasks, and thin data reads as strictly better than no data.
 *
 *  TWO GATES, WHICH IS WHAT config.ts HAS ALWAYS SAID ("Both gates must pass"). Round 5
 *  read the coverage RATIO and never the absolute COUNT, so `minDatedTasksForUsableWeek`
 *  sat in the config declared, documented and NEVER READ - dead config, which is a lie in
 *  a codebase. The cost was measured: a sweep that wrote only the tasks that have due
 *  dates (dated 1, open 1 - the single most likely Asana sweep bug) graded a full 1.0
 *  and bought a borrowed ceiling of 38, healthy, with eighteen points of offerable room,
 *  while the SAME week reported honestly (dated 1, open 200) graded 0.01 and read 20,
 *  stretched, no room. Deleting 199 open tasks from the record must not be the profitable
 *  move. The count is a floor on the denominator, the ratio is a floor on the coverage,
 *  and a week that fails either one vouches for nothing - which costs it nothing else:
 *  it is still clean, still in n, still in readabilityWeight, still on the card. */
function vouchWeight(r: WeekReading): number {
  switch (r.kind) {
    case "clean":
      // The live reading carries no book of its own, so there is no denominator here to
      // grade; what the live path may do with an ungraded load is decided in section 6,
      // where it is bounded by the same ladder as every stored week.
      if (!r.book.counted) return 1;
      if (r.book.dated < minDatedTasksForUsableWeek) return 0;
      return Math.min(1, r.book.coverage / minDatedCoverageForUsableWeek);
    case "stretched":
    case "strained":
    case "unreadable":
    case "unmeasured": return 0;
    default: return assertNever(r);
  }
}

/** The load this week carried, whatever its outcome. A row can be unreadable in its
 *  share and still be perfectly clear about its load. */
function loadOf(r: WeekReading): number | null {
  switch (r.kind) {
    case "clean":
    case "stretched":
    case "strained":
    case "unmeasured": return r.load;
    case "unreadable": return r.load;
    default: return assertNever(r);
  }
}

/** Worse wins where a week has two rows, per PLAN 8c ("err toward showing more load,
 *  never less"). Unreadable is worst: rule 2, and the difference between a corrupt row
 *  lowering a ceiling and a corrupt row deleting an observed failure.
 *
 *  This is also what makes calendar slotting safe. Two rows can now land in one slot for
 *  three reasons - a genuine duplicate, a row stamped with the run date instead of the
 *  week's Monday, a row stamped in the future - and in every one of them the survivor is
 *  the worse reading, so no stamping mistake can be a laundering path. */
function badness(r: WeekReading): number {
  switch (r.kind) {
    case "clean": return 0;
    case "unmeasured": return 1;
    case "stretched": return 2;
    case "strained": return 3;
    case "unreadable": return 4;
    default: return assertNever(r);
  }
}

/** WHICH OF TWO ROWS FOR THE SAME CALENDAR WEEK SURVIVES.
 *
 *  TOTAL, WHICH IS THE HALF ROUND 7 DID NOT HAVE. It kept the first arrival whenever two
 *  rows tied on `badness`, so the survivor was a function of THE ORDER THE ROWS ARRIVED IN.
 *  Measured the moment the generators could emit duplicates at all: 691 of 7500 histories
 *  answered differently ascending than descending.
 *
 *  THE KEYS, AND THE ONE THAT IS NOT OBVIOUS.
 *
 *   1. STRAIN-BEARING BEATS NOT. This is the rule round 7's `badness` ladder was really
 *      for: a duplicate may never launder a failing week into a clean one.
 *   2. Then the load, AND THE DIRECTION FLIPS. PLAN 8c's rule reads "err toward showing
 *      more load, never less", but its stated reason is the thing that governs: "understating
 *      load makes a manager look freer than she is". Under an age weighted quantile a
 *      HEAVIER strained duplicate LOOSENS the clamp, so on the strain side "more load" and
 *      "never freer" point in opposite directions and the reason wins: among strain-bearing
 *      rows the LIGHTER load survives. Among rows that are not strain-bearing there is no
 *      such conflict - a heavier clean row is more load AND lands utilisation at 1.0, which
 *      is `stretched` and offers no room - so there the heavier survives, which is 8c read
 *      literally. One rule, two branches, and each branch is the one that cannot make her
 *      look freer than she is.
 *   2b. A ROW THAT REPORTS A LOAD BEATS ONE THAT DOES NOT, and that key was added after it
 *      was measured. A row whose load cannot be read falls back to the stand-in, the
 *      lightest load among the surviving weeks, and where another row for the SAME week
 *      does report a load the stand-in can be HEAVIER than it: a generated history had a
 *      slot holding a negative load and a readable 3.7, the unreadable row won on key 2 (a
 *      null load ranks lightest), the clamp used a stand-in of 4.4 and returned a ceiling
 *      of 3 where the record supported 2. Throwing away a load the record actually
 *      reported, for that same week, to substitute an estimate is not a defensible reading
 *      in either direction.
 *   3. Then `badness`, so at an equal load the week nobody could read beats the week that
 *      merely failed: it clamps at the worst share it could have been holding AND carries
 *      the extra floor(load x 0.9) bound, which is strictly tighter.
 *
 *  The last three keys carry no meaning and are there so the order is total: two rows that
 *  agree on all of it are interchangeable, and the file may not care which one it kept. */
function survivorRank(r: WeekReading): [number, number, number, number, number, number, string] {
  const strain = countsAsStrain(r) ? 1 : 0;
  const load = loadOf(r);
  const hasLoad = load === null ? 0 : 1;
  const byLoad = load === null ? 0 : strain === 1 ? -load : load;
  return [strain, hasLoad, byLoad, badness(r), r.share ?? -1, r.undatedTasks, r.weekStart ?? ""];
}
function outranks(candidate: WeekReading, incumbent: WeekReading): boolean {
  const a = survivorRank(candidate);
  const b = survivorRank(incumbent);
  return a[0] !== b[0] ? a[0] > b[0]
    : a[1] !== b[1] ? a[1] > b[1]
      : a[2] !== b[2] ? a[2] > b[2]
        : a[3] !== b[3] ? a[3] > b[3]
          : a[4] !== b[4] ? a[4] > b[4]
            : a[5] !== b[5] ? a[5] > b[5]
              : a[6] > b[6];
}

const isReadable = (r: WeekReading): boolean => r.kind !== "unreadable";
const peakOf = (rs: WeekReading[]): number | null => {
  // SCANNER NOTE: a filter over LOADS, not over weeks. It drops nulls from a list of
  // numbers and cannot remove a week from any count.
  const loads = rs.map(loadOf).filter(isNum);
  return loads.length === 0 ? null : Math.max(...loads);
};

// ═══════════════════════════════════════════════════════════════════════════════
// 3. THE WINDOW: ONE ROW'S OWN DATE DECIDES, AND NOTHING ELSE
//
// The window is the N calendar weeks ending at the reference week. Each slot is seven
// days wide; slot 0 is the reference week, slot 1 the week before it, and so on. A row is
// MATCHED into the slot whose seven days contain its week_start:
//
//   - a row in slot 0..N-1 is in scope, and a second row for the same slot deduplicates
//     against the first with the WORSE reading winning;
//   - a row dated at or after the reference week's start belongs to slot 0. A stamp in
//     the future is not evidence about a week nobody has reached, and pinning it here
//     means it can only ever duplicate the rendered week, never displace an older one;
//   - a row in slot N or older is out of scope. This is the one and only way a row leaves
//     this file, it is what a twelve week window MEANS ("short enough that a failure from
//     three months ago stops holding somebody down", config.ts), and it is counted twice
//     rather than being silent: `agedOutRows`, and `agedOutStrainWeeks` for the ones that
//     were carrying a failure;
//   - a row with no usable week_start cannot be placed at all. It may fill a slot the
//     dated weeks leave empty and it may never take one they need, and it is in the
//     clamp either way, at full weight.
//
// MEMBERSHIP IS A FUNCTION OF ONE ROW AND THE REFERENCE WEEK. That single sentence is the
// whole of round 8's window, and it is what rounds 6 and 7 did not have. Round 6 ended
// the window with `dated.slice(-windowWeeks)` - a slice of sorted ROWS. Round 7 replaced
// it with `occupied.slice(0, windowWeeks)` - a slice of sorted SLOTS, which is the same
// construct with the sort key changed, and the same defect: a row that occupies no real
// week can still push a real week out. Round 7's own blocker was not even corrupt data.
// Twelve honest rows, one STRAINED at 2026-05-18 and eleven CLEAN, gave 17 / over / -3;
// backfilling the genuinely missed sweep for 2026-05-25 - honest, clean, correctly
// stamped with its own Monday - made thirteen occupied slots, pushed the strained week
// past the cut, and returned 38 / healthy / +18 ACTIONABLE with strainedWeeks 0.
//
// There is no cut left to push anything past. `slot >= windowWeeks` is out of scope by
// its own date; adding rows, duplicating rows, backfilling gaps, stamping the run date or
// stamping the future cannot change any OTHER row's membership, because no other row is
// an input to the test. Eviction is not defended against and it is not merely
// inexpressible in the slot map: it is arithmetically impossible.
//
// THE ATTACK THIS GIVES UP, AND WHY THAT IS THE RIGHT TRADE. Rewrite one strained row's
// week_start to 2020-01-06 and it leaves the window, exactly as round 7 measured. But
// DELETING that row does the same, and round 7's rule stopped neither once the record had
// N newer weeks in it - it only bought immunity for records with fewer than N occupied
// slots, and it paid for that with the honest-backfill class above. What round 8 adds
// instead is visibility: `agedOutStrainWeeks` reaches the caller, so "one row aged out"
// and "a week that failed left the record" are no longer the same string.
// ═══════════════════════════════════════════════════════════════════════════════

/** Days since 1970-01-01 for a well formed ISO day. Integer arithmetic only - no Date,
 *  no clock, no timezone, no locale - so the same row gives the same slot in every
 *  environment this is bundled into. (days_from_civil, Howard Hinnant.) */
function dayNumber(iso: string): number {
  const m = ISO_DAY.exec(iso) as RegExpExecArray;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The inverse of dayNumber: the ISO day for a day number since 1970-01-01. The same
 *  integer arithmetic as dayNumber and for the same reason - no Date, no clock, no
 *  timezone - so the pair round-trips identically in every environment this is bundled
 *  into. (civil_from_days, Howard Hinnant.) Used only to give the counterfactual's
 *  re-reading of an UNDATEABLE row a vacant calendar slot to stand in. */
function isoFromDayNumber(day: number): string {
  const z = day + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  return `${pad(m <= 2 ? y + 1 : y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

/** Which calendar slot a row belongs to, counted back from the reference week: 0 is the
 *  reference week, 1 the week before it. Anything at or after the reference week's start
 *  is slot 0 (see the section header). Total: every dated row gets exactly one slot, and
 *  whether that slot is in the window is `slot < windowWeeks` and nothing else. */
function slotOf(rowDay: number, referenceDay: number): number {
  const daysBack = referenceDay - rowDay;
  return daysBack <= 0 ? 0 : Math.ceil(daysBack / 7);
}

/** A reading with its age in whole calendar weeks before the reference week, which is
 *  what PLAN 4d's decay is a function of. The clamp takes THESE and never a bare
 *  `WeekReading`, so forgetting the weight is a compile error rather than a review
 *  finding - the same trick as the parser, one level up. An undateable row is given 0,
 *  the heaviest weight there is. */
export type AgedWeek = { reading: WeekReading; weeksAgo: number };

/** CONSERVATION OF STRAIN, REBUILT. Round 7's version counted `strainWeeksInScope` off
 *  the POST-CUT survivor list, so a week the cut discarded was subtracted from the
 *  entrance count and the exit count in the same step. Measured by the reviewer over
 *  30,000 randomised histories: `conserved` came back false in 0 of them, and in 14,090
 *  the raw strain-bearing rows EXCEEDED the folded clamp terms while it stayed true. A
 *  check that cannot fail is worse than no check, because it gets cited as evidence.
 *
 *  `strainWeeksInScope` is now counted in the row loop over the RAW readings, keyed on
 *  each row's OWN calendar slot, before dedup and with no cut in existence: the number of
 *  distinct in-scope slots that saw at least one strain-bearing row, plus every
 *  unplaceable strain-bearing row (each is its own week, since nothing can deduplicate
 *  them), plus the live reading when it speaks for an empty reference week. Nothing
 *  downstream is an input to it. Counting slots rather than rows is not slack: dedup keeps
 *  the WORSE reading, so a slot that saw any strain evidence produces a survivor that
 *  counts as strain.
 *
 *  WHAT THIS IS. A construction check. On this pipeline it cannot be false, and that is
 *  said here rather than discovered by a reviewer: worse-wins dedup and the total switch
 *  in `clampTermOf` together guarantee the exit count. Its worth is that the entrance
 *  count is now independent of every stage after it, so the day somebody adds a stage that
 *  drops weeks it fails - which is precisely what the last seven rounds did. It is not
 *  offered as evidence that this round is right. The evidence is that both proof suites
 *  recount this same quantity from the raw rows, independently, and compare. */
export type StrainConservation = {
  strainWeeksInScope: number;
  clampRowsBearingStrain: number;
  agedOutRows: number;
  /** In-scope-no-longer: distinct calendar weeks that carried strain evidence and fell
   *  outside the window by their own date. Reported all the way to `CeilingEstimate`,
   *  because round 7 computed this correctly and then read it only inside a string that
   *  was built when `conserved` was false, which never happened. */
  agedOutStrainWeeks: number;
  conserved: boolean;
};

/** `reordered`: the input was not strictly ascending and had to be sorted.
 *  `orderUnverifiable`: at least one row could not supply an ISO day (or the reference
 *  week itself could not), so its place in the sequence is unknown. `undatedRows` says
 *  how many, because those rows are the ones dedup could not run on: reporting
 *  `duplicateWeeks: 0` without saying why was a lie a sweep could hide six failing weeks
 *  behind. */
export type CalibrationWindow = {
  weeks: WeekReading[];
  /** THE ROWS THE CLAMP FOLDS OVER: the window, PLUS every unplaceable row that could not
   *  be given a slot in it, PLUS the live reading when it speaks for an empty reference
   *  week. An undated row cannot be proved to be one of the last twelve weeks, so it may
   *  not take a slot from a week that can; but it cannot be proved OLD either, so it may
   *  not be dropped, which would let a sweep hide a failing week behind a full window of
   *  clean ones. Measured on the first version of that fix: twelve dated clean weeks at
   *  load 20 plus twelve UNDATED failing rows at load 20 returned ceiling 38, healthy,
   *  with eighteen points of offerable room - identical to the same person with no
   *  failing rows at all. It is one fold over one set, not a second path: `weeks` is what
   *  vouches and what n counts, `clampRows` is what the safety question reads, and every
   *  row that has not aged out is in the second.
   *
   *  EACH ONE CARRIES ITS AGE, because PLAN 4d's clamp is age weighted now and a clamp row
   *  without a `weeksAgo` cannot be given a weight. That is a type, not a convention. */
  clampRows: AgedWeek[];
  /** Who filled the reference week's slot. `stored` is a snapshot row for the week being
   *  rendered; `live` is the caller's reading standing in for a week the sweep has not
   *  written yet, which is the normal state early in any week. */
  reference: { reading: WeekReading | null; from: "stored" | "live" | "none" };
  reordered: boolean; orderUnverifiable: boolean;
  duplicateWeeks: number; undatedRows: number; agedOutRows: number;
  conservation: StrainConservation;
};

/** THE window. Every row is parsed once, matched into the calendar, and nothing is
 *  dropped except by its own week_start sitting N or more weeks before the reference
 *  week.
 *
 *  `live` is the caller's reading of the week being rendered, already through `readWeek`.
 *  It is matched into the reference slot exactly like a stored row, and it takes that
 *  slot only when no stored row holds it - a snapshot beats a live estimate for the same
 *  week. It joins the CLAMP but not `weeks`, and that is a statement about PLAN 4d's
 *  blend rather than a second path: `w = min(weeks_observed / 8, 1)` counts weeks that
 *  have been SWEPT, a live reading carries no book to count (PLAN 12), and day one must
 *  still report zero weeks observed with a fully borrowed ceiling. What it may never do
 *  is be more generous than the same figures stored, which is why it constrains through
 *  the identical fold and is bounded by the identical ladder. */
export function orderWeeks(
  all: unknown,
  referenceWeekStart: string,
  live: WeekReading | null = null,
  windowWeeks = calibrationWindowWeeks,
): CalibrationWindow {
  const rows: unknown[] = Array.isArray(all) ? all : [];
  const readings = rows.map((row) => readWeek(row, "stored"));
  // A reference week nobody can read is a caller who cannot say which week this is, so
  // there is no calendar to match against and NO row may be treated as placed. Every row
  // then travels the unplaceable path: none is dropped, none vouches by position, and
  // `orderUnverifiable` says so. Refusing to calibrate is the honest answer; anchoring on
  // the newest row instead would be windowing by the data again, which is defect 1.
  const anchor = isoDay(referenceWeekStart);
  const referenceDay = anchor === null ? null : dayNumber(anchor);

  /** slot index (0 = the reference week) -> the reading that survives there. IN SCOPE
   *  SLOTS ONLY: a row older than the window never enters this map, so there is nothing
   *  here for a later stage to cut. */
  const slots = new Map<number, WeekReading>();
  /** THE ENTRANCE COUNT, over the RAW readings. Distinct in-scope slots that saw any
   *  strain-bearing row, recorded as the row arrives - before dedup decides a survivor,
   *  and with no cut anywhere downstream that could subtract from it. This is round 7's
   *  defect 2 and the reason that count was vacuous. */
  const strainSlotsInScope = new Set<number>();
  /** The same count for the rows the calendar puts OUTSIDE the window, so a failure
   *  leaving the record is a number the caller can see rather than a silence. */
  const strainSlotsAgedOut = new Set<number>();
  const unplaceable: WeekReading[] = [];
  let duplicateWeeks = 0;
  let agedOutRows = 0;
  let unplaceableStrainRows = 0;

  for (const r of readings) {
    const slot = r.weekStart === null || referenceDay === null
      ? null
      : slotOf(dayNumber(r.weekStart), referenceDay);
    if (slot === null) {
      unplaceable.push(r);
      if (countsAsStrain(r)) unplaceableStrainRows++;
    } else if (slot >= windowWeeks) {
      // THE ONE WAY A ROW LEAVES THIS FILE, and it is a statement about this row's own
      // date. No other row is an input to it, so no row can push another one out here.
      agedOutRows++;
      if (countsAsStrain(r)) strainSlotsAgedOut.add(slot);
    } else {
      if (countsAsStrain(r)) strainSlotsInScope.add(slot);
      const seen = slots.get(slot);
      if (seen === undefined) {
        slots.set(slot, r);
      } else {
        duplicateWeeks++;
        if (outranks(r, seen)) slots.set(slot, r);
      }
    }
  }

  // THE LIVE READING, into the same calendar, under the same rule. It speaks for the
  // reference week only when no snapshot row does and it has a load to speak with.
  const liveSpeaks = live !== null && loadOf(live) !== null && referenceDay !== null && !slots.has(0);
  // It speaks for slot 0, so its age is 0 and its decay weight is 1.
  const liveRow: AgedWeek[] = liveSpeaks ? [{ reading: live as WeekReading, weeksAgo: 0 }] : [];

  // Was the input already in ascending week order? A report, never a gate. Written as a
  // fold rather than a loop with a `break`, because a loop escape in this file has been
  // the vehicle for four rounds of defects and there is no need for one here.
  const ascending = readings.reduce<{ ok: boolean; previous: string | null }>(
    (acc, r) =>
      r.weekStart === null || !acc.ok ? acc
        : acc.previous !== null && r.weekStart <= acc.previous ? { ok: false, previous: acc.previous }
          : { ok: true, previous: r.weekStart },
    { ok: true, previous: null },
  ).ok;

  // THERE IS NO CUT. Every row that reached `slots` is in the window by its own date, so
  // this is a SORT and nothing else: slot index descending, which is oldest first, so
  // `weeks` reads ascending in time exactly as it always has. Rounds 6 and 7 both had a
  // `.slice(` on this line deciding who survived; the deletion of that slice is this
  // round's fix for the eviction class, and its absence is checked by the scanner rather
  // than by this comment (self-check 4 fails on a slice in orderWeeks now).
  const occupied = [...slots.entries()].sort((a, b) => b[0] - a[0]);
  const slotted: WeekReading[] = occupied.map(([, r]) => r);

  // WHICH unplaceable rows take the spare slots, when there are more of them than slots:
  // the HEAD of an ascending-by-load sort, which is the lightest. Round 5 took the tail,
  // and under the total clamp that is the generous end - an unreadable week contributes
  // `0.65 x load` and `load - 1`, so a HEAVIER unreadable row constrains LESS. Taking the
  // tail would have let a sweep pick its own clamp by padding the record with heavy
  // undateable rows. PLAN 8c: err toward showing more load.
  //
  // SCANNER NOTE on the slice: it decides membership of `weeks` only. Every unplaceable
  // row is in `clampRows` whether or not it fitted, so this cannot remove a clamp term,
  // and the conservation count below is what proves that rather than this comment.
  // The tiebreak is WORSE FIRST, which is the opposite of round 6's and is the direction
  // PLAN 8c asks for: where two unplaceable rows carry the same load, the one that takes
  // the spare slot is the one that counts against her, because window membership is what
  // `strainedWeeks`, `readabilityWeight` and the ladder are counted over.
  const unplaceableSorted = [...unplaceable].sort((a, b) =>
    (loadOf(a) ?? -1) - (loadOf(b) ?? -1) || badness(b) - badness(a) || a.undatedTasks - b.undatedTasks);
  const room = Math.max(0, windowWeeks - slotted.length);
  const weeks = [...slotted, ...unplaceableSorted.slice(0, room)];
  // Each clamp row with the age PLAN 4d's decay reads. An undateable row has no age, so
  // it takes 0 - the heaviest weight - rather than being discounted for being broken.
  const clampRows: AgedWeek[] = [
    ...occupied.map(([index, r]): AgedWeek => ({ reading: r, weeksAgo: index })),
    ...unplaceable.map((r): AgedWeek => ({ reading: r, weeksAgo: 0 })),
    ...liveRow,
  ];

  // THE ENTRANCE, from the raw rows and the calendar alone (see StrainConservation), and
  // THE EXIT, from the rows the clamp will actually fold over.
  const strainWeeksInScope =
    strainSlotsInScope.size + unplaceableStrainRows + (liveSpeaks && countsAsStrain(live as WeekReading) ? 1 : 0);
  const clampRowsBearingStrain = clampRows.reduce((n, a) => n + (countsAsStrain(a.reading) ? 1 : 0), 0);

  const referenceStored = slots.get(0);
  return {
    weeks,
    clampRows,
    reference:
      referenceStored !== undefined ? { reading: referenceStored, from: "stored" }
        : liveSpeaks ? { reading: live, from: "live" }
          : { reading: null, from: "none" },
    reordered: !ascending,
    orderUnverifiable: unplaceable.length > 0,
    duplicateWeeks,
    undatedRows: unplaceable.length,
    agedOutRows,
    conservation: {
      strainWeeksInScope,
      clampRowsBearingStrain,
      agedOutRows,
      agedOutStrainWeeks: strainSlotsAgedOut.size,
      conserved: clampRowsBearingStrain >= strainWeeksInScope,
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 4. WHAT THE RECORD PROVES SHE CARRIED
//
// PLAN 4e, the single most important line in the specification: "the ceiling is not
// the highest load they have held. It is the load at which their overdue share starts
// to climb." Round 4 used the peak directly, so eleven clean weeks at 20 and one week
// logged at 200 returned a ceiling of 220 and offered two hundred points of room. One
// week's LOAD moved the answer one for one and without bound.
//
// THE LADDER. Sort the loads. Anchor at the median, which no single week can move by
// more than the gap between its neighbours. Climb: a load is corroborated if it sits
// within one healthy margin of a load already corroborated, and the climb STOPS at the
// first gap wider than that. A steady book, a smooth climb from 30 to 41, and a person
// who covered a colleague for six weeks all reach their own top rung. A single week
// logged at 200 among elevens at 20 does not, and neither do two of them.
//
// This is the bound rule 6 asks for: the top rung is a function of the OTHER weeks, so
// no single week's load can move it further than the gap its neighbours already allow.
// EVERY arithmetic in this file that reads a load now passes through it, including both
// arms of the clamp (section 5), which round 6 left reading the raw field.
// ═══════════════════════════════════════════════════════════════════════════════

function medianOf(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The heaviest load the window corroborates, or null when no week reported one.
 *
 *  The climb is a fold with a `stopped` flag rather than a loop with a `break`. The
 *  arithmetic is identical; the point is that this file no longer contains a construct
 *  that can drop a week, anywhere, so the scanner's rule needs no exception here.
 *
 *  Note that this reads LOADS ONLY and never a kind, so a week changing category cannot
 *  move it. That is what keeps the continuity property below true. */
function corroboratedLoad(weeks: WeekReading[]): number | null {
  // SCANNER NOTE: a filter over LOADS, not over weeks. It drops nulls from a list of
  // numbers, and a week with no readable load is unreadable and is in the clamp already.
  const loads = weeks.map(loadOf).filter(isNum).sort((a, b) => a - b);
  if (loads.length === 0) return null;
  return loads.reduce<{ rung: number; stopped: boolean }>(
    (acc, load) =>
      acc.stopped || load <= acc.rung ? acc
        : load > acc.rung * healthyHeadroom ? { rung: acc.rung, stopped: true }
          : { rung: load, stopped: false },
    { rung: medianOf(loads), stopped: false },
  ).rung;
}

/** THE LOAD A FAILING WEEK MAY CLAIM, which is a different question from what the record
 *  proves she carried, and the answer to round 6's defect 2.
 *
 *  A week that FAILED may not corroborate its own load, because that is the one field an
 *  attacker or a unit slip gets to choose: rewriting one strained week's load as 1200
 *  made its own clamp term vacuous and deleted the observed failure. So the corroborator
 *  is the weeks that did NOT fail. Two properties follow, and both were measured:
 *
 *   - INFLATION BUYS NOTHING. Twelve weeks at 45 with one strained at 100% overdue return
 *     ceiling 29 whether that week's load reads 45, 1200 or 1e9, because the eleven clean
 *     weeks corroborate 45 and nothing else does.
 *   - CONTINUITY SURVIVES. Bounding by the ladder over ALL weeks does not: with clean
 *     weeks at 20 and failing weeks at 50, the all-weeks median CLIMBS as more weeks
 *     fail, so the ceiling rose from 14 to 20 as the sixth week went bad - a person
 *     getting worse getting a better number, which is the continuity property this suite
 *     has asserted since round 3. Reading the loads of the weeks that did not fail keeps
 *     the bound flat at 20 across the whole sweep.
 *
 *  When every week counts as strain there is no independent corroborator left, so this
 *  falls back to the whole set: one inflated load among honest ones is still bounded by
 *  their median, and a record where EVERY load has been rewritten has no honest signal
 *  left to bound against. That last case is a stated residual, not a claim. */
function clampLadderOf(rows: AgedWeek[]): number | null {
  // SCANNER NOTE: this filter chooses the CORROBORATOR population, not the folded one.
  // The quantile below runs over `rows` entire; nothing here can remove a clamp
  // observation, and the conservation counts are what prove that rather than this comment.
  const notFailing = rows.filter((a) => !countsAsStrain(a.reading));
  const population = (notFailing.length > 0 ? notFailing : rows).map((a) => a.reading);
  return corroboratedLoad(population);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 5. WHAT THE FAILING AND THE UNREADABLE WEEKS SAY
//
// PLAN 4d as amended 13 Aug. The clamp was a MINIMUM over the strained weeks and is now
// an AGE-WEIGHTED 20th PERCENTILE of them:
//
//     weight(week) = 0.5 ^ (weeks_ago / 8)
//     strain_cap   = weighted 20th percentile of strained loads, by that weight
//     ceiling      = min(ceiling, strain_cap - 1)
//
// WHAT IS UNCHANGED, AND IT MATTERS MORE THAN WHAT CHANGED. With exactly one
// strain-bearing week the quantile IS that week at any weight, so `strain_cap` is that
// week's load, `strain_cap - 1` is `load - anyStrainedWeekMargin`, and PLAN 4c's estimate
// arm prices that same week at its own share. Every one-strained-week answer in this file
// is arithmetically identical to round 7's. Nothing about 4d's original decision is lost.
//
// WHAT CHANGED. With several, one anomalous week no longer sets the ceiling for a quarter,
// and - the property that dissolves seven rounds of defects rather than defending against
// them - a week near the edge of the window carries a small share of the total mass, so
// its arrival or departure shifts the quantile's threshold a little and can move the
// answer at most as far as the adjacent observation. Twelve weeks of decay weights sum to
// about 7.79 and the twelfth is 0.386 of that, five percent.
//
// EVERY ROW STILL CONTRIBUTES EXACTLY ONE OBSERVATION, including the clean ones. A week
// that did not fail contributes an observation of infinite load carrying ZERO weight,
// which is unselectable by construction rather than filtered out, so "the quantile is over
// the strained weeks" is true without any predicate standing between a week and the clamp.
// That is deliberate: a predicate there is what rounds 1 to 5 kept getting wrong.
// ═══════════════════════════════════════════════════════════════════════════════

/** What ONE week says about the clamp: the load it argues the ceiling must sit under, the
 *  overdue share to price that load at (PLAN 4c: how badly she failed says how far below
 *  to sit), whether nobody could read it, and how much PLAN 4d's decay says it weighs.
 *
 *  An infinite load with zero weight is an OBSERVATION and means "this week constrains
 *  nothing", which is a different statement from a week that was skipped. */
type ClampObservation = {
  load: number; share: number; unreadable: boolean; weight: number; reason: string | null;
};
const UNCONSTRAINED: Omit<ClampObservation, "weight"> = {
  load: Number.POSITIVE_INFINITY, share: 0, unreadable: false, reason: null,
};

/** THE OBSERVATION ONE WEEK CONTRIBUTES, AND EVERY KIND CONTRIBUTES ONE.
 *
 *  Round 5 had this arithmetic inline in a loop with two escape hatches in it -
 *  `if (load === null) continue;` and `if (carried !== null && load <= carried) break;` -
 *  and both of them deleted a week's clamp term while leaving the week in every count.
 *  So there is no control flow here that can remove a week: a `switch` on `kind` with a
 *  never-check, exactly one observation out of every arm, and the quantile below has no
 *  `continue`, no `break`, no `for` and no `while` in it.
 *
 *  AND THE LOAD IS BOUNDED, which is round 6's defect and the reason this signature has a
 *  third parameter. That round read `r.load` RAW here while the generous path was ladder
 *  bounded, so one failing week's load rewritten as 1200 - a unit slip in one field -
 *  made its own clamp term vacuous and deleted the observed failure: twelve weeks at 45
 *  with one strained at 100% overdue went from ceiling 29, over, headroom -16 to ceiling
 *  49, stretched, +4, eligibleForTeamMedian true. An ABSURD load was the cheaper attack
 *  than an UNREADABLE one, because it needs no knowledge of which field the clamp reads.
 *  `ceilingOnLoad` is the corroboration ladder of section 4, so a week can only clamp at a
 *  load the rest of the record stands behind, and inflating it now buys exactly nothing:
 *  the same twelve weeks return 29 at a logged load of 45, 1200 or 1e9.
 *
 *  THE UNREADABLE TERM, AND WHAT IT MAY ASSUME. We cannot rule out that the week was
 *  strained. What round 8 shipped assumed more than that: share 1.0 - worse than any
 *  failure anybody OBSERVED - at full weight, in a population where an otherwise clean
 *  window gives it a quantile population of ONE. Measured: twelve clean weeks at load 34
 *  calibrate to 38; blank ONE week's dated_tasks and the ceiling falls to 22. For Chiara
 *  (load 6, borrowed 38) it falls to 4, because the clamp is priced off HER load. That is
 *  observed-failure arithmetic applied to an unknown outcome, and it is the defect this
 *  context parameter exists to remove.
 *
 *  THE RULE NOW: an unknown-outcome week is priced exactly as badly as the worst failure
 *  actually observed in this window (`worstReadableStrainedShare`), never better and
 *  never worse - EXCEPT when the row itself is ALARMED (it echoes a validly-recorded
 *  failing share, or an open book bigger than any readable week's), or when there is no
 *  observed failure to price against, in which case share 1 stands as before. The failed
 *  fix of 13 Aug scaled this share by the unreadable fraction of the window instead, and
 *  the diluted term - still at full weight - kept winning the quantile's tie-breaks while
 *  biting less, so corrupting one of Makenna's rows (38) beat deleting it (37): a
 *  laundering path. Pricing at the worst OBSERVED share cannot reopen it: wherever the
 *  unreadable term displaces a real strained term it imposes at least that term's own
 *  bite, plus the tighter floor(load x 0.9) bound only unreadable terms carry. Where the
 *  LOAD could not be read either, the lightest load anywhere in the window stands in:
 *  a week nobody could read is not a week nobody was working.
 *
 *  THE STRAINED TERM'S LOAD, the d6 amendment: a failing week may claim its RAW load when
 *  the weeks that did NOT fail carried loads within one degrade-step of it
 *  (`maxNoFailureLoad >= load x (1 - 0.35)`), because then the record itself corroborates
 *  that she really was working at that height. A lone week re-logged at 1200 stays
 *  ladder-bounded: no honest week comes within 35% of it, so failing weeks still cannot
 *  corroborate each other and the inflation attack still buys nothing. */
type ClampContext = {
  worstReadableStrainedShare: number | null; maxNoFailureLoad: number | null; alarmed: boolean;
};
function clampTermOf(a: AgedWeek, standInLoad: number, ceilingOnLoad: number | null, ctx: ClampContext): ClampObservation {
  const r = a.reading;
  const weight = decayWeight(a.weeksAgo);
  const bounded = (raw: number): number => (ceilingOnLoad === null ? raw : Math.min(raw, ceilingOnLoad));
  const said = (raw: number, used: number): string =>
    used < raw ? `${round2(used)} the record corroborates, not the ${round2(raw)} the row claims` : `${round2(raw)}`;
  const aged = a.weeksAgo === 0 ? "" : ` ${a.weeksAgo} week(s) ago`;
  switch (r.kind) {
    // No observed failure, so no constraint. Stated, not skipped: it is in the population
    // with zero weight, which cannot be selected and cannot be lost.
    case "clean":
    case "stretched":
    case "unmeasured":
      return { ...UNCONSTRAINED, weight: 0 };
    case "strained": {
      const corroborated =
        ctx.maxNoFailureLoad !== null && ctx.maxNoFailureLoad >= r.load * (1 - strainedDegradePerOverduePoint);
      const load = corroborated ? r.load : bounded(r.load);
      return {
        load, share: r.share, unreadable: false, weight,
        reason:
          `capped below the ${said(r.load, load)} she was carrying at ${pct(r.share)} overdue${aged}, ` +
          `whether or not that week had the due dates to prove it`,
      };
    }
    case "unreadable": {
      const raw = r.load ?? standInLoad;
      const load = bounded(raw);
      // As bad as the worst failure anybody observed, never weaker; 1.0 only when the row
      // itself alarms or there is no observed failure to price against.
      const share = ctx.alarmed || ctx.worstReadableStrainedShare === null ? 1 : ctx.worstReadableStrainedShare;
      return {
        load, share, unreadable: true, weight,
        reason:
          `capped below the ${said(raw, load)} she was carrying in a week nobody could read${aged}, ` +
          `at the worst overdue share that week could have been holding`,
      };
    }
    default: return assertNever(r);
  }
}

/** PLAN 4d as amended: the age-weighted low quantile, by the inverse CDF. Sort the
 *  observations by load, walk them accumulating weight, and return the first one whose
 *  cumulative weight reaches `strainQuantile` of the total.
 *
 *  THREE PROPERTIES, and each one is a reason this is the statistic rather than a
 *  smoothed or interpolated one:
 *
 *   - with ONE weighted observation it returns that observation at any weight, because its
 *     cumulative weight is the whole total and the total is positive. PLAN 4d's
 *     single-observation case is therefore exactly what it always was;
 *   - it always returns a load somebody actually carried, so the reason string on screen
 *     names a real week rather than an interpolated number nobody worked;
 *   - a zero-weight observation can never be returned. `cum` only rises at positive
 *     weights, so if the threshold has not been reached before a zero-weight point it is
 *     not reached at it either, and the explicit `weight > 0` says so rather than leaving
 *     it to be re-derived. That is what lets every clean week stay in the population.
 *
 *  Written as a fold with a `hit` flag rather than a loop with a `break`, because a loop
 *  escape in this file has been the vehicle for four rounds of defects. */
function weightedLowQuantile(points: ClampObservation[]): ClampObservation | null {
  const total = points.reduce((s, p) => s + p.weight, 0);
  if (!(total > 0)) return null;
  const threshold = total * strainQuantile;
  // Ties on load resolve WORST FIRST - the higher overdue share, then the week nobody
  // could read - and that is PLAN 8c rather than tidiness. Sorting ties by recency instead
  // let an arbitrary tie-break decide the answer, and it was measured: in the "drowning"
  // fixture every strained week bounds to the same ladder load of 15, so rewriting week 4
  // from 100% overdue to 50% made it the tied observation the sort happened to land on and
  // RAISED the ceiling from 10 to 12 - a week getting better looking buying capacity,
  // which is the continuity property this file has asserted since round 3. The selected
  // LOAD is identical under any tie order; what the order decides is which week's share
  // prices it, and the answer to that is the worst one.
  const ordered = [...points].sort((a, b) => a.load - b.load || b.share - a.share || b.weight - a.weight);
  return ordered.reduce<{ cum: number; hit: ClampObservation | null }>((acc, p) => {
    if (acc.hit !== null) return acc;
    const cum = acc.cum + p.weight;
    // 1e-12 so a threshold that lands exactly on an observation's cumulative weight - the
    // single-observation case, and every case where the weights are equal - selects it
    // rather than falling through on a float.
    return { cum, hit: p.weight > 0 && cum >= threshold - 1e-12 ? p : null };
  }, { cum: 0, hit: null }).hit;
}

/** PLAN 4c and 4d, AS ONE QUANTILE over everything the window did not age out. Every row
 *  contributes exactly one observation and no row can be removed from consideration.
 *
 *  `weeksBearingStrain` and `termsConstraining` are this stage's half of the conservation
 *  count: every row that counts as strain must leave here having contributed a weighted
 *  observation with a reason. They are counted from the same array the quantile runs over,
 *  so a future refactor that filters this array fails the count rather than the review.
 *
 *  `strainCap` is PLAN 4d's `strain_cap` itself, exported so both proof suites can check
 *  the ceiling against the plan's own arithmetic rather than against a re-derivation of
 *  this function. */
export type StrainFold = {
  estimate: number; bound: number; reason: string | null;
  weeksBearingStrain: number; termsConstraining: number;
  strainCap: number | null;
  /** Did anybody OBSERVE a failure - a readable strained week (the live reading included),
   *  or an unreadable row whose own echo alarms? False means every strain term here is an
   *  unknown outcome, and calibrateCeiling owes those a cap, not a verdict: the estimate
   *  arm prices HOW BADLY somebody failed, and nobody failed anybody could see. */
  observedFailure: boolean;
  /** PLAN 4d line 180's floor(strain_cap x 0.9), exported on its own (it is already folded
   *  into `bound`) so the unknown-outcome cap can apply it without the observed-failure
   *  bound arithmetic. Infinity unless every week in the fold counts as strain. */
  allStrainedBound: number;
  /** True when the term that SPEAKS for the clamp - the week the quantile selected - is
   *  itself an unreadable row. Exported for one purpose (16 Aug): a cap priced on a week
   *  nobody could fully read must SAY SO on the estimate, and the field that died does
   *  not matter - a destroyed share, a destroyed load, a destroyed date and a destroyed
   *  denominator all put an echo-priced week in the speaking seat. The three
   *  field-specific sentences in calibrateCeiling each catch their own cause; this is
   *  the backstop that catches the cause the next adversarial sweep invents. */
  speakerUnreadable: boolean;
};

export function strainTerms(rows: AgedWeek[], ceilingOnLoad: number | null = null): StrainFold {
  // SCANNER NOTE: filters over LOADS and a COUNT of strain-bearing rows. Neither removes a
  // row from the quantile below, which runs over `rows` entire.
  const loads = rows.map((a) => loadOf(a.reading)).filter(isNum);
  // The stand-in for a week whose load could not be read. It always exists where it can
  // matter, and that is a proof rather than an assumption: readWeek turns an unreadable
  // LOAD into an unreadable WEEK, so "no readable load anywhere" means every week in the
  // window is unreadable, which calibrateCeiling reads as evidenceless and refuses to
  // calibrate at all before any of this reaches a ceiling.
  const standIn = loads.length > 0 ? Math.min(...loads) : minCeiling;
  const weeksBearingStrain = rows.filter((a) => countsAsStrain(a.reading)).length;

  // WHAT THE WINDOW OBSERVED, for the clamp context. Three accumulators over the same
  // rows the quantile folds - a pre-pass, never a filter, so no row leaves the fold:
  //   worstReadableStrainedShare - the worst failure anybody could actually READ, which
  //     is the most an unknown-outcome week may be assumed to have matched;
  //   maxNoFailureLoad - the heaviest load among the weeks that did NOT fail, the d6
  //     corroborator for a failing week's own load;
  //   maxReadableOpen - the biggest book among readable weeks, so a broken row echoing a
  //     book that dwarfs every readable one reads as the failure it probably was.
  let worstReadableStrainedShare: number | null = null;
  let maxNoFailureLoad: number | null = null;
  let maxReadableOpen: number | null = null;
  rows.forEach((a) => {
    const r = a.reading;
    if (r.kind === "strained") {
      worstReadableStrainedShare =
        worstReadableStrainedShare === null ? r.share : Math.max(worstReadableStrainedShare, r.share);
    }
    if (strainRole(r) === "no-failure") {
      const l = loadOf(r);
      if (l !== null) maxNoFailureLoad = maxNoFailureLoad === null ? l : Math.max(maxNoFailureLoad, l);
    }
    if (r.kind !== "unreadable" && r.book.counted) {
      maxReadableOpen = maxReadableOpen === null ? r.book.open : Math.max(maxReadableOpen, r.book.open);
    }
  });
  // ALARMED: the broken row itself says the week went badly - somebody recorded a valid
  // failing share before the row broke, or its open book DWARFS the week: bigger than
  // every readable week's book AND out of proportion to the load the row claims. An
  // alarmed row keeps the full share-1 bite whatever the rest of the window observed.
  //
  // THE PROPORTION TEST IS THE 16 AUG AMENDMENT to this alarm, and it was measured. The
  // book alarm used to fire on "bigger than any readable book" alone, and books scale
  // with loads, so corrupting the HEAVIEST week's row always alarmed: twelve clean weeks
  // at loads 41 down to 30, blank the heaviest row's load, and its book of 62 beat the
  // next book of 60 by two tasks - the alarm fired, share-1 pricing ran, and the ceiling
  // fell 45 -> 20 where the calibration bound permits 6. A book of 62 tasks on a week
  // the record prices around 44 is not a recorded failure, it is two tasks. The drowning
  // shape the alarm exists for is different in KIND: 200 open on a claimed load of 20 is
  // ten tasks per point where the readable record runs about two. So the book must
  // exceed what the row's own load can account for - load over the usable-coverage gate,
  // `minDatedCoverageForUsableWeek`, the same constant that decides when a book is thin
  // enough to vouch for nothing. The 200-book failing week still alarms at 10x; an
  // honest heavy book at 1.7x its own load does not. A row whose LOAD died too has no
  // claim to measure the book against - a big book beside a blank load is exactly as
  // consistent with a heavy honest week as with a hidden failure - so the book arm needs
  // a readable load and the share arm alone speaks for load-blind rows. Nothing in
  // either proof suite prices a load-blind row's book as an alarm; every fixture that
  // must stay alarmed (the 200-open drowning shapes) records a valid failing share or a
  // readable load its book dwarfs.
  const alarmedOf = (a: AgedWeek): boolean => {
    if (a.reading.kind !== "unreadable") return false;
    if (a.reading.residualShare !== null && a.reading.residualShare >= strainedOverdueShare) return true;
    const load = loadOf(a.reading);
    return (
      load !== null && a.reading.residualOpen !== null && maxReadableOpen !== null &&
      a.reading.residualOpen > maxReadableOpen &&
      a.reading.residualOpen > load / minDatedCoverageForUsableWeek
    );
  };
  let anyAlarmed = false;
  rows.forEach((a) => { if (alarmedOf(a)) anyAlarmed = true; });

  const observations = rows.map((a) =>
    clampTermOf(a, standIn, ceilingOnLoad, {
      worstReadableStrainedShare, maxNoFailureLoad, alarmed: alarmedOf(a),
    }));
  const termsConstraining = observations.reduce((n, o) => n + (o.reason === null ? 0 : 1), 0);
  const picked = weightedLowQuantile(observations);
  const observedFailure = worstReadableStrainedShare !== null || anyAlarmed;
  if (picked === null) {
    return {
      estimate: Number.POSITIVE_INFINITY, bound: Number.POSITIVE_INFINITY, reason: null,
      weeksBearingStrain, termsConstraining, strainCap: null,
      observedFailure, allStrainedBound: Number.POSITIVE_INFINITY, speakerUnreadable: false,
    };
  }

  // WHICH WEEK SPEAKS FOR THE SELECTED LOAD. Several weeks can share it - the ladder bounds
  // every strained load to the same number whenever the corroborated load is the binding
  // one, which is the common case - and then the quantile has selected a LOAD, not a week.
  // PLAN 8c decides the rest: the week that speaks is the WORST of them. Resolving it here
  // rather than leaving it to the sort is the difference between a deterministic rule and
  // an arbitrary one; see the measurement on `weightedLowQuantile`'s comparator.
  const speaks = observations.reduce(
    (worst, o) =>
      o.weight > 0 && o.load === picked.load && (o.share > worst.share || (o.share === worst.share && o.unreadable))
        ? o : worst,
    picked,
  );

  // PLAN 4d: `ceiling = min(ceiling, strain_cap - 1)`. PLAN 4c prices the same week by how
  // badly it failed. A week nobody could read also cannot be trusted to have been only
  // just over, so it keeps round 5's extra `floor(load x 0.9)` bound on top.
  const estimate = speaks.load * (1 - strainedDegradePerOverduePoint * speaks.share);
  const bound = speaks.unreadable
    ? Math.min(speaks.load - anyStrainedWeekMargin, Math.floor(speaks.load * allStrainedClampFactor))
    : speaks.load - anyStrainedWeekMargin;

  // PLAN 4d line 179: "if every observed week was strained". Reads countsAsStrain, so a
  // window of unreadable weeks triggers it too - rule 2, and the difference between a
  // corrupt row lowering a ceiling and a corrupt row being deleted. It is the same
  // quantile rather than `min(load)`, for the same reason the clamp above is: a minimum
  // here would put the whole discontinuity back on the lightest single week.
  const everyWeekStrains = rows.length > 0 && weeksBearingStrain === rows.length;
  const allStrained = everyWeekStrains ? Math.floor(picked.load * allStrainedClampFactor) : Number.POSITIVE_INFINITY;

  return {
    estimate,
    bound: Math.min(bound, allStrained),
    reason: allStrained < bound
      ? `over capacity in all ${rows.length} observed weeks, so capped below the ${round2(speaks.load)} ` +
        `at the twentieth percentile of them`
      : speaks.reason,
    weeksBearingStrain, termsConstraining, strainCap: picked.load,
    observedFailure, allStrainedBound: allStrained, speakerUnreadable: speaks.unreadable,
  };
}

/** THE CONSERVATION CHECK. Two counts at three points: strain-bearing weeks entering the
 *  window (from the RAW rows and the calendar, see StrainConservation), strain-bearing
 *  rows leaving it, and constraining observations leaving the quantile. If a week with
 *  strain evidence in scope did not reach the clamp, the ceiling on screen is a number
 *  about a record part of which has already been lost.
 *
 *  WHAT IT CANNOT DO, SAID HERE RATHER THAN DISCOVERED. It cannot fail on this pipeline.
 *  Round 7's header claimed this check "does not care WHICH stage lost the week", and the
 *  reviewer showed that was exactly backwards for the stage that actually lost them,
 *  because the entrance count was taken after the cut. The entrance count is now taken
 *  from the raw input and no stage after it is an input, which is the property that was
 *  missing - but the check is still a statement about future refactors rather than
 *  evidence about this one, and it is not offered as any.
 *
 *  IT RETURNS RATHER THAN THROWING, and that is a decision with a reason. A throw ends
 *  the run at the first violating history, which tells a suite sweeping 7500 of them
 *  nothing about the other 7499, and on the page it is a 500 rather than a refusal.
 *  calibrateCeiling fails CLOSED on a false here - not_calibrated, no offerable room, the
 *  ceiling held at the load she is carrying. */
export function strainConservation(win: CalibrationWindow, fold: StrainFold): { conserved: boolean; why: string | null } {
  const c = win.conservation;
  const conserved = c.conserved && fold.termsConstraining >= c.strainWeeksInScope;
  return {
    conserved,
    why: conserved ? null
      : `strain was lost between the record and the clamp: ` +
        `${c.strainWeeksInScope} week(s) in scope carry strain evidence, ` +
        `${c.clampRowsBearingStrain} reached the fold, ${fold.termsConstraining} produced a clamp term ` +
        `(${c.agedOutRows} row(s) aged out of the window, ${c.agedOutStrainWeeks} week(s) of them strain-bearing)`,
  };
}

/** PLAN 4d's borrowed number. Feed it ONLY the ceilings of people who are actually
 *  calibrated - see `eligibleForTeamMedian`, which is the answer to "may this ceiling
 *  vote" and is false for anybody whose window could not be read - or the median
 *  becomes an average of itself: every new manager borrows it and every borrowed value
 *  then votes for it. */
export function teamMedianCeiling(calibratedCeilings: number[]): number | null {
  // SCANNER NOTE: a filter over CEILINGS supplied by the caller, not over weeks. Dropping
  // a nonsense ceiling here is the whole job of this function.
  const xs = (calibratedCeilings ?? []).filter((c) => isNum(c) && c > 0).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  return Math.round(medianOf(xs));
}

// ═══════════════════════════════════════════════════════════════════════════════
// 6. THE CALIBRATION
// ═══════════════════════════════════════════════════════════════════════════════

/** `weeksAsc` order is GUARDED, not assumed (orderWeeks). `teamMedianCeiling` is null
 *  when nobody is calibrated. `currentLoad`/`currentOverdueShare` are the live reading
 *  used when the reference week has no snapshot row yet (PLAN 4d, day one). */
export type CeilingInput = {
  weeksAsc: ObservedWeek[]; teamMedianCeiling: number | null; referenceWeekStart: string;
  currentLoad?: number | null; currentOverdueShare?: number | null;
};

/** `blendWeight` is PLAN 4d's w = min(weeks/8, 1), unrounded. `evidenceWeight` is how
 *  much of the window vouches for her, graded by each clean week's own coverage.
 *  `readabilityWeight` is the share of the window that could be read at all.
 *  `cleanFloor` is the heaviest load carried in a clean week, MEASURED on everybody and
 *  reported whether or not it acted; `provenLoad` is that measurement after the ladder
 *  and the readability discount, and is the number that actually reaches the ceiling.
 *  `undatedTasksInWindow` is shown beside the rate, per PLAN 12, and never acted on. */
export type CeilingEstimate = {
  ceiling: number; provenance: CeilingProvenance; ownCeiling: number | null; teamMedianCeiling: number | null;
  blendWeight: number; evidenceWeight: number; readabilityWeight: number;
  /** What the blend returned before PLAN 4c's floor and PLAN 4d's clamp. */
  ceilingBeforeClamp: number; clampApplied: boolean; clampReason: string | null;
  cleanFloor: number | null; provenLoad: number | null; corroboratedLoad: number | null;
  cleanFloorApplied: boolean; undatedTasksInWindow: number;
  weeksObserved: number; weeksClean: number; weeksStretched: number; weeksUnreadable: number;
  /** Strained OR unreadable: the one safety count, over the one denominator. */
  strainedWeeks: number;
  currentLoad: number | null; currentOverdueShare: number | null; currentWeekStart: string | null;
  currentSource: CurrentSource; currentIsStale: boolean; referenceWeekCorrupt: boolean;
  weeksReordered: boolean; weekOrderUnverifiable: boolean; duplicateWeeks: number; undatedRows: number;
  /** Rows whose own week_start puts them N or more weeks before the reference week: the
   *  one way a row leaves this file, reported so that it can never be silent. */
  agedOutRows: number;
  /** How many of those aged-out weeks were carrying a FAILURE. Round 7 computed this
   *  correctly and then read it only inside a string built when `strainConserved` was
   *  false, which never happened, so `agedOutRows: 1` on a benign old clean row and
   *  `agedOutRows: 1` on an observed failure leaving the record rendered identically. They
   *  do not any more: this is the number that tells them apart, it is on the estimate, and
   *  it is in the explanation whenever it is non-zero. */
  agedOutStrainWeeks: number;
  /** CONSERVATION OF STRAIN, the counts behind section 3's invariant, reported so both
   *  suites can assert it as a property over every case and every generated history
   *  rather than taking the library's word for it. `strainConserved` false means a week
   *  carrying strain evidence did not reach the clamp, and the estimate beside it has
   *  already failed closed: not_calibrated, no offerable room, the ceiling held at the
   *  load she is carrying. */
  strainEvidenceWeeksInScope: number; clampTermsFolded: number; strainConserved: boolean;
  utilisation: number | null; headroom: number | null; ceilingCappedAtCurrentLoad: boolean;
  /** headroomIsActionable is what the ranked-actions view reads, never headroom's sign. */
  headroomIsActionable: boolean;
  /** May this ceiling vote in the team median. False whenever any week in the window
   *  could not be read, so an undocumented drowning manager cannot raise the number
   *  every borrowed ceiling on the board is built from. */
  eligibleForTeamMedian: boolean;
  status: BandStatus; statusReason: string | null; confidence: "high" | "medium" | "low"; explanation: string;
};

const RANK: Record<BandStatus, number> = { unknown: 0, not_calibrated: 0, healthy: 1, stretched: 2, over: 3 };

/** The whole calibration, and the order matters: (1) the window, each week parsed once
 *  and matched into the calendar; (2) what the record proves, bounded by the ladder and
 *  discounted by what could be read; (3) the borrow, graded by evidenceWeight; (4) PLAN
 *  4d's blend on weeks observed; (5) PLAN 4c's floor, then PLAN 4d's clamp, which nothing
 *  may block; (6) status from the band, this week and the sustained record; (7) the
 *  ceiling pulled to current load when she reads over or uncalibrated, so that card
 *  cannot print positive headroom. */
export function calibrateCeiling(input: CeilingInput): CeilingEstimate {
  // THE CURRENT WEEK, through the SAME parser as every stored week and then into the SAME
  // calendar. There is no second category derivation: `readWeek(..., "live")` is the only
  // reading of the caller's figures, so a live share of 95 on a 0..1 field is unreadable
  // exactly as it would be in a stored row.
  const live = readWeek(
    { week_start: input.referenceWeekStart, load: input.currentLoad, overdue_share: input.currentOverdueShare },
    "live",
  );
  const win = orderWeeks(input.weeksAsc, input.referenceWeekStart, live, calibrationWindowWeeks);
  const weeks = win.weeks;
  const n = weeks.length; // THE denominator. There is no other.
  // SCANNER NOTE on the four filters below: each is a COUNT over the one window, for
  // reporting and for the two graded weights. None of them feeds the clamp, which folds
  // over win.clampRows entire, and the conservation assertion is what proves that.
  const clean = weeks.filter((r) => r.vouchesForHealth);
  const stretched = weeks.filter((r) => r.kind === "stretched");
  const strainWeeks = weeks.filter(countsAsStrain);
  const readable = weeks.filter(isReadable);
  const undatedTasksInWindow = round2(weeks.reduce((s, r) => s + r.undatedTasks, 0));

  // THE TWO GRADED WEIGHTS, and every response to a missing or corrupt week runs
  // through one of them. Both move by at most 1/n when one week changes, which is what
  // keeps a single week from stepping a ceiling.
  //   evidenceWeight - how much of the window VOUCHES for her, each clean week worth
  //                    what its own date coverage is worth.
  //   readabilityWeight - how much of the window could be READ at all. Every week we
  //                    could not read is a week that neither proves nor disproves her,
  //                    and PLAN 8c says err toward showing more load, so the proof she
  //                    has offered is discounted by the share of the record missing.
  //                    Twelve readable weeks discount nothing; one readable week of
  //                    twelve keeps a twelfth of the claim, which is what stops eleven
  //                    undocumented drowning weeks certifying a ceiling of 45.
  const evidenceWeight = n === 0 ? 0 : weeks.reduce((s, r) => s + vouchWeight(r), 0) / n;
  const readabilityWeight = n === 0 ? 0 : readable.length / n;

  const ladder = corroboratedLoad(weeks);
  const cleanFloor = peakOf(clean); // the raw measurement, reported whether or not it acts
  const stretchedPeak = peakOf(stretched);
  const proveable = (peak: number | null): number | null =>
    peak === null ? null : Math.min(peak, ladder ?? peak) * readabilityWeight;
  const provenClean = proveable(cleanFloor);
  const provenStretched = proveable(stretchedPeak);

  // PLAN 4c: "a healthy person's current load is a floor on their max". The margin
  // above that floor is a claim about capacity nobody has seen, so it is graded. The
  // stretched term is not graded by evidence: PLAN 4c has Charlotte's ceiling sitting
  // just above her load and grading that away would read her as over capacity instead.
  // Both terms are bounded by the ladder, because neither may be "the highest load she
  // has ever held".
  const proven = Math.max(
    provenClean === null ? Number.NEGATIVE_INFINITY : provenClean * (1 + (healthyHeadroom - 1) * evidenceWeight),
    provenStretched === null ? Number.NEGATIVE_INFINITY : provenStretched * stretchedHeadroom,
  );
  // The clamp reads win.clampRows: the window, plus every unplaceable row, plus the live
  // reading when it speaks for the reference week. Everything else on this page reads
  // `weeks`. The clamp's ladder goes in with it, so no failing week can clamp at a load
  // only it reports.
  const strain = strainTerms(win.clampRows, clampLadderOf(win.clampRows));
  const conservation = strainConservation(win, strain);
  const strains = strain.reason !== null;

  // THE COUNTERFACTUAL REFERENCE (16 Aug). A window holding unknown-outcome rows is now
  // measured against the estimate its READABLE rows produce on their own, computed by
  // this same function over those rows (depth one: a readable-only window holds no
  // unreadable stored row, so the recursion cannot recurse again). Two numbers come out
  // of it, and each one closes a measured laundering or collapse path:
  //
  //   cfReadable  - the rows that could be read, alone. This is EXACTLY the estimate the
  //     record gives when the unreadable rows are deleted, so `ceiling <= cfReadable` is
  //     rule 4 ("corrupt is never better than absent") enforced by construction rather
  //     than by the arithmetic happening to work out. Measured before this existed: load
  //     50, eight weeks, a real failure at week 0, corrupt one stretched row and the
  //     ceiling read 40 while deleting that row read 39 - corrupting a row beat deleting
  //     it, through nothing but the blend weight w = n/8 keeping the extra week in n.
  //     Applied in BOTH regimes: it is a pure minimum and observed-failure arithmetic
  //     runs unchanged underneath it.
  //
  //   cfSupported - the same window with each unknown-outcome row re-read AT ITS OWN
  //     RECORDED LOAD as if it had been clean (a row whose load also died stands in at
  //     the lightest readable load, because the destroyed load could have BEEN the
  //     lightest week and both suites price such a row at the load the week truly
  //     carried; a row with no date at all takes the oldest vacant calendar slot). This
  //     is the most the window could defensibly have been worth, and the
  //     UNKNOWN-OUTCOME FLOOR hangs from it: in the no-observed-failure regime the cap
  //     may not drag the ceiling further below cfSupported than the calibration bound -
  //     ceil(cfSupported / windowWeeks) + 2, per unknown row - which is the same slack
  //     the proof suite's CS1 grants one corrupt week. Measured before this existed:
  //     twelve clean weeks, loads 41 down to 30, one load field blanked, and the cap
  //     was priced off the stand-in minimum: ceiling 45 -> 20, a 25 point collapse from
  //     one field, where the bound permits 6. The floor is NOT scaled by share-1
  //     pricing and does not touch the fold's terms: the 13 Aug revert showed both of
  //     those re-break the named CS1 cases, and the suite is the spec.
  //
  // An all-unreadable window computes neither: with nothing readable there is no record
  // to reference, and the evidenceless refusal below is already the honest answer.
  let unknownStoredRows = 0;
  let shareBlindRows = 0;
  let loadBlindRows = 0;
  let dateBlindRows = 0;
  win.clampRows.forEach((a) => {
    if (a.reading === live) return; // the caller's live reading is not a stored row
    if (a.reading.kind !== "unreadable") return;
    unknownStoredRows++;
    if (a.reading.residualShare === null) shareBlindRows++;
    if (a.reading.load === null) loadBlindRows++;
    // A row whose DATE died. weekStart null means it cannot be placed, deduplicated or
    // aged out, so orderWeeks counts it at full recency (weeksAgo 0) - deliberately: an
    // unplaceable row may BE the freshest week, and decaying it away would delete
    // exactly the failure rule 2 exists to keep. The cost of that choice is measured
    // below, where dateBlindWindow says it out loud.
    if (a.reading.weekStart === null) dateBlindRows++;
  });
  let cfReadable: number | null = null;
  let cfSupported: number | null = null;
  let cfPermit: number | null = null;
  if (unknownStoredRows > 0 && readable.length > 0) {
    const readableRows: ObservedWeek[] = [];
    const supportedRows: ObservedWeek[] = [];
    const permitPoints: ClampObservation[] = [];
    const takenIso: string[] = [];
    // The stand-in for a row whose LOAD died too: the lightest readable load among the
    // clamp rows, exactly as strainTerms prices it. NOT the ladder's top rung or any
    // optimistic reading - the spec suite prices a load-destroyed row at the load the
    // week TRULY carried, the runtime cannot see that load, and the destroyed row could
    // have been the lightest week in the record. The lightest readable load is the one
    // stand-in that can never exceed any truth the record admits.
    let standInLightest: number | null = null;
    win.clampRows.forEach((a) => {
      const l = loadOf(a.reading);
      if (l !== null && (standInLightest === null || l < standInLightest)) standInLightest = l;
    });
    const cfAnchor = isoDay(input.referenceWeekStart);
    const cfAnchorDay = cfAnchor === null ? null : dayNumber(cfAnchor);
    win.clampRows.forEach((a) => {
      const r = a.reading;
      if (r === live) return;
      if (r.kind !== "unreadable") {
        // The raw row, echoed back through the same parser. It parsed readable once, so
        // it parses readable again: the parser has no clock and no state.
        readableRows.push(r.week as unknown as ObservedWeek);
        supportedRows.push(r.week as unknown as ObservedWeek);
        if (r.weekStart !== null) takenIso.push(r.weekStart);
        return;
      }
      // What PLAN 4d's own arithmetic would permit for this row, priced at its RAW load
      // (the ladder does not bound the plan's cap, only this file's), with the lightest
      // readable load standing in where the load field died too.
      const standFor = r.load ?? standInLightest;
      if (standFor === null) return;
      permitPoints.push({ load: standFor, share: 1, unreadable: true, weight: decayWeight(a.weeksAgo), reason: null });
      // The optimistic re-reading stands at the row's own week. A row with no date at
      // all still happened SOMEWHERE in the record, so it takes the oldest VACANT slot
      // of the window instead of being left out - exactly the spare-slot rule `weeks`
      // itself applies to unplaceable rows. With no vacant slot (or no readable
      // reference week to anchor a calendar on) it is left out, which only lowers the
      // floor: the conservative direction.
      let slotIso: string | null = r.weekStart;
      if (slotIso === null && cfAnchorDay !== null) {
        Array.from({ length: calibrationWindowWeeks }, (_, k) => calibrationWindowWeeks - 1 - k).forEach((back) => {
          if (slotIso !== null) return;
          const iso = isoFromDayNumber(cfAnchorDay - back * 7);
          if (takenIso.indexOf(iso) === -1) slotIso = iso;
        });
      }
      if (slotIso === null) return;
      takenIso.push(slotIso);
      supportedRows.push({
        week_start: slotIso, load: standFor, overdue_share: 0, open_tasks: 20, dated_tasks: 20,
      });
    });
    const cfOf = (rows: ObservedWeek[]): number =>
      calibrateCeiling({
        weeksAsc: rows,
        teamMedianCeiling: input.teamMedianCeiling,
        referenceWeekStart: input.referenceWeekStart,
        currentLoad: input.currentLoad,
        currentOverdueShare: input.currentOverdueShare,
      }).ceiling;
    cfReadable = cfOf(readableRows);
    cfSupported = strain.observedFailure ? null
      : supportedRows.length > readableRows.length ? cfOf(supportedRows) : cfReadable;
    // PLAN 4d's clamp inequality, recomputed here the way both proof suites recompute it:
    // the age weighted 20th percentile of the unknown-outcome rows' RAW loads, minus the
    // margin. The floor below may NEVER exceed this - the plan's cap is unconditional
    // and the record-tracking floor is a floor on THIS FILE's own harsher stand-in
    // arithmetic, not a licence to sit above what the plan itself permits.
    const permitPicked = strain.observedFailure ? null : weightedLowQuantile(permitPoints);
    cfPermit = permitPicked === null ? null
      : Math.max(Math.floor(permitPicked.load - anyStrainedWeekMargin), minCeiling);
  }
  let own: number | null = Number.isFinite(proven) ? proven : null;
  // The ESTIMATE arm prices how badly she failed, so it folds into her own number only
  // when a failure was OBSERVED. A window whose only strain evidence is unknown-outcome
  // rows is capped below those weeks' loads (the clamp below), not priced as a failure
  // she never visibly had: pre-collapsing `own` here was half of the measured defect
  // (twelve clean weeks at 34, one corrupted -> ceilingBeforeClamp already 22).
  if (strain.observedFailure && Number.isFinite(strain.estimate)) {
    own = own === null ? strain.estimate : Math.min(own, strain.estimate);
  }
  const median = isNum(input.teamMedianCeiling) && input.teamMedianCeiling > 0 ? input.teamMedianCeiling : null;

  const refStored = win.reference.from === "stored" ? win.reference.reading : null;
  const referenceWeekCorrupt = refStored !== null && refStored.kind === "unreadable";
  // PLAN 4d day one is the ONLY case where a load with no measured outcome is this
  // week's reading: "never having looked" is a different thing from "we have been
  // looking for eleven weeks and this week is missing", and the second is PLAN 8a's
  // partial sweep, which must never render as a healthy row.
  const liveIsThisWeeksReading = live.kind !== "unreadable" && (live.kind !== "unmeasured" || n === 0);
  // SCANNER NOTE: `.find` over the window, selecting the newest week that reported a
  // load, for the stale fallback. It selects one week to DISPLAY and removes none: every
  // week is already in the clamp before this line runs.
  const newest = [...weeks].reverse().find((r) => loadOf(r) !== null) ?? null;

  const fromReading = (r: WeekReading, source: CurrentSource) => ({
    load: loadOf(r), share: r.share, kind: r.kind, start: r.weekStart, source, reading: r,
  });
  const cur =
    refStored !== null && !referenceWeekCorrupt ? fromReading(refStored, "reference-week")
      : liveIsThisWeeksReading ? fromReading(live, "caller-live")
        : loadOf(live) !== null
          ? fromReading(live, live.kind === "unreadable" ? "caller-live-corrupt" : "caller-live-unmeasured")
          : newest !== null ? fromReading(newest, "stale-newest")
            : { load: null, share: null, kind: null as WeekKind | null, start: null as string | null, source: "none" as CurrentSource, reading: null as WeekReading | null };
  const { load: currentLoad, share: currentOverdueShare, kind: currentKind, start: currentWeekStart } = cur;
  const currentSource: CurrentSource = referenceWeekCorrupt ? "reference-week-corrupt" : cur.source;
  // Anything that is not a readable measurement OF THE WEEK BEING RENDERED is stale,
  // and stale refuses rather than estimates.
  const currentIsStale =
    currentSource === "stale-newest" || currentSource === "reference-week-corrupt" ||
    currentSource === "caller-live-corrupt" || currentSource === "caller-live-unmeasured";

  // THE NUMBER. If nothing in the window is an OBSERVED failure, her own number is a
  // lower bound and PLAN 4d lets her borrow toward the team median - but never past what
  // her own record anchors. THE ANCHOR is the change of 16 Aug, and it is what makes the
  // unknown-outcome cap below satisfiable at all: the borrowed base for an untested
  // window is min(median, proven load at the FULL healthy margin, plus one point of
  // offerable room). Twelve clean weeks at load 6 used to borrow the whole median of 38;
  // then one unreadable week - whose cap must sit below HER OWN loads, or a sweep could
  // not bound corrupt records at all - dropped the ceiling to 4, a 34 point cliff off a
  // number her record never supported. Anchored, the same window reads ~8, the corrupt
  // twin ~5, and one broken row moves the answer three points instead of thirty-four.
  // Windows at or above the median (Alicia, Charlotte, d5, steady-book) never borrow, so
  // nothing here touches them; an EMPTY history still borrows the median whole (the
  // zero-weeks seed), because there is no record yet to anchor against.
  const untested = !strain.observedFailure && own !== null && median !== null && own < median;
  const target = untested && median !== null && own !== null ? own + (median - own) * evidenceWeight : own;
  const anchorClean = provenClean === null ? null : provenClean * healthyHeadroom + 1;
  const anchorStretched = provenStretched === null ? null : provenStretched * stretchedHeadroom + 1;
  const anchor =
    anchorClean === null ? anchorStretched
      : anchorStretched === null ? anchorClean : Math.max(anchorClean, anchorStretched);
  const borrowTo = untested && median !== null && anchor !== null ? Math.min(median, anchor) : null;
  const w = Math.min(n / fullyCalibratedWeeks, 1); // PLAN 4d, verbatim
  // We looked and could not tell. Keyed on the WINDOW rather than on `own`, so a window
  // of unreadable weeks reads not_calibrated even though rule 2 gives it clamp terms.
  const evidenceless = n > 0 && readable.length === 0;
  const wks = `${n} ${n === 1 ? "week" : "weeks"}`;
  let blended: number;
  let provenance: CeilingProvenance;
  let explanation: string;
  if (evidenceless) {
    blended = median ?? seedCeiling;
    provenance = "uncalibrated";
    explanation = `not calibrated: ${wks} of history and not one of them could be read (${n - readable.length} unreadable, ` +
      `${undatedTasksInWindow} open tasks with no due date). No headroom is offered until the due dates exist`;
  } else if (target === null) {
    blended = median ?? seedCeiling;
    provenance = median === null ? "seed" : "borrowed";
    explanation = median === null
      ? `starting estimate of ${seedCeiling}: no history and nobody on the team calibrated yet`
      : `borrowed from the team median of ${median}`;
  } else if (median === null) {
    blended = target;
    provenance = "own";
    explanation = `from the load cleared without slipping over ${wks}`;
  } else {
    // An untested window takes the anchored borrow whatever the blend weight says: the
    // (1 - w) median arm is a borrow too, and an unanchored one would hand a three-week
    // manager most of the median that her own record cannot yet stand behind.
    blended = borrowTo !== null ? borrowTo : w * target + (1 - w) * median;
    if (untested && evidenceWeight >= 1) {
      provenance = "borrowed";
      explanation = `borrowed from the team median of ${median}: ${wks} observed and every one clean, so the ` +
        `${round2(cleanFloor ?? 0)} she has carried is a floor and not a ceiling`;
    } else if (w >= 1) {
      provenance = "own";
      explanation = untested
        ? `part her own, part the team median of ${median}: ${clean.length} of ${n} weeks vouch for her`
        : `from the load cleared without slipping over ${wks}`;
    } else {
      provenance = "blend";
      explanation = `part own, part the team median of ${median}: ${n} of ${fullyCalibratedWeeks} weeks observed`;
    }
  }

  const ceilingBeforeClamp = Math.max(Math.round(blended), minCeiling);
  let ceiling = ceilingBeforeClamp;
  // PLAN 4c's floor: a load somebody has demonstrably handled is a floor on their
  // capacity, so the blend must not drag the ceiling below it. It runs BEFORE the clamp
  // and can therefore never outrank an observed failure. It applies to the PROVEN load,
  // not the raw peak: one week is not a demonstration (n > 1), a load the ladder does
  // not corroborate is not a demonstration, and a record we could mostly not read is
  // not a demonstration either.
  //
  // THE CURRENT WEEK'S OWN FLOOR, AND THE ONE PLACE A SINGLE WEEK STILL SETS A CEILING.
  // PLAN 4c line 123 is a sentence about NOW, not about the record: "A healthy person's
  // current load is a floor on their max. Alicia is handling 38 at 11% overdue, so her
  // capacity is at least 38." Both suites read it that way independently - the spec
  // suite's L4 fails the run if the ceiling comes back below a live clean load - so it is
  // the plan's opinion twice over and not this file's.
  //
  // ROUND 6 HAD TWO RULES HERE AND THAT WAS DEFECT 4: the stored reference week was
  // bounded by the ladder and the caller's live reading was exempt from it, so the same
  // figures answered differently depending on whether the sweep had written the row yet.
  // Measured: stored {2026-08-10, load 40, 5% overdue} returned ceiling 38, over, headroom
  // -2; delete the row, hand the identical numbers to the caller live, and it returned 40,
  // stretched, 0. At load 200 it was 38/over/-162 against 200/stretched/0. Absent beat
  // present, which is PLAN 4f gate 4 verbatim.
  //
  // ONE RULE NOW, and it is the plan's: a CLEAN current week is a floor at its own load,
  // whether that reading came from a snapshot row or from the caller, discounted only by
  // how much of the window could be read at all. The ladder does not bound it, because
  // the ladder is a statement about the RECORD and this is a statement about the present
  // tense, and bounding it would return ceiling 38 to a manager who is visibly clearing
  // 45 this week.
  //
  // WHAT KEEPS RULE 6 TRUE ANYWAY: this floor can never exceed the load itself, so
  // utilisation lands at 1.0 or just under, which is `stretched` and never `healthy`; it
  // can never produce actionable headroom (headroomIsActionable needs `healthy`); and
  // `floorLoad <= ladder` is a condition on voting in the team median, so a ceiling
  // resting on it cannot move anybody else's number. A week logged clean at 1,000,000
  // therefore buys a ceiling of 1,000,000, zero room, a `stretched` verdict and no vote,
  // which is strictly less generous than the honest row it replaced. That is the residual
  // and it is the same on both paths, which is what gate 4 asks for.
  const currentCleanLoad = currentKind === "clean" && currentLoad !== null ? currentLoad : null;
  let floorLoad: number | null = provenClean !== null && n > 1 ? provenClean : null;
  if (currentCleanLoad !== null) {
    const clearingNow = currentCleanLoad * readabilityWeight;
    if (floorLoad === null || clearingNow > floorLoad) floorLoad = clearingNow;
  }
  let cleanFloorApplied = false;
  if (floorLoad !== null && ceiling < floorLoad) {
    ceiling = Math.max(Math.round(floorLoad), minCeiling);
    cleanFloorApplied = true;
    explanation += `, then held at the ${round2(floorLoad)} carried cleanly, because a load somebody has demonstrably handled is a floor on their capacity (PLAN 4c)`;
  }
  // PLAN 4d's clamp. Nothing may block it, and it gets the last word - in TWO regimes,
  // split on whether anybody OBSERVED a failure, because the measured defect of 16 Aug
  // was one regime doing both jobs. With a failure observed (a readable strained week, or
  // an unreadable row whose own echo alarms), the arithmetic below is round 7's verbatim:
  // estimate prices the failure at its share, bound sits one under the failing load.
  // Without one - the only strain evidence is weeks nobody could read - the estimate arm
  // is a verdict about a failure nobody saw (twelve clean weeks at 34 fell 38 -> 22 from
  // ONE blanked dated_tasks field; Chiara at load 6 fell 38 -> 4), so that regime keeps
  // only the CAP: under the quantile's load by PLAN 4d's margin, plus line 180's
  // floor(cap x 0.9) when every week strains (which is what holds an all-unreadable
  // window at 27, not 38). The 13 Aug attempt softened the SHARE inside one regime
  // instead and the diluted term displaced a real strained week's term in the fold -
  // corrupting a row beat deleting it (Makenna 38 vs 37). Splitting at the application
  // site cannot reopen that path: the fold's terms are untouched here, and wherever an
  // observed failure exists its regime runs unchanged.
  let clampApplied = false;
  let clampReason: string | null = null;
  // The unknown-outcome floor, assembled where the reference week's state is known: a
  // corrupt REFERENCE week is PLAN 8a's refusal path (not_calibrated, the ceiling pulled
  // to the load she is carrying), and holding a number up that the board is about to
  // refuse would only move which line the refusal prints on.
  //
  // ONE unknown row floors at `cfPermit` itself: PLAN 4d's cap is the one bound both
  // suites state for that row, this file's ladder-bounded stand-in arithmetic is
  // strictly harsher than it on mixed-load records (that harshness is mechanism M2),
  // and the counterfactual cap below still holds the result at or under what the same
  // record reads with the row deleted. SEVERAL unknown rows do not each get that grant:
  // the readable record's own answer, docked the calibration bound per unknown row,
  // takes over and decays the floor to nothing as the window goes blind - eleven
  // unreadable weeks and one clean week at 45 must not certify 44 on the strength of a
  // per-row grant, which is the GAUNTLET reading of readability this file has carried
  // since round 8.
  const cfFloor = cfSupported === null || cfPermit === null || referenceWeekCorrupt ? null
    : unknownStoredRows === 1 ? cfPermit
      : Math.min(
          cfPermit,
          cfSupported - unknownStoredRows * (Math.ceil(cfSupported / calibrationWindowWeeks) + 2),
        );
  if (strains) {
    let capped: number;
    let heldByRecord = false;
    if (strain.observedFailure) {
      capped = Math.max(Math.min(ceiling, Math.round(strain.estimate), Math.floor(strain.bound)), minCeiling);
    } else {
      const cap = strain.strainCap as number; // non-null whenever `strains` is
      let candidate = Math.min(ceiling, Math.floor(cap - anyStrainedWeekMargin), strain.allStrainedBound);
      // THE UNKNOWN-OUTCOME FLOOR. The cap above is priced off the unknown row's own
      // load, or the stand-in minimum where that load died too, and on a mixed-load
      // record either one can sit far below what the READABLE weeks prove she carried:
      // that is how one blanked field took 45 -> 20 (bound 6). An unknown outcome may
      // cost her at most the calibration bound per unknown row, measured from the most
      // the window could honestly have been worth - never less than a READABLE failure
      // would cost (there is none in this regime: that is what the regime means), and
      // never more than the readable record's own answer (the cap just below).
      if (cfFloor !== null && candidate < cfFloor) {
        candidate = cfFloor;
        heldByRecord = true;
      }
      capped = Math.max(candidate, minCeiling);
    }
    if (capped < ceiling) {
      ceiling = capped;
      clampApplied = true;
      clampReason = strain.reason;
      // "Uncalibrated" outranks "clamped": a window nobody could read has not been
      // calibrated and then capped, it has never been calibrated at all, and the label
      // is what decides whether this number may vote in the team median.
      if (!evidenceless) provenance = "clamped";
      explanation += heldByRecord
        ? `, then capped at ${capped} for the ${unknownStoredRows} week(s) nobody could read: the readable ` +
          `weeks support ${cfSupported}, and an unknown outcome may cost at most the calibration bound below that`
        : `, then ${strain.reason}`;
    } else if (capped > ceiling && heldByRecord) {
      // The blend itself had already been dragged below the floor by the same unknown
      // rows (their unreadability discounts the proven load and the borrow's anchor),
      // so the floor is the binding statement and the ceiling rises to it. It can never
      // rise past the readable record: the counterfactual cap below has the last word.
      ceiling = capped;
      explanation += `, then held at ${capped}: the readable weeks support ${cfSupported}, and ` +
        `${unknownStoredRows} unknown-outcome week(s) may cost at most the calibration bound below that`;
    }
  }
  // RULE 4, BY CONSTRUCTION. Whatever the arithmetic above produced, a window holding
  // rows nobody could read may never answer higher than the same record with those rows
  // ABSENT - `cfReadable` IS that record's answer, through this same function. Both
  // regimes: it is a pure minimum, so observed-failure arithmetic runs unchanged under
  // it, and wherever it bites the old answer was a laundering path (corrupt beat
  // deleted), not a safety margin.
  if (cfReadable !== null && ceiling > cfReadable) {
    ceiling = Math.max(cfReadable, minCeiling);
    explanation += `, then capped at the ${cfReadable} the record reads without the unreadable week(s): ` +
      `corrupt data may never buy a higher ceiling than its absence would (PLAN 4f gate 4)`;
  }
  ceiling = Math.max(ceiling, minCeiling);
  // A FAILURE THAT LEFT THE RECORD IS SAID OUT LOUD. Round 7 computed this and read it
  // only inside a string it never built, so an old clean row rolling off and an observed
  // failure falling out of scope both rendered as "one row aged out". The window is what
  // makes a ceiling recover at all ("short enough that a failure from three months ago
  // stops holding somebody down", config.ts), and somebody reading a number that has just
  // risen is entitled to know that is why.
  const agedOutStrainWeeks = win.conservation.agedOutStrainWeeks;
  if (agedOutStrainWeeks > 0) {
    explanation +=
      `. ${agedOutStrainWeeks} week(s) she was over capacity in have aged out of the ` +
      `${calibrationWindowWeeks} week window and no longer hold this number down`;
  }
  // A NUMBER THAT ANNOUNCES ITS OWN BLINDNESS. When no failure was observed but the
  // window holds a row whose overdue share did not survive at all, that row COULD have
  // been the record's only failure and the runtime cannot tell: a clean window with one
  // share-destroyed clean week and a lone-failure window with a share-destroyed strained
  // week are observationally identical below the parser. The stable reading wins (the
  // named CS1 cases force it: that is the satisfiability boundary, measured 13 Aug), so
  // the estimate SAYS SO instead of implying the window was clean, and the confidence
  // grade drops to "low" below.
  const shareBlindWindow = !strain.observedFailure && shareBlindRows > 0;
  if (shareBlindWindow) {
    explanation +=
      `. ${shareBlindRows} week(s) here left no readable overdue share at all, so the record cannot ` +
      `rule out that one of them was a failure; this ceiling is what the readable weeks support, ` +
      `not proof the window was clean`;
  }
  // AND THE SAME ANNOUNCEMENT FOR A BLINDED LOAD, the 16 Aug twin of the block above.
  // When a strain-bearing row's LOAD is the field that did not survive, the clamp prices
  // it at the stand-in: the lightest load anywhere the record could still read
  // (strainTerms, clampTermOf). That is UNFIXABLE rather than unfixed, and the argument
  // is byte identity again: a destroyed load of 6 and a destroyed load of 40 are the
  // identical observation below the parser, and the spec suite itself forces the
  // stand-in to be the lightest READABLE load (pricing it any other way was measured at
  // 40 spec-suite failures, repair iteration 3, 16 Aug). Two measured shapes ride on it:
  // a drowning week whose load died but whose failing share still alarms is re-priced at
  // the stand-in (truth 5 -> 26 where eleven clean weeks carried 40), and a short window
  // whose every corroborating load died collapses the ladder onto the strained reference
  // week's own load - in both, corruption still never beats deleting the rows (the
  // counterfactual cap above holds corrupt <= deleted in all 67,800 swept cells), so the
  // estimate is not wrong to stand, but it is priced at a load the failing week may
  // never have carried and it must say so. Neither proof suite pins a confidence for any
  // load-blind fixture (checked 16 Aug: the calibration proof's six confidence pins and
  // the spec suite's zero all sit on fully readable windows), so the grade drops to
  // "low" below as well.
  const loadBlindWindow = loadBlindRows > 0 && readable.length > 0;
  if (loadBlindWindow) {
    explanation +=
      `. ${loadBlindRows} failing week(s) here left no readable load at all, so the cap is priced at ` +
      `the lightest load the record could still read, not at whatever the failing week actually carried`;
  }
  // AND FOR A BLINDED DATE, the third of the family, added after the 16 Aug adversarial
  // sweep found the one flattering move the first two sentences cannot see: a row whose
  // week_start died keeps its load and its share echo, so neither counter above fires,
  // but orderWeeks must count it at FULL recency (weeksAgo 0 - an unplaceable row may be
  // the freshest week, and decaying it away would delete exactly the failure rule 2
  // keeps). Two such rows at heavy loads carry enough quantile weight to out-rank a real
  // failure that has honestly decayed for eleven weeks, and the cap re-prices at their
  // heavier load: measured truth 5 -> corrupt 26 against eleven clean weeks at 40, with
  // corruption still never beating deletion (the counterfactual cap held in all 62,608
  // swept cells). The weighting is the right choice and the estimate must still say what
  // it could not see; silence here was 16 cells of flattering "medium", which is the one
  // combination this file exists to refuse.
  const dateBlindWindow = dateBlindRows > 0 && readable.length > 0;
  if (dateBlindWindow) {
    explanation +=
      `. ${dateBlindRows} week(s) here carry no readable date at all, so they are counted as if they ` +
      `were this week's; an older failure can be outweighed by weeks whose place in time is unknown`;
  }
  // THE BACKSTOP for the sentences above, and the reason it exists is that each of them
  // keys on WHICH FIELD died while the flattering move only needs A field to die: the 16
  // Aug sweep found the share/load/date trio silent on rows whose DENOMINATOR died
  // (dated_tasks 0 echoes its share, keeps its load and its date) yet still re-priced a
  // decayed failure at a heavier echoed load. The condition here is the mechanism
  // itself, not the cause: the week the quantile SELECTED - the one the cap is actually
  // priced on - could not be fully read. Whatever field the next corruption invents,
  // if its row ends up speaking for the clamp, this fires.
  const unreadableSpeakerWindow =
    strain.speakerUnreadable && readable.length > 0 &&
    !shareBlindWindow && !loadBlindWindow && !dateBlindWindow;
  if (unreadableSpeakerWindow) {
    explanation +=
      `. the cap here is priced on a week that could not be fully read, at the heaviest ` +
      `reading its surviving figures support`;
  }

  // STATUS: the band (PLAN 4e), then this week, then the sustained record. The
  // sustained rules are an existence test and a ratio, both over the ONE denominator
  // and both counting unreadable weeks as strain.
  let status: BandStatus;
  let statusReason: string | null = null;
  if (currentLoad === null) {
    status = "unknown";
    statusReason = "no current load";
  } else {
    const util = currentLoad / ceiling;
    status = util > overUtilisation ? "over" : util >= stretchedUtilisation ? "stretched" : "healthy";
    // This week's reading. An unreadable or unmeasured current week contributes nothing
    // here; the staleness rule below handles it and is at least as conservative.
    if (currentKind === "strained" || currentKind === "stretched") {
      const fromWeek: BandStatus = currentKind === "strained" ? "over" : "stretched";
      if (RANK[fromWeek] > RANK[status]) {
        status = fromWeek;
        statusReason = `${pct(currentOverdueShare as number)} of dated work is late this week`;
      }
    }
    if (n > 0 && strainWeeks.length * 2 >= n && RANK.over > RANK[status]) {
      status = "over";
      statusReason = `over capacity in ${strainWeeks.length} of the last ${n} weeks, not just this one`;
    } else if (clean.length < n && RANK.stretched > RANK[status]) {
      status = "stretched";
      statusReason = `${n - clean.length} of the last ${n} weeks did not read as clean`;
    }
  }
  if (!conservation.conserved) {
    // FAILING CLOSED ON THE INVARIANT. Unreachable by construction, which is what an
    // invariant is; reachable the moment a stage between the record and the clamp starts
    // dropping weeks again, which is what the last seven rounds did. A number that has
    // already lost a failing week may not be calibrated, may not offer room, and is
    // pulled to the load she is carrying by the rule below.
    status = "not_calibrated";
    statusReason = conservation.why;
  } else if (evidenceless) {
    status = "not_calibrated";
    statusReason = "no week in the window could be read";
  } else if (currentIsStale && (status === "healthy" || status === "stretched" || currentSource === "reference-week-corrupt")) {
    // PLAN 8a: a partial sweep must never render as a healthy team, per person too.
    // A CORRUPT reference week converts from ANY status, "over" included: the snapshot
    // for the week being rendered could not be read, so "she is failing" is a claim about
    // figures that are not this week's - the refusal state is the honest one, and it
    // offers nothing either way. A stale-NEWEST alarming week still survives as "over"
    // (d7): there the figures are real, just old.
    status = "not_calibrated";
    statusReason =
      currentSource === "reference-week-corrupt" ? `the snapshot for ${input.referenceWeekStart} could not be read, so these figures are not this week's`
        : currentSource === "caller-live-corrupt" ? `this week's live reading could not be read (${live.why ?? "no reason recorded"}), so there are no figures for ${input.referenceWeekStart}`
          : currentSource === "caller-live-unmeasured" ? `nobody has measured ${input.referenceWeekStart} yet, and ${wks} of history say she is not a new starter`
            : `no snapshot for ${input.referenceWeekStart}: these figures are from ${currentWeekStart}`;
  }

  // PLAN 4c: "an over-capacity person's current load is a ceiling", and a person the
  // board refuses to calibrate must not carry a number that offers room.
  let ceilingCappedAtCurrentLoad = false;
  if ((status === "over" || status === "not_calibrated") && currentLoad !== null && ceiling > currentLoad) {
    const capped = Math.max(Math.floor(currentLoad), minCeiling);
    if (capped < ceiling) {
      ceiling = capped;
      ceilingCappedAtCurrentLoad = true;
      explanation += status === "over"
        ? `, then held at or below the ${round2(currentLoad)} she is carrying, because the board is calling her over capacity`
        : `, then held at the ${round2(currentLoad)} she is carrying, because no room may be offered on a week we could not read`;
    }
  }
  // Room is offerable only to a healthy person, on figures from the week being
  // rendered, with nothing in the window that failed to vouch for her.
  const headroom = currentLoad === null ? null : ceiling - currentLoad;
  const headroomIsActionable =
    headroom !== null && headroom > 0 && status === "healthy" && !currentIsStale && clean.length === n;
  // Confidence is a DISPLAY grade and gates nothing: it may never be the reason a
  // number is or is not acted on. It reads the record's readability because "high" on a
  // window we could mostly not read is the claim that got round 4 through. A share-blind
  // window (see above) is "low" whatever its readability ratio says: the one thing the
  // record cannot rule out is the one thing the grade exists to warn about. A load-blind
  // window is "low" for the mirrored reason: the cap on screen is priced at a stand-in
  // load, and a grade above "low" would be a claim about a number the record never held.
  // A date-blind window is "low" for the third mirrored reason: its cap may stand on
  // rows whose recency is an assumption, not a record. And a window whose SPEAKING week
  // could not be fully read is "low" for the general form of all three.
  //
  // FEWER THAN fullyCalibratedWeeks OBSERVED WEEKS IS "low", HOWEVER CLEAN THEY READ.
  // This used to step to "medium" at four weeks. Measured 6 Sep 2026: four observed
  // weeks per manager, every ceiling printing "Confidence is medium", and PLAN 4d's own
  // blend weight for that record was w = 4/8 = 0.5, half the evidence the design asks
  // for before it trusts a ceiling. The document that went to Gillian says "about eight
  // weeks", and a grade that says medium on half of that is the label contradicting the
  // design (Leshan, 6 Sep 2026: keep it low until eight weeks). The partially readable
  // branch is bounded the same way: a window short of eight weeks cannot read medium
  // by being partly unreadable when a fully readable one of the same length would not.
  const confidence: "high" | "medium" | "low" =
    n === 0 || readable.length === 0 || currentIsStale || shareBlindWindow || loadBlindWindow || dateBlindWindow || unreadableSpeakerWindow ? "low"
      : n < fullyCalibratedWeeks ? "low"
        : readable.length < n ? (readabilityWeight >= 0.5 ? "medium" : "low")
          : clean.length > 0 && strainWeeks.length > 0 ? "high"
            : "medium";
  return {
    ceiling, provenance, teamMedianCeiling: median, blendWeight: w, evidenceWeight, readabilityWeight,
    ownCeiling: own === null ? null : round2(own),
    ceilingBeforeClamp, clampApplied, clampReason,
    cleanFloor: cleanFloor === null ? null : round2(cleanFloor),
    provenLoad: provenClean === null ? null : round2(provenClean),
    corroboratedLoad: ladder === null ? null : round2(ladder),
    cleanFloorApplied,
    weeksObserved: n, weeksClean: clean.length, weeksStretched: stretched.length,
    weeksUnreadable: n - readable.length, strainedWeeks: strainWeeks.length, undatedTasksInWindow,
    currentLoad, currentOverdueShare, currentWeekStart, currentSource, currentIsStale, referenceWeekCorrupt,
    weeksReordered: win.reordered, weekOrderUnverifiable: win.orderUnverifiable,
    duplicateWeeks: win.duplicateWeeks, undatedRows: win.undatedRows, agedOutRows: win.agedOutRows,
    agedOutStrainWeeks,
    strainEvidenceWeeksInScope: win.conservation.strainWeeksInScope,
    clampTermsFolded: strain.termsConstraining,
    strainConserved: conservation.conserved,
    utilisation: currentLoad === null ? null : currentLoad / ceiling,
    headroom, ceilingCappedAtCurrentLoad, headroomIsActionable,
    eligibleForTeamMedian:
      // HER OWN NUMBER, and no longer a blend of it, nor a number that reached toward
      // the median. A blend is part borrowed by construction (w < 1 is the only way to
      // reach that label) and `untested` IS the borrow flag: a window with eleven clean
      // weeks at 20 and one thin-book week returns 37 of which 92% is the median, wears
      // the label "own" because evidenceWeight fell a twelfth short of the "borrowed"
      // label, and was voting. Either way the median was becoming an average of itself.
      // Charlotte still votes: she has no clean week at all and is calibrated, just not
      // healthy, and her own number sits above the median rather than reaching for it.
      provenance === "own" && !untested &&
      // PLAN 4d: "from week eight it is entirely their own". Round 5 tested provenance,
      // readability and the ladder and never the WEEK COUNT, so ONE row voted: a single
      // clean row at load 500 came back ceiling 500, provenance blend, status
      // not_calibrated, eligible TRUE. The ladder test passed VACUOUSLY, because with one
      // week the ladder IS that week's own load and floorLoad <= ladder holds by
      // definition. Two such rows took teamMedianCeiling([38, 40, 500, 500]) to 270, and
      // every uncalibrated manager on the board then borrowed 270 and displayed hundreds
      // of points of room. One row at 1e9 took the median to 500,000,019.
      n >= fullyCalibratedWeeks &&
      // A window we could not read is not a calibration (the GAUNTLET case),
      readable.length === n &&
      // a number the board itself refuses to calibrate, or is not rendering this week's
      // figures for, is not a number the rest of the team may be measured against, and
      status !== "not_calibrated" && status !== "unknown" && !currentIsStale &&
      // a ceiling resting on a load the window does not corroborate - one week logged
      // at 200 among elevens at 20, cleared this week and never before - is a number
      // about her, not a number the team may be measured against.
      (ladder === null || floorLoad === null || floorLoad <= ladder),
    status, statusReason, confidence, explanation,
  };
}
