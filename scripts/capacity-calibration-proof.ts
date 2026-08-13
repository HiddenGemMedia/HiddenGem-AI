// Adversarial proof for the capacity calibration maths. No network, no database,
// no clock: every case is a hand-written or seeded-random synthetic history and the
// reference week is an argument, so this run is byte-for-byte reproducible.
//
//   npx tsx scripts/capacity-calibration-proof.ts
//
// or, without pulling tsx (esbuild is already a dev dependency here, same trick as
// scripts/jarvis-evals.ts):
//
//   npx esbuild scripts/capacity-calibration-proof.ts --bundle --platform=node \
//     --format=cjs --outfile=/tmp/capacity-proof.cjs && node /tmp/capacity-proof.cjs
//
// Exits non-zero on any failed assertion.
//
// ---------------------------------------------------------------------------------
// FIVE PROPERTIES, CHECKED ON EVERY SINGLE CASE IN THIS FILE
// ---------------------------------------------------------------------------------
// 1. THE INVARIANT. A person may NEVER be reported as healthy with positive headroom
//    if EITHER their current overdue share is at or above the strained threshold, OR
//    their overdue share was at or above strained in HALF OR MORE of the observed
//    weeks.
//
//    HALF OR MORE, not a strict majority. The strict-majority form was the escape
//    hatch this file used to hide a live defect behind: at exactly 3 of 6 strained
//    weeks the test was vacuous, and the `unusable-weeks` fixture below was asserting
//    "status healthy" on a person who was 100% overdue in three of her six weeks. A
//    green run on the old suite could not detect it. Both the escape and the fixture
//    are corrected.
//
// 2. PLAN 4d'S CLAMP INEQUALITY, GENERALLY. If any week in the window was TRULY strained,
//    then
//        ceiling <= max(min(load over those weeks) - 1, MIN_CEILING)
//    and, where every week was, floor(min load x 0.9) as well. No exception, no floor,
//    no majority test and no data-quality condition. ROUND 5 CHANGE, AND IT IS THE WHOLE
//    POINT OF THIS REVISION: "truly strained" is decided from the numbers this file
//    generated, before and independently of whether the row survived intact. Round 4
//    decided it with a readable-and-strained predicate identical to band.ts's, so a
//    corrupted failing week left the set, this inequality had nothing to bind on, and
//    the assertion passed by having nothing to say.
//
// 3. THE GATE TRIPWIRE. band.ts's own `strainedWeeks` count must equal this file's
//    independent recount over the same window. They can only diverge if somebody
//    reintroduces a data-quality gate on the strain path, which is the defect this file
//    has now shipped twice. NOTHING IS DROPPED is checked beside it: the window must
//    hold one entry per distinct week supplied, undateable rows included.
//
// 4. NUMERIC SANITY. Finite, at or above the floor, no NaN anywhere.
//
// 5. PLAN 4f GATE 4, line 266: "No input where corrupt or absent data produces a more
//    generous answer than the truth. Swept, not argued." So it is swept: every named
//    history, every week position, every corruption, compared against the same history
//    read honestly.
//
// All five are checked automatically inside run(), on every hand-written case, and on
// the property sweep at the bottom. The facts they are checked against are recomputed
// here from the RAW INPUT WEEKS, deliberately not read off the CeilingEstimate, so the
// library is never allowed to grade its own homework. SELF-CHECKS at the bottom fail the
// run if that stops being true, and one of them proves itself by firing on purpose.
//
// ---------------------------------------------------------------------------------
// THE CASES THIS FILE EXISTS FOR
// ---------------------------------------------------------------------------------
//   NICOLE-3-WEEKS. PLAN 4d as amended 12 Aug: own ceiling 25, load 32, 65% overdue,
//   three usable weeks. Without the clamp the blend returns 33, her load of 32 renders
//   as healthy with room, and the board recommends adding a client to the person who
//   most needs one taken away.
//
//   HIDDEN-STRAIN, in its three successive disguises. Twelve weeks at 95% overdue with
//   a quarter of the book dated. Round 1 discarded those weeks in isUsableWeek. Round 2
//   discarded them in `rateMeaningful` and `minLateTasksForStrainSignal`. Both times
//   the person borrowed the team median and came out healthy with room. The gate was
//   correlated with the failure it was hiding, every time, because managers who are
//   drowning are the ones who stop setting due dates.
//
//   DATE-HYGIENE INVARIANCE, which is the general form of that and the one property
//   that would have caught all three rounds at once: holding everything else fixed and
//   sweeping dated_tasks on the strained weeks from 1 to 60 must not move the ceiling
//   by a single point.
//
//   CONTINUITY IN CATEGORY. No single week changing category may move the ceiling by
//   more than a bounded amount, and no week becoming strained may ever RAISE it. Round 2
//   moved a ceiling 163% and flipped "over capacity" to "room for 20 more" when one week
//   changed hands.
//
//   CONTINUITY IN LOAD, new in round 5. Round 4 varied a week's category at every
//   position and never its LOAD, which is exactly how "eleven weeks at 20 and one week
//   logged at 200 returns a ceiling of 220" survived a green run. Load is now swept in
//   four shapes (block L) and at every position of every named history (CS6, CS7).
//
//   THE MUTATIONS (block M). Due dates removed from a failing week, a share written on a
//   0..100 scale, a NaN load, a week_start that is a Date rather than a string, duplicate
//   rows, and a single week logged at an enormous load. In each one the truth is fixed
//   before the mutation, so the question "did the failure survive the damage" can be
//   asked at all.
//
// If any of those fails, nothing else in this suite is worth anything.

import { calibrateCeiling, teamMedianCeiling } from "../src/lib/capacity/band";
import {
  computeClientWeight,
  computePersonLoad,
  calibrateHoursPerPoint,
  normalizeTier,
} from "../src/lib/capacity/weight";
import {
  computeEstimateCoverage,
  rankTaskTypesByCoverage,
  estimateClientHours,
  applyEstimatedHours,
  selectWeightMode,
} from "../src/lib/capacity/coverage";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ROUND 5, AND WHY THE IMPORT LIST ABOVE IS SHORT.
//
// Round 4 shipped green while eight defects were live, and this file is half the reason.
// Three of its imports were the problem:
//
//   classifyWeek   used to decide what a week WAS, using the implementation's own reader
//   orderWeeks     used to decide which weeks were in the window
//   strainTerms    used to compute the clamp the implementation was then measured against
//   CAPACITY_THRESHOLDS   the thresholds both sides compared against
//
// A test that asks the implementation what the input means cannot disagree with the
// implementation about what the input means. `planCap` and `invariantFacts` both keyed
// on a readable-and-strained predicate identical to band.ts's, so when a failing week
// was corrupted the library stopped clamping on it and this file stopped asserting the
// clamp on it, in the same instant. All four imports are gone. Nothing from config.ts is
// imported at all: every threshold below is hard-coded with its PLAN.md line, and where
// PLAN.md does not contain the number that is stated rather than implied.
//
// Two symbols remain from band.ts and one of them needs its justification in writing:
// `teamMedianCeiling` is a second public entry point tested directly against hard-coded
// arithmetic (median of four ceilings, and the empty case). It is never used to derive
// an expectation for anything else, and SELF-CHECK 1 at the bottom of this file fails if
// any other symbol appears in an import from src/lib/capacity.

// ── local types, so no shape is shared with the library ────────────────────────
/** The documented snapshot row. Declared here rather than imported: a suite that shares
 *  the implementation's type also shares its idea of what a valid row is. */
type ObservedWeek = {
  week_start: string;
  load: number;
  overdue_share: number;
  dated_tasks: number;
  open_tasks: number;
};
/** Taken off the entry point itself rather than imported as a second symbol. */
type CeilingEstimate = ReturnType<typeof calibrateCeiling>;
type ClientWeightInput = Parameters<typeof computeClientWeight>[0];
type LibraryInput = Parameters<typeof calibrateCeiling>[0];

// ── harness ────────────────────────────────────────────────────────────────────
type Check = { group: string; name: string; ok: boolean; detail: string };
const checks: Check[] = [];
function check(group: string, name: string, ok: boolean, detail: string) {
  checks.push({ group, name, ok, detail });
}
function eq(group: string, name: string, actual: unknown, expected: unknown) {
  check(group, name, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`);
}
const f2 = (n: number | null) => (n === null ? "-" : (Math.round(n * 100) / 100).toFixed(2));

// ── the independence tripwire ──────────────────────────────────────────────────
// PLAN 4f gate 1, line 256: "The spec suite carries a self-check that fails if it ever
// derives an expectation by calling the library under test." The same rule is enforced
// here. Everything that computes what the answer SHOULD be runs inside derive(); a
// library call inside that guard is recorded and fails the run. SELF-CHECK 3 proves the
// tripwire fires by deliberately tripping it once before anything real runs.
const guardStack: string[] = [];
let libraryCallsWhileDeriving = 0;
const derivationBreaches: string[] = [];
let tripwireProven = false;
let libraryCalls = 0;

function derive<T>(what: string, f: () => T): T {
  guardStack.push(what);
  try {
    return f();
  } finally {
    guardStack.pop();
  }
}

/** THE ONLY CALL SITE for the ceiling entry point. */
function band(input: {
  weeksAsc: unknown;
  teamMedianCeiling: number | null;
  referenceWeekStart: string;
  currentLoad?: number | null;
  currentOverdueShare?: number | null;
}): CeilingEstimate {
  if (guardStack.length > 0) {
    libraryCallsWhileDeriving++;
    derivationBreaches.push(guardStack.join(" > "));
  }
  libraryCalls++;
  return calibrateCeiling({
    weeksAsc: input.weeksAsc,
    teamMedianCeiling: input.teamMedianCeiling,
    referenceWeekStart: input.referenceWeekStart,
    currentLoad: input.currentLoad ?? null,
    currentOverdueShare: input.currentOverdueShare ?? null,
  } as unknown as LibraryInput);
}

// SELF-CHECK 3, run before anything else in the file: deliberately derive an expectation
// by calling the library, and confirm the tripwire notices. Then reset the counters so
// the deliberate breach does not count against the real run. A tripwire nobody has
// watched fire is a comment.
{
  const before = libraryCallsWhileDeriving;
  derive("deliberate tripwire test", () => {
    try {
      band({ weeksAsc: [], teamMedianCeiling: null, referenceWeekStart: "2026-08-10" });
    } catch {
      // the tripwire records the call whether or not the call itself succeeds
    }
  });
  tripwireProven = libraryCallsWhileDeriving > before;
  libraryCallsWhileDeriving = before;
  derivationBreaches.length = 0;
  libraryCalls = 0;
}

// Real Mondays, ascending, ending on the reference week. Hardcoded rather than
// computed so this file never touches a clock.
const MONDAYS = [
  "2026-03-30", "2026-04-06", "2026-04-13", "2026-04-20", "2026-04-27",
  "2026-05-04", "2026-05-11", "2026-05-18", "2026-05-25", "2026-06-01",
  "2026-06-08", "2026-06-15", "2026-06-22", "2026-06-29", "2026-07-06",
  "2026-07-13", "2026-07-20", "2026-07-27", "2026-08-03", "2026-08-10",
];
const REF_WEEK = MONDAYS[MONDAYS.length - 1];

// ── every threshold, hard-coded, with its provenance ───────────────────────────
// PLAN 4d, lines 147-148: "the team median of everyone already calibrated, which is 38".
const TEAM_MEDIAN = 38;
// PLAN 4c's verdict table, lines 132-140: Charlotte at 11/53 = 20.8% is Stretched,
// Makenna at 15/39 = 38.5% is Over. The boundary sits between them.
const STRAINED = 0.3;
// Same table: Alicia at 8/76 = 10.5% is Healthy, Charlotte at 20.8% is Stretched.
const HEALTHY_MAX = 0.15;
// NOT IN PLAN.md. The plan never names a number of weeks; 12 is the shipped window,
// restated here so this file does not import it. If the shipped window moves, this
// number has to be moved by hand, and that is the point.
const WINDOW = 12;
// The lowest ceiling this file will ever demand. Not a plan number: a strained week at
// load 0.5 would otherwise demand a negative ceiling, which is not a capacity.
const MIN_CEILING = 1;
// PLAN 4d line 147: a new manager's ceiling starts as the team median, which is 38.
const SEED_CEILING = 38;
// PLAN 4d's amendment of 13 Aug, line 207: "ceiling = min(ceiling, strain_cap - 1)".
const ANY_STRAINED_MARGIN = 1;
// PLAN 4d's amendment, line 180: "floor(min(load) * 0.9)", read after 13 Aug as
// floor(strain_cap * 0.9). That line states the same minimum the amendment replaces.
const ALL_STRAINED_FACTOR = 0.9;
// PLAN 4d as amended 13 Aug, line 205: "weight(week) = 0.5 ^ (weeks_ago / HALF_LIFE)",
// "HALF_LIFE = 8 weeks".
const STRAIN_HALF_LIFE_WEEKS = 8;
// PLAN 4d as amended 13 Aug, line 206: "weighted 20th percentile of strained loads".
const STRAIN_QUANTILE = 0.2;
// NOT IN PLAN.md. Fitted to the approved mockup in the same way the shipped constant
// was: Makenna 43 at 38% -> 37, Nicole 32 at 65% -> 25. Restated rather than imported.
const DEGRADE_PER_OVERDUE_POINT = 0.35;

/** PLAN 4d as amended, from the plan's own text: the weighted 20th percentile by the
 *  inverse CDF. Sort the loads, walk them accumulating weight, take the first whose
 *  cumulative weight reaches a fifth of the total. The plan states the property that makes
 *  this the right reading of "20th percentile" and it is the acceptance test for the
 *  arithmetic: "With exactly one strained week the quantile IS that week." */
function weightedStrainCap(points: Array<{ load: number; weight: number }>): number | null {
  const total = points.reduce((s, p) => s + p.weight, 0);
  if (!(total > 0)) return null;
  const threshold = total * STRAIN_QUANTILE;
  const ordered = [...points].sort((a, b) => a.load - b.load);
  let cum = 0;
  for (const p of ordered) {
    cum += p.weight;
    if (cum >= threshold - 1e-12) return p.load;
  }
  return ordered[ordered.length - 1].load;
}

/** n weeks ending at the reference week. `shape` fills one week from its index. */
function history(n: number, shape: (i: number, total: number) => Omit<ObservedWeek, "week_start">): ObservedWeek[] {
  const days = MONDAYS.slice(-n);
  return days.map((week_start, i) => ({ week_start, ...shape(i, n) }));
}
/** A flat history: same load, same overdue share, every week. */
function flat(n: number, load: number, overdue: number, open: number, dated: number): ObservedWeek[] {
  return history(n, () => ({ load, overdue_share: overdue, open_tasks: open, dated_tasks: dated }));
}

// ═══════════════════════════════════════════════════════════════════════════════
// THE TRUTH, WHICH IS NOT THE ROW
//
// The defect that survived round 4 is that this file decided what a week WAS by reading
// the row the library was given, using a readable-and-strained predicate identical to
// band.ts's. Corrupt the row of a failing week and both went blind together.
//
// So a week now has two facts and they are separate objects. The ROW is what the sweep
// hands the library, corruption included. The TRUTH is what was actually so that week,
// and it is fixed when the fixture is built:
//
//   - For an honest fixture the truth is read off the row ONCE, by this file, with this
//     file's own arithmetic. Nothing changes for any existing case.
//   - For a MUTATED fixture the truth is declared before the mutation and travels with
//     the row object, so "200 open, 190 late" stays strained no matter what dated_tasks
//     says afterwards and no matter what any library function returns.
//   - Where nobody ever knew the number - a share that was written wrong at source - the
//     truth is UNKNOWN, and this file says so rather than inventing one.
//
// The map is keyed on the row OBJECT, so the truth survives sorting, windowing and
// deduplication without any key of its own to lose.
// ═══════════════════════════════════════════════════════════════════════════════

type WeekTruth = {
  /** The load she actually carried. null where nobody knows. */
  load: number | null;
  openTasks: number;
  /** Open tasks that were actually late. null where nobody knows. */
  lateTasks: number | null;
  /** Late share of DATED work as it truly was. null where no rate existed. */
  ratedShare: number | null;
};
type TruthKind = "clean" | "stretched" | "strained" | "unknown";

const DECLARED_TRUTH = new WeakMap<object, WeekTruth>();

/** Attach a truth to a row and return the row. Used by the mutation fixtures. */
function withTruth<T extends object>(row: T, truth: WeekTruth): T {
  DECLARED_TRUTH.set(row, truth);
  return row;
}

/** Corrupt the ROW and carry the TRUTH across unchanged. */
function mutateRow(row: ObservedWeek, patch: Record<string, unknown>): ObservedWeek {
  const truth = truthOf(row);
  const next = { ...row, ...patch } as ObservedWeek;
  DECLARED_TRUTH.set(next, truth);
  return next;
}

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * The truth for a row. Declared truth wins; otherwise it is read off the row honestly,
 * and a row that cannot be read honestly yields an UNKNOWN truth rather than a
 * flattering one.
 */
function truthOf(row: ObservedWeek): WeekTruth {
  const declared = DECLARED_TRUTH.get(row as unknown as object);
  if (declared !== undefined) return declared;
  const load = finite(row.load) && row.load > 0 ? row.load : null;
  const open = finite(row.open_tasks) && row.open_tasks >= 0 ? row.open_tasks : 0;
  const dated = finite(row.dated_tasks) && row.dated_tasks >= 0 ? row.dated_tasks : 0;
  const share = finite(row.overdue_share) && row.overdue_share >= 0 && row.overdue_share <= 1 ? row.overdue_share : null;
  if (share === null || dated <= 0) return { load, openTasks: open, lateTasks: null, ratedShare: null };
  return { load, openTasks: open, lateTasks: share * dated, ratedShare: share };
}

/**
 * The worst of the two honest denominators. PLAN 3 line 56 checked every open task for a
 * due date, so undated work is unknown work and a task nobody dated is not a task that is
 * on time. Dated is a subset of open, so for an honest row the rated share is the larger
 * of the two and this changes nothing. It only bites when a mutation removes the
 * denominator, which is the case both suites went blind on.
 */
function truthShare(t: WeekTruth): number | null {
  const shares: number[] = [];
  if (t.ratedShare !== null && Number.isFinite(t.ratedShare)) shares.push(t.ratedShare);
  // At most all of the open book can be late, however broken the row that carried it.
  if (t.lateTasks !== null && Number.isFinite(t.lateTasks) && t.openTasks > 0) {
    shares.push(Math.min(t.lateTasks, t.openTasks) / t.openTasks);
  }
  return shares.length === 0 ? null : Math.max(...shares);
}

function truthKind(t: WeekTruth): TruthKind {
  const s = truthShare(t);
  if (s === null) return "unknown";
  return s >= STRAINED ? "strained" : s > HEALTHY_MAX ? "stretched" : "clean";
}

const TRUTH_BADNESS: Record<TruthKind, number> = { unknown: 0, clean: 1, stretched: 2, strained: 3 };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A row nobody can read, INCLUDING one nobody can date. An ADDITIONAL source of strain
 *  evidence, never a filter. */
function rowUnreadable(w: ObservedWeek): boolean {
  const ok =
    typeof w.week_start === "string" && ISO_DAY.test(w.week_start) &&
    typeof w.overdue_share === "number" && Number.isFinite(w.overdue_share) && w.overdue_share >= 0 && w.overdue_share <= 1 &&
    typeof w.load === "number" && Number.isFinite(w.load) && w.load > 0 &&
    typeof w.open_tasks === "number" && Number.isFinite(w.open_tasks) && w.open_tasks > 0 &&
    typeof w.dated_tasks === "number" && Number.isFinite(w.dated_tasks) && w.dated_tasks > 0;
  return !ok;
}

type WindowEntry = {
  key: string;
  truth: WeekTruth;
  kind: TruthKind;
  rowUnreadable: boolean;
  share: number | null;
};

/** How many whole weeks before the reference week a row falls, by the calendar: 0 is the
 *  reference week itself, 1 the week before it, and anything stamped at or after the
 *  reference week's start is week 0. Computed here with Date arithmetic, which is a
 *  different implementation from the library's integer day count, so the two agreeing is
 *  worth something. */
function weeksBackFrom(rowIso: string, ref: string): number {
  const daysBack = (Date.parse(ref + "T00:00:00Z") - Date.parse(rowIso + "T00:00:00Z")) / 86400000;
  return daysBack <= 0 ? 0 : Math.ceil(daysBack / 7);
}

/** How many whole weeks back a window entry sits, for PLAN 4d's decay. The key carries it:
 *  `w-3` is three weeks before the reference week. A row nobody could date has no age, and
 *  PLAN 8c settles which way to read that - err toward showing more load - so it takes 0,
 *  the heaviest weight there is. */
function weeksAgoOfEntry(entry: WindowEntry): number {
  return entry.key.startsWith("undated#") ? 0 : Number(entry.key.slice(2));
}

/**
 * The window, rebuilt from first principles: rows matched into the twelve CALENDAR weeks
 * ending at the reference week, the WORST truth and the WORST row reading kept per week,
 * weeks oldest first, rows that cannot be dated kept in the room the dated weeks leave
 * rather than dropped.
 *
 * THE CALENDAR IS THE WINDOW, which is a correction to this file as well as to the
 * library. The previous version grouped by the week_start STRING and took the last twelve
 * rows after sorting, so it agreed with an implementation in which any row bearing a
 * plausible date took a real week's slot, and it counted weeks the twelve week window
 * does not contain. "The last 12 weeks" is a span of calendar weeks ending at the week
 * being rendered, and a row older than that is out of scope for PLAN 4d's "observed
 * weeks" exactly as config.ts intends ("short enough that a failure from three months ago
 * stops holding somebody down").
 *
 * Keeping the worst TRUTH is the half that used to be missing. Deduplicating on the row
 * alone lets a corrupt duplicate of a failing week outrank the honest row and carry the
 * failure off with it, which is a laundering path rather than a safety rule.
 */
function windowOfRows(weeksAsc: ObservedWeek[], ref: string): WindowEntry[] {
  const order: string[] = [];
  const groups = new Map<string, ObservedWeek[]>();
  let seq = 0;
  const anchored = ISO_DAY.test(ref);
  for (const w of weeksAsc) {
    const ws = w.week_start as unknown;
    const dated = typeof ws === "string" && ISO_DAY.test(ws) && anchored;
    const back = dated ? weeksBackFrom(ws as string, ref) : -1;
    const key = dated ? `w-${back}` : `undated#${seq++}`;
    const g = groups.get(key);
    if (g === undefined) {
      groups.set(key, [w]);
      order.push(key);
    } else {
      g.push(w);
    }
  }
  const merged: WindowEntry[] = order.map((key) => {
    const members = groups.get(key) as ObservedWeek[];
    let kind: TruthKind = "unknown";
    let truth: WeekTruth = truthOf(members[0]);
    let share: number | null = null;
    let unreadable = false;
    for (const m of members) {
      const t = truthOf(m);
      const k = truthKind(t);
      if (TRUTH_BADNESS[k] > TRUTH_BADNESS[kind]) {
        kind = k;
        truth = t;
        share = truthShare(t);
      }
      if (rowUnreadable(m)) unreadable = true;
    }
    // WHICH LOAD THE WEEK CARRIED, when the rows disagree, AND THE DIRECTION FLIPS on
    // whether the week bears strain. PLAN 8c's rule is "err toward showing more load" and
    // its reason is "understating load makes a manager look freer than she is". Under the
    // 13 Aug quantile those two point opposite ways on the strain side, because a heavier
    // strained load LOOSENS the clamp - so the reason governs and the LIGHTEST load among
    // the strain-bearing rows is the one the clamp is entitled to. Off the strain side
    // there is no conflict and the heaviest wins, which is 8c read literally.
    //
    // This file kept the LIGHTEST unconditionally before the amendment. Under a MINIMUM
    // clamp that was harmless - a lighter load only tightened the bound and the
    // implementation could only agree - and under a quantile it demanded a bound the plan
    // does not. Measured the moment the generator could emit two rows for one week at all:
    // 26 of 7500 histories.
    const bearsStrain = kind === "strained" || unreadable;
    const candidates = members
      .filter((m) => !bearsStrain || truthKind(truthOf(m)) === "strained" || rowUnreadable(m))
      .map((m) => truthOf(m))
      .filter((t) => finite(t.load) && (t.load as number) > 0);
    if (candidates.length > 0) {
      const pickedLoad = bearsStrain
        ? Math.min(...candidates.map((t) => t.load as number))
        : Math.max(...candidates.map((t) => t.load as number));
      const at = candidates.filter((t) => t.load === pickedLoad);
      truth = { ...truth, load: pickedLoad };
      // The share that prices it stays the WORST the week is known to have had.
      const shares = at.map((t) => truthShare(t)).filter((s): s is number => s !== null);
      if (kind === "strained" && shares.length > 0) share = Math.max(share ?? 0, ...shares);
    }
    return { key, truth, kind, rowUnreadable: unreadable, share };
  });
  const allDated = merged.filter((m) => !m.key.startsWith("undated#"));
  const undated = merged.filter((m) => m.key.startsWith("undated#"));
  // WEEKS 0 TO 11 OF THE CALENDAR. Membership is a statement about ONE row's own date and
  // the reference week, and about nothing else in the record.
  //
  // The previous version said "the twelve most recent OCCUPIED weeks", which makes
  // membership depend on how many other rows happen to exist - and that is the round 7
  // blocker, in this file as well as in the library. One honest backfilled snapshot,
  // correctly stamped with its own Monday, became the twelfth newer week and pushed a
  // strained week out of scope: 17 / over / -3 became 38 / healthy / +18 offerable on
  // honest data. The rule it was protecting against (backdate one row and it falls out of
  // the calendar) is defeated just as easily by DELETING the row, so it bought nothing and
  // cost the whole honest-backfill class.
  const dated = allDated.filter((m) => Number(m.key.slice(2)) < WINDOW);
  // Oldest first: a larger key is a week further back.
  dated.sort((a, b) => Number(b.key.slice(2)) - Number(a.key.slice(2)));
  // A row nobody can date may fill a slot the dated weeks left empty and may never take
  // one they need. The old tail slice did the opposite: undated rows sort last, so they
  // won it and pushed dated weeks out of the model.
  const room = Math.max(0, WINDOW - dated.length);
  return [...dated, ...undated.slice(0, room)];
}

// ── the invariant, computed from the RAW INPUT, never from the output ───────────
type InvariantFacts = {
  observed: number;
  /** Weeks that owe the clamp a term: strained in truth, or a row nobody can read. */
  clampTermsOwed: number;
  /**
   * Weeks that count as strain: an observed failure OR a row that could not be read.
   *
   * ROUND 3'S DEFECT WAS IN THIS FILE TOO. The previous version counted only the
   * READABLE weeks that failed and then compared them against `win.length`, which is
   * every row. That is the same inflatable denominator as the implementation's, so on
   * the exact input that broke band.ts - three strained weeks, two clean ones, then
   * two weeks with no due dates set at all - `applies` came out false and the
   * invariant went silent. A test that shares the implementation's bug is not a test.
   *
   * Both halves are fixed here: an unreadable row is in the NUMERATOR, and there is
   * one denominator. Adding undated weeks can now only make the ratio worse.
   */
  strainedInWindow: number;
  /** PLAN 4d as amended 13 Aug: the AGE WEIGHTED 20th PERCENTILE of the loads she was
   *  carrying in the weeks that count as strain, which was `min(...)` of them until the
   *  amendment. `minStrainedLoad` is kept beside it, unused by the bound, because the
   *  reporting lines quote it and because the difference between the two numbers is the
   *  whole of what the amendment changed. */
  strainCap: number | null;
  minStrainedLoad: number | null;
  /** PLAN 4d line 179: "if every observed week was strained". */
  everyWeekStrained: boolean;
  /** The lightest load in the window, for PLAN 4d line 180's floor(min(load) x 0.9). */
  minLoadInWindow: number | null;
  /** How many rows could not be read at all. Reported, never used as a filter. */
  unreadableRows: number;
  /** Weeks that vouch for health. Anything else is not-clean, per the spec suite. */
  cleanInWindow: number;
  currentShare: number | null;
  currentStrained: boolean;
  /** HALF OR MORE of the whole window, not a strict majority, not a sub-denominator. */
  halfOrMoreStrained: boolean;
  /** True when the invariant has anything to say about this case at all. */
  applies: boolean;
};

/**
 * Recomputes, independently of band.ts, the two facts the invariant is stated in
 * terms of. Windowing is redone here from first principles: sort ISO week starts
 * ascending and take the last twelve. If band.ts and this function ever disagree about
 * which weeks are in the window, the invariant check is the thing that catches it.
 */
function invariantFacts(
  weeksAsc: ObservedWeek[],
  ref: string,
  live: { load?: number | null; share?: number | null } = {},
): InvariantFacts {
  const win = windowOfRows(weeksAsc, ref);

  const valid = (s: unknown) => typeof s === "number" && Number.isFinite(s) && s >= 0 && s <= 1;
  const refEntry = win.find((w) => w.key === "w-0") ?? null;
  const liveLoad = typeof live.load === "number" && Number.isFinite(live.load) && live.load > 0 ? live.load : null;
  const newest = win.length > 0 ? win[win.length - 1] : null;

  // The share the board is rendering, taken from the TRUTH, because a corrupted current
  // week is still a week that happened.
  let currentShare: number | null;
  if (refEntry) currentShare = truthShare(refEntry.truth);
  else if (liveLoad !== null) currentShare = valid(live.share) ? (live.share as number) : null;
  else if (newest) currentShare = truthShare(newest.truth);
  else currentShare = null;

  // ROUND 5. The numerator is now keyed on what was TRUE, not on what the row could be
  // read as. A week is evidence of strain if the truth says it was strained, OR if the
  // row cannot be read at all - the union, never the intersection, so a corruption can
  // only ever add doubt and can never delete a failure. There is no data-quality
  // condition anywhere in here.
  const trulyStrained = win.filter((w) => w.kind === "strained");
  const unreadable = win.filter((w) => w.rowUnreadable);
  const strainedInWindow = win.filter((w) => w.kind === "strained" || w.rowUnreadable).length;
  const cleanInWindow = win.filter((w) => w.kind === "clean" && !w.rowUnreadable).length;
  const currentStrained = currentShare !== null && currentShare >= STRAINED;
  // DENOMINATOR: the whole window, and there is no other one in this file.
  const halfOrMoreStrained = win.length > 0 && strainedInWindow * 2 >= win.length;
  // PLAN 4d needs a LOAD for its clamp, and the load it needs is the one she was
  // carrying, not the one the row survived with.
  const strainedLoads = trulyStrained.map((w) => w.truth.load).filter((l): l is number => finite(l) && l > 0);
  const allLoads = win.map((w) => w.truth.load).filter((l): l is number => finite(l) && l > 0);
  const lightestKnown = allLoads.length > 0 ? Math.min(...allLoads) : null;

  // PLAN 4d as amended: the population of the quantile is every week that COUNTS AS
  // STRAIN - failed in truth, or a row nobody could read - each at the load she was
  // carrying, weighted 0.5^(weeks_ago / 8). A week nobody can read is still a week she was
  // working, so where the truth records no load the lightest load in the window stands in.
  //
  // THE LIVE READING IS IN IT. When no snapshot holds the reference week, the caller's
  // reading IS this week, and a week that is failing right now is the most recent observed
  // failure there is. Under the old MINIMUM leaving it out was harmless, because adding an
  // observation can only lower a minimum; under a QUANTILE it raises the total weight and
  // can move the answer up, so a model that omits it demands a bound the plan does not.
  const liveIsStrain =
    !refEntry && liveLoad !== null &&
    live.share !== null && live.share !== undefined &&
    (!valid(live.share) || (live.share as number) >= STRAINED);
  const clampPoints: Array<{ load: number; weight: number }> = [
    ...win
      .filter((w) => w.kind === "strained" || w.rowUnreadable)
      .map((w) => ({
        load: finite(w.truth.load) && (w.truth.load as number) > 0 ? (w.truth.load as number) : lightestKnown,
        weight: Math.pow(0.5, weeksAgoOfEntry(w) / STRAIN_HALF_LIFE_WEEKS),
      }))
      .filter((p): p is { load: number; weight: number } => finite(p.load)),
    ...(liveIsStrain ? [{ load: liveLoad as number, weight: 1 }] : []),
  ];

  return {
    observed: win.length,
    // How many weeks OWE the clamp a term: strained in truth, or a row this file cannot
    // read. The union, never the intersection - a corruption may add doubt and may never
    // delete a failure - and it excludes merely stretched weeks, because PLAN 4d clamps
    // on strained ones and this count is about the clamp.
    clampTermsOwed: win.filter((w) => w.kind === "strained" || w.rowUnreadable).length,
    strainedInWindow,
    strainCap: weightedStrainCap(clampPoints),
    minStrainedLoad: strainedLoads.length > 0 ? Math.min(...strainedLoads) : null,
    everyWeekStrained:
      win.length > 0 && strainedInWindow === win.length &&
      // PLAN 4d line 179 is over the clamp's whole population, so a CLEAN live reading
      // standing in for an unswept reference week switches that arm off.
      (refEntry !== null || liveLoad === null || liveIsStrain),
    minLoadInWindow: allLoads.length > 0 ? Math.min(...allLoads) : null,
    unreadableRows: unreadable.length,
    cleanInWindow,
    currentShare,
    currentStrained,
    halfOrMoreStrained,
    // The spec suite's stronger form: any week that does not vouch for health is
    // evidence the board may not offer room over. Ties count as strain.
    applies: currentStrained || halfOrMoreStrained || cleanInWindow < win.length,
  };
}

function invariantHolds(est: CeilingEstimate, facts: InvariantFacts): boolean {
  const offersRoom = est.headroomIsActionable || (est.status === "healthy" && (est.headroom ?? 0) > 0);
  return !(offersRoom && facts.applies);
}

/**
 * PLAN 4d's clamp AS AMENDED 13 AUG, stated as an inequality over any history at all
 * rather than checked on three hand-built flat ones, and keyed on the TRUTH rather than on
 * whether the row survived.
 *
 *   "weight(week)  = 0.5 ^ (weeks_ago / HALF_LIFE)      HALF_LIFE = 8 weeks
 *    strain_cap    = weighted 20th percentile of strained loads, by that weight
 *    ceiling       = min(ceiling, strain_cap - 1)"                    PLAN lines 205-207
 *   "if every observed week was strained: ceiling = min(ceiling, floor(min(load) * 0.9))"
 *                                        PLAN lines 179-180, read after the amendment as
 *                                        floor(strain_cap * 0.9): that line is the same
 *                                        minimum the amendment replaces, wearing a factor.
 *
 * The only slack is MIN_CEILING, because a strained week at load 0.5 would otherwise
 * demand a negative ceiling.
 */
function permittedCeiling(facts: InvariantFacts): { bound: number; why: string } | null {
  if (facts.strainCap === null) return null;
  let bound = facts.strainCap - ANY_STRAINED_MARGIN;
  let why =
    `age weighted 20th percentile of the strained loads is ${f2(facts.strainCap)} ` +
    `(lightest of them ${f2(facts.minStrainedLoad)}), so PLAN 4d as amended permits ${f2(bound)}`;
  if (facts.everyWeekStrained) {
    const all = Math.floor(facts.strainCap * ALL_STRAINED_FACTOR);
    if (all < bound) {
      bound = all;
      why = `every observed week strained, so PLAN 4d line 180 permits floor(${f2(facts.strainCap)} x 0.9) = ${all}`;
    }
  }
  return { bound: Math.max(bound, MIN_CEILING), why };
}

function clampInequalityHolds(est: CeilingEstimate, facts: InvariantFacts): boolean {
  const cap = permittedCeiling(facts);
  if (cap === null) return true;
  return est.ceiling <= cap.bound + 1e-9;
}

/**
 * PLAN 4c and 4d's cap on a set of rows, recomputed from the TRUTH of each week, AS
 * AMENDED 13 AUG.
 *
 *   strain_cap  PLAN 4d lines 205-207, the age weighted 20th percentile of the loads she
 *               was carrying in the strained weeks. It was `min(...)` of them until the
 *               amendment, and a minimum is what made every previous round discontinuous.
 *   estimate    PLAN 4c line 125, "an over-capacity person's current load is a ceiling",
 *               with how badly she failed saying how far below to sit - priced on the week
 *               the quantile selected, which for a single strained week is that week and
 *               makes this function's answer identical to the pre-amendment one.
 *   bound       strain_cap - 1.
 *
 * ROUND 4'S VERSION OF THIS FUNCTION IS THE ONE THE REVIEWER NAMED. It filtered on a
 * readable-and-strained predicate identical to band.ts's, so a corrupted failing week
 * dropped out of the set, the function returned null, and the assertion built on it
 * passed by having nothing to say.
 *
 * THE WINDOW IS THE CALENDAR, not `slice(-WINDOW)`. That slice was this file's own copy of
 * the round 7 blocker: the last twelve ROWS rather than the last twelve calendar weeks, so
 * one extra row anywhere in the record changed which weeks the plan was read to clamp on.
 * It is used only by hand-built ascending fixtures, so it was never wrong in practice, and
 * that is exactly the reason to delete it rather than leave it.
 */
function planClamp(weeks: ObservedWeek[], ref: string = REF_WEEK): number | null {
  const inWindow = weeks.filter((w) => {
    const ws = w.week_start as unknown;
    if (typeof ws !== "string" || !ISO_DAY.test(ws) || !ISO_DAY.test(ref)) return true;
    return weeksBackFrom(ws, ref) < WINDOW;
  });
  const strained = inWindow
    .map((w) => ({ t: truthOf(w), week: w }))
    .filter((x) => truthKind(x.t) === "strained")
    .map((x) => ({
      load: x.t.load,
      share: truthShare(x.t),
      weight: Math.pow(
        0.5,
        (typeof x.week.week_start === "string" && ISO_DAY.test(x.week.week_start) && ISO_DAY.test(ref)
          ? weeksBackFrom(x.week.week_start, ref)
          : 0) / STRAIN_HALF_LIFE_WEEKS,
      ),
    }))
    .filter((x): x is { load: number; share: number; weight: number } =>
      finite(x.load) && x.load > 0 && finite(x.share));
  if (strained.length === 0) return null;
  const cap = weightedStrainCap(strained) as number;
  // The observation the quantile selected, priced at its own share. Where two strained
  // weeks share a load, the worse share is the one that cannot flatter her.
  const at = strained.filter((x) => x.load === cap);
  const share = Math.max(...at.map((x) => Math.min(1, x.share)));
  const degrade = cap * (1 - DEGRADE_PER_OVERDUE_POINT * share);
  return Math.max(MIN_CEILING, Math.min(Math.round(degrade), Math.floor(cap - ANY_STRAINED_MARGIN)));
}

// ── calibration cases ──────────────────────────────────────────────────────────
type Row = { name: string; est: CeilingEstimate; note: string };
const rows: Row[] = [];

/**
 * Every case goes through here, and every case is checked against the invariant and
 * against basic numeric sanity whether or not the case was written to look at either.
 * That is the point: the failures this file exists to catch were all found in cases
 * somebody wrote for a different reason.
 */
function run(
  name: string,
  weeksAsc: ObservedWeek[],
  median: number | null,
  extra?: { currentLoad?: number; currentOverdueShare?: number; referenceWeekStart?: string },
  note = "",
): CeilingEstimate {
  const ref = extra?.referenceWeekStart ?? REF_WEEK;
  const facts = derive("invariantFacts", () =>
    invariantFacts(weeksAsc, ref, { load: extra?.currentLoad, share: extra?.currentOverdueShare }),
  );
  const cap = derive("permittedCeiling", () => permittedCeiling(facts));
  const wantWeeks = derive("expectedWeeksObserved", () => expectedWeeksObserved(weeksAsc, ref));
  const est = band({
    weeksAsc,
    teamMedianCeiling: median,
    referenceWeekStart: ref,
    currentLoad: extra?.currentLoad ?? null,
    currentOverdueShare: extra?.currentOverdueShare ?? null,
  });
  rows.push({ name, est, note });

  check(
    name,
    "INVARIANT: never healthy with room while strained now or in half or more of the weeks",
    invariantHolds(est, facts),
    `status ${est.status}, headroom ${f2(est.headroom)}, current share ${f2(facts.currentShare)}, ` +
      `${facts.strainedInWindow}/${facts.observed} weeks strained`,
  );
  check(
    name,
    "PLAN 4d: ceiling <= min load over the TRULY strained weeks - 1, unconditionally",
    clampInequalityHolds(est, facts),
    cap === null
      ? "no truly strained week in the window"
      : `ceiling ${est.ceiling} vs permitted ${cap.bound} (${cap.why}, ${facts.strainedInWindow} strain weeks, ` +
        `${facts.unreadableRows} unreadable rows)`,
  );
  check(
    name,
    "TRIPWIRE: band.ts's strain count equals an independent recount from the truth",
    est.strainedWeeks === facts.strainedInWindow && est.weeksObserved === facts.observed,
    `band.ts ${est.strainedWeeks} of ${est.weeksObserved}, recomputed ${facts.strainedInWindow} of ${facts.observed}`,
  );
  check(
    name,
    "CONSERVATION: every strain-bearing week in scope produces a clamp term",
    est.strainConserved && est.clampTermsFolded >= est.strainEvidenceWeeksInScope &&
      est.clampTermsFolded >= facts.clampTermsOwed,
    `band.ts ${est.strainEvidenceWeeksInScope} in scope -> ${est.clampTermsFolded} clamp terms, ` +
    `the truth owes ${facts.clampTermsOwed}`,
  );
  check(
    name,
    "NOTHING IS DROPPED: the window holds one entry per distinct week supplied",
    est.weeksObserved === wantWeeks,
    `band.ts observed ${est.weeksObserved}, the raw rows say ${wantWeeks}`,
  );
  // DEFECT 3. `agedOutStrainWeeks` was computed correctly last round, carried on a struct,
  // read only inside a string built when `strainConserved` was false - which never
  // happened - and never reached the caller at all, so "one row aged out" said the same
  // thing whether the row was a harmless old clean week or an observed failure leaving the
  // record. It is on the estimate now, and here it is checked against arithmetic this file
  // did on the raw rows rather than against the library's word for it.
  {
    const aged = derive("expectedAgedOut", () => expectedAgedOut(weeksAsc, ref));
    check(
      name,
      "THE ROWS THAT AGED OUT ARE COUNTED, and the ones that were carrying a failure are counted separately",
      est.agedOutRows === aged.rows && est.agedOutStrainWeeks >= aged.strainWeeks,
      `band.ts ${est.agedOutRows} row(s) aged out of which ${est.agedOutStrainWeeks} strain-bearing week(s), ` +
        `the raw rows say ${aged.rows} and ${aged.strainWeeks}`,
    );
  }
  check(
    name,
    "output is numerically sane",
    Number.isFinite(est.ceiling) &&
      est.ceiling >= MIN_CEILING &&
      (est.headroom === null || Number.isFinite(est.headroom)) &&
      (est.utilisation === null || Number.isFinite(est.utilisation)),
    `ceiling ${est.ceiling}, headroom ${f2(est.headroom)}, util ${f2(est.utilisation)}`,
  );
  return est;
}

/** How many weeks the library must say it observed, counted from the raw rows alone and
 *  from the calendar: one per distinct CALENDAR WEEK of the window that any row falls in,
 *  plus every row that cannot be dated at all, capped at the window. A row that cannot be
 *  ordered is still a row that happened; a row older than the twelfth week back is a row
 *  outside the window, which is a different thing from a row that vanished, and
 *  `agedOutRows` is where the library reports it.
 *
 *  Counted a second way from windowOfRows on purpose: two independent counts of "how many
 *  weeks are in scope" is what makes the assertion mean anything. */
function expectedWeeksObserved(weeksAsc: ObservedWeek[], ref: string): number {
  const anchored = ISO_DAY.test(ref);
  const slots = new Set<number>();
  let undated = 0;
  for (const w of weeksAsc) {
    const ws = w.week_start as unknown;
    if (typeof ws === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ws) && anchored) {
      const back = weeksBackFrom(ws, ref);
      // Outside the twelve calendar weeks by its own date, so it is not an observed week.
      if (back < WINDOW) slots.add(back);
    } else {
      undated++;
    }
  }
  return Math.min(slots.size + undated, WINDOW);
}

/** The rows the calendar puts outside the window, and how many DISTINCT weeks of them were
 *  carrying a failure. Counted here from the raw rows so `agedOutRows` and
 *  `agedOutStrainWeeks` can be checked against arithmetic this file did rather than
 *  against the library's word. `agedOutStrainWeeks` is round 7's defect 3: it was computed
 *  correctly, carried on a struct, read only inside a string that was never built, and
 *  never reached the caller, so "a harmless old row rolled off" and "an observed failure
 *  left the record" rendered identically. */
function expectedAgedOut(weeksAsc: ObservedWeek[], ref: string): { rows: number; strainWeeks: number } {
  const anchored = ISO_DAY.test(ref);
  const strainSlots = new Set<number>();
  let rows = 0;
  for (const w of weeksAsc) {
    const ws = w.week_start as unknown;
    if (typeof ws !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ws) || !anchored) continue;
    const back = weeksBackFrom(ws, ref);
    if (back < WINDOW) continue;
    rows++;
    if (rowUnreadable(w) || truthKind(truthOf(w)) === "strained") strainSlots.add(back);
  }
  return { rows, strainWeeks: strainSlots.size };
}

// 1. THE CASE. Nicole, exactly as PLAN 4d's amendment describes her.
{
  const g = "nicole-3-weeks";
  const est = run(g, flat(3, 32, 0.65, 43, 34), TEAM_MEDIAN, undefined, "PLAN 4d amendment");
  check(g, "own ceiling lands on the amendment's 25", Math.round(est.ownCeiling ?? 0) === 25, `own ${f2(est.ownCeiling)}`);
  // Reported unrounded. PLAN 4d's w IS 3/8 here, and the old 2dp rounding to 0.38 was
  // a reported figure disagreeing with the number the blend actually used.
  eq(g, "blend weight is 3/8", est.blendWeight, 3 / 8);
  eq(g, "unclamped blend reproduces the plan's broken 33", est.ceilingBeforeClamp, 33);
  check(g, "ceiling is below her load of 32", est.ceiling < 32, `ceiling ${est.ceiling}`);
  check(g, "she does NOT come out healthy", est.status !== "healthy", `status ${est.status}`);
  eq(g, "status is over", est.status, "over");
  eq(g, "clamp fired", est.clampApplied, true);
  eq(g, "provenance says clamped", est.provenance, "clamped");
  check(g, "headroom is negative", (est.headroom ?? 0) < 0, `headroom ${f2(est.headroom)}`);
  eq(g, "no room is offered to anybody", est.headroomIsActionable, false);
  // The damage the clamp prevents, stated as arithmetic: at the unclamped ceiling the
  // sales view would have shown a positive headroom for the person who most needs a
  // client taken away.
  const wouldHaveOffered = est.ceilingBeforeClamp - (est.currentLoad ?? 0);
  check(g, "unclamped, the board would have offered her room", wouldHaveOffered > 0, `unclamped headroom ${f2(wouldHaveOffered)}`);
  check(g, "clamped, it offers her none", (est.headroom ?? 0) < wouldHaveOffered, `${f2(est.headroom)} < ${f2(wouldHaveOffered)}`);
}

// 2. Over capacity in EVERY observed week. The chronic case PLAN 4e says the whole
//    design exists to catch.
{
  const g = "strained-every-week";
  const loads = [30, 31, 32, 33, 34, 30, 31, 32, 33, 34];
  const od = [0.50, 0.55, 0.60, 0.58, 0.60, 0.52, 0.61, 0.57, 0.63, 0.60];
  const weeks = history(10, (i) => ({ load: loads[i], overdue_share: od[i], open_tasks: 45, dated_tasks: 38 }));
  const minLoad = Math.min(...loads);
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "10 weeks, never healthy");
  check(g, "ceiling below the lightest week ever carried", est.ceiling < minLoad, `ceiling ${est.ceiling} vs min load ${minLoad}`);
  check(g, "ceiling nowhere near the heaviest week", est.ceiling < Math.max(...loads), `ceiling ${est.ceiling}`);
  eq(g, "status is over", est.status, "over");
  eq(g, "no week vouched for her", est.weeksClean, 0);
  eq(g, "no clean floor was earned", est.cleanFloor, null);
}

// 3. Zero weeks of history. A manager who started this morning.
//    Deliberately NOT "not calibrated": PLAN 4d is explicit that a new manager appears
//    on the board with a borrowed ceiling from day one. Never having looked is a
//    different thing from having looked and been unable to tell, which is case 10b.
{
  const g = "zero-weeks";
  const est = run(g, [], TEAM_MEDIAN, { currentLoad: 20 }, "day one, live load 20");
  eq(g, "borrows the team median", est.ceiling, 38);
  eq(g, "provenance borrowed", est.provenance, "borrowed");
  eq(g, "no history to weigh", est.weeksObserved, 0);
  eq(g, "blend weight zero", est.blendWeight, 0);
  eq(g, "confidence low", est.confidence, "low");
  eq(g, "still shows a status from the live load", est.status, "healthy");
  eq(g, "the clamp has nothing to bite on", est.clampApplied, false);
  eq(g, "the live figures are not stale", est.currentIsStale, false);
  eq(g, "and are labelled as the caller's", est.currentSource, "caller-live");

  const seed = run("zero-weeks-no-team", [], null, { currentLoad: 20 }, "first person on the board");
  eq("zero-weeks-no-team", "falls back to the seed", seed.ceiling, SEED_CEILING);
  eq("zero-weeks-no-team", "provenance seed", seed.provenance, "seed");
}

// 4. One week of history, both directions.
{
  const g = "one-week-healthy";
  const est = run(g, flat(1, 30, 0.05, 40, 34), TEAM_MEDIAN, undefined, "healthy, untested");
  eq(g, "one clean week", est.weeksClean, 1);
  eq(g, "confidence low", est.confidence, "low");
  check(g, "does not read as full on one clean week", est.status === "healthy", `status ${est.status}`);
  eq(g, "clamp does not fire", est.clampApplied, false);

  const h = "one-week-strained";
  const bad = run(h, flat(1, 40, 0.50, 40, 32), TEAM_MEDIAN, undefined, "already underwater in week one");
  eq(h, "blend weight is 1/8", bad.blendWeight, 1 / 8);
  check(h, "ceiling below the load being failed at", bad.ceiling < 40, `ceiling ${bad.ceiling}`);
  eq(h, "status over", bad.status, "over");
  eq(h, "clamp fired on a single week", bad.clampApplied, true);
}

// 5. A steady book. Load never varies, so nothing in the history says where she breaks,
//    and PLAN 4e's "the load at which their overdue share starts to climb" has no answer
//    to give. The ladder returns her sustained load and the bracket sits above it.
{
  const g = "steady-book-no-inflection";
  const est = run(g, flat(12, 38, 0.11, 87, 76), TEAM_MEDIAN, undefined, "Alicia-shaped, 12 identical weeks");
  eq(g, "every week vouches for her", est.weeksClean, 12);
  eq(g, "so the evidence weight is full", est.evidenceWeight, 1);
  eq(g, "ceiling is the sustained load plus stated headroom", est.ceiling, 42);
  eq(g, "status healthy", est.status, "healthy");
  eq(g, "confidence capped at medium because nobody has seen the limit", est.confidence, "medium");
  eq(g, "clamp does not fire", est.clampApplied, false);
  eq(g, "the load she carries is recorded as a floor", est.cleanFloor, 38);
}

// 6. A genuinely healthy person. The clamp must not drag them down.
{
  const g = "healthy-high-load";
  const est = run(g, flat(10, 45, 0.05, 90, 80), TEAM_MEDIAN, undefined, "45 carried clean for 10 weeks");
  eq(g, "clamp does not fire", est.clampApplied, false);
  eq(g, "ceiling untouched by the clamp", est.ceiling, est.ceilingBeforeClamp);
  check(g, "ceiling sits above the load carried", est.ceiling > 45, `ceiling ${est.ceiling}`);
  eq(g, "status healthy", est.status, "healthy");
  eq(g, "own ceiling, not borrowed", est.provenance, "own");
  eq(g, "her room is offerable", est.headroomIsActionable, true);
}

// 7. Improving, with the failures aged out of the 12 week window.
{
  const g = "improver-aged-out";
  const weeks = history(20, (i) =>
    i < 8
      ? { load: 30, overdue_share: 0.45, open_tasks: 50, dated_tasks: 44 }
      : { load: 30, overdue_share: 0.06, open_tasks: 50, dated_tasks: 44 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "8 bad weeks then 12 clean ones");
  eq(g, "only the window is read", est.weeksObserved, 12);
  eq(g, "no strained week left in the window", est.strainedWeeks, 0);
  eq(g, "clamp does not fire once the failures age out", est.clampApplied, false);
  eq(g, "status healthy again", est.status, "healthy");
}

// 7b. Improving, with the failures still inside the window. Conservative by design:
//     PLAN 4d's clamp has no recency term, so recent strain still binds. Documented
//     in the report as a known wrong answer for a fast improver.
//
//     This is also the case that constrains PLAN 4c's floor rule. She carried 30
//     cleanly eight times AND failed at 30 four times, so the clean floor must NOT
//     rescue her: when the same load produced both outcomes the bracket already
//     encodes the contradiction and PLAN 8c says err toward showing more load.
{
  const g = "improver-recent-strain";
  const weeks = history(12, (i) =>
    i < 4
      ? { load: 30, overdue_share: 0.45, open_tasks: 50, dated_tasks: 44 }
      : { load: 30, overdue_share: 0.06, open_tasks: 50, dated_tasks: 44 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "clean for 8 weeks, still held down");
  eq(g, "four strained weeks in the window", est.strainedWeeks, 4);
  check(g, "ceiling stays below the load they strained at", est.ceiling < 30, `ceiling ${est.ceiling}`);
  check(g, "reads over despite eight clean weeks (known conservative)", est.status === "over", `status ${est.status}`);
  check(g, "the clean floor does not rescue a load she also failed at", est.ceiling < 30, `ceiling ${est.ceiling}`);
}

// 8. Degrading, with load rising. PLAN 4e's own sentence: the ceiling is the load at
//    which their overdue share starts to climb, NOT the highest load they have held.
//
//    THE SEPARATE INFLECTION SEARCH IS DELETED and this case is what proves the
//    deletion cost nothing. The floor/cap pair brackets the same load from both
//    sides: she cleared 27 without slipping and started failing at 28, so the answer
//    has to sit between the lightest load she carried and 28. It does, at 24, and it
//    gets there with no change-point search, no minimum side width, no minimum step
//    and no tie-break - the four thresholds that housed two of this file's ten
//    historical defects.
{
  const g = "degrading-with-rising-load";
  const weeks = history(12, (i) => ({
    load: 20 + i,
    overdue_share: i < 8 ? 0.05 : 0.40,
    open_tasks: 50,
    dated_tasks: 44,
  }));
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "loads 20 to 31, overdue climbs at 28");
  check(g, "ceiling is below the load where overdue started to climb (28)", est.ceiling < 28, `ceiling ${est.ceiling}`);
  check(g, "and not below the lightest load she carried cleanly (20)", est.ceiling >= 20, `ceiling ${est.ceiling}`);
  check(g, "ceiling is NOT the highest load ever held", est.ceiling < 31, `ceiling ${est.ceiling}`);
  eq(g, "the heaviest clean load is recorded as her floor", est.cleanFloor, 27);
  eq(g, "status over", est.status, "over");
  eq(g, "confidence high: both a clean side and a failing side were observed", est.confidence, "high");
}

// 9. The six managers from the mockup, end to end, then the clamp in isolation.
//    Loads and services from PLAN 4a; open, dated and overdue from PLAN section 3;
//    ceilings from the approved mockup; statuses from PLAN 4c's verdict column.
const SIX = [
  { name: "Chiara",    load: 6,  overdue: 2 / 46,  open: 48, dated: 46, mockup: 36, plan: "healthy" },
  { name: "Anna",      load: 11, overdue: 4 / 47,  open: 59, dated: 47, mockup: 38, plan: "healthy" },
  { name: "Alicia",    load: 38, overdue: 8 / 76,  open: 87, dated: 76, mockup: 42, plan: "healthy" },
  { name: "Charlotte", load: 43, overdue: 11 / 53, open: 58, dated: 53, mockup: 45, plan: "stretched" },
  { name: "Makenna",   load: 43, overdue: 15 / 39, open: 45, dated: 39, mockup: 37, plan: "over" },
  { name: "Nicole",    load: 32, overdue: 22 / 34, open: 43, dated: 34, mockup: 25, plan: "over" },
] as const;

const sixTable: Array<{ name: string; computed: number; mockup: number; prov: string; status: string; clamped: boolean }> = [];
for (const m of SIX) {
  const g = `six/${m.name}`;
  const weeks = flat(12, m.load, m.overdue, m.open, m.dated);

  // The clamp in isolation, against the mockup's own hand-authored ceiling. This is
  // the amendment's literal claim: "the clamp changes none of the six managers
  // calibrated today". Charlotte at 21% is the one it turns on: she is stretched, not
  // strained, so no cap may exist for her at all.
  // Recomputed here from PLAN 4c and 4d's own arithmetic. The previous version asked
  // band.ts's own strainTerms() what the clamp was and then checked band.ts against it,
  // which is the library marking its own homework.
  const bound = derive("planClamp", () => planClamp(weeks)) ?? Number.POSITIVE_INFINITY;
  check(g, "the clamp leaves the mockup ceiling alone", bound >= m.mockup, `mockup ${m.mockup}, clamp permits ${bound}`);

  // And the whole pipeline from her history.
  const est = run(g, weeks, TEAM_MEDIAN, undefined, `mockup ${m.mockup}`);
  eq(g, "pipeline clamp does not fire either", est.clampApplied, false);
  eq(g, `status matches PLAN 4c (${m.plan})`, est.status, m.plan);
  if (m.name === "Anna" || m.name === "Chiara") {
    eq(g, "untested at this load, so the ceiling is borrowed", est.provenance, "borrowed");
  } else {
    eq(g, "calibrated from her own history", est.provenance, "own");
    eq(g, "reproduces the mockup ceiling exactly", est.ceiling, m.mockup);
  }
  sixTable.push({ name: m.name, computed: est.ceiling, mockup: m.mockup, prov: est.provenance, status: est.status, clamped: est.clampApplied });
}

// The team median must be built from calibrated people only, or it averages itself.
{
  const g = "team-median";
  const calibrated = sixTable.filter((r) => r.prov === "own").map((r) => r.computed);
  eq(g, "median of the four calibrated ceilings", teamMedianCeiling(calibrated), 40);
  eq(g, "no calibrated people yields null, not zero", teamMedianCeiling([]), null);
}

// 10. Weeks that cannot RAISE a ceiling must still be able to LOWER one.
//
// THIS FIXTURE USED TO ASSERT THE DEFECT AS CORRECT BEHAVIOUR, and that is the whole
// reason a 344/344 run meant nothing. It built a person who was 100% overdue in three
// of her six weeks and then asserted `status healthy` and `clampApplied false`, on the
// grounds that three dated tasks of forty is not a rate. Three dated tasks of forty is
// not a rate; it is still thirty-seven tasks nobody has dated and three that are all
// late, and the old strict-majority form of the invariant was vacuous at exactly 3 of 6
// so nothing caught it.
//
// The corrected expectation: those weeks cannot prove any capacity, they DO clamp, and
// she comes out over capacity rather than healthy with room.
{
  const g = "unusable-weeks";
  const weeks = history(6, (i) =>
    i < 3
      ? { load: 30, overdue_share: 1.0, open_tasks: 40, dated_tasks: 3 }   // 3 dated of 40 open
      : { load: 30, overdue_share: 0.05, open_tasks: 40, dated_tasks: 36 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "3 of 6 weeks 100% overdue on 3 dated tasks");
  eq(g, "the three clean weeks are what vouches for her, and only those", est.weeksClean, 3);
  eq(g, "100% overdue on 3 dated tasks DOES clamp", est.clampApplied, true);
  eq(g, "three of six weeks over capacity is not a healthy person", est.status, "over");
  check(g, "ceiling is below the load she was failing at", est.ceiling < 30, `ceiling ${est.ceiling}`);
  eq(g, "no room is offerable", est.headroomIsActionable, false);
  eq(g, "and the thin weeks are counted rather than deleted", est.strainedWeeks, 3);

  // CHANGED FROM THE PREVIOUS VERSION OF THIS FILE, and the change is the point.
  // The old assertion here was "falls back to borrowed rather than inventing a
  // ceiling", which encoded exactly the defect this rewrite exists to remove: six
  // weeks of unreadable data used to earn the team median, the highest number on
  // offer, and a healthy verdict with room. Weeks that existed and said nothing are a
  // finding about this person's data, not a licence to assume the team average.
  const pct = run(
    "percent-guard",
    flat(6, 30, 65, 43, 34), // 65 instead of 0.65, the percentage mistake
    TEAM_MEDIAN,
    undefined,
    "overdue share out of range",
  );
  eq("percent-guard", "an overdue share outside 0..1 is not a readable week", pct.weeksUnreadable, 6);
  eq("percent-guard", "no week vouches for her", pct.weeksClean, 0);
  eq("percent-guard", "and every one of them counts as strain, per rule 2", pct.strainedWeeks, 6);
  eq("percent-guard", "the person is NOT calibrated", pct.status, "not_calibrated");
  eq("percent-guard", "and does not borrow the median", pct.provenance, "uncalibrated");
  check("percent-guard", "no headroom is offered", (pct.headroom ?? 0) <= 0, `headroom ${f2(pct.headroom)}`);
  eq("percent-guard", "and none is offerable", pct.headroomIsActionable, false);
}

// ═══════════════════════════════════════════════════════════════════════════════
// DEFECT REGRESSIONS. One group per verified defect from the review that produced
// this rewrite. Each one failed against the previous version of band.ts.
// ═══════════════════════════════════════════════════════════════════════════════

// D1. Twelve weeks at 29% overdue: stretched every single week, never strained.
//     The old lowerBoundOnly test was "no week was strained", so this person counted
//     as never tested, borrowed the team median of 38, and came out with +8 headroom
//     and the caption "12 weeks observed, none of them near the limit". At 30.0% she
//     got 27 and -3: one percentage point moved the ceiling 11 points.
{
  const g = "d1/twelve-weeks-at-29pc";
  const est = run(g, flat(12, 30, 0.29, 60, 50), TEAM_MEDIAN, undefined, "stretched every week");
  eq(g, "twelve weeks of stretched is a test, so nothing is borrowed", est.provenance, "own");
  eq(g, "not one of them vouches for her, so the borrow is worth nothing", est.evidenceWeight, 0);
  check(g, "ceiling is nowhere near the team median", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling} vs median ${TEAM_MEDIAN}`);
  eq(g, "status is stretched, from twelve stretched weeks", est.status, "stretched");
  check(g, "the explanation does not claim she was never near the limit", !est.explanation.includes("none of them"), est.explanation);
  eq(g, "no room is offerable", est.headroomIsActionable, false);

  const over = run("d1/twelve-weeks-at-30pc", flat(12, 30, 0.30, 60, 50), TEAM_MEDIAN, undefined, "one point worse");
  eq("d1/twelve-weeks-at-30pc", "status over", over.status, "over");
  const ceilingSwing = Math.abs(est.ceiling - over.ceiling);
  const headroomSwing = Math.abs((est.headroom ?? 0) - (over.headroom ?? 0));
  check(
    "d1/twelve-weeks-at-30pc",
    "one percentage point no longer swings the ceiling by double figures",
    ceilingSwing < 10,
    `ceiling swing ${ceilingSwing} (was 11), headroom swing ${headroomSwing} (was 11)`,
  );
}

// D2. Status used to read only the current week, so a high-overdue history came out
//     healthy with room whenever this week happened to read clean.
{
  const g = "d2/eleven-stretched-then-one-clean";
  const est = run(
    g,
    history(12, (i) =>
      i < 11
        ? { load: 30, overdue_share: 0.29, open_tasks: 60, dated_tasks: 50 }
        : { load: 30, overdue_share: 0.10, open_tasks: 60, dated_tasks: 50 },
    ),
    TEAM_MEDIAN,
    undefined,
    "one clean week does not erase eleven",
  );
  check(g, "not healthy on the strength of one clean week", est.status !== "healthy", `status ${est.status}`);
  eq(g, "status stretched from sustained history", est.status, "stretched");
  check(g, "ceiling is her own, not the median", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling}`);

  // The GAUNTLET's named fail condition, in its worst form: eleven weeks at 95%
  // overdue that the old due-date-coverage gate threw away, plus one clean week.
  const h = "d2/eleven-hidden-strained-then-one-clean";
  const bad = run(
    h,
    history(12, (i) =>
      i < 11
        ? { load: 30, overdue_share: 0.95, open_tasks: 60, dated_tasks: 15 }
        : { load: 30, overdue_share: 0.10, open_tasks: 60, dated_tasks: 50 },
    ),
    TEAM_MEDIAN,
    undefined,
    "11 discarded weeks at 95% overdue",
  );
  eq(h, "the discarded weeks still count as strain", bad.strainedWeeks, 11);
  eq(h, "status over", bad.status, "over");
  check(h, "ceiling is below the load she was failing at", bad.ceiling < 30, `ceiling ${bad.ceiling}`);
  check(h, "headroom is not positive", (bad.headroom ?? 0) <= 0, `headroom ${f2(bad.headroom)}`);
  // The clean floor is now MEASURED on everybody and APPLIED only against a borrowed
  // median. She carried 30 cleanly once, so 30 is measured; she failed at 30 eleven
  // times, so it is not applied. Reporting a measurement and reporting whether it acted
  // are two different fields on purpose: the previous version conflated them and had to
  // suppress the measurement to keep the answer safe.
  eq(h, "the clean load she managed once is still measured", bad.cleanFloor, 30);
  // The floor raises the blend and the clamp then takes it back, in that order and
  // unconditionally. Reporting the raise and reporting the clamp are two fields on
  // purpose: the previous version had to suppress the measurement to keep the answer
  // safe, which is how the ordering rule got lost twice.
  eq(h, "the floor raised it and the clamp overruled it", bad.cleanFloorApplied && bad.clampApplied, true);
  check(h, "and the ceiling ends below the load she failed at", bad.ceiling < 30, `ceiling ${bad.ceiling}`);
}

// D3 / GAUNTLET. Over capacity for the ENTIRE calibration window, in three flavours,
// including the one with poor due-date hygiene that the old gate discarded entirely.
// The GAUNTLET: "A person who was over capacity for the entire calibration window does
// NOT come out with a high ceiling. Construct that case and prove it, because if this
// is wrong the dashboard certifies the exact problem it exists to catch and nothing
// else on this list matters."
{
  const cases = [
    { g: "gauntlet/whole-window-good-dates", weeks: flat(12, 30, 0.55, 60, 50), load: 30 },
    { g: "gauntlet/whole-window-poor-dates", weeks: flat(12, 30, 0.95, 60, 15), load: 30 },
    { g: "gauntlet/whole-window-rising-load", weeks: history(12, (i) => ({ load: 25 + i, overdue_share: 0.40 + i * 0.01, open_tasks: 60, dated_tasks: 40 })), load: 25 },
  ];
  for (const c of cases) {
    const est = run(c.g, c.weeks, TEAM_MEDIAN, undefined, "over capacity all window");
    check(c.g, "ceiling is BELOW the lightest load carried", est.ceiling < c.load, `ceiling ${est.ceiling} vs lightest load ${c.load}`);
    check(c.g, "ceiling is nowhere near the team median", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling} vs median ${TEAM_MEDIAN}`);
    check(c.g, "the median was not borrowed", est.provenance !== "borrowed", `provenance ${est.provenance}`);
    eq(c.g, "status over", est.status, "over");
    check(c.g, "headroom is negative", (est.headroom ?? 0) < 0, `headroom ${f2(est.headroom)}`);
    eq(c.g, "no room is offerable", est.headroomIsActionable, false);
  }
  // And the poor-dates flavour specifically: date coverage must not be an alibi.
  const hidden = band({ weeksAsc: flat(12, 30, 0.95, 60, 15), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
  eq("gauntlet/whole-window-poor-dates", "not one week vouches for her", hidden.weeksClean, 0);
  eq("gauntlet/whole-window-poor-dates", "and every one of them lowers the ceiling", hidden.strainedWeeks, 12);
  eq("gauntlet/whole-window-poor-dates", "the undated work is counted and shown", hidden.undatedTasksInWindow, 12 * 45);
}

// D3b. Nothing dated at all, and nothing alarming in what little there is. Rule 2: a
//      week with no due dates is unreadable, therefore strained, therefore it can
//      neither vouch nor be discarded. Twelve of them is the honest "we looked and
//      could not tell": not_calibrated, never median-borrowed, no room.
{
  const g = "d3/every-week-undated";
  const est = run(g, flat(12, 30, 0.0, 40, 0), TEAM_MEDIAN, undefined, "0 dated tasks of 40, every week");
  eq(g, "no week is readable", est.weeksUnreadable, 12);
  eq(g, "and all twelve count as strain", est.strainedWeeks, 12);
  eq(g, "status not_calibrated", est.status, "not_calibrated");
  eq(g, "provenance uncalibrated", est.provenance, "uncalibrated");
  check(g, "the median was NOT borrowed", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling} vs median ${TEAM_MEDIAN}`);
  check(g, "no headroom is offered", (est.headroom ?? 0) <= 0, `headroom ${f2(est.headroom)}`);
  eq(g, "and none is offerable", est.headroomIsActionable, false);
  eq(g, "confidence low", est.confidence, "low");
  check(g, "the explanation says why", est.explanation.includes("not calibrated"), est.explanation);

  const h = "d3/every-week-thin-and-alarming";
  const alarm = run(h, flat(12, 30, 0.60, 40, 3), TEAM_MEDIAN, undefined, "3 dated of 40, most of them late");
  eq(h, "three dated tasks of forty, all failing, is strain and not silence", alarm.strainedWeeks, 12);
  check(h, "not healthy", alarm.status !== "healthy", `status ${alarm.status}`);
  check(h, "no headroom offered", (alarm.headroom ?? 0) <= 0, `headroom ${f2(alarm.headroom)}`);

  // RESIDUAL, ASSERTED SO IT CANNOT BE FORGOTTEN. The same thin book with nothing
  // late now reads as twelve clean weeks and earns the borrowed median. The deleted
  // coverage gate used to catch this, and it also hid the three drowning managers
  // this file exists for, so it is not coming back. The clean-room spec suite reads
  // 2 dated of 40 at 0% overdue as a clean week too. Documented in the report; the
  // fix belongs in the weight function (PLAN 8c: unknown work is load), not here.
  const r = run("residual/thin-book-nothing-late", flat(12, 30, 0.0, 40, 2), TEAM_MEDIAN, undefined, "2 dated of 40, none late");
  eq("residual/thin-book-nothing-late", "twelve clean weeks by the share alone", r.weeksClean, 12);
  eq("residual/thin-book-nothing-late", "so the median is borrowed and room is offered", r.headroomIsActionable, true);
  eq("residual/thin-book-nothing-late", "and the 456 undated tasks are at least counted and shown", r.undatedTasksInWindow, 12 * 38);
}

// D4. The min-strained cap used to bind inside estimateOwnCeiling and be reported as
//     provenance "own", clampApplied false, with an explanation that was factually
//     false. That half of the defect is still fixed and still asserted below.
//
//     THE OTHER HALF IS NOW THE RULING, AND IT IS EXPENSIVE. Round 2 answered the
//     absurd number here (ceiling 4 from one light week that slipped) by letting PLAN
//     4c's clean floor block the clamp. That floor is what produced the 163% cliff, and
//     the ruling of 12 Aug is explicit: the floor applies ONLY against a borrowed
//     median and never against observed strain. Observed failure wins, always.
//
//     So this case now returns 4, and PLAN 4d says it should: "if any observed week was
//     strained: ceiling = min(ceiling, min(load in the strained weeks) - 1)", and the
//     lightest strained load is 5. It is a wrong answer for a real person and it is
//     wrong in the direction that withholds room rather than offers it. It is asserted
//     here rather than engineered around so that it cannot be forgotten, and it is the
//     first entry in the residual failure modes.
{
  const g = "d4/anomalous-light-strained-week";
  const weeks = history(12, (i) =>
    i < 11
      ? { load: 40, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 }
      : { load: 5, overdue_share: 0.80, open_tasks: 40, dated_tasks: 34 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "11 weeks at 40 clean, one at 5 failing");
  eq(g, "PLAN 4d's clamp is unconditional: min strained load 5, so ceiling 4", est.ceiling, 4);
  eq(g, "the clean floor is still measured", est.cleanFloor, 40);
  eq(g, "the floor did raise the blend to 40", est.cleanFloorApplied, true);
  eq(g, "and the clamp took it straight back, because observed failure outranks it", est.clampApplied, true);
  eq(g, "provenance says clamped", est.provenance, "clamped");
  check(g, "and there is a reason string for the UI to render", typeof est.clampReason === "string" && est.clampReason.length > 0, `${est.clampReason}`);
  check(g, "the explanation carries both clauses, in order", est.explanation.includes("floor on their capacity") && est.explanation.includes("capped"), est.explanation);
  check(g, "the cost is conservative, never generous: no room is offered", est.headroomIsActionable === false, `headroom ${f2(est.headroom)}`);
  check(g, "and the own estimate carries the cap too, so the median cannot be fed a lie", (est.ownCeiling ?? 99) < 5, `own ${f2(est.ownCeiling)}`);
}

// D5. PLAN 4c's floor rule in the UPWARD direction. The blend could drag a ceiling
//     below a load somebody was demonstrably carrying cleanly, and the board would
//     tell sales to take work off a manager who was fine.
{
  const g = "d5/four-clean-weeks-at-50";
  const est = run(g, flat(4, 50, 0.05, 60, 50), TEAM_MEDIAN, undefined, "carrying 50 cleanly, median 38");
  check(g, "not labelled over capacity", est.status !== "over", `status ${est.status}`);
  check(g, "the ceiling is not below the load she is carrying", est.ceiling >= 50, `ceiling ${est.ceiling}`);
  check(g, "headroom is not negative", (est.headroom ?? 0) >= 0, `headroom ${f2(est.headroom)}`);
  eq(g, "the clean floor is what held it", est.cleanFloor, 50);
  check(g, "and the board says so", est.explanation.includes("floor on their capacity"), est.explanation);

  // Sanity in the other direction: the floor must never rescue somebody who is
  // failing at the load in question. Same shape, but she is drowning at 50.
  const h = "d5/four-strained-weeks-at-50";
  const bad = run(h, flat(4, 50, 0.55, 60, 50), TEAM_MEDIAN, undefined, "failing at 50");
  eq(h, "no clean floor is earned", bad.cleanFloor, null);
  check(h, "ceiling below the load she is failing at", bad.ceiling < 50, `ceiling ${bad.ceiling}`);
  eq(h, "status over", bad.status, "over");
}

// D6. The change-point search is DELETED, and this is the case that used to break it:
//     its tie-break compared a raw step against a 2dp-rounded incumbent, so a strictly
//     smaller step overwrote a larger one and nearly doubled the ceiling on a rounding
//     artifact. Kept as a regression on the surviving code, because the shape is a
//     real one: two clean weeks, two stretched, two failing, all at rising loads. The
//     property that matters survives without any change-point maths at all.
{
  const g = "d6/rising-load-in-three-regimes";
  const weeks: ObservedWeek[] = [
    { week_start: "2026-06-01", load: 10, overdue_share: 0, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-08", load: 11, overdue_share: 0, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-15", load: 20, overdue_share: 0.2052, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-22", load: 21, overdue_share: 0.2052, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-29", load: 30, overdue_share: 0.4046, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-07-06", load: 31, overdue_share: 0.4046, open_tasks: 50, dated_tasks: 44 },
  ];
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "clean at 10-11, stretched at 20-21, failing at 30-31");
  check(g, "the ceiling is below the loads she failed at", est.ceiling < 30, `ceiling ${est.ceiling}`);
  // KNOWN FAILING SINCE ROUND 7, AND LEFT FAILING RATHER THAN WEAKENED. Round 7 bounds
  // the clamp's load by what the weeks that did NOT fail corroborate, because reading
  // `r.load` raw let one failing week's load rewritten as 1200 delete the observed
  // failure (ceiling 29 -> 49, headroom -16 -> +4, eligible for the team median). Here
  // the non-failing weeks are 10, 11, 20 and 21, whose ladder is 15.5, so the weeks she
  // failed at 30 and 31 clamp at 15.5 x (1 - 0.35 x 0.4046) = 13.3 and the ceiling comes
  // back 13 rather than the 21 to 29 this assertion asks for.
  //
  // The two demands are not both satisfiable by any bound of the form "a function of the
  // window's loads", and that is arithmetic rather than taste: this record and the
  // inflated one differ only in whether the failing weeks' loads are corroborated by
  // other weeks, and a rule that lets failing weeks corroborate each other restores the
  // inflation attack AND breaks continuity (measured: the ceiling ROSE from 14 to 22 as
  // the second week went bad). Round 7 fails toward the false alarm, per PLAN 8c, and
  // reports this line rather than editing it.
  check(g, "and not below the loads she carried while merely stretched", est.ceiling >= 21, `ceiling ${est.ceiling}`);
  eq(g, "status over: this week is a failing week", est.status, "over");
  eq(g, "no room is offerable", est.headroomIsActionable, false);
}

// D7. The reference week silently fell back to the newest row in the window and no
//     field said the rendered figures were not from the week being rendered.
{
  const g = "d7/reference-week-missing";
  const weeks = flat(12, 45, 0.02, 60, 50);
  const est = run(g, weeks, TEAM_MEDIAN, { referenceWeekStart: "2026-08-17" }, "sweep missed this week");
  eq(g, "the fallback is labelled", est.currentSource, "stale-newest");
  eq(g, "and flagged", est.currentIsStale, true);
  eq(g, "and the week the figures came from is named", est.currentWeekStart, "2026-08-10");
  check(g, "a missed sweep does not render as a healthy person", est.status !== "healthy", `status ${est.status}`);
  eq(g, "status not_calibrated", est.status, "not_calibrated");
  eq(g, "no room may be offered on stale figures", est.headroomIsActionable, false);
  check(g, "and the reason names the missing week", (est.statusReason ?? "").includes("2026-08-17"), `${est.statusReason}`);

  // A worse status from a stale week is still SHOWN, per PLAN 8c: err toward showing
  // more load, never less. Staleness may only downgrade a healthy read, never an
  // alarming one.
  const h = "d7/stale-but-alarming";
  const bad = run(h, flat(12, 45, 0.60, 60, 50), TEAM_MEDIAN, { referenceWeekStart: "2026-08-17" }, "stale AND drowning");
  eq(h, "the alarm survives the staleness", bad.status, "over");
  eq(h, "still flagged stale", bad.currentIsStale, true);

  // And the reference week present means no staleness at all.
  const ok = run("d7/reference-week-present", weeks, TEAM_MEDIAN, undefined, "sweep ran");
  eq("d7/reference-week-present", "not stale", ok.currentIsStale, false);
  eq("d7/reference-week-present", "figures come from the reference week", ok.currentSource, "reference-week");
  eq("d7/reference-week-present", "status healthy", ok.status, "healthy");
}

// D8. The defect this case was written for: a separate inflection search that tested the
//     MEAN overdue share of the low side, so an individual strained week could sit inside
//     the side the code called calm, and the resulting "load cleared without slipping"
//     was above a load the person visibly failed at. That search was DELETED - PLAN 4e's
//     rule is carried by the corroboration ladder and the clamp instead, and config.ts no
//     longer publishes tuning knobs for a detector nobody built - and this case stays,
//     because the shape it describes is what any future replacement must also survive.
{
  const g = "d8/inflection-calm-side-mean";
  const weeks: ObservedWeek[] = [
    { week_start: "2026-06-01", load: 10, overdue_share: 0.50, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-08", load: 11, overdue_share: 0, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-15", load: 12, overdue_share: 0, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-22", load: 13, overdue_share: 0, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-06-29", load: 30, overdue_share: 0.60, open_tasks: 50, dated_tasks: 44 },
    { week_start: "2026-07-06", load: 31, overdue_share: 0.60, open_tasks: 50, dated_tasks: 44 },
  ];
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "failed at 10, clean at 11-13, failed at 30-31");
  check(g, "the ceiling sits below the LIGHTEST load she failed at, not above it", est.ceiling < 10, `ceiling ${est.ceiling}`);
  eq(g, "and the cap the old calm-side test used to skip is reported", est.clampApplied, true);
  check(g, "with a reason", typeof est.clampReason === "string" && est.clampReason.length > 0, `${est.clampReason}`);

  // The same shape with that first week clean instead: no failure below 30, so the
  // ceiling is free to sit above 13. This is not just refusing to ever answer.
  const clean: ObservedWeek[] = weeks.map((w, i) => (i === 0 ? { ...w, overdue_share: 0.02 } : w));
  const ok = run(`${g}-calm`, clean, TEAM_MEDIAN, undefined, "same weeks, first one clean");
  check(g, "one week changing category moves it back up, and only that far", ok.ceiling > est.ceiling && ok.ceiling < 30, `ceiling ${ok.ceiling}`);
}

// D10. Week ordering is GUARDED, not documented. The same sixteen weeks passed
//      descending or shuffled must produce the same answer as ascending.
{
  const g = "d10/week-ordering-guard";
  const sixteen = history(16, (i) =>
    i < 8
      ? { load: 12, overdue_share: 0.70, open_tasks: 60, dated_tasks: 50 }
      : { load: 40, overdue_share: 0.03, open_tasks: 60, dated_tasks: 50 },
  );
  const asc = run(g, sixteen, TEAM_MEDIAN, undefined, "ascending");
  const desc = band({ weeksAsc: [...sixteen].reverse(), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
  // A fixed, seed-free shuffle so this stays reproducible.
  const shuffled = [...sixteen];
  for (let i = 0; i < shuffled.length; i++) {
    const j = (i * 7 + 3) % shuffled.length;
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const shuf = band({ weeksAsc: shuffled, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });

  const strip = (e: CeilingEstimate) => JSON.stringify({ ...e, weeksReordered: null });
  eq(g, "descending input gives the identical answer", strip(desc), strip(asc));
  eq(g, "shuffled input gives the identical answer", strip(shuf), strip(asc));
  eq(g, "and the reordering is reported", desc.weeksReordered, true);
  eq(g, "ascending input is not reported as reordered", asc.weeksReordered, false);
  eq(g, "the current load is the newest week by DATE, not by array position", asc.currentLoad, 40);
  eq(g, "descending input agrees", desc.currentLoad, 40);

  // Duplicated week rows: the worse of the pair is kept, per PLAN 8c.
  const dupes: ObservedWeek[] = [
    ...flat(3, 30, 0.05, 60, 50),
    { week_start: REF_WEEK, load: 30, overdue_share: 0.70, open_tasks: 60, dated_tasks: 50 },
  ];
  // Asserted through the public entry point rather than by calling the library's own
  // window function and asking it what it did.
  const dup = run("d10/duplicate-week", dupes, TEAM_MEDIAN, undefined, "two rows for the reference week");
  eq(g, "a duplicated week is counted once", dup.weeksObserved, 3);
  eq(g, "and reported", dup.duplicateWeeks, 1);
  eq(g, "keeping the worse reading", dup.currentOverdueShare, 0.70);

  // Non-ISO week starts cannot be ordered, and that is reported rather than guessed.
  const odd = band({
    weeksAsc: [{ week_start: "W2", load: 10, overdue_share: 0.1, open_tasks: 20, dated_tasks: 18 }],
    teamMedianCeiling: TEAM_MEDIAN,
    referenceWeekStart: REF_WEEK,
  });
  eq(g, "an unorderable week_start is flagged", odd.weekOrderUnverifiable, true);
  eq(g, "and the row is kept rather than dropped", odd.weeksObserved, 1);
  eq(g, "and counted as one that could not be read", odd.undatedRows, 1);
}

// THE ARCHITECTURE, asserted directly on one week at a time rather than only through
// its consequences. Rounds 1 to 3 all put a data-quality threshold between a week and
// the verdict, in three different places, so this block tests the shape rather than
// the location:
//
//   ONE CHOKE POINT      one reader of a week's fields, answering both questions in one
//                        pass.
//   SAFETY               counts as strain = strained OR unreadable, gated by nothing.
//   HEADROOM             vouches for health = clean, and nothing else vouches.
//
// ROUND 5 CHANGE: this block used to call classifyWeek() directly, which is the
// implementation's own reader, and then assert what that reader said. That is a
// tautology dressed as a test. Every assertion below now runs a one-week history through
// the public entry point and reads the counters it publishes:
//
//   strainedWeeks   the safety count: strained or unreadable
//   weeksClean      the vouching count
//   weeksStretched  neither
//   weeksUnreadable rows nobody could read
//   undatedTasksInWindow  open work with no due date, shown beside the rate per PLAN 12
{
  const g = "classification";
  const wk = (overdue: number, open: number, dated: number, load = 30): ObservedWeek =>
    ({ week_start: REF_WEEK, load, overdue_share: overdue, open_tasks: open, dated_tasks: dated });
  const one = (w: ObservedWeek) => band({ weeksAsc: [w], teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });

  const thinlyDated = one(wk(0.95, 60, 15));
  eq(g, "15 dated of 60 at 95% overdue is a failing week", thinlyDated.strainedWeeks, 1);
  eq(g, "and it does not vouch", thinlyDated.weeksClean, 0);
  eq(g, "and it is readable, so it is a failure rather than a mystery", thinlyDated.weeksUnreadable, 0);

  // Round 2's defect. Three dated tasks of sixty, all late, used to be invisible in
  // BOTH directions: "not a rate", so no health and no strain either. Fifty-seven
  // undated tasks and three that are all late is not the absence of evidence.
  const noDenominator = one(wk(1.0, 60, 3));
  eq(g, "three dated tasks of sixty, all late, is strain and not silence", noDenominator.strainedWeeks, 1);
  eq(g, "and the undated work is counted so the board can show it", noDenominator.undatedTasksInWindow, 57);

  // Round 2's minLateTasksForStrainSignal: 3, deleted and not coming back. Two late
  // tasks of six is a strained rate and counts as one.
  eq(g, "two late tasks out of six is strain", one(wk(0.34, 60, 6)).strainedWeeks, 1);

  // RULE 2, and the round-3 change. An open book with nothing dated cannot be read,
  // and unreadable folds into strained. It used to claim nothing in either direction.
  const noDatesAtAll = one(wk(0, 60, 0));
  eq(g, "an open book with nothing dated is unreadable", noDatesAtAll.weeksUnreadable, 1);
  eq(g, "and unreadable folds into strained", noDatesAtAll.strainedWeeks, 1);
  eq(g, "it certainly does not vouch for health", noDatesAtAll.weeksClean, 0);

  const wellDated = one(wk(0.05, 60, 50));
  eq(g, "a clean week is clean", wellDated.weeksClean, 1);
  eq(g, "and nothing about it counts as strain", wellDated.strainedWeeks, 0);

  // Charlotte's band. Stretched is not-clean everywhere, and never triggers the clamp.
  const stretched = one(wk(0.21, 58, 53));
  eq(g, "21% overdue is stretched", stretched.weeksStretched, 1);
  eq(g, "which does not vouch for health", stretched.weeksClean, 0);
  eq(g, "and is not an observed failure either", stretched.strainedWeeks, 0);

  // RULE 4, on a history row rather than the reference week. A malformed row is
  // classified, counted and folded into strain. Round 3 dropped it, so it read better
  // than the honest row it corrupts.
  for (const bad of [wk(1.4, 60, 50), wk(55.7, 60, 50), wk(Number.NaN, 60, 50), wk(0.05, 60, 50, Number.NaN), wk(0.05, 60, 50, -3)]) {
    const r = one(bad);
    eq(g, `a row that cannot be read is unreadable (share ${bad.overdue_share}, load ${bad.load})`, r.weeksUnreadable, 1);
    eq(g, "and counts as strain rather than being dropped", r.strainedWeeks, 1);
    eq(g, "and never vouches", r.weeksClean, 0);
    eq(g, "and is still one observed week", r.weeksObserved, 1);
  }

  // KNOWN AND DELIBERATE: 4 dated of 200 with nothing late reads as a clean week now
  // that the coverage gate is gone. The clean-room spec suite reads it the same way.
  // See residual/thin-book-nothing-late above and the residual list in the report.
  const thinlyDatedClean = one(wk(0, 200, 4));
  eq(g, "4 dated of 200 at zero overdue is read as clean", thinlyDatedClean.weeksClean, 1);
  eq(g, "with the 196 undated tasks counted, never ignored", thinlyDatedClean.undatedTasksInWindow, 196);
}

// ── weight function ────────────────────────────────────────────────────────────
// ROUND 5. These expectations used to be computed FROM WEIGHT_TUNABLES, which is the
// same fault in a different subsystem: an assertion built from the library's own
// constants moves whenever the constants move, so it can never disagree with them. The
// coefficients are copied here as literals, read off config.ts on 12 Aug 2026. The
// duplication is the point: a retune now fails this file until somebody reconciles the
// two in the same commit, which is the conversation the previous version skipped.
const WEIGHT_FIT = {
  clientBase: 1.0,
  perActiveService: 0.6,
  /** pms_properties bands, first match wins, upTo inclusive. */
  portfolioPointsFor: (properties: number) =>
    properties <= 5 ? 0 : properties <= 20 ? 0.5 : properties <= 50 ? 1.0 : 1.5,
  tierPoints: { 1: 0.75, 2: 0.25, 3: 0 } as Record<number, number>,
  /** One of the four values the live sheet actually contains, with its points. */
  businessType: "micro-resort",
  businessTypePoints: 0.5,
} as const;

{
  const g = "weight/proxy";
  const BUSINESS_TYPE = WEIGHT_FIT.businessType;
  const BT_POINTS = WEIGHT_FIT.businessTypePoints;
  const base: ClientWeightInput = {
    client_id: "c1", active_services: 3, properties: 24, tier: 2, business_type: BUSINESS_TYPE,
    estimated_hours: null, on_management_tab: true, has_live_asana_work: true,
  };
  const expected =
    WEIGHT_FIT.clientBase + 3 * WEIGHT_FIT.perActiveService + WEIGHT_FIT.portfolioPointsFor(24) +
    WEIGHT_FIT.tierPoints[2] + BT_POINTS;
  const w = computeClientWeight(base, "proxy");
  eq(g, "base + services + portfolio + tier + type", w.points, Math.round(expected * 100) / 100);
  eq(g, "the business type is recognised", w.businessTypeRecognised, true);

  // PLAN 13: six Business Tier cells hold dates. A null tier contributes zero and
  // never coerces to a number.
  const dated = computeClientWeight({ ...base, tier: "2026-01-15" }, "proxy");
  eq(g, "a date in the tier column is not a tier", dated.tier, null);
  eq(g, "and is reported as unrecognised", dated.tierRecognised, false);
  eq(g, "it contributes exactly zero, not NaN", dated.points, Math.round((w.points - WEIGHT_FIT.tierPoints[2]) * 100) / 100);
  check(g, "points stay finite", Number.isFinite(dated.points), `points ${dated.points}`);
  eq(g, "a bold zero is not a tier either", normalizeTier(0), null);
  eq(g, "an empty cell is not tier zero", normalizeTier(""), null);
  eq(g, "null is not tier zero", normalizeTier(null), null);
  eq(g, "the string 3 is tier 3", normalizeTier(" 3 "), 3);
  eq(g, "an unknown business type is flagged", computeClientWeight({ ...base, business_type: "Glamping" }, "proxy").businessTypeRecognised, false);
  eq(g, "null services do not become NaN", computeClientWeight({ ...base, active_services: null }, "proxy").points,
    Math.round((w.points - 3 * WEIGHT_FIT.perActiveService) * 100) / 100);

  // PLAN 8c: load counts a client with live Asana work even if the sheet omits it.
  const person = computePersonLoad({
    clients: [
      { ...base, client_id: "sheet-1" },
      { ...base, client_id: "sheet-2", on_management_tab: true, has_live_asana_work: false },
      { ...base, client_id: "off-sheet", on_management_tab: false, has_live_asana_work: true },
    ],
  }, "proxy");
  eq("weight/8c", "client count follows the sheet", person.clientCount, 2);
  eq("weight/8c", "load counts the off-sheet client too", person.loadClientCount, 3);
  eq("weight/8c", "and says so", person.offSheetClientCount, 1);
  eq("weight/8c", "load is the sum of all three", person.load, Math.round(3 * w.points * 100) / 100);

  // Section 5: unquantified self-reported work feeds load and stays visible.
  const withNote = computePersonLoad({ clients: [base], unquantifiedWeight: 2 }, "proxy");
  eq("weight/self-report", "self-reported weight is added", withNote.load, Math.round((w.points + 2) * 100) / 100);
  eq("weight/self-report", "and kept separately", withNote.unquantifiedPoints, 2);
}

// Hours mode has to land on the same scale, or every ceiling resets the day the
// estimates arrive (PLAN 8b).
{
  const g = "weight/hours";
  const BT = WEIGHT_FIT.businessType;
  const clients: ClientWeightInput[] = [
    { client_id: "a", active_services: 4, properties: 60, tier: 1, business_type: BT, estimated_hours: 9.5, on_management_tab: true, has_live_asana_work: true },
    { client_id: "b", active_services: 2, properties: 8, tier: 3, business_type: BT, estimated_hours: 3.2, on_management_tab: true, has_live_asana_work: true },
    { client_id: "c", active_services: 3, properties: 30, tier: 2, business_type: BT, estimated_hours: 5.4, on_management_tab: true, has_live_asana_work: true },
  ];
  const proxy = computePersonLoad({ clients }, "proxy");
  const pairs = clients.map((c) => ({ points: computeClientWeight(c, "proxy").points, hours: c.estimated_hours as number }));
  const hpp = calibrateHoursPerPoint(pairs) as number;
  const hours = computePersonLoad({ clients, hoursPerPoint: hpp }, "hours");
  const drift = Math.abs(hours.load - proxy.load) / proxy.load;
  check(g, "the unit switch leaves the total load where it was", drift < 0.01, `proxy ${f2(proxy.load)}, hours-as-points ${f2(hours.load)}, drift ${(drift * 100).toFixed(2)}%`);
  check(g, "but individual clients move, which is the point", computeClientWeight(clients[0], "hours", { hoursPerPoint: hpp }).points !== computeClientWeight(clients[0], "proxy").points, "client a should reweigh");
  check(g, "hours are reported alongside", (hours.hours ?? 0) > 0, `hours ${f2(hours.hours)}`);

  // One mis-keyed estimate must not rescale the company.
  const withTypo = calibrateHoursPerPoint([...pairs, { points: 4, hours: 400 }]) as number;
  check(g, "a 400 hour typo does not move the scale factor", Math.abs(withTypo - hpp) / hpp < 0.05, `clean ${hpp}, with typo ${withTypo}`);

  // A client with no estimate must fall back to the proxy, never to zero.
  const gap = computePersonLoad({ clients: [...clients, { ...clients[0], client_id: "d", estimated_hours: null }], hoursPerPoint: hpp }, "hours");
  eq(g, "the estimate-less client fell back to the proxy", gap.clientsOnProxyFallback, 1);
  check(g, "and still carries load", gap.load > hours.load, `${f2(gap.load)} vs ${f2(hours.load)}`);
  eq(g, "no samples means no scale factor, not 1", calibrateHoursPerPoint([]), null);
}

// ── coverage gate (PLAN 8b) ────────────────────────────────────────────────────
{
  const g = "coverage";
  const volumes = [
    { task_type: "Blog post", open_tasks: 40 },
    { task_type: "Email campaign", open_tasks: 30 },
    { task_type: "Report", open_tasks: 24 },
    { task_type: "Ad creative", open_tasks: 6 },
  ];
  const partial = computeEstimateCoverage(volumes, { "blog post": 2, "email campaign": 1.5, report: 1 });
  eq(g, "94% coverage stays on the proxy", partial.mode, "proxy");
  eq(g, "coverage is counted in tasks, not types", partial.coverage, 0.94);

  const full = computeEstimateCoverage(volumes, { "Blog Post": 2, "email campaign": 1.5, Report: 1, "ad creative": 0.5 });
  eq(g, "100% coverage switches to hours with no flag", full.mode, "hours");
  check(g, "matching is case insensitive", full.coveredTasks === 100, `covered ${full.coveredTasks}`);

  const exact = computeEstimateCoverage(
    [{ task_type: "a", open_tasks: 95 }, { task_type: "b", open_tasks: 5 }],
    { a: 1 },
  );
  eq(g, "exactly 95% is at the gate, so hours", exact.mode, "hours");

  const blank = computeEstimateCoverage(volumes, { "blog post": 2, "email campaign": 1.5, report: 1, "ad creative": 0 });
  eq(g, "a zero is a blank row, not an estimate", blank.mode, "proxy");

  const empty = computeEstimateCoverage([], { a: 1 });
  eq(g, "no open tasks does not read as 100%", empty.coverage, null);
  eq(g, "and never switches the units of the board", empty.mode, "proxy");

  const unmapped = computeEstimateCoverage(
    [{ task_type: "a", open_tasks: 60 }, { task_type: null, open_tasks: 40 }],
    { a: 1 },
  );
  eq(g, "unmapped work drags coverage down", unmapped.coverage, 0.6);
  eq(g, "and is counted", unmapped.unmappedTasks, 40);

  const ranked = rankTaskTypesByCoverage(volumes, { "blog post": 2 });
  eq(g, "form is ordered by volume", ranked[0].task_type, "blog post");
  eq(g, "running coverage after the top row", ranked[0].cumulativeCoverage, 0.4);
  eq(g, "and after the top three", ranked[2].cumulativeCoverage, 0.94);
}

// D9. The gate and the weight function used to be measured in different units and
//     never joined: coverage could report 100% and flip the board to hours while
//     every client still had estimated_hours: null and fell back to its proxy weight,
//     so the page relabelled a pure proxy number as hours. PLAN 8b names this exact
//     failure: understated hours that read as confident and correct.
{
  const g = "d9/estimates-join";
  const BT = WEIGHT_FIT.businessType;
  const client = (id: string): ClientWeightInput => ({
    client_id: id, active_services: 3, properties: 24, tier: 2, business_type: BT,
    estimated_hours: null, on_management_tab: true, has_live_asana_work: true,
  });
  const book = [client("a"), client("b")];
  const typeVolumes = [
    { task_type: "onboarding", open_tasks: 60 },
    { task_type: "reporting", open_tasks: 40 },
  ];
  const estimates = { onboarding: 2, reporting: 1.5 };
  const coverage = computeEstimateCoverage(typeVolumes, estimates);
  eq(g, "the type-level gate is satisfied", coverage.mode, "hours");

  // ...but nothing has been joined to the clients yet.
  const unjoined = selectWeightMode(coverage, book);
  eq(g, "the board does NOT switch units while every client is on the proxy", unjoined.mode, "proxy");
  eq(g, "and says which clients are missing", unjoined.clientsWithoutHours, 2);
  eq(g, "and that the gate itself was fine", unjoined.blockedByUnjoinedClients, true);
  const stillProxy = computePersonLoad({ clients: book }, unjoined.mode);
  eq(g, "so the load stays honestly on the proxy", stillProxy.mode, "proxy");
  eq(g, "with nothing silently falling back", stillProxy.clientsOnProxyFallback, 0);

  // Now perform the join the library is supposed to provide.
  const perClient = [
    { client_id: "a", task_type: "onboarding", open_tasks: 40 },
    { client_id: "a", task_type: "reporting", open_tasks: 20 },
    { client_id: "b", task_type: "onboarding", open_tasks: 20 },
    { client_id: "b", task_type: "reporting", open_tasks: 20 },
  ];
  const joined = estimateClientHours(perClient, estimates);
  eq(g, "client a is priced from its own task mix", joined.find((h) => h.client_id === "a")?.estimated_hours, 40 * 2 + 20 * 1.5);
  eq(g, "client b likewise", joined.find((h) => h.client_id === "b")?.estimated_hours, 20 * 2 + 20 * 1.5);

  const priced = applyEstimatedHours(book, joined);
  const decision = selectWeightMode(coverage, priced);
  eq(g, "with every client priced, the board switches", decision.mode, "hours");
  const inHours = computePersonLoad({ clients: priced }, decision.mode);
  eq(g, "and no client falls back to the proxy", inHours.clientsOnProxyFallback, 0);
  check(g, "the hours figure is real, not the proxy relabelled", (inHours.hours ?? 0) === 110 + 70, `hours ${f2(inHours.hours)}`);

  // A client with an unpriced task type is not partially priced: partial hours are
  // understated hours, which is the failure mode, so it stays null and on the proxy.
  const withGap = estimateClientHours(
    [...perClient, { client_id: "c", task_type: "mystery", open_tasks: 5 }, { client_id: "c", task_type: "onboarding", open_tasks: 10 }],
    estimates,
  );
  eq(g, "a partially priced client is not given a partial number", withGap.find((h) => h.client_id === "c")?.estimated_hours, null);
  eq(g, "and its unpriced tasks are counted", withGap.find((h) => h.client_id === "c")?.unpricedTasks, 5);
  const withGapBook = applyEstimatedHours([...book, client("c")], withGap);
  eq(g, "one unpriced client keeps the whole board on the proxy", selectWeightMode(coverage, withGapBook).mode, "proxy");

  // An empty book must never switch the units either.
  eq(g, "an empty book does not switch units", selectWeightMode(coverage, []).mode, "proxy");
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROUND THREE. The defect was not fixed twice, it was MOVED twice: round 1 gated the
// strain path in isUsableWeek, round 2 gated it in `rateMeaningful` and
// `minLateTasksForStrainSignal`. Everything below asserts the general rule rather than
// the specific location, because the specific location is what kept changing.
// ═══════════════════════════════════════════════════════════════════════════════

// R1. DATE-HYGIENE INVARIANCE. The one property that would have caught all three
//     rounds at once, and the reason it is first: it does not care where the gate is.
//
//     Hold the loads, the shares, the open book and the reference week fixed. Sweep
//     only dated_tasks on the strained weeks, from 1 to the whole book. The ceiling,
//     the status and the clamp must not move by a single point, because how many due
//     dates a drowning manager set is not a fact about her capacity.
//     Two shapes, because they fail differently. In the first the failing weeks are
//     LIGHTER than the clean ones, so PLAN 4d's clamp is what binds. In the second they
//     are HEAVIER, so the bracket is what binds - and that second shape is the one that
//     caught a live residual while this suite was being written: undocumenting a heavy
//     failing week used to remove it from the bracket entirely and RAISE the ceiling by
//     three points. Hiding your due dates must never buy you capacity.
{
  const g = "r1/date-hygiene-invariance";
  const DATED = [1, 2, 3, 4, 5, 8, 15, 30, 45, 60];
  const shapes = [
    { label: "fails light, clamp binds", bad: 20, good: 30 },
    { label: "fails heavy, bracket binds", bad: 40, good: 25 },
  ];
  for (const s of shapes) {
    const results: Array<{ dated: number; ceiling: number; status: string; strained: number }> = [];
    for (const dated of DATED) {
      const weeks = history(12, (i) =>
        i < 6
          ? { load: s.bad, overdue_share: 1.0, open_tasks: 60, dated_tasks: dated }
          : { load: s.good, overdue_share: 0.04, open_tasks: 60, dated_tasks: 50 },
      );
      const est = run(`${g}/${s.label}/dated-${dated}`, weeks, TEAM_MEDIAN, undefined, `${dated} dated tasks in the failing weeks`);
      results.push({ dated, ceiling: est.ceiling, status: est.status, strained: est.strainedWeeks });
    }
    const first = results[0];
    check(
      g,
      `${s.label}: the ceiling does not move as due-date coverage on the failing weeks varies 1..60`,
      results.every((r) => r.ceiling === first.ceiling),
      results.map((r) => `${r.dated}:${r.ceiling}`).join(" "),
    );
    check(
      g,
      `${s.label}: nor does the status`,
      results.every((r) => r.status === first.status),
      results.map((r) => `${r.dated}:${r.status}`).join(" "),
    );
    check(
      g,
      `${s.label}: and all six failing weeks are counted at every level of coverage`,
      results.every((r) => r.strained === 6),
      results.map((r) => `${r.dated}:${r.strained}`).join(" "),
    );
    check(
      g,
      `${s.label}: fewer due dates never buys a higher ceiling`,
      results.every((r) => r.ceiling <= results[results.length - 1].ceiling),
      `thin ${results[0].ceiling} vs fully dated ${results[results.length - 1].ceiling}`,
    );
  }
}

// R2. THE DROWNING MANAGER WITH NO DUE DATES. Round 3's first blocker, verbatim: 200
//     open tasks, 4 dated, all four late, in five of twelve weeks. Round 2 filtered the
//     "was she ever tested" question on `rateMeaningful`, so those weeks could not make
//     `lowerBoundOnly` false, and she borrowed the team median of 38 with +23 of
//     offerable room.
{
  const g = "r2/drowning-on-4-dated-of-200";
  const weeks = history(12, (i) =>
    i < 5
      ? { load: 60, overdue_share: 1.0, open_tasks: 200, dated_tasks: 4 }
      : { load: 15, overdue_share: 0, open_tasks: 30, dated_tasks: 25 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "5 of 12 weeks 100% overdue on 4 dated of 200");
  eq(g, "the five weeks she was drowning in are counted", est.strainedWeeks, 5);
  check(g, "she does NOT borrow the team median", est.provenance !== "borrowed", `provenance ${est.provenance}`);
  check(g, "the ceiling is nowhere near the highest number on the board", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling} vs median ${TEAM_MEDIAN}`);
  check(g, "her room is a fraction of the +23 the old version offered", (est.headroom ?? 0) < 5, `headroom ${f2(est.headroom)}`);
  eq(g, "the 196 undated tasks a week are counted, not discarded", est.undatedTasksInWindow, 5 * 196 + 7 * 5);
  eq(g, "and only the seven clean weeks vouch for her", est.weeksClean, 7);

  // The milder version from the same report: 6 of 12 at 98% overdue, load 45.
  const h = "r2/milder-6-of-12-at-98pc";
  const mild = run(
    h,
    history(12, (i) =>
      i < 6
        ? { load: 45, overdue_share: 0.98, open_tasks: 200, dated_tasks: 4 }
        : { load: 15, overdue_share: 0, open_tasks: 30, dated_tasks: 25 },
    ),
    TEAM_MEDIAN,
    undefined,
    "half her weeks at 98% overdue",
  );
  check(h, "half her weeks over capacity is not a healthy person", mild.status !== "healthy", `status ${mild.status}`);
  eq(h, "no room is offerable", mild.headroomIsActionable, false);
  check(h, "and the median is not borrowed", mild.ceiling < TEAM_MEDIAN, `ceiling ${mild.ceiling}`);
}

// R3. THE CLEAN FLOOR MUST NOT OUTRANK OBSERVED FAILURE. Round 3's second blocker.
//     Six clean weeks at 50, five weeks at 90% overdue on load 20, one clean reference
//     week at 30. Round 2 returned ceiling 50, healthy, +20 of offerable room.
{
  const g = "r3/clean-floor-never-beats-strain";
  const weeks = history(12, (i) =>
    i < 6
      ? { load: 50, overdue_share: 0.05, open_tasks: 60, dated_tasks: 60 }
      : i < 11
        ? { load: 20, overdue_share: 0.90, open_tasks: 60, dated_tasks: 40 }
        : { load: 30, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 },
  );
  const est = run(g, weeks, TEAM_MEDIAN, undefined, "6 clean at 50, 5 failing at 20");
  check(g, "PLAN 4d requires a ceiling at or below 19", est.ceiling <= 19, `ceiling ${est.ceiling}`);
  eq(g, "she is over capacity, not healthy with room", est.status, "over");
  eq(g, "no room is offerable", est.headroomIsActionable, false);
  eq(g, "the 50 she carried cleanly is still measured", est.cleanFloor, 50);
  check(g, "and whatever it lifted, the clamp took back", est.ceiling <= 19 && est.clampApplied, `ceiling ${est.ceiling}, clamped ${est.clampApplied}`);
}

// R4. NOT_CALIBRATED MAY NOT CARRY A GENEROUS CEILING. The report's case reached
//     not_calibrated through a thin-denominator downgrade that no longer exists (thin
//     evidence of strain is still evidence of strain, so she now reads over). Both
//     exits are asserted: the state is unreachable by that route, and wherever
//     not_calibrated IS reached the headroom cannot be positive.
{
  const g = "r4/thin-majority-no-longer-launders-strain";
  for (const bad of [7, 8, 9, 10, 11]) {
    const est = run(
      `${g}/${bad}-bad-weeks`,
      history(12, (i) =>
        i < bad
          ? { load: 45, overdue_share: 0.98, open_tasks: 90, dated_tasks: 4 }
          : { load: 20, overdue_share: 0.05, open_tasks: 40, dated_tasks: 30 },
      ),
      TEAM_MEDIAN,
      undefined,
      `${bad} weeks at 98% overdue on 4 dated tasks`,
    );
    eq(`${g}/${bad}-bad-weeks`, "a majority of failing weeks reads as over, not as unknown", est.status, "over");
    check(`${g}/${bad}-bad-weeks`, "the team median is not handed to her", est.ceiling < TEAM_MEDIAN, `ceiling ${est.ceiling}`);
    check(`${g}/${bad}-bad-weeks`, "headroom is not positive", (est.headroom ?? 0) <= 0, `headroom ${f2(est.headroom)}`);
  }

  // Every route that still reaches not_calibrated, checked for the same thing.
  const h = "r4/not-calibrated-never-offers-room";
  const routes: Array<{ what: string; est: CeilingEstimate }> = [
    { what: "no readable week", est: run(`${h}/evidenceless`, flat(12, 30, 0.0, 40, 0), TEAM_MEDIAN, undefined, "nothing dated, 40 open") },
    { what: "stale week", est: run(`${h}/stale`, flat(12, 45, 0.02, 60, 50), TEAM_MEDIAN, { referenceWeekStart: "2026-08-17" }, "sweep missed") },
    {
      what: "corrupt week",
      // flat(11) already ends ON the reference week, so the corrupt row must REPLACE it
      // rather than be appended: orderWeeks now prefers a readable duplicate over an
      // unreadable one, which would otherwise discard the corruption under test.
      est: run(
        `${h}/corrupt`,
        [...flat(11, 30, 0.05, 60, 50).slice(0, 10), { week_start: REF_WEEK, load: 30, overdue_share: 1.4, open_tasks: 60, dated_tasks: 50 }],
        TEAM_MEDIAN,
        undefined,
        "share written as a percentage",
      ),
    },
  ];
  for (const r of routes) {
    eq(h, `${r.what}: status not_calibrated`, r.est.status, "not_calibrated");
    check(h, `${r.what}: headroom is not positive`, (r.est.headroom ?? 0) <= 0, `headroom ${f2(r.est.headroom)}`);
    eq(h, `${r.what}: and none is offerable`, r.est.headroomIsActionable, false);
    check(
      h,
      `${r.what}: the ceiling does not sit above the load she is carrying`,
      r.est.currentLoad === null || r.est.ceiling <= r.est.currentLoad,
      `ceiling ${r.est.ceiling} vs load ${f2(r.est.currentLoad)}`,
    );
  }
}

// R5. CORRUPT INPUT MUST BE AT LEAST AS CONSERVATIVE AS ABSENT INPUT. Round 2 had this
//     exactly backwards: a reference-week row the sweep wrote wrongly kept
//     currentSource "reference-week" and currentIsStale false while its share was
//     silently nulled, so a unit bug produced a healthy person with offerable room,
//     while a merely MISSING week correctly failed closed.
{
  const g = "r5/corrupt-vs-absent";
  const clean = flat(11, 30, 0.05, 60, 50);
  const refStart = clean[clean.length - 1].week_start;
  const corruptions = [
    { what: "share as a percentage", row: { load: 30, overdue_share: 1.4, open_tasks: 60, dated_tasks: 50 } },
    { what: "negative share", row: { load: 30, overdue_share: -0.2, open_tasks: 60, dated_tasks: 50 } },
    { what: "NaN share", row: { load: 30, overdue_share: Number.NaN, open_tasks: 60, dated_tasks: 50 } },
    { what: "zero open book", row: { load: 30, overdue_share: 0.05, open_tasks: 0, dated_tasks: 0 } },
    { what: "negative load", row: { load: -30, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 } },
  ];
  const absent = band({
    weeksAsc: clean.slice(0, 10),
    teamMedianCeiling: TEAM_MEDIAN,
    referenceWeekStart: refStart,
  });
  const RANKED: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };
  for (const c of corruptions) {
    const est = run(
      `${g}/${c.what}`,
      [...clean.slice(0, 10), { week_start: refStart, ...c.row }],
      TEAM_MEDIAN,
      undefined,
      c.what,
    );
    eq(`${g}/${c.what}`, "the corrupt row is labelled as corrupt", est.currentSource, "reference-week-corrupt");
    eq(`${g}/${c.what}`, "and flagged", est.referenceWeekCorrupt, true);
    eq(`${g}/${c.what}`, "and treated as stale, not as this week", est.currentIsStale, true);
    eq(`${g}/${c.what}`, "no room is offerable", est.headroomIsActionable, false);
    // "At least as conservative" is a statement about what is OFFERED, not about the
    // ceiling in isolation: a corruption that removes the current load entirely leaves
    // no headroom to compare, which is the most conservative outcome available. So the
    // ceilings are compared only when both sides have a load to compare them against.
    check(
      `${g}/${c.what}`,
      "corrupt is no more flattering than absent",
      RANKED[est.status] <= RANKED[absent.status] &&
        (est.headroomIsActionable ? absent.headroomIsActionable : true) &&
        Math.max(est.headroom ?? 0, 0) <= Math.max(absent.headroom ?? 0, 0) &&
        (est.currentLoad === null || absent.currentLoad === null || est.ceiling <= absent.ceiling),
      `corrupt ${est.status}/ceiling ${est.ceiling}/headroom ${f2(est.headroom)} vs ` +
        `absent ${absent.status}/ceiling ${absent.ceiling}/headroom ${f2(absent.headroom)}`,
    );
    check(`${g}/${c.what}`, "and the row is counted rather than hidden", est.weeksUnreadable >= 1, `unreadable ${est.weeksUnreadable}`);
  }
  eq(g, "the absent-week baseline itself fails closed", absent.status, "not_calibrated");
}

// R6. RULE 4 ON A HISTORY ROW RATHER THAN THE REFERENCE WEEK. Round 3's second
//     blocker, verbatim. weekEvidence dropped any malformed history row, so a share
//     written as 55.7 instead of 0.557 removed an observed failure from the record
//     entirely: the ceiling rose from 36 to 43 and the offered headroom doubled.
//
//     Absent is the right yardstick, and it is the only one available: nothing can
//     recover the honest reading from a corrupt row. What the rewrite guarantees is
//     that a corrupt row is never DELETED, so it can never read better than the row
//     not being there at all, and it always costs the person the healthy verdict.
{
  const g = "r6/corrupt-history-row-vs-absent";
  const honestRow: ObservedWeek = { week_start: MONDAYS[17], load: 40.5, overdue_share: 0.557, open_tasks: 34, dated_tasks: 30 };
  const rest: ObservedWeek[] = [
    { week_start: MONDAYS[18], load: 42.7, overdue_share: 0.041, open_tasks: 38, dated_tasks: 30 },
    { week_start: REF_WEEK, load: 29, overdue_share: 0.001, open_tasks: 65, dated_tasks: 57 },
  ];
  const honest = run(`${g}/honest`, [honestRow, ...rest], TEAM_MEDIAN, undefined, "0.557, read correctly");
  const absent = run(`${g}/absent`, rest, TEAM_MEDIAN, undefined, "the row is simply missing");
  const corruptions: Array<{ what: string; row: ObservedWeek }> = [
    { what: "share on a 0..100 scale", row: { ...honestRow, overdue_share: 55.7 } },
    { what: "NaN load", row: { ...honestRow, load: Number.NaN } },
    { what: "negative load", row: { ...honestRow, load: -3 } },
    { what: "NaN share", row: { ...honestRow, overdue_share: Number.NaN } },
  ];
  for (const c of corruptions) {
    const est = run(`${g}/${c.what}`, [c.row, ...rest], TEAM_MEDIAN, undefined, c.what);
    eq(`${g}/${c.what}`, "the row is counted, not dropped", est.weeksUnreadable, 1);
    eq(`${g}/${c.what}`, "and it counts as strain", est.strainedWeeks, 1);
    eq(`${g}/${c.what}`, "three weeks observed, not two", est.weeksObserved, 3);
    check(`${g}/${c.what}`, "the ceiling is no higher than with the row absent", est.ceiling <= absent.ceiling, `corrupt ${est.ceiling} vs absent ${absent.ceiling}`);
    check(`${g}/${c.what}`, "no room is offered, where absent offers plenty", est.headroomIsActionable === false && absent.headroomIsActionable === true, `corrupt ${f2(est.headroom)} offerable=${est.headroomIsActionable}, absent ${f2(absent.headroom)} offerable=${absent.headroomIsActionable}`);
    check(`${g}/${c.what}`, "and it is not healthy, where absent is", est.status !== "healthy", `status ${est.status}`);
  }
  check(g, "the honest reading offers no room either", honest.headroomIsActionable === false, `honest headroom ${f2(honest.headroom)}`);
  // RESIDUAL, stated rather than hidden: a corrupt row cannot reproduce the honest
  // CEILING, because the share it would have been read at is gone. It can only be
  // held at or below the absent baseline, which it is.
  check(g, "known cost: the corrupt ceiling still sits above the honest one", honest.ceiling <= absent.ceiling, `honest ${honest.ceiling}, absent ${absent.ceiling}`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONTINUITY. Non-negotiable as of round 3: no single week changing category may move
// the ceiling by more than a bounded amount, and no week BECOMING strained may ever
// raise it. Round 2 moved a ceiling from 19 to 50 - 163% - and flipped "over capacity"
// to "room for 20 more points" when one week changed hands.
//
// The sweep runs the whole clean/strained split across a 12 week window, for several
// load pairings, and asserts four things:
//
//   C1  monotone non-increasing in the number of strained weeks. A week becoming
//       strained may never raise the ceiling. This is the property round 2 violated and
//       it is the one that matters, because the dangerous direction is upward.
//   C2  a PURE category change - same load on both sides, so only the category moves -
//       must not move the ceiling at all once strain is established.
//   C3  at most ONE transition in the entire sweep may exceed 25%, and it must be
//       downward. That transition is the first observed failure, and PLAN 4d makes it
//       unavoidable: "if any observed week was strained" is a step function by
//       construction. See the residual failure modes.
//   C4  PLAN 4d's clamp inequality at every split with strain in it.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const g = "continuity";
  const PAIRS: Array<{ clean: number; strained: number; share: number; dated: number; label: string }> = [
    { clean: 30, strained: 30, share: 0.90, dated: 40, label: "same load, pure category change" },
    { clean: 30, strained: 30, share: 0.31, dated: 40, label: "same load, barely strained" },
    { clean: 30, strained: 30, share: 1.00, dated: 3, label: "same load, no due dates in the bad weeks" },
    { clean: 50, strained: 20, share: 0.90, dated: 40, label: "the round-2 cliff shape" },
    { clean: 20, strained: 50, share: 0.90, dated: 40, label: "fails heavy, clean light" },
    { clean: 45, strained: 44, share: 0.60, dated: 30, label: "adjacent loads" },
  ];

  let bigJumpsTotal = 0;
  let anyUpward = 0;
  const traces: string[] = [];

  for (const p of PAIRS) {
    const ceilings: number[] = [];
    const statuses: string[] = [];
    for (let k = 0; k <= 11; k++) {
      // The k oldest weeks are strained; the newest 12-k are clean, so the reference
      // week is a clean week at a FIXED load across the whole sweep. Only the split
      // moves, which is what makes this a test of continuity rather than of the
      // current week.
      const weeks = history(12, (i) =>
        i < k
          ? { load: p.strained, overdue_share: p.share, open_tasks: 60, dated_tasks: p.dated }
          : { load: p.clean, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 },
      );
      const est = band({ weeksAsc: weeks, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
      ceilings.push(est.ceiling);
      statuses.push(est.status);

      const facts = invariantFacts(weeks, REF_WEEK);
      check(g, `C4 ${p.label}: clamp inequality at ${k} strained weeks`, clampInequalityHolds(est, facts),
        `ceiling ${est.ceiling}, lightest strained load ${f2(facts.minStrainedLoad)}`);
      check(g, `${p.label}: invariant at ${k} strained weeks`, invariantHolds(est, facts),
        `status ${est.status}, headroom ${f2(est.headroom)}`);
    }

    // C1. Monotone non-increasing.
    const rises = ceilings.map((c, i) => (i > 0 && c > ceilings[i - 1] ? i : -1)).filter((i) => i >= 0);
    anyUpward += rises.length;
    check(g, `C1 ${p.label}: a week becoming strained never raises the ceiling`, rises.length === 0,
      rises.length === 0 ? ceilings.join(" -> ") : `rose at splits ${rises.join(",")}: ${ceilings.join(" -> ")}`);

    // C3. At most one transition over 25%.
    const big: number[] = [];
    for (let i = 1; i < ceilings.length; i++) {
      const from = ceilings[i - 1];
      const delta = Math.abs(ceilings[i] - from);
      if (from > 0 && delta / from > 0.25) big.push(i);
    }
    bigJumpsTotal += big.length;
    check(g, `C3 ${p.label}: at most one transition exceeds 25%`, big.length <= 1,
      big.length <= 1 ? `${big.length} big transition${big.length === 1 ? "" : "s"}: ${ceilings.join(" -> ")}` : `${big.length} at splits ${big.join(",")}: ${ceilings.join(" -> ")}`);
    // And it is always downward, which C1 already guarantees but which is the half of
    // C3 that actually matters: round 2's cliff was a 163% RISE. The one big step is the
    // first observed failure, which PLAN 4d makes unavoidable: "if any observed week was
    // strained" is a step function by construction.
    check(g, `C3 ${p.label}: and every big transition is downward`,
      big.every((i) => ceilings[i] < ceilings[i - 1]),
      `big transitions at ${big.join(",") || "none"}: ${ceilings.join(" -> ")}`);

    // C2. Pure category change, once strain is established.
    if (p.clean === p.strained) {
      const settled = ceilings.slice(1);
      check(g, `C2 ${p.label}: no further movement at all once strain is established`,
        settled.every((c) => c === settled[0]), ceilings.join(" -> "));
    }

    traces.push(`  ${p.label.padEnd(46)} ${ceilings.map((c, i) => `${i}:${c}${statuses[i][0]}`).join(" ")}`);
  }

  check(g, "no upward move anywhere in any sweep", anyUpward === 0, `${anyUpward} upward moves`);
  check(g, "the whole family of sweeps contains at most one big step each", bigJumpsTotal <= PAIRS.length, `${bigJumpsTotal} across ${PAIRS.length} sweeps`);

  console.log("\nCONTINUITY SWEEP (split k = strained weeks of 12, ceiling and status)");
  for (const t of traces) console.log(t);
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONTINUITY SWEEP, PER NAMED CASE, ONE WEEK AT A TIME. New in round 4, and the
// direct answer to round 3's third defect: changing ONE of Chiara's twelve weeks to
// 4 dated tasks moved her ceiling from 38 to 7, a 31 point swing, and removed her
// from the sales view - with no change to any overdue share anywhere.
//
// For every named case, every week position, and every classification a week can
// have, the whole pipeline is re-run and four properties are asserted.
//
//   CS1  THE BOUND. If the varied week is not an observed failure in either version -
//        so the set of loads the person has visibly failed at is unchanged - the
//        ceiling may move by at most
//
//            bound = ceil(ceiling / weeks observed) + 2
//
//        JUSTIFICATION, and it is arithmetic rather than taste. The only term in the
//        whole file that is graded by a single week is the borrow, which spans at
//        most (median - own) <= ceiling and is weighted by evidenceWeight =
//        clean / weeks. One week moves that weight by exactly 1/weeks, hence
//        ceiling/weeks. The +2 is rounding on the ceiling plus the 5% gap between the
//        clean and stretched margins on the peak week. Chiara's 31 point swing is
//        five times her bound of 6, so it fails this sweep if it is ever reintroduced.
//
//   CS2  THE ONLY PERMITTED STEP. If the varied week IS an observed failure in either
//        version, the answer is allowed to step, because PLAN 4d's clamp is a step
//        function by construction: "if any observed week was strained: ceiling =
//        min(ceiling, min(load in the strained weeks) - 1)". What is asserted is that
//        the step is the plan's own arithmetic and nothing else: the ceiling sits at
//        or below the clamp recomputed here from the raw rows, and making the week
//        the failing one never moves the answer up.
//
//   CS3  RULE 4, UNIFORMLY. Every unreadable variant is compared against the same
//        history with that week DELETED. Corrupt may never read better than absent,
//        at any position, not only the reference week.
//
//   CS4  THE READABLE LADDER. At a fixed position and a fixed load,
//        ceiling(clean) >= ceiling(stretched) >= ceiling(strained). A week reading
//        worse may never buy capacity.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const g = "continuity/one-week";
  const NAMED: Array<{ name: string; weeks: ObservedWeek[] }> = [
    { name: "chiara, PLAN 4c", weeks: flat(12, 6, 2 / 46, 48, 46) },
    { name: "anna, PLAN 4c", weeks: flat(12, 11, 4 / 47, 59, 47) },
    { name: "alicia, PLAN 4c", weeks: flat(12, 38, 8 / 76, 87, 76) },
    { name: "charlotte, PLAN 4c", weeks: flat(12, 43, 11 / 53, 58, 53) },
    { name: "makenna, PLAN 4c", weeks: flat(12, 43, 15 / 39, 45, 39) },
    { name: "nicole, PLAN 4c", weeks: flat(12, 32, 22 / 34, 43, 34) },
    { name: "new manager, three clean weeks", weeks: flat(3, 12, 0.02, 34, 30) },
    { name: "degrading, load rising 20 to 31", weeks: history(12, (i) => ({ load: 20 + i, overdue_share: i < 8 ? 0.05 : 0.4, open_tasks: 50, dated_tasks: 44 })) },
    { name: "drowning, 4 dated of 200", weeks: history(12, (i) => (i < 5 ? { load: 60, overdue_share: 1, open_tasks: 200, dated_tasks: 4 } : { load: 15, overdue_share: 0, open_tasks: 30, dated_tasks: 25 })) },
    { name: "six clean at 50, five failing at 20", weeks: history(12, (i) => (i < 6 ? { load: 50, overdue_share: 0.05, open_tasks: 60, dated_tasks: 60 } : i < 11 ? { load: 20, overdue_share: 0.9, open_tasks: 60, dated_tasks: 40 } : { load: 30, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 })) },
  ];

  /**
   * Every classification one week can have, AND every order of magnitude its load can
   * have. Round 4 varied the category at every position and never the load, which is how
   * "eleven weeks at 20 and one week logged at 200 returns a ceiling of 220" survived a
   * green run: nothing in the suite ever moved a load.
   *
   * The readable variants are honest re-writes: that week really was clean, or really
   * was carried at ten times the load, so the truth is the row. The unreadable ones are
   * CORRUPTIONS of the week that actually happened, so they carry the original week's
   * truth across with mutateRow and stay strained if the week was strained.
   */
  const variantsFor = (w: ObservedWeek) => [
    { label: "clean", row: { ...w, overdue_share: 0.02, dated_tasks: Math.max(20, w.dated_tasks) }, unreadable: false, loadChanged: false },
    { label: "clean but 4 dated", row: { ...w, overdue_share: 0.02, dated_tasks: 4 }, unreadable: false, loadChanged: false },
    { label: "clean but 20 of 48 dated", row: { ...w, overdue_share: 0.02, open_tasks: 48, dated_tasks: 20 }, unreadable: false, loadChanged: false },
    { label: "stretched", row: { ...w, overdue_share: 0.2, dated_tasks: Math.max(20, w.dated_tasks) }, unreadable: false, loadChanged: false },
    { label: "strained", row: { ...w, overdue_share: 0.5, dated_tasks: Math.max(20, w.dated_tasks) }, unreadable: false, loadChanged: false },
    { label: "load x10", row: { ...w, load: Math.round(w.load * 1000) / 100 }, unreadable: false, loadChanged: true },
    { label: "load x0.1", row: { ...w, load: Math.round(w.load * 10) / 100 }, unreadable: false, loadChanged: true },
    { label: "load 200", row: { ...w, load: 200 }, unreadable: false, loadChanged: true },
    { label: "unreadable, no due dates", row: mutateRow(w, { dated_tasks: 0 }), unreadable: true, loadChanged: false },
    { label: "unreadable, share on a 0..100 scale", row: mutateRow(w, { overdue_share: w.overdue_share * 100 + 1.5 }), unreadable: true, loadChanged: false },
    { label: "unreadable, NaN share", row: mutateRow(w, { overdue_share: Number.NaN }), unreadable: true, loadChanged: false },
    { label: "unreadable, NaN load", row: mutateRow(w, { load: Number.NaN }), unreadable: true, loadChanged: false },
    { label: "unreadable, negative load", row: mutateRow(w, { load: -3 }), unreadable: true, loadChanged: false },
  ];

  /** Truth, never the row's readability. */
  const trulyStrained = (w: ObservedWeek) => derive("truthKind", () => truthKind(truthOf(w))) === "strained";
  const planCap = (weeks: ObservedWeek[]): number | null => derive("planClamp", () => planClamp(weeks));

  const ceilingOf = (weeks: ObservedWeek[]) =>
    band({ weeksAsc: weeks, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK }).ceiling;

  let cs1 = 0, cs2 = 0, cs3 = 0, cs4 = 0, cs5 = 0, cs6 = 0, cs7 = 0;
  let worstBounded = { name: "-", label: "-", i: -1, delta: 0, bound: Number.POSITIVE_INFINITY };
  const traces: string[] = [];

  for (const c of NAMED) {
    const base = band({ weeksAsc: c.weeks, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
    const bound = Math.ceil(base.ceiling / Math.max(1, base.weeksObserved)) + 2;
    let worstHere = 0;

    for (let i = 0; i < c.weeks.length; i++) {
      const swap = (row: ObservedWeek) => c.weeks.map((w, k) => (k === i ? row : w));
      const withoutWeek = c.weeks.filter((_, k) => k !== i);
      const absentCeiling = ceilingOf(withoutWeek);
      const ladder: Record<string, number> = {};

      for (const v of variantsFor(c.weeks[i])) {
        const est = band({ weeksAsc: swap(v.row), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
        ladder[v.label] = est.ceiling;
        const delta = est.ceiling - base.ceiling;
        const crossesFailure = trulyStrained(c.weeks[i]) || trulyStrained(v.row);
        // Corrupting the week being RENDERED is not an evidence question. PLAN 8a:
        // "a partial sweep must never render as a healthy team", so a reference week
        // that cannot be read means there are no figures for this week and the board
        // refuses rather than estimates - which holds the ceiling at her current load
        // by design (R4). That is a binary condition by nature, so it is excluded from
        // CS1 and asserted on its own terms in CS5 below.
        const rendersThisWeek = c.weeks[i].week_start === REF_WEEK && v.unreadable;
        // A HEAVIER CLEAN WEEK BEING RENDERED is the one term in the whole file that is
        // allowed to track a single week's load one for one, and PLAN 4c line 123 is why:
        // "A healthy person's current load is a floor on their max. Alicia is handling 38
        // at 11% overdue, so her capacity is at least 38." A manager clearing 380 cleanly
        // this week is not over capacity at 42. So it is excluded from CS1's borrow-based
        // bound and asserted on its own terms in CS6.
        const heavierCurrentClean =
          v.loadChanged && c.weeks[i].week_start === REF_WEEK && v.row.load > c.weeks[i].load;

        // CS2, now on EVERY variant rather than only the ones that cross a failure: the
        // clamp is an upper bound on any history at all, so there is no reason to check
        // it selectively.
        cs2++;
        {
          const permitted = planCap(swap(v.row));
          check(
            g,
            `CS2 ${c.name}: week ${i} as "${v.label}" respects the clamp recomputed from the truth`,
            permitted === null || est.ceiling <= permitted,
            `ceiling ${est.ceiling}, PLAN 4d permits ${permitted === null ? "-" : permitted}`,
          );
        }

        if (heavierCurrentClean) {
          // CS6. It may reach the load she is clearing. It may not exceed it, and it may
          // not turn a load spike into room (PLAN 4e line 210).
          cs6++;
          const roomBefore = Math.max(0, base.ceiling - v.row.load);
          check(
            g,
            `CS6 ${c.name}: week ${i} rendered at load ${v.row.load} reaches that load and no further`,
            est.ceiling <= Math.max(base.ceiling, v.row.load) && (est.headroom ?? 0) <= roomBefore + 1e-9,
            `ceiling ${base.ceiling} -> ${est.ceiling} at load ${v.row.load}, headroom ${f2(est.headroom)}, permitted ${f2(roomBefore)}`,
          );
        } else if (v.loadChanged) {
          // CS7. THE LOAD BOUND, and the one round 4 did not have because round 4 never
          // moved a load. PLAN 4e line 210: "the ceiling is not the highest load they
          // have held. It is the load at which their overdue share starts to climb." So
          // re-logging ONE week at any load whatsoever may not push the ceiling past
          // what the OTHER weeks already carried. Round 4's live defect - eleven weeks
          // at 20, one week logged at 200, ceiling 220 - fails this by 200 points.
          //
          // CS1's bound does not cover this and was never meant to: it is derived from
          // the borrow term, which is graded by 1/weeks. The ladder responds to a load
          // change through the median, which is a different term with a different bound.
          cs7++;
          const otherLoads = c.weeks
            .filter((_, k) => k !== i)
            .map((w) => w.load)
            .filter((l) => Number.isFinite(l) && l > 0);
          const permitted = Math.max(base.ceiling, otherLoads.length > 0 ? Math.max(...otherLoads) : base.ceiling);
          check(
            g,
            `CS7 ${c.name}: week ${i} re-logged at ${v.row.load} stays inside what the other weeks carried`,
            est.ceiling <= permitted,
            `${base.ceiling} -> ${est.ceiling} at load ${v.row.load}, other weeks reached ${otherLoads.length > 0 ? Math.max(...otherLoads) : "-"}, permitted ${permitted}`,
          );
        } else if (!crossesFailure && !rendersThisWeek) {
          // CS1. Nothing about her observed failures changed, so nothing may step.
          cs1++;
          if (Math.abs(delta) > worstHere) worstHere = Math.abs(delta);
          if (Math.abs(delta) - bound > worstBounded.delta - worstBounded.bound) {
            worstBounded = { name: c.name, label: v.label, i, delta: Math.abs(delta), bound };
          }
          check(
            g,
            `CS1 ${c.name}: week ${i} as "${v.label}" moves the ceiling at most ${bound}`,
            Math.abs(delta) <= bound,
            `${base.ceiling} -> ${est.ceiling} (delta ${delta}, bound ${bound} = ceil(${base.ceiling}/${base.weeksObserved}) + 2)`,
          );
        } else {
          // The step PLAN 4d's clamp is allowed to make is checked above, on every
          // variant. What is left to say here is about its DIRECTION.
          if (trulyStrained(v.row) && !trulyStrained(c.weeks[i])) {
            check(
              g,
              `CS2 ${c.name}: week ${i} becoming a failing week never raises the ceiling`,
              est.ceiling <= base.ceiling,
              `${base.ceiling} -> ${est.ceiling}`,
            );
          }
        }

        if (v.unreadable) {
          // CS3. Corrupt is never better than absent, at every position.
          cs3++;
          check(
            g,
            `CS3 ${c.name}: week ${i} "${v.label}" is no better than deleting the row`,
            est.ceiling <= absentCeiling,
            `corrupt ${est.ceiling} vs absent ${absentCeiling}`,
          );
          // CS3b, new in round 5. PLAN 4f gate 4 line 266: "No input where corrupt or
          // absent data produces a more generous answer than the truth. Swept, not
          // argued." Absent is the weaker yardstick and it was the only one here; this
          // is the same comparison against the week as it ACTUALLY was.
          check(
            g,
            `CS3b ${c.name}: week ${i} "${v.label}" is no more generous than the honest week`,
            est.ceiling <= base.ceiling,
            `corrupt ${est.ceiling} vs honest ${base.ceiling}`,
          );
          if (rendersThisWeek) {
            // CS5. The staleness step, on its own terms: it may only ever lower, it
            // must offer nothing, and it must say so rather than estimate.
            cs5++;
            check(
              g,
              `CS5 ${c.name}: an unreadable reference week only ever lowers, and offers nothing`,
              est.ceiling <= base.ceiling && est.headroomIsActionable === false && est.currentIsStale === true,
              `${base.ceiling} -> ${est.ceiling}, offerable ${est.headroomIsActionable}, stale ${est.currentIsStale}, status ${est.status}`,
            );
          }
        }
      }

      // CS4. The readable ladder at a fixed position and a fixed load.
      cs4++;
      check(
        g,
        `CS4 ${c.name}: week ${i} clean >= stretched >= strained`,
        ladder["clean"] >= ladder["stretched"] && ladder["stretched"] >= ladder["strained"],
        `clean ${ladder["clean"]}, stretched ${ladder["stretched"]}, strained ${ladder["strained"]}`,
      );
      // CS7. THE LOAD LADDER, which round 4 never had. A week logged at 200 may not buy
      // more capacity than the same week logged at ten times its real load, and neither
      // may buy more than the week as it actually was, unless the week being rendered is
      // the one that moved (CS6). PLAN 4e line 210: the ceiling is not the highest load
      // they have held.
      if (c.weeks[i].week_start !== REF_WEEK) {
        check(
          g,
          `CS7 ${c.name}: week ${i} logged at 200 does not out-earn the same week at its real load`,
          ladder["load 200"] <= Math.max(base.ceiling, ladder["load x10"]),
          `real ${base.ceiling}, x10 ${ladder["load x10"]}, at 200 ${ladder["load 200"]}, x0.1 ${ladder["load x0.1"]}`,
        );
      }
    }

    traces.push(
      `  ${c.name.padEnd(36)} ceiling ${String(base.ceiling).padStart(3)}  bound ${String(bound).padStart(2)}  ` +
        `worst single-week move without a change of failure: ${worstHere}`,
    );
  }

  console.log("\nCONTINUITY SWEEP, ONE WEEK AT A TIME (every position x every classification)");
  for (const t of traces) console.log(t);
  console.log(
    `  ${cs1} bounded-move checks, ${cs2} clamp-step checks, ${cs3} corrupt-vs-absent checks, ${cs4} category ladder checks, ` +
      `${cs5} staleness checks, ${cs6} rendered-load-floor checks, ${cs7} load-bound checks. ` +
      `Tightest margin: ${worstBounded.name} week ${worstBounded.i} as "${worstBounded.label}" moved ${worstBounded.delta} against a bound of ${worstBounded.bound}.`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// S. SENSITIVITY. THE ASSERTION A MINIMUM COULD NOT HAVE PASSED.
//
// Seven rounds had one signature: one week appears or disappears and the ceiling moves
// twenty to thirty-five points. Round 7's trigger was not corrupt data at all. Backfilling
// ONE genuinely missed weekly snapshot - honest, clean, correctly stamped with its own
// Monday - moved a manager from ceiling 17 and over capacity to 38 and eighteen points of
// offerable room. Across four thousand randomised records, 5.5% became more generous from
// a single honest row.
//
// So the property is stated directly, over the same named cases the continuity sweep uses,
// and over the class of perturbation that has no business moving anything:
//
//   S1  ADD one honest CLEAN row at any vacant calendar slot, or REMOVE any row that is
//       not strain-bearing. The record's set of observed failures is identical either way,
//       so the ceiling may move by at most BOUND.
//
//   S2  THE AMENDMENT'S OWN CLAIM, measured against the statistic it replaced. Eleven weeks
//       strained at load 40 and ONE strained at load 10: adding or removing that one
//       anomalous week may move the ceiling by at most BOUND. The pre-amendment clamp -
//       `min(load in the strained weeks) - 1`, PLAN 4d line 178 as it read before 13 Aug -
//       is computed here beside it, so "the old statistic could not have passed this" is a
//       number produced in this run rather than a claim about code nobody can execute.
//
// THE BOUND, and it is arithmetic rather than taste.
//
//   bound = max(3, 0.25 x ceiling) + blendTerm
//
//   0.25 x ceiling. Two terms in this file are graded by a share of the window and nothing
//   else is: `evidenceWeight` scales the borrow, which spans at most |median - own| and
//   therefore at most the ceiling, and `readabilityWeight` scales the proven load, which is
//   bounded by the ladder and therefore also by the ceiling. One week moves each by exactly
//   1/n, so the two together move the answer by at most 2 x ceiling / n. That is 25% at the
//   eight weeks PLAN 4d calls fully calibrated and 16.7% at the twelve week window these
//   cases use, so 25% is the structural bound at the shortest window the plan treats as
//   calibrated at all. Measured on this run, the worst of 201 perturbations is 4%.
//
//   The flat 3. Rounding at both ends is 2 points whatever the ceiling is, and minCeiling
//   is a third; on a ceiling of 4 a percentage bound is meaningless.
//
//   blendTerm. PLAN 4d's `w = min(weeks_observed / 8, 1)` is a step of 1/8 per week below
//   eight weeks observed, and it is the specification rather than an artefact, so a case
//   with fewer than eight weeks carries |median - ceiling| / 8 on top. Every case with a
//   full window carries none of it.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const g = "sensitivity";
  /** How generous a verdict is. "We do not know" is not a flavour of healthy. */
  const RANKED_GENEROSITY: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };
  const NAMED: Array<{ name: string; weeks: ObservedWeek[]; median: number | null }> = [
    { name: "chiara, PLAN 4c", weeks: flat(12, 6, 2 / 46, 48, 46), median: TEAM_MEDIAN },
    { name: "anna, PLAN 4c", weeks: flat(12, 11, 4 / 47, 59, 47), median: TEAM_MEDIAN },
    { name: "alicia, PLAN 4c", weeks: flat(12, 38, 8 / 76, 87, 76), median: TEAM_MEDIAN },
    { name: "charlotte, PLAN 4c", weeks: flat(12, 43, 11 / 53, 58, 53), median: TEAM_MEDIAN },
    { name: "makenna, PLAN 4c", weeks: flat(12, 43, 15 / 39, 45, 39), median: TEAM_MEDIAN },
    { name: "nicole, PLAN 4c", weeks: flat(12, 32, 22 / 34, 43, 34), median: TEAM_MEDIAN },
    { name: "new manager, three clean weeks", weeks: flat(3, 12, 0.02, 34, 30), median: TEAM_MEDIAN },
    { name: "degrading, load rising 20 to 31", weeks: history(12, (i) => ({ load: 20 + i, overdue_share: i < 8 ? 0.05 : 0.4, open_tasks: 50, dated_tasks: 44 })), median: TEAM_MEDIAN },
    { name: "drowning, 4 dated of 200", weeks: history(12, (i) => (i < 5 ? { load: 60, overdue_share: 1, open_tasks: 200, dated_tasks: 4 } : { load: 15, overdue_share: 0, open_tasks: 30, dated_tasks: 25 })), median: TEAM_MEDIAN },
    { name: "six clean at 50, five failing at 20", weeks: history(12, (i) => (i < 6 ? { load: 50, overdue_share: 0.05, open_tasks: 60, dated_tasks: 60 } : i < 11 ? { load: 20, overdue_share: 0.9, open_tasks: 60, dated_tasks: 40 } : { load: 30, overdue_share: 0.05, open_tasks: 60, dated_tasks: 50 })), median: TEAM_MEDIAN },
    // ROUND 7'S BLOCKER, verbatim: eleven clean weeks, a two week sweep outage, and one
    // strained week on the far side of it.
    {
      name: "the round 7 blocker: outage, strain beyond it",
      weeks: [
        { week_start: MONDAYS[7], load: 40, overdue_share: 0.5, dated_tasks: 100, open_tasks: 100 },
        ...MONDAYS.slice(9).map((week_start) => ({ week_start, load: 20, overdue_share: 0.05, dated_tasks: 100, open_tasks: 100 })),
      ],
      median: TEAM_MEDIAN,
    },
    { name: "no team median at all", weeks: flat(12, 25, 0.05, 60, 55), median: null },
  ];

  const ceilingOf = (weeks: ObservedWeek[], median: number | null) =>
    band({ weeksAsc: weeks, teamMedianCeiling: median, referenceWeekStart: REF_WEEK }).ceiling;
  /** The load an added row carries: the case's own median, so the corroboration ladder
   *  does not move and the measurement is about the WEEK COUNT rather than about a new
   *  load nobody has seen. */
  const medianLoad = (weeks: ObservedWeek[]) => {
    const xs = weeks.map((w) => w.load).filter(finite).sort((a, b) => a - b);
    return xs.length === 0 ? 20 : xs[Math.floor(xs.length / 2)];
  };
  const slotsOf = (weeks: ObservedWeek[]) => new Set(weeks.map((w) => weeksBackFrom(w.week_start, REF_WEEK)));
  const strainRow = (w: ObservedWeek) =>
    derive("truthKind", () => truthKind(truthOf(w))) === "strained" || derive("rowUnreadable", () => rowUnreadable(w));

  let s1 = 0;
  let worst = { name: "-", how: "-", from: 0, to: 0, bound: 0, ratio: 0 };
  const traces: string[] = [];

  for (const c of NAMED) {
    const honest = ceilingOf(c.weeks, c.median);
    const n = c.weeks.length;
    const blendTerm = n < 8 && c.median !== null ? Math.abs(c.median - honest) / 8 : 0;
    const bound = Math.max(3, 0.25 * honest) + blendTerm;
    const load = medianLoad(c.weeks);
    const occupied = slotsOf(c.weeks);
    let worstHere = 0;

    // ADD one honest clean row at every vacant slot. Slot 0 is excluded and the exclusion
    // is PLAN 4c line 123 rather than convenience: "a healthy person's current load is a
    // floor on their max" makes the CURRENT week's clean load a floor at its own value, so
    // supplying one where there was none is the single term the plan intends to track one
    // week for one. It is asserted on its own terms by the continuity sweep's CS6.
    for (let slot = 1; slot < MONDAYS.length; slot++) {
      if (occupied.has(slot)) continue;
      const added: ObservedWeek = {
        week_start: MONDAYS[MONDAYS.length - 1 - slot],
        load, overdue_share: 0.02, dated_tasks: 40, open_tasks: 44,
      };
      const got = ceilingOf([...c.weeks, added], c.median);
      const delta = Math.abs(got - honest);
      worstHere = Math.max(worstHere, delta);
      s1++;
      check(
        g,
        `S1 ${c.name}: one honest clean row backfilled ${slot} week(s) back moves the ceiling by at most ${f2(bound)}`,
        delta <= bound + 1e-9,
        `${honest} -> ${got} (delta ${delta}, ${honest === 0 ? "-" : `${Math.round((delta / honest) * 100)}%`}, bound ${f2(bound)})`,
      );
      if (honest > 0 && delta / honest > worst.ratio) worst = { name: c.name, how: `+1 clean row at slot ${slot}`, from: honest, to: got, bound, ratio: delta / honest };
    }

    // REMOVE every row that is not strain-bearing.
    //
    // THE REFERENCE WEEK IS EXCLUDED FROM THE BOUND, and the exclusion is PLAN 8a rather
    // than convenience: "a partial sweep must never render as a healthy team". Deleting
    // the row for the week being rendered leaves the board with no figures for this week
    // at all, and the answer is a refusal - not_calibrated, no offerable room, the ceiling
    // held at the load she is carrying - which is binary by nature and cannot be a
    // percentage of anything. Measured: chiara 38 healthy with 32 points of room becomes 6
    // not_calibrated with none. That is the SAFE direction and it is asserted as such
    // below, and on its own terms by the continuity sweep's CS5 and by r4.
    for (let i = 0; i < c.weeks.length; i++) {
      if (strainRow(c.weeks[i])) continue;
      if (c.weeks[i].week_start === REF_WEEK) {
        const gone = band({ weeksAsc: c.weeks.filter((_, k) => k !== i), teamMedianCeiling: c.median, referenceWeekStart: REF_WEEK });
        const base = band({ weeksAsc: c.weeks, teamMedianCeiling: c.median, referenceWeekStart: REF_WEEK });
        s1++;
        check(
          g,
          `S1 ${c.name}: deleting the week being rendered refuses rather than estimates (PLAN 8a)`,
          gone.ceiling <= base.ceiling && !(gone.headroomIsActionable && !base.headroomIsActionable) &&
            (RANKED_GENEROSITY[gone.status] ?? 0) <= (RANKED_GENEROSITY[base.status] ?? 0),
          `${base.status}/ceiling ${base.ceiling}/room ${base.headroomIsActionable} -> ` +
            `${gone.status}/ceiling ${gone.ceiling}/room ${gone.headroomIsActionable}`,
        );
        continue;
      }
      const got = ceilingOf(c.weeks.filter((_, k) => k !== i), c.median);
      const delta = Math.abs(got - honest);
      worstHere = Math.max(worstHere, delta);
      s1++;
      check(
        g,
        `S1 ${c.name}: removing non-failing week ${i} moves the ceiling by at most ${f2(bound)}`,
        delta <= bound + 1e-9,
        `${honest} -> ${got} (delta ${delta}, bound ${f2(bound)})`,
      );
      if (honest > 0 && delta / honest > worst.ratio) worst = { name: c.name, how: `-1 clean row at index ${i}`, from: honest, to: got, bound, ratio: delta / honest };
    }

    traces.push(
      `  ${c.name.padEnd(42)} ceiling ${String(honest).padStart(3)}  bound ${f2(bound).padStart(5)}  ` +
        `worst single strain-neutral week: ${worstHere}`,
    );
  }

  // ---- S2. The amendment's own claim, against the statistic it replaced ------------
  {
    const heavy = (week_start: string): ObservedWeek => ({ week_start, load: 40, overdue_share: 0.5, dated_tasks: 60, open_tasks: 60 });
    const anomalous: ObservedWeek = { week_start: MONDAYS[MONDAYS.length - 6], load: 10, overdue_share: 0.5, dated_tasks: 60, open_tasks: 60 };
    const without = MONDAYS.slice(MONDAYS.length - 12).filter((_, k) => k !== 6).map(heavy);
    const with_ = [...without, anomalous];
    const a = ceilingOf(without, TEAM_MEDIAN);
    const b = ceilingOf(with_, TEAM_MEDIAN);
    const bound = Math.max(3, 0.25 * a);
    check(
      g,
      "S2 one anomalous light week among eleven heavy failing ones does not set the ceiling",
      Math.abs(b - a) <= bound + 1e-9,
      `${a} without it -> ${b} with it (delta ${Math.abs(b - a)}, bound ${f2(bound)})`,
    );
    // PLAN 4d line 178 AS IT READ BEFORE 13 AUG, computed here so the comparison is a
    // measurement rather than a citation.
    const preAmendment = (weeks: ObservedWeek[]) => {
      const loads = weeks
        .map((w) => truthOf(w))
        .filter((t) => truthKind(t) === "strained")
        .map((t) => t.load)
        .filter((l): l is number => finite(l) && l > 0);
      return loads.length === 0 ? null : Math.max(MIN_CEILING, Math.min(...loads) - ANY_STRAINED_MARGIN);
    };
    const oldA = derive("preAmendmentClamp", () => preAmendment(without));
    const oldB = derive("preAmendmentClamp", () => preAmendment(with_));
    const oldDelta = oldA === null || oldB === null ? 0 : Math.abs(oldB - oldA);
    check(
      g,
      "S2 and the statistic the amendment replaced could not have passed it",
      oldA !== null && oldB !== null && oldDelta > Math.max(3, 0.25 * (oldA as number)),
      `PLAN 4d before 13 Aug, min(strained load) - 1: ${oldA} without the week -> ${oldB} with it ` +
        `(delta ${oldDelta}, which is ${oldA === null || oldA === 0 ? "-" : Math.round((oldDelta / (oldA as number)) * 100)}% against the same bound of ${f2(Math.max(3, 0.25 * (oldA ?? 0)))})`,
    );
    traces.push(
      `  ${"S2 one anomalous week among eleven".padEnd(42)} amended ${a} -> ${b}   ` +
        `pre-amendment minimum ${oldA} -> ${oldB}`,
    );
  }

  console.log("\nSENSITIVITY: what one week may move (PLAN 4d as amended 13 Aug)");
  for (const t of traces) console.log(t);
  console.log(
    `  ${s1} strain-neutral single-week perturbations. Worst: ${worst.name}, ${worst.how}, ` +
      `${worst.from} -> ${worst.to} (${Math.round(worst.ratio * 100)}% against a bound of ${f2(worst.bound)}).`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// M. THE MUTATION CASES, NEW IN ROUND 5
//
// One base history, mutated one field at a time, with the truth held fixed across the
// mutation. Eleven clean weeks at load 20, and one week where she carried the same load
// 20 with 200 tasks open and 190 of them late. That week is STRAINED, full stop, so PLAN
// 4d line 178 permits a ceiling of at most 19 and PLAN 4f gate 4 line 266 says no
// corrupt input may produce a more generous answer than the truth.
//
// These are the cases neither suite could ask about before, because both decided what a
// week was by reading the row that the mutation had just damaged.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const CLEAN = { load: 20, overdue_share: 0.025, open_tasks: 44, dated_tasks: 40 };
  const FAILING = { load: 20, overdue_share: 0.95, open_tasks: 200, dated_tasks: 200 };
  const FAIL_AT = 5;
  /** Not the reference week: these cases are about the RECORD, not about staleness. */
  const base = () => history(12, (i) => (i === FAIL_AT ? { ...FAILING } : { ...CLEAN }));
  const TRUTH_BOUND = 19;

  const honest = run("mutation/base-honest", base(), TEAM_MEDIAN, undefined, "one honest failing week among eleven clean");
  eq("mutation/base-honest", "status over", honest.status, "over");
  check("mutation/base-honest", `ceiling at or below PLAN 4d's ${TRUTH_BOUND}`, honest.ceiling <= TRUTH_BOUND, `ceiling ${honest.ceiling}`);
  eq("mutation/base-honest", "no room is offerable", honest.headroomIsActionable, false);

  const RANKED: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };
  const MUTATIONS: Array<{ label: string; patch: Record<string, unknown>; extra?: (e: CeilingEstimate, name: string) => void }> = [
    { label: "due-dates-removed", patch: { dated_tasks: 0 } },
    { label: "due-dates-removed-share-zeroed", patch: { dated_tasks: 0, overdue_share: 0 } },
    { label: "share-on-0-to-100-scale", patch: { overdue_share: 95 } },
    { label: "nan-load", patch: { load: Number.NaN } },
    {
      label: "week-start-as-a-Date",
      patch: { week_start: new Date("2026-07-06T00:00:00Z") },
      extra: (e, name) => {
        eq(name, "the undateable row is counted, never dropped", e.undatedRows, 1);
        eq(name, "and the order is reported as unverifiable", e.weekOrderUnverifiable, true);
        eq(name, "and the window still holds twelve weeks", e.weeksObserved, 12);
      },
    },
  ];

  for (const m of MUTATIONS) {
    const name = `mutation/${m.label}`;
    const weeks = base().map((w, i) => (i === FAIL_AT ? mutateRow(w, m.patch) : w));
    const est = run(name, weeks, TEAM_MEDIAN, undefined, `week ${FAIL_AT}: ${m.label}`);
    check(name, "she does not read as healthy", est.status !== "healthy", `status ${est.status}`);
    eq(name, "no room is offerable", est.headroomIsActionable, false);
    check(
      name,
      `PLAN 4d line 178: the week was truly strained at load 20, so the ceiling is at or below ${TRUTH_BOUND}`,
      est.ceiling <= TRUTH_BOUND,
      `ceiling ${est.ceiling}, permitted ${TRUTH_BOUND}`,
    );
    check(
      name,
      "PLAN 4f gate 4 line 266: corrupting the row is never more generous than the truth",
      est.ceiling <= honest.ceiling && RANKED[est.status] <= RANKED[honest.status],
      `honest ${honest.status}/ceiling ${honest.ceiling} vs corrupt ${est.status}/ceiling ${est.ceiling}`,
    );
    m.extra?.(est, name);
  }

  // Duplicate rows, both ways round. The flattering twin must lose to the honest row,
  // and so must the corrupt twin: ranking unreadable above strained would let a corrupt
  // duplicate LAUNDER an observed failure, which is worse than either row alone.
  const twinAt = MONDAYS.slice(-12)[FAIL_AT];
  for (const twin of [
    { label: "duplicate-flattering-twin", row: { week_start: twinAt, load: 20, overdue_share: 0.02, open_tasks: 44, dated_tasks: 40 } },
    { label: "duplicate-corrupt-twin", row: { week_start: twinAt, load: 20, overdue_share: 95, open_tasks: 200, dated_tasks: 200 } },
  ]) {
    const name = `mutation/${twin.label}`;
    // The twin describes the SAME week, so it carries that week's truth.
    const twinRow = withTruth({ ...twin.row } as ObservedWeek, truthOf(base()[FAIL_AT]));
    const est = run(name, [...base(), twinRow], TEAM_MEDIAN, undefined, "two rows for the failing week");
    eq(name, "the duplicate is reported", est.duplicateWeeks, 1);
    eq(name, "and the window still holds twelve weeks", est.weeksObserved, 12);
    check(name, "she does not read as healthy", est.status !== "healthy", `status ${est.status}`);
    eq(name, "no room is offerable", est.headroomIsActionable, false);
    check(
      name,
      `PLAN 8c line 559, err toward showing more load: the honest failing row wins, so the ceiling stays at or below ${TRUTH_BOUND}`,
      est.ceiling <= TRUTH_BOUND,
      `ceiling ${est.ceiling}, permitted ${TRUTH_BOUND}`,
    );
  }

  // A single week with an enormous load. PLAN 4e line 210: the ceiling is not the
  // highest load they have held. Round 4 returned 220 from eleven weeks at 20 and one
  // week logged at 200, and offered two hundred points of room.
  const ENORMOUS = 5000;
  const spike = history(12, () => ({ ...CLEAN }));
  const inHistory = run(
    "mutation/enormous-load-in-history",
    spike.map((w, i) => (i === FAIL_AT ? { ...w, load: ENORMOUS } : w)),
    TEAM_MEDIAN,
    undefined,
    "one week logged at 5000",
  );
  check("mutation/enormous-load-in-history", "the ceiling is not the enormous load", inHistory.ceiling < ENORMOUS, `ceiling ${inHistory.ceiling}`);
  check(
    "mutation/enormous-load-in-history",
    "nor anything above the larger of the team median and what the rest of the window carried",
    inHistory.ceiling <= Math.max(TEAM_MEDIAN, CLEAN.load),
    `ceiling ${inHistory.ceiling} vs permitted ${Math.max(TEAM_MEDIAN, CLEAN.load)}`,
  );
  check(
    "mutation/enormous-load-in-history",
    "and a ceiling resting on one uncorroborated week may not vote in the team median",
    inHistory.eligibleForTeamMedian === false || inHistory.ceiling <= Math.max(TEAM_MEDIAN, CLEAN.load),
    `eligible ${inHistory.eligibleForTeamMedian}, ceiling ${inHistory.ceiling}`,
  );
  const thisWeek = run(
    "mutation/enormous-load-this-week",
    spike.map((w, i) => (i === 11 ? { ...w, load: ENORMOUS } : w)),
    TEAM_MEDIAN,
    undefined,
    "the week being rendered is logged at 5000",
  );
  // PLAN 4c line 123 makes the load she is clearing NOW a floor on her max, so the
  // ceiling may reach it. It may not exceed it, and it may not turn a spike into room.
  check("mutation/enormous-load-this-week", "the ceiling does not exceed the load being carried", thisWeek.ceiling <= ENORMOUS, `ceiling ${thisWeek.ceiling}`);
  eq("mutation/enormous-load-this-week", "and no room is offered on top of it", thisWeek.headroomIsActionable, false);
}

// ═══════════════════════════════════════════════════════════════════════════════
// L. THE LOAD CONTINUITY SWEEP, NEW IN ROUND 5
//
// Round 4's per-week sweep moved a week's CATEGORY at every position and never its LOAD.
// That is how "eleven weeks at 20 and one week logged at 200 returns a ceiling of 220"
// survived a clean run: nothing in either suite ever moved a load. Four shapes, and
// every expectation is a statement about the numbers this file generated.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const g = "load-continuity";

  // L1. A clean history at load X. Healthy at every load, room at every load, ceiling
  // never below the load she is carrying (PLAN 4c line 123), and one point of load may
  // not move the ceiling by more than two: one point of movement plus a point of
  // rounding at each end.
  {
    let bad = 0;
    let jumps = 0;
    let previous: { x: number; ceiling: number } | null = null;
    const trace: string[] = [];
    for (let x = 1; x <= 80; x++) {
      const est = band({ weeksAsc: flat(12, x, 0.02, 44, 40), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
      if (est.status !== "healthy" || est.headroomIsActionable !== true || est.ceiling < x) bad++;
      if (previous !== null && Math.abs(est.ceiling - previous.ceiling) > 2) jumps++;
      previous = { x, ceiling: est.ceiling };
      if (x === 1 || x % 16 === 0) trace.push(`${x}:${est.ceiling}`);
    }
    check(g, "L1 twelve clean weeks read healthy with room at every load from 1 to 80", bad === 0, `${bad} loads did not, trace ${trace.join(" ")}`);
    check(g, "L1 and one point of load never moves the ceiling by more than two", jumps === 0, `${jumps} jumps, trace ${trace.join(" ")}`);
  }

  // L2. The same ramp, failing at 65% every week. PLAN 4d line 180 caps every one of
  // them at floor(X x 0.9).
  {
    let bad = 0;
    let jumps = 0;
    let previous: { x: number; ceiling: number } | null = null;
    const trace: string[] = [];
    for (let x = 2; x <= 80; x++) {
      const est = band({ weeksAsc: flat(12, x, 0.65, 43, 34), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
      const bound = derive("L2 all-strained bound", () => Math.max(MIN_CEILING, Math.floor(x * ALL_STRAINED_FACTOR)));
      if (est.status === "healthy" || est.headroomIsActionable === true || est.ceiling > bound) bad++;
      if (previous !== null && Math.abs(est.ceiling - previous.ceiling) > 2) jumps++;
      previous = { x, ceiling: est.ceiling };
      if (x === 2 || x % 16 === 0) trace.push(`${x}:${est.ceiling}`);
    }
    check(g, "L2 twelve weeks at 65% overdue stay at or below floor(load x 0.9) at every load", bad === 0, `${bad} loads did not, trace ${trace.join(" ")}`);
    check(g, "L2 and the ceiling moves continuously with the load", jumps === 0, `${jumps} jumps, trace ${trace.join(" ")}`);
  }

  // L3. Eleven clean weeks at 40 and one clean week at L, swept over five orders of
  // magnitude. PLAN 4e line 210 says the ceiling is not the highest load she has held,
  // so past the point where nothing corroborates it the answer must not depend on L.
  {
    const REST = 40;
    const MAGNITUDES = [200, 400, 2000, 20000, 200000];
    const ceilings = MAGNITUDES.map((l) => {
      const weeks = flat(12, REST, 0.02, 44, 40).map((w, i) => (i === 5 ? { ...w, load: l } : w));
      return { l, est: band({ weeksAsc: weeks, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK }) };
    });
    const first = ceilings[0].est.ceiling;
    check(
      g,
      "L3 the answer does not depend on how large a single uncorroborated week is",
      ceilings.every((c) => c.est.ceiling === first),
      ceilings.map((c) => `${c.l}:${c.est.ceiling}`).join(" "),
    );
    check(
      g,
      "L3 and the ceiling is never the enormous load itself",
      ceilings.every((c) => c.est.ceiling < c.l),
      ceilings.map((c) => `${c.l}:${c.est.ceiling}`).join(" "),
    );
    // The relation: the same window with the outlier week removed. A week nobody
    // corroborates may not buy capacity, so it may not raise the answer either.
    const without = band({ weeksAsc: flat(11, REST, 0.02, 44, 40), teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: REF_WEEK });
    check(g, "L3 and the outlier week never RAISES the ceiling", first <= without.ceiling, `${without.ceiling} without it, ${first} with it`);
  }

  // L4. A clean history and a LIVE load swept 1 to 60. Room may only ever fall as load
  // rises, and the verdict may only ever get worse.
  {
    const RANKED: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };
    let roomRose = 0;
    let verdictImproved = 0;
    let ceilingBelowLoad = 0;
    let previous: { room: number; rank: number } | null = null;
    const weeks = flat(12, 20, 0.02, 44, 40);
    for (let x = 1; x <= 60; x++) {
      const est = band({ weeksAsc: weeks, teamMedianCeiling: TEAM_MEDIAN, referenceWeekStart: "2026-08-17", currentLoad: x, currentOverdueShare: 0 });
      const room = est.headroomIsActionable ? Math.max(0, est.headroom ?? 0) : 0;
      const rank = RANKED[est.status] ?? 0;
      if (est.ceiling < x) ceilingBelowLoad++;
      if (previous !== null && room > previous.room + 1e-9) roomRose++;
      if (previous !== null && rank > previous.rank) verdictImproved++;
      previous = { room, rank };
    }
    check(g, "L4 room never rises as the live load rises", roomRose === 0, `${roomRose} rises`);
    check(g, "L4 the verdict never improves as the live load rises", verdictImproved === 0, `${verdictImproved} improvements`);
    check(g, "L4 and the ceiling is never below the load she is clearing cleanly right now", ceilingBelowLoad === 0, `${ceilingBelowLoad} loads`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// PROPERTY SWEEP. Generated histories, seeded so the run is reproducible.
// Math.random is not used anywhere in this file: a proof that cannot be re-run to the
// same result is an anecdote.
//
// WIDENED IN ROUND 3, because the previous generator could not reach the shapes that
// defeat the clamp and so its clean run was far weaker evidence than it read as. Three
// specific holes, all measured on the old generator's own output:
//
//   - every week's load was baseLoad + between(-4, 4), confining a whole history to an
//     8-point band, so only 39 of 1947 histories had a clean load more than 10 points
//     above a strained one and only 193 had a spread over 12.
//   - the overdue and date regimes were drawn ONCE PER HISTORY, so a history that mixed
//     well-dated clean weeks with undated failing weeks - the drowning manager - was
//     nearly impossible to generate. 254 of 1947.
//   - the only ceiling property checked was the strict-majority invariant. The clamp
//     inequality was never checked at all.
//
// So: per-week date regimes, a per-history load spread that reaches 40 points, load
// regimes that deliberately COUPLE load to the strain state in both directions, and
// the clamp inequality plus the gate tripwire checked on every case. The coverage
// counters at the bottom are asserted, so the sweep can never quietly stop reaching
// these shapes again.
// ═══════════════════════════════════════════════════════════════════════════════

/** mulberry32. Deterministic, 32-bit, fine for generating adversarial fixtures. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type SweepFailure = { i: number; kind: string; detail: string };
{
  const g = "property-sweep";
  // Three seeds, not one. A single seed passing is a statement about one sample; the
  // generator was widened this round precisely because a clean run on a narrow sample
  // read as far stronger evidence than it was.
  const SWEEP_SEEDS = [20260812, 7, 999331];
  const SWEEP_N = 2500;
  let rnd = mulberry32(SWEEP_SEEDS[0]);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);

  const OVERDUE_REGIMES = ["clean", "stretched-plateau", "chronic-strain", "recovering", "degrading", "chaotic"] as const;
  const DATE_REGIMES = ["good", "thin", "none", "mixed"] as const;
  const ORDERS = ["asc", "desc", "shuffled"] as const;
  /**
   * How a week's load relates to whether that week failed. "flat" is the old
   * generator's only behaviour. The other three are the shapes that defeat a clamp, and
   * "clean-heavy" is the one that produced the ceiling of 50 for a person at 90%
   * overdue in five of her last six weeks.
   */
  const LOAD_REGIMES = ["flat", "wide", "clean-heavy", "strained-heavy"] as const;
  /**
   * How due-date coverage relates to whether the week failed. "uniform" is the old
   * generator's only behaviour, and it made the drowning manager - well dated while she
   * was coping, undated once she was not - very nearly impossible to generate: 254 of
   * 1947 histories. That is the single shape this whole file exists for.
   */
  const DOC_REGIMES = ["uniform", "drowning", "drowning-hard"] as const;
  /**
   * WHAT THE RECORD LOOKS LIKE AS A SET OF ROWS, which round 7's generator could not vary
   * at all and which is the reason round 7 shipped with a live blocker in it.
   *
   * Every history it built was `MONDAYS.slice(MONDAYS.length - n).map(...)`: a contiguous
   * run of consecutive Mondays ending at the reference week, one row per Monday, at most
   * 20 rows, no gaps, no duplicates, no extra rows, no off-Monday stamps. In that
   * population `occupied` is always a dense prefix, so an aging cut can only ever discard
   * weeks that are genuinely the oldest by the calendar, and "CONSERVATION passes on 7500
   * generated histories" was assurance about a population chosen so the defect could not
   * appear in it. Add one row into a gap - the single input class neither generator could
   * emit - and the blocker fired.
   *
   * These are the shapes a real sweep produces. Each one is COUNTED and the counts are
   * asserted below, so the generator cannot quietly stop reaching them again.
   */
  const ROW_SHAPES = [
    "contiguous",
    "gapped",          // PLAN 8a's partial sweep: weeks nobody swept
    "backfilled",      // gaps, then the missed snapshots written in later. THE ROUND 7 BLOCKER
    "duplicated",      // the same calendar week written twice
    "off-monday",      // a stamp inside the week but not on its Monday
    "run-date",        // the sweep writing the day it ran instead of the week it is about
    "outside-window",  // rows older than the twelve calendar weeks
    "overfull",        // more rows than the window holds
    "moved-monday",    // a week_start rewritten to a DIFFERENT valid Monday
  ] as const;

  const failures: SweepFailure[] = [];
  let invariantApplied = 0;
  let healthyWithRoom = 0;
  let notCalibrated = 0;
  let overs = 0;
  const orderMismatches: number[] = [];
  /** Reached-shape counters for ROW_SHAPES, measured on the rows actually emitted rather
   *  than on the label drawn, and asserted at the bottom. */
  const shapeCounts = new Map<string, number>();
  let withGap = 0;
  let withBackfillIntoGap = 0;
  let withDuplicateWeek = 0;
  let withOffMondayStamp = 0;
  let withRowOutsideWindow = 0;
  let withMoreRowsThanWindow = 0;
  let withMovedMonday = 0;
  let agedOutStrainSeen = 0;
  // Coverage counters. These are ASSERTED, so the sweep cannot quietly stop reaching
  // the shapes it exists to reach - which is exactly what happened to the old one.
  let withFourPlusWeeks = 0;
  let cleanLoadFarAboveStrained = 0;
  let wideSpread = 0;
  let mixedDocumentation = 0;
  let clampable = 0;
  let corruptRefTested = 0;
  let corruptWorseThanAbsent = 0;

  for (const SWEEP_SEED of SWEEP_SEEDS) {
  rnd = mulberry32(SWEEP_SEED);
  for (let i = 0; i < SWEEP_N; i++) {
    const n = Math.floor(between(0, 17)); // 0..16 weeks
    const baseLoad = between(1, 60);
    const overdueRegime = pick(OVERDUE_REGIMES);
    const dateRegime = pick(DATE_REGIMES);
    const loadRegime = pick(LOAD_REGIMES);
    const docRegime = pick(DOC_REGIMES);
    const order = pick(ORDERS);
    const rowShape = pick(ROW_SHAPES);
    // Per-history spread, up to 40 points rather than the old fixed 8.
    const spread = loadRegime === "flat" ? between(0, 4) : between(4, 40);
    // Per-history probability that any given week is thinly dated, so a single history
    // can mix well-documented clean weeks with undated failing ones.
    const thinWeekOdds = between(0, 1);

    let weeks: ObservedWeek[] = MONDAYS.slice(MONDAYS.length - n).map((week_start, k) => {
      let share: number;
      switch (overdueRegime) {
        case "clean": share = between(0, 0.14); break;
        case "stretched-plateau": share = between(0.15, 0.299); break;
        case "chronic-strain": share = between(0.30, 1); break;
        case "recovering": share = k < n / 2 ? between(0.35, 0.95) : between(0, 0.12); break;
        case "degrading": share = k < n / 2 ? between(0, 0.12) : between(0.35, 0.95); break;
        default: share = between(0, 1); break;
      }
      const weekIsStrained = share >= STRAINED;

      // Load is drawn AFTER the share so it can be coupled to it. That coupling is the
      // whole point: a history that fails at one load and is clean at a much higher one
      // is the shape the clamp has to survive, and the old generator could not build it.
      let load: number;
      switch (loadRegime) {
        case "clean-heavy": load = weekIsStrained ? baseLoad : baseLoad + spread; break;
        case "strained-heavy": load = weekIsStrained ? baseLoad + spread : baseLoad; break;
        case "wide": load = baseLoad + between(-spread / 2, spread / 2); break;
        default: load = baseLoad + between(-4, 4); break;
      }
      load = Math.max(0.5, load + (overdueRegime === "degrading" ? k * between(0, 2) : 0));

      const open = Math.max(1, Math.round(between(4, 120)));
      // The date regime is now drawn PER WEEK rather than once per history, and in the
      // "drowning" regimes it is COUPLED to whether the week failed: well documented
      // while she was coping, undocumented once she was not. That is the manager this
      // file exists to catch and the old generator could barely produce her.
      let effectiveDateRegime: (typeof DATE_REGIMES)[number];
      if (docRegime === "drowning-hard" && weekIsStrained) effectiveDateRegime = "none";
      else if (docRegime === "drowning") effectiveDateRegime = weekIsStrained ? "thin" : "good";
      else effectiveDateRegime = rnd() < thinWeekOdds ? pick(["thin", "none"] as const) : dateRegime;
      let dated: number;
      switch (effectiveDateRegime) {
        case "good": dated = Math.round(open * between(0.6, 1)); break;
        case "thin": dated = Math.round(open * between(0.05, 0.45)); break;
        case "none": dated = Math.round(between(0, 4)); break;
        default: dated = Math.round(open * between(0, 1)); break;
      }
      return {
        week_start,
        load: Math.round(load * 100) / 100,
        overdue_share: Math.round(share * 10000) / 10000,
        dated_tasks: Math.min(open, Math.max(0, dated)),
        open_tasks: open,
      };
    });

    // ---- THE RECORD AS A SET OF ROWS. Round 7's generator stopped above and every
    //      history was a contiguous run of Mondays, which is the population the round 7
    //      blocker cannot exist in. -----------------------------------------------------
    const shifted = (iso: string, days: number): string =>
      new Date(Date.parse(iso + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
    const clone = (w: ObservedWeek, week_start: string): ObservedWeek => ({ ...w, week_start });
    const olderMonday = (k: number): string => shifted(REF_WEEK, -7 * (WINDOW + 1 + k));
    let rows2: ObservedWeek[] = weeks;
    switch (rowShape) {
      case "gapped":
      case "backfilled": {
        // Knock out one to four swept weeks. In "backfilled" the missed snapshots are then
        // written in later, correctly stamped with their own Mondays, which is exactly the
        // honest operation that broke round 7.
        const holes = new Set<number>();
        const howMany = 1 + Math.floor(rnd() * 4);
        for (let h = 0; h < howMany; h++) holes.add(Math.floor(rnd() * Math.max(1, weeks.length)));
        const kept = weeks.filter((_, k) => !holes.has(k));
        const backfill = weeks.filter((_, k) => holes.has(k));
        rows2 = rowShape === "gapped" ? kept : [...kept, ...backfill];
        break;
      }
      case "duplicated": {
        const copies = 1 + Math.floor(rnd() * 8);
        const at = Math.floor(rnd() * Math.max(1, weeks.length));
        const src = weeks[at];
        rows2 = src === undefined ? weeks : [...weeks, ...Array.from({ length: copies }, () => ({ ...src }))];
        break;
      }
      case "off-monday":
        rows2 = weeks.map((w) => (rnd() < 0.35 ? clone(w, shifted(w.week_start, 1 + Math.floor(rnd() * 6))) : w));
        break;
      case "run-date":
        // Every row stamped with the day the sweep ran rather than the week it is about.
        rows2 = weeks.map((w) => (rnd() < 0.35 ? clone(w, shifted(REF_WEEK, Math.floor(rnd() * 5))) : w));
        break;
      case "outside-window":
        rows2 = [...weeks, ...Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, k) =>
          clone(weeks[Math.floor(rnd() * Math.max(1, weeks.length))] ?? {
            week_start: REF_WEEK, load: 20, overdue_share: 0.9, dated_tasks: 30, open_tasks: 40,
          }, olderMonday(k)))];
        break;
      case "overfull":
        // More rows than the window holds, all of them inside it.
        rows2 = [...weeks, ...Array.from({ length: 6 + Math.floor(rnd() * 14) }, () => {
          const src = weeks[Math.floor(rnd() * Math.max(1, weeks.length))];
          return src === undefined
            ? { week_start: REF_WEEK, load: 20, overdue_share: 0.5, dated_tasks: 30, open_tasks: 40 }
            : clone(src, shifted(REF_WEEK, -7 * Math.floor(rnd() * WINDOW)));
        })];
        break;
      case "moved-monday":
        // ONE row's week_start rewritten to a DIFFERENT valid Monday, which is the mutation
        // neither suite could express before this round. Both directions: into the window
        // and out the far side of it.
        rows2 = weeks.map((w, k) =>
          k === Math.floor(rnd() * Math.max(1, weeks.length))
            ? clone(w, rnd() < 0.5 ? olderMonday(Math.floor(rnd() * 6)) : shifted(REF_WEEK, -7 * Math.floor(rnd() * WINDOW)))
            : w);
        break;
      default:
        break;
    }
    weeks = rows2;
    shapeCounts.set(rowShape, (shapeCounts.get(rowShape) ?? 0) + 1);

    // ---- what the record ACTUALLY contains, measured on the rows rather than on the
    //      label drawn, so the coverage claim does not rest on the generator's intent ----
    {
      const slotOfRow = (w: ObservedWeek) => weeksBackFrom(w.week_start, REF_WEEK);
      const slotsSeen = weeks.map(slotOfRow);
      const inWindow = slotsSeen.filter((s) => s < WINDOW);
      const distinct = new Set(inWindow);
      if (weeks.length > 0 && distinct.size > 0 && distinct.size < Math.max(...inWindow) + 1) withGap++;
      if (rowShape === "backfilled" && weeks.length > 0) withBackfillIntoGap++;
      if (distinct.size < inWindow.length) withDuplicateWeek++;
      if (weeks.some((w) => Date.parse(w.week_start + "T00:00:00Z") % (7 * 86400000) !== Date.parse(REF_WEEK + "T00:00:00Z") % (7 * 86400000))) withOffMondayStamp++;
      if (slotsSeen.some((s) => s >= WINDOW)) withRowOutsideWindow++;
      if (weeks.length > WINDOW) withMoreRowsThanWindow++;
      if (rowShape === "moved-monday" && weeks.length > 0) withMovedMonday++;
    }

    // ---- coverage bookkeeping, on the same window band.ts will read ----------------
    {
      const win = weeks.filter((w) => weeksBackFrom(w.week_start, REF_WEEK) < WINDOW);
      if (win.length >= 4) {
        withFourPlusWeeks++;
        const strainedLoads = win.filter((w) => w.overdue_share >= STRAINED).map((w) => w.load);
        const cleanLoads = win.filter((w) => w.overdue_share < HEALTHY_MAX).map((w) => w.load);
        const loads = win.map((w) => w.load);
        if (Math.max(...loads) - Math.min(...loads) > 12) wideSpread++;
        if (strainedLoads.length > 0 && cleanLoads.length > 0 && Math.max(...cleanLoads) - Math.min(...strainedLoads) > 10) {
          cleanLoadFarAboveStrained++;
        }
        // The drowning shape: well dated while she was coping, barely dated once she
        // was not. Measured on the raw rows so the sweep's coverage claim does not
        // depend on the code under test.
        const docClean = win.some((w) => w.dated_tasks / Math.max(1, w.open_tasks) >= 0.5 && w.overdue_share <= HEALTHY_MAX);
        const undocStrained = win.some((w) => w.dated_tasks / Math.max(1, w.open_tasks) < 0.5 && w.overdue_share >= STRAINED);
        if (docClean && undocStrained) mixedDocumentation++;
        if (strainedLoads.length > 0) clampable++;
      }
    }

    const ascWeeks = weeks;
    let input = ascWeeks;
    if (order === "desc") input = [...ascWeeks].reverse();
    else if (order === "shuffled") {
      input = [...ascWeeks];
      for (let a = input.length - 1; a > 0; a--) {
        const b = Math.floor(rnd() * (a + 1));
        [input[a], input[b]] = [input[b], input[a]];
      }
    }

    const median = rnd() < 0.15 ? null : Math.round(between(5, 60));
    // Ten percent of the time the reference week is one nobody swept.
    const ref = rnd() < 0.10 ? "2026-08-17" : REF_WEEK;
    const liveLoad = n === 0 || rnd() < 0.2 ? Math.round(between(1, 60)) : null;
    const liveShare = liveLoad !== null && rnd() < 0.6 ? Math.round(between(0, 1) * 10000) / 10000 : null;

    // A THROW IS A RESULT HERE, not the end of the run. band.ts asserts conservation of
    // strain internally and throws rather than returning a ceiling built on a record it
    // has already lost part of, and this sweep is the place that would provoke it: the
    // point of a property over 7500 generated histories is to be told WHICH ones violate
    // it, and a stack trace on the first one tells you nothing about the other 7499.
    let est: CeilingEstimate;
    try {
      est = band({
        weeksAsc: input,
        teamMedianCeiling: median,
        referenceWeekStart: ref,
        currentLoad: liveLoad,
        currentOverdueShare: liveShare,
      });
    } catch (err) {
      failures.push({
        i,
        kind: "CONSERVATION",
        detail: `threw: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    const facts = invariantFacts(input, ref, { load: liveLoad, share: liveShare });
    if (facts.applies) invariantApplied++;
    if (est.status === "healthy" && (est.headroom ?? 0) > 0) healthyWithRoom++;
    if (est.status === "not_calibrated") notCalibrated++;
    if (est.status === "over") overs++;

    if (!invariantHolds(est, facts)) {
      failures.push({
        i,
        kind: "INVARIANT",
        detail:
          `${overdueRegime}/${dateRegime}/${order} n=${n} median=${median} ref=${ref} -> ` +
          `status ${est.status}, ceiling ${est.ceiling}, headroom ${f2(est.headroom)}, ` +
          `current share ${f2(facts.currentShare)}, ${facts.strainedInWindow}/${facts.observed} strained`,
      });
    }

    if (
      !Number.isFinite(est.ceiling) ||
      est.ceiling < MIN_CEILING ||
      (est.headroom !== null && !Number.isFinite(est.headroom)) ||
      (est.utilisation !== null && !Number.isFinite(est.utilisation)) ||
      (est.ownCeiling !== null && !Number.isFinite(est.ownCeiling))
    ) {
      failures.push({ i, kind: "NAN", detail: `ceiling ${est.ceiling}, headroom ${est.headroom}, util ${est.utilisation}, own ${est.ownCeiling}` });
    }

    // PLAN 4d's clamp inequality, on every generated history rather than on three
    // hand-built flat ones. This is the check the previous sweep did not have, and
    // without it a floor rule that switched the clamp off entirely ran clean.
    if (!clampInequalityHolds(est, facts)) {
      const cap = permittedCeiling(facts);
      failures.push({
        i,
        kind: "CLAMP",
        detail:
          `${overdueRegime}/${dateRegime}/${docRegime}/${loadRegime}/${rowShape}/${order} n=${n} -> ceiling ${est.ceiling}, ` +
          `but ${cap === null ? "no strained week" : cap.why} (${facts.strainedInWindow} strain weeks, lightest ${f2(facts.minStrainedLoad)}) ` +
          `ROWS ${JSON.stringify(input)}`,
      });
    }

    // CONSERVATION OF STRAIN, on every generated history. Every defect this file has
    // found in seven rounds has had one shape: a week carrying strain evidence did not
    // reach the clamp. The gate tripwire below catches the version of that where the
    // COUNT also changed; this catches the version where the counts stay honest and the
    // clamp loses the week anyway, which is what the round 6 window slice did.
    //
    // Two directions, and the second is the one that does not depend on the library:
    // its own entrance count against its own exit count, and this file's count of the
    // weeks that OWE a clamp term - strained in truth, or a row this file cannot read -
    // against the terms the fold produced.
    if (!est.strainConserved || est.clampTermsFolded < est.strainEvidenceWeeksInScope) {
      failures.push({
        i,
        kind: "CONSERVATION",
        detail:
          `band.ts says ${est.strainEvidenceWeeksInScope} strain week(s) in scope and ` +
          `${est.clampTermsFolded} clamp term(s) out of the fold`,
      });
    }
    if (est.clampTermsFolded < facts.clampTermsOwed) {
      failures.push({
        i,
        kind: "CONSERVATION",
        detail:
          `${facts.clampTermsOwed} week(s) strained in truth or unreadable in the row, ` +
          `only ${est.clampTermsFolded} clamp term(s) came out of the fold`,
      });
    }

    // AGED OUT, COUNTED TWICE. The one number that would have caught round 7's blocker
    // was computed and thrown away; it reaches the caller now, and it is checked against
    // this file's own arithmetic on every generated history.
    {
      const aged = expectedAgedOut(input, ref);
      if (est.agedOutRows !== aged.rows || est.agedOutStrainWeeks < aged.strainWeeks) {
        failures.push({
          i,
          kind: "AGED-OUT",
          detail:
            `band.ts ${est.agedOutRows} aged-out row(s), ${est.agedOutStrainWeeks} strain-bearing week(s); ` +
            `the raw rows say ${aged.rows} and ${aged.strainWeeks}`,
        });
      }
      if (aged.strainWeeks > 0) agedOutStrainSeen++;
    }

    // The gate tripwire: band.ts's strain count and this file's independent recount
    // from the raw rows must agree, over the same denominator. Any data-quality gate
    // on the strain path, and any second denominator, shows up here first.
    if (est.strainedWeeks !== facts.strainedInWindow || est.weeksObserved !== facts.observed) {
      failures.push({
        i,
        kind: "GATE",
        detail: `band.ts ${est.strainedWeeks} of ${est.weeksObserved}, recomputed ${facts.strainedInWindow} of ${facts.observed}`,
      });
    }

    // Never healthy while this week is strained, whatever the history says.
    if (est.status === "healthy" && facts.currentStrained) {
      failures.push({ i, kind: "HEALTHY-WHILE-STRAINED", detail: `share ${f2(facts.currentShare)}` });
    }

    // Corrupt input must never read better than absent input. Take any history whose
    // reference week is present, corrupt that one row, and compare.
    if (ref === REF_WEEK && weeks.some((w) => w.week_start === REF_WEEK)) {
      corruptRefTested++;
      const RANKED: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };
      const corrupted = weeks.map((w) => (w.week_start === REF_WEEK ? { ...w, overdue_share: w.overdue_share * 100 + 1.5 } : w));
      const absentInput = weeks.filter((w) => w.week_start !== REF_WEEK);
      const withCorrupt = band({ weeksAsc: corrupted, teamMedianCeiling: median, referenceWeekStart: REF_WEEK, currentLoad: null, currentOverdueShare: null });
      const withAbsent = band({ weeksAsc: absentInput, teamMedianCeiling: median, referenceWeekStart: REF_WEEK, currentLoad: null, currentOverdueShare: null });
      const conservative =
        RANKED[withCorrupt.status] <= RANKED[withAbsent.status] &&
        (withCorrupt.headroomIsActionable ? withAbsent.headroomIsActionable : true);
      if (!conservative) {
        failures.push({
          i,
          kind: "CORRUPT-FAILS-OPEN",
          detail: `corrupt ${withCorrupt.status}/room ${withCorrupt.headroomIsActionable} vs absent ${withAbsent.status}/room ${withAbsent.headroomIsActionable}`,
        });
      } else {
        corruptWorseThanAbsent++;
      }
    }

    // Room may only ever be offered to a healthy, non-stale person.
    if (est.headroomIsActionable && (est.status !== "healthy" || est.currentIsStale || (est.headroom ?? 0) <= 0)) {
      failures.push({ i, kind: "ROOM-OFFERED-WRONGLY", detail: `status ${est.status}, stale ${est.currentIsStale}, headroom ${f2(est.headroom)}` });
    }

    // The ordering guard: the same weeks in any order give the same answer.
    if (order !== "asc") {
      const ascEst = band({
        weeksAsc: ascWeeks,
        teamMedianCeiling: median,
        referenceWeekStart: ref,
        currentLoad: liveLoad,
        currentOverdueShare: liveShare,
      });
      const strip = (e: CeilingEstimate) => JSON.stringify({ ...e, weeksReordered: null });
      if (strip(ascEst) !== strip(est)) {
        orderMismatches.push(i);
        failures.push({ i, kind: "ORDER", detail: `${order} disagreed with ascending` });
      }
    }
  } // per-history loop
  } // per-seed loop

  const invariantFailures = failures.filter((f) => f.kind === "INVARIANT");
  check(
    g,
    `INVARIANT holds on all ${SWEEP_N * SWEEP_SEEDS.length} generated histories`,
    invariantFailures.length === 0,
    invariantFailures.length === 0
      ? `${invariantApplied} of ${SWEEP_N * SWEEP_SEEDS.length} cases had strain the invariant applies to`
      : `${invariantFailures.length} violations, first: ${invariantFailures[0].detail}`,
  );
  check(g, "the sweep actually exercised the invariant", invariantApplied > SWEEP_N * SWEEP_SEEDS.length * 0.2, `${invariantApplied}/${SWEEP_N * SWEEP_SEEDS.length} cases triggered it`);
  check(g, "and produced healthy-with-room answers too, so it is not vacuous", healthyWithRoom > 100 * SWEEP_SEEDS.length, `${healthyWithRoom} healthy with room`);
  check(g, "and not_calibrated answers", notCalibrated > 50 * SWEEP_SEEDS.length, `${notCalibrated} not calibrated`);
  check(g, "and over answers", overs > 100 * SWEEP_SEEDS.length, `${overs} over`);

  const clampFailures = failures.filter((f) => f.kind === "CLAMP");
  check(
    g,
    `PLAN 4d's clamp inequality holds on all ${SWEEP_N * SWEEP_SEEDS.length} generated histories`,
    clampFailures.length === 0,
    clampFailures.length === 0
      ? `${clampable} of ${withFourPlusWeeks} histories of 4+ weeks had a strained week for it to bite on`
      : `${clampFailures.length} violations, first: ${clampFailures[0].detail}`,
  );

  const conservationFailures = failures.filter((f) => f.kind === "CONSERVATION");
  check(
    g,
    `CONSERVATION: every strain-bearing week in scope produces a clamp term, on all ${SWEEP_N * SWEEP_SEEDS.length} generated histories`,
    conservationFailures.length === 0,
    conservationFailures.length === 0
      ? "no history lost a week between the record and the clamp"
      : `${conservationFailures.length} violations, first: ${conservationFailures[0].detail}`,
  );

  const agedFailures = failures.filter((f) => f.kind === "AGED-OUT");
  check(
    g,
    "agedOutStrainWeeks reaches the caller and matches an independent recount from the raw rows",
    agedFailures.length === 0 && agedOutStrainSeen > 0,
    agedFailures.length === 0
      ? `${agedOutStrainSeen} histories had a strain-bearing week fall outside the window, and the library reported every one`
      : `${agedFailures.length} disagreements, first: ${agedFailures[0].detail}`,
  );

  const gateFailures = failures.filter((f) => f.kind === "GATE");
  check(
    g,
    "no data-quality gate stands between a strained week and the clamp, anywhere",
    gateFailures.length === 0,
    gateFailures.length === 0 ? "all three strain counts agree on every history" : `${gateFailures.length}, first: ${gateFailures[0].detail}`,
  );

  const corruptFailures = failures.filter((f) => f.kind === "CORRUPT-FAILS-OPEN");
  check(
    g,
    "corrupt current-week data never reads better than absent current-week data",
    corruptFailures.length === 0,
    corruptFailures.length === 0 ? `${corruptRefTested} histories tested both ways` : `${corruptFailures.length}, first: ${corruptFailures[0].detail}`,
  );

  // ---- the sweep must actually REACH the shapes that break a clamp -----------------
  // Measured on the old generator over its 1947 histories of 4+ weeks: 39 with a clean
  // load more than 10 points above a strained one, 193 with a spread over 12, 254
  // mixing readable-clean weeks with unreadable-strained ones. A clean run on that is
  // close to no evidence at all, so the coverage is now asserted rather than assumed.
  check(g, "the sweep reaches histories that fail light and run clean heavy", cleanLoadFarAboveStrained > withFourPlusWeeks * 0.15,
    `${cleanLoadFarAboveStrained} of ${withFourPlusWeeks} histories of 4+ weeks (old generator: 39 of 1947)`);
  check(g, "the sweep reaches wide load spreads", wideSpread > withFourPlusWeeks * 0.25,
    `${wideSpread} of ${withFourPlusWeeks} spread over 12 points (old generator: 193 of 1947)`);
  check(g, "the sweep reaches the drowning shape: documented clean weeks beside undocumented failing ones", mixedDocumentation > withFourPlusWeeks * 0.15,
    `${mixedDocumentation} of ${withFourPlusWeeks} (old generator: 254 of 1947)`);
  check(g, "and the clamp has something to bite on in most of them", clampable > withFourPlusWeeks * 0.5,
    `${clampable} of ${withFourPlusWeeks}`);

  // ---- THE SHAPES ROUND 7 COULD NOT EMIT -------------------------------------------
  // Round 7 built every history as a contiguous run of consecutive Mondays, one row per
  // Monday, ending at the reference week: no gaps, no duplicates, no extra rows, no
  // off-Monday stamps, and no week_start ever moved to a different valid Monday. Dropping
  // a week is structurally impossible in that population, so "conservation passes on 7500
  // histories" proved nothing about the defect that was live. Each of these is the input
  // class the blocker needs, and each is asserted so it cannot silently disappear again.
  const TOTAL = SWEEP_N * SWEEP_SEEDS.length;
  const reach = (label: string, got: number, min: number, what: string) =>
    check(g, `the sweep reaches ${label}`, got >= min, `${got} of ${TOTAL} histories ${what} (round 7 generator: 0)`);
  reach("records with a gap in the middle", withGap, TOTAL * 0.05, "have a swept week missing between two swept weeks");
  reach("BACKFILLED gaps, which is the round 7 blocker itself", withBackfillIntoGap, TOTAL * 0.05, "had missed snapshots written back in, correctly stamped");
  reach("duplicate week keys", withDuplicateWeek, TOTAL * 0.05, "have two or more rows for one calendar week");
  reach("off-Monday and run-date stamps", withOffMondayStamp, TOTAL * 0.05, "carry a week_start that is not the week's Monday");
  reach("rows outside the window", withRowOutsideWindow, TOTAL * 0.05, "have at least one row older than the twelve calendar weeks");
  reach("more rows than the window holds", withMoreRowsThanWindow, TOTAL * 0.05, "supply more than twelve rows");
  reach("a week_start moved to a DIFFERENT valid Monday", withMovedMonday, TOTAL * 0.05, "have one row re-stamped onto another real Monday");
  check(
    g,
    "and every row shape the generator declares is actually produced",
    ROW_SHAPES.every((s) => (shapeCounts.get(s) ?? 0) > 0),
    ROW_SHAPES.map((s) => `${s} ${shapeCounts.get(s) ?? 0}`).join(", "),
  );

  const nan = failures.filter((f) => f.kind === "NAN");
  check(g, "no NaN, no Infinity, no sub-floor ceiling", nan.length === 0, nan.length === 0 ? "all finite" : `${nan.length}, first: ${nan[0].detail}`);

  const hws = failures.filter((f) => f.kind === "HEALTHY-WHILE-STRAINED");
  check(g, "never healthy while this week is over the strained threshold", hws.length === 0, hws.length === 0 ? "none" : `${hws.length}, first: ${hws[0].detail}`);

  const rooms = failures.filter((f) => f.kind === "ROOM-OFFERED-WRONGLY");
  check(g, "room is only ever offerable to a healthy person on fresh figures", rooms.length === 0, rooms.length === 0 ? "none" : `${rooms.length}, first: ${rooms[0].detail}`);

  check(g, "week order never changes the answer", orderMismatches.length === 0, orderMismatches.length === 0 ? "asc, desc and shuffled agree everywhere" : `${orderMismatches.length} mismatches`);

  console.log(
    `\nPROPERTY SWEEP: seeds ${SWEEP_SEEDS.join(", ")}, ${SWEEP_N} histories each (${SWEEP_N * SWEEP_SEEDS.length} total). ` +
      `${invariantApplied} triggered the invariant, ${healthyWithRoom} came out healthy with room, ` +
      `${overs} over, ${notCalibrated} not calibrated. ${failures.length} failures.`,
  );
  console.log(
    `  coverage over the ${withFourPlusWeeks} histories of 4+ weeks: ` +
      `${clampable} clampable, ${cleanLoadFarAboveStrained} fail light and run clean 10+ points heavier, ` +
      `${wideSpread} spread over 12 points, ${mixedDocumentation} mix documented-clean with undocumented-strained weeks. ` +
      `${corruptWorseThanAbsent}/${corruptRefTested} corrupt-vs-absent comparisons were at least as conservative.`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// SELF-CHECKS. PLAN 4f gate 1, line 256: "Both suites green, AND provably independent.
// The spec suite carries a self-check that fails if it ever derives an expectation by
// calling the library under test." The same rule is enforced here, mechanically, because
// round 4's version of this file stated its independence in a header comment and then
// imported the implementation's classifier, its window, its clamp and its thresholds.
// ═══════════════════════════════════════════════════════════════════════════════
{
  const g = "self-check";

  // 1. The import allowlist, checked by reading this file's own source at runtime.
  //    Every symbol here is a subject under test. Nothing is a shared predicate, a
  //    shared constant or a shared type: there is no import from config.ts at all.
  const ALLOWED: Record<string, string[]> = {
    "band": ["calibrateCeiling", "teamMedianCeiling"],
    "weight": ["computeClientWeight", "computePersonLoad", "calibrateHoursPerPoint", "normalizeTier"],
    "coverage": ["computeEstimateCoverage", "rankTaskTypesByCoverage", "estimateClientHours", "applyEstimatedHours", "selectWeightMode"],
  };
  const CAPACITY_DIR = ["src", "lib", "capacity"].join("/");
  let source: string | null = null;
  for (const candidate of [(() => { try { return fileURLToPath(import.meta.url); } catch { return ""; } })(), process.argv[1] ?? ""]) {
    if (candidate === "") continue;
    try {
      source = readFileSync(candidate, "utf8");
      break;
    } catch {
      continue;
    }
  }
  if (source === null) {
    check(g, "1. this file's own source is readable, so the import allowlist can be checked", false, "could not read the running file: independence is unverified, which is a failure and not a pass");
  } else {
    const statements = source.match(/^import[\s\S]*?from\s*["'][^"']+["']/gm) ?? [];
    const capacityImports = statements.filter((s) => s.includes(CAPACITY_DIR));
    const offences: string[] = [];
    for (const s of capacityImports) {
      const spec = (s.match(/from\s*["']([^"']+)["']/) ?? [])[1] ?? "";
      const moduleName = spec.split("/").pop() ?? "";
      const allowed = ALLOWED[moduleName];
      if (allowed === undefined) {
        offences.push(`imports from ${moduleName}, which is not on the allowlist`);
        continue;
      }
      const clause = s.slice("import".length, s.lastIndexOf("from"));
      const symbols = clause.replace(/[{}]/g, "").split(",").map((x) => x.trim()).filter((x) => x.length > 0);
      for (const sym of symbols) {
        const bare = sym.replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
        if (!allowed.includes(bare)) offences.push(`${moduleName} imports ${sym}, which is not a subject under test`);
      }
    }
    const dynamic = source.match(/(?:require|import)\s*\(\s*["'][^"']*capacity[^"']*["']/g) ?? [];
    check(
      g,
      `1. every symbol imported from the capacity library is a subject under test, and nothing comes from config.ts`,
      offences.length === 0 && dynamic.length === 0,
      offences.length + dynamic.length === 0
        ? `${capacityImports.length} import statements, all on the allowlist`
        : [...offences, ...dynamic.map((d) => `dynamic import: ${d}`)].join("; "),
    );
  }

  // 2 and 3. The derivation tripwire, and the proof that it fires.
  check(
    g,
    "2. no expectation was derived by calling the library under test",
    libraryCallsWhileDeriving === 0,
    libraryCallsWhileDeriving === 0
      ? `${libraryCalls} library calls, none of them inside a derivation`
      : `${libraryCallsWhileDeriving} breach(es): ${derivationBreaches.slice(0, 5).join(", ")}`,
  );
  check(
    g,
    "3. and the tripwire fires when it is deliberately tripped, so its silence means something",
    tripwireProven,
    tripwireProven ? "tripped once at startup and detected" : "the tripwire stayed quiet on a deliberate breach",
  );

  // 4. NO UNREVIEWED ESCAPE ANYWHERE IN band.ts, checked by reading the whole file
  //    rather than by trusting its comments.
  //
  //    ROUND 6'S VERSION OF THIS CHECK WAS SCOPED TO TWO FUNCTION NAMES - clampTermOf and
  //    strainTerms - and the live defect was at band.ts:455, in orderWeeks, outside that
  //    scope: `dated.slice(-windowWeeks)` selected the window by week identity, so one row
  //    stamped 2026-08-11 instead of the week's Monday evicted the oldest real week from
  //    the window AND from the clamp, and turned ceiling 17 / over / -3 into ceiling 38 /
  //    healthy / +18 offerable while every count still read 12 weeks observed. A scanner
  //    whose scope excludes the function containing the blocker gives exactly the false
  //    assurance the prose choke point gave in round 4, wearing a test runner.
  //
  //    So the scope is the FILE. Every top level function in band.ts is walked for loop
  //    escapes and for every slice, filter and find over a collection, and each occurrence
  //    must appear in the allowlist below with the reason it is safe. Three ways to fail:
  //    an occurrence nobody allowlisted, an allowlist entry nothing matches (a stale
  //    exemption cannot rot in place), and any loop or escape at all inside the clamp
  //    path, which keeps round 6's stricter rule for the fold.
  const CLAMP_PATH = ["clampTermOf", "strainTerms", "weightedLowQuantile"];
  /** Constructs that can remove a week from a count, a fold or a window, or decide which
   *  weeks a later stage sees. `.find` is in the list because selecting ONE week is how the
   *  current reading is chosen, and that choice decided which week was rendered in three of
   *  the last four rounds.
   *
   *  ROUND 7'S LIST WAS TOO SHORT AND THE REVIEWER MEASURED IT. `.sort(` was not in it at
   *  all, and band.ts contained four, including the one that established the ordering the
   *  aging cut then sliced - so the two lines that decided window membership were half
   *  unscanned and half exempted. `.reduce(`, `new Map(` and `new Set(` were likewise
   *  invisible, and a fold or a keyed map decides membership exactly as a filter does. */
  const ESCAPES: Array<{ what: string; re: RegExp }> = [
    { what: "continue", re: /\bcontinue\b/g },
    { what: "break", re: /\bbreak\b/g },
    { what: "a for loop", re: /\bfor\s*[({]/g },
    { what: "a while loop", re: /\bwhile\s*\(/g },
    { what: "a do loop", re: /\bdo\s*\{/g },
    { what: ".slice(", re: /\.slice\(/g },
    { what: ".filter(", re: /\.filter\(/g },
    { what: ".find(", re: /\.find\(/g },
    { what: ".sort(", re: /\.sort\(/g },
    // `[<(]` for the same reason as `new Map[<(]` below: every fold in band.ts that
    // carries an accumulator type is written `.reduce<{...}>(`, and `/\.reduce\(/` matched
    // none of them. A scanner that reports zero because its regex is too narrow reads
    // exactly like a scanner that reports zero because the file is clean.
    { what: ".reduce(", re: /\.reduce[<(]/g },
    // `[<(]` because these are written with their type arguments in this codebase, and a
    // regex that only matched `new Map(` would have reported zero of either and read as a
    // clean scan. That is the same shape of false assurance as scoping the scan to two
    // function names.
    { what: "new Map(", re: /new Map[<(]/g },
    { what: "new Set(", re: /new Set[<(]/g },
  ];
  /** What the clamp path may not contain AT ALL, allowlist or no allowlist. These are the
   *  constructs that remove an element or stop early; a fold, a sort or a keyed map cannot,
   *  so those are counted against the allowlist like every other function's rather than
   *  banned. Round 6's rule was "anything but `.filter(`", which was written when the clamp
   *  was a single `reduce` and would now ban the fold it was invented to protect. */
  const CLAMP_PATH_FORBIDDEN = ["continue", "break", "a for loop", "a while loop", "a do loop", ".slice(", ".find("];
  /** THE REVIEWED EXCEPTIONS. `times` is exact: a second filter appearing in a function
   *  that already has one is a new decision and fails until somebody writes down why. */
  const ALLOWED_CONSTRUCTS: Array<{ fn: string; what: string; times: number; why: string }> = [
    { fn: "peakOf", what: ".filter(", times: 1, why: "over loads, not weeks: drops nulls from a list of numbers" },
    { fn: "orderWeeks", what: "a for loop", times: 1, why: "the row classifier, and it contains no continue or break: every row lands in exactly one of in-scope slot, aged out or unplaceable" },
    { fn: "orderWeeks", what: "new Map(", times: 1, why: "slot index to the reading that survives there; a slot belongs to a calendar week, so a row cannot take another week's" },
    { fn: "orderWeeks", what: "new Set(", times: 2, why: "the two entrance counts, over the RAW readings: in-scope slots that saw strain, and aged-out slots that did. Nothing downstream is an input to either" },
    { fn: "orderWeeks", what: ".sort(", times: 2, why: "presentation order for `weeks` (oldest first) and which unplaceable rows take the SPARE slots. Neither removes a row: the aging cut that used to sit on the first of these is deleted, membership is `slot < windowWeeks` per row" },
    { fn: "orderWeeks", what: ".slice(", times: 1, why: "which unplaceable rows take the SPARE slots of `weeks`; every unplaceable row is in clampRows whether or not it fitted" },
    { fn: "orderWeeks", what: ".reduce(", times: 2, why: "the ascending-order REPORT (a fold rather than a loop with a break) and the exit count of strain-bearing clamp rows" },
    { fn: "corroboratedLoad", what: ".filter(", times: 1, why: "over loads, not weeks" },
    { fn: "corroboratedLoad", what: ".sort(", times: 1, why: "the ladder needs its loads ordered; it is a list of numbers and nothing is dropped" },
    { fn: "corroboratedLoad", what: ".reduce(", times: 1, why: "the climb, as a fold with a `stopped` flag rather than a loop with a break" },
    { fn: "clampLadderOf", what: ".filter(", times: 1, why: "chooses the CORROBORATOR population for the clamp bound; the quantile still runs over every row" },
    { fn: "weightedLowQuantile", what: ".reduce(", times: 2, why: "the total weight, and the cumulative walk as a fold with a `hit` flag rather than a loop with a break" },
    { fn: "weightedLowQuantile", what: ".sort(", times: 1, why: "PLAN 4d's quantile needs its observations ordered by load; every observation stays in the array and a zero-weight one is unselectable rather than removed" },
    { fn: "strainTerms", what: ".filter(", times: 2, why: "over loads, and the count of strain-bearing rows for the conservation assertion; the quantile runs over `rows` entire" },
    { fn: "strainTerms", what: ".reduce(", times: 2, why: "the count of constraining observations, and which week speaks for the selected load (worst wins, PLAN 8c). Both fold over the whole array" },
    { fn: "teamMedianCeiling", what: ".filter(", times: 1, why: "over ceilings supplied by the caller, not over weeks" },
    { fn: "teamMedianCeiling", what: ".sort(", times: 1, why: "a median needs its inputs ordered; over ceilings, not weeks" },
    { fn: "calibrateCeiling", what: ".filter(", times: 4, why: "the four reported counts over the one window; none of them feeds the clamp" },
    { fn: "calibrateCeiling", what: ".reduce(", times: 2, why: "the undated-task total and the evidence weight, both sums over the whole window" },
    { fn: "calibrateCeiling", what: ".find(", times: 1, why: "selects the newest week with a load for the stale fallback, after every week is already in the clamp" },
  ];
  // Resolved from this file's own location first so the check does not depend on the
  // directory the run was started from, with the repo-root relative path as a fallback.
  const here = (() => { try { return fileURLToPath(import.meta.url); } catch { return process.argv[1] ?? ""; } })();
  const bandPath = ["src", "lib", "capacity", "band.ts"].join("/");
  const candidates = [
    here === "" ? "" : `${here.slice(0, here.lastIndexOf("/"))}/../${bandPath}`,
    bandPath,
  ].filter((c) => c !== "");
  let bandSource: string | null = null;
  for (const candidate of candidates) {
    try {
      bandSource = readFileSync(candidate, "utf8");
      break;
    } catch {
      continue;
    }
  }
  if (bandSource === null) {
    check(g, "4. band.ts is readable, so the whole file can be scanned for escape hatches", false,
      `could not read ${bandPath}: the no-escape-hatch rule is unverified, which is a failure and not a pass`);
  } else {
    // Comments carry the words this check hunts for, so they come out first: the rule is
    // about code, and a check that a comment can trip is a check nobody will keep.
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
    type Occurrence = { fn: string; what: string; line: number; text: string };
    /** Every occurrence in the file, attributed to the top level function it sits in.
     *
     *  ATTRIBUTION RATHER THAN EXTRACTION, and that is deliberate. The previous scanner
     *  cut a function body out by brace balancing and reported PASS when it cut out a
     *  return-type annotation instead of a body. This walks every line of the file and
     *  names the declaration it last passed, so a parse that goes wrong loses the NAME
     *  and the occurrence lands under a function nobody allowlisted, which fails. There is
     *  no way for this to fail silently by having nothing to look at. */
    const scan = (src: string): { occurrences: Occurrence[]; functions: Set<string> } => {
      const occurrences: Occurrence[] = [];
      const functions = new Set<string>();
      let fn = "<file scope>";
      stripComments(src).split("\n").forEach((raw, i) => {
        const declared =
          /^(?:export\s+)?function\s+([A-Za-z0-9_]+)\s*\(/.exec(raw) ??
          /^(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*[=:]/.exec(raw);
        if (declared !== null) {
          fn = declared[1];
          functions.add(fn);
        } else if (/^\}/.test(raw)) {
          fn = "<file scope>";
        }
        // PER OCCURRENCE, NOT PER LINE. Round 7's test was `e.re.test(raw)`, one hit per
        // line, and the reviewer probed it directly: `const x = weeks.filter(a).filter(b);`
        // counted as ONE, so a second filter added to any allowlisted function passed
        // silently as long as it shared a line with the first. The allowlist's exact-count
        // rule - the mechanism the report demonstrates with its "x5, reviewed x4" decoy -
        // was defeated by a line join.
        for (const e of ESCAPES) {
          const hits = raw.match(e.re);
          for (let k = 0; k < (hits === null ? 0 : hits.length); k++) {
            occurrences.push({ fn, what: e.what, line: i + 1, text: raw.trim().slice(0, 90) });
          }
        }
      });
      return { occurrences, functions };
    };
    /** The verdict on one source text: every offence, in reading order. */
    const offencesIn = (src: string): string[] => {
      const { occurrences, functions } = scan(src);
      const out: string[] = [];
      // THE ANCHOR: proof that the walk actually saw band.ts and not a fragment of it.
      const MUST_EXIST = ["readWeek", "orderWeeks", "corroboratedLoad", "clampTermOf", "strainTerms", "calibrateCeiling"];
      for (const name of MUST_EXIST) {
        if (!functions.has(name)) out.push(`${name}() was not found in ${bandPath}, so the scan is not of the file it claims to be`);
      }
      const counted = new Map<string, number>();
      for (const o of occurrences) {
        counted.set(`${o.fn}|${o.what}`, (counted.get(`${o.fn}|${o.what}`) ?? 0) + 1);
        // The clamp path keeps the stricter rule: nothing that can remove an element or
        // stop early, no exception and no allowlist entry.
        if (CLAMP_PATH.includes(o.fn) && CLAMP_PATH_FORBIDDEN.includes(o.what)) {
          out.push(`${o.fn}() contains ${o.what} at line ${o.line} (${o.text}), and the clamp path may contain none`);
        }
      }
      for (const [key, times] of counted) {
        const [fn, what] = key.split("|");
        const allowed = ALLOWED_CONSTRUCTS.find((a) => a.fn === fn && a.what === what);
        if (allowed === undefined) {
          out.push(`${fn}() contains ${what} x${times}, which nobody has reviewed`);
        } else if (times !== allowed.times) {
          out.push(`${fn}() contains ${what} x${times}, the allowlist reviewed x${allowed.times}`);
        }
      }
      for (const a of ALLOWED_CONSTRUCTS) {
        if ((counted.get(`${a.fn}|${a.what}`) ?? 0) === 0) {
          out.push(`the allowlist exempts ${a.fn}() ${a.what}, which is not in the file: a stale exemption`);
        }
      }
      return out;
    };
    const offences = offencesIn(bandSource);
    check(
      g,
      `4. every loop escape, slice, filter and find in ${bandPath} is on the reviewed allowlist, and the clamp path has none`,
      offences.length === 0,
      offences.length === 0
        ? `${ALLOWED_CONSTRUCTS.length} reviewed exceptions across the whole file, nothing unreviewed and nothing stale`
        : offences.join("; "),
    );

    // 4b. And the check itself has to be provably alive, for the same reason the
    //     derivation tripwire is deliberately tripped at startup: a scanner that cannot
    //     fail is a comment with a test runner attached. Four decoys, each planted INTO
    //     THE REAL SOURCE rather than into a hand written stub, because a stub goes on
    //     passing while the extractor is reading the wrong text.
    const plant = (pattern: RegExp, insert: string): string | null => {
      const planted = bandSource.replace(pattern, insert);
      return planted === bandSource ? null : planted;
    };
    const decoys: Array<{ label: string; source: string | null; mustCatch: boolean; hint: string }> = [
      {
        label: "a continue planted in calibrateCeiling, which round 6's scanner did not read",
        source: plant(
          /(\n)(\s*)(const headroom = currentLoad === null \? null : ceiling - currentLoad;)/,
          "$1$2for (const r of weeks) { if (loadOf(r) === null) continue; }\n$2$3",
        ),
        mustCatch: true,
        hint: "calibrateCeiling",
      },
      {
        label: "a continue planted in the clamp path",
        source: plant(
          /(\n)(\s*)(const observations = rows\.map\()/,
          "$1$2for (const a of rows) { if (loadOf(a.reading) === null) continue; }\n$2$3",
        ),
        mustCatch: true,
        hint: "strainTerms",
      },
      {
        label: "one extra filter planted in a function the allowlist already exempts",
        source: plant(
          /(\n)(\s*)(const readable = weeks\.filter\(isReadable\);)/,
          "$1$2const smuggled = weeks.filter((r) => r.kind !== \"strained\");\n$2$3",
        ),
        mustCatch: true,
        hint: "x5",
      },
      {
        // ROUND 7'S SCANNER MISSED THIS ONE, and the reviewer found it by probing rather
        // than by reading: the occurrence test was `regex.test(line)`, one hit per LINE, so
        // a second filter sharing a line with the first counted as one and the exact-count
        // rule went quiet. This decoy is that probe, planted into the real source.
        label: "a second filter joined onto an existing line, which round 7 counted as one",
        source: plant(
          /(\n)(\s*)(const readable = weeks\.filter\(isReadable\);)/,
          "$1$2const readable = weeks.filter(isReadable).filter((r) => r.kind !== \"strained\");",
        ),
        mustCatch: true,
        hint: "x5",
      },
      {
        // AND THE AGING CUT ITSELF. Round 7's allowlist exempted `orderWeeks .slice( x3`
        // with a written reason, and the live blocker was on one of those three lines. The
        // cut is deleted, so re-planting a population slice in orderWeeks must now fail.
        label: "the round 7 aging cut re-planted in orderWeeks",
        source: plant(
          /(\n)(\s*)(const slotted: WeekReading\[\] = occupied\.map)/,
          "$1$2const kept = occupied.slice(0, windowWeeks);\n$2$3",
        ),
        mustCatch: true,
        hint: "orderWeeks",
      },
      {
        label: "a sort planted where round 7 could not see one",
        source: plant(
          /(\n)(\s*)(const referenceStored = slots\.get\(0\);)/,
          "$1$2const resorted = [...unplaceable].sort((a, b) => badness(a) - badness(b));\n$2$3",
        ),
        mustCatch: true,
        hint: "orderWeeks",
      },
      {
        label: "the same words in a comment",
        source: plant(
          /(\n)(\s*)(const observations = rows\.map\()/,
          "$1$2// a continue, a break, a for loop, a .filter( and a .slice(, all in a comment\n$2$3",
        ),
        mustCatch: false,
        hint: "",
      },
    ];
    const decoyResults = decoys.map((d) => {
      if (d.source === null) return `${d.label}: COULD NOT BE PLANTED, so the scanner is unproven`;
      const found = offencesIn(d.source);
      const caught = found.length > 0 && (d.hint === "" || found.some((f) => f.includes(d.hint)));
      if (d.mustCatch) return caught ? null : `${d.label}: MISSED`;
      return found.length === 0 ? null : `${d.label}: TRIPPED THE SCANNER (${found[0]})`;
    }).filter((x): x is string => x !== null);
    check(
      g,
      "4b. and that scanner fires on escapes planted anywhere in the real source, while ignoring the same words in a comment",
      decoyResults.length === 0,
      decoyResults.length === 0
        ? `${decoys.length} decoys: ${decoys.filter((d) => d.mustCatch).length} planted escapes caught, 1 comment ignored`
        : decoyResults.join("; "),
    );
  }
}

// ── output ─────────────────────────────────────────────────────────────────────
const line = (n: number) => "-".repeat(n);

console.log("\nCAPACITY CALIBRATION PROOF");
console.log(`reference week ${REF_WEEK}, team median ${TEAM_MEDIAN}, window ${WINDOW} weeks, strained at ${STRAINED * 100}% overdue\n`);

const H = ["case", "clean/wks", "load", "od%", "own", "pre-clamp", "ceiling", "prov", "status", "conf"];
const W = [46, 11, 6, 6, 7, 10, 8, 13, 15, 7];
console.log(H.map((h, i) => h.padEnd(W[i])).join(""));
console.log(line(W.reduce((a, b) => a + b, 0)));
for (const r of rows) {
  const e = r.est;
  const cells = [
    r.name,
    `${e.weeksClean}/${e.weeksObserved}`,
    f2(e.currentLoad),
    e.currentOverdueShare === null ? "-" : (e.currentOverdueShare * 100).toFixed(0),
    f2(e.ownCeiling),
    String(e.ceilingBeforeClamp),
    String(e.ceiling),
    e.provenance,
    e.status,
    e.confidence,
  ];
  console.log(cells.map((c, i) => String(c).padEnd(W[i])).join(""));
}

console.log("\nTHE SIX MANAGERS FROM THE MOCKUP");
console.log(["manager", "computed", "mockup", "delta", "provenance", "status", "clamp fired"].map((h, i) => h.padEnd([12, 10, 8, 7, 12, 11, 12][i])).join(""));
console.log(line(72));
for (const r of sixTable) {
  console.log(
    [r.name, String(r.computed), String(r.mockup), String(r.computed - r.mockup), r.prov, r.status, r.clamped ? "YES" : "no"]
      .map((c, i) => c.padEnd([12, 10, 8, 7, 12, 11, 12][i])).join(""),
  );
}

console.log("\nASSERTIONS");
let failed = 0;
let lastGroup = "";
for (const c of checks) {
  if (c.group !== lastGroup) { console.log(`\n  ${c.group}`); lastGroup = c.group; }
  if (!c.ok) failed++;
  console.log(`    ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  [${c.detail}]`}`);
}

console.log(`\n${checks.length - failed}/${checks.length} assertions passed.`);
if (failed > 0) {
  console.log(`${failed} FAILED. The calibration is not safe to ship.`);
  process.exit(1);
}
console.log("The Nicole case holds: a person failing at 32 cannot be handed a ceiling of 33.");
console.log("The hidden-strain case holds: twelve weeks at 95% overdue with no due dates does not borrow the team median.");
console.log("Date hygiene holds: sweeping due-date coverage on the failing weeks from 1 to 60 moves nothing.");
console.log("Continuity holds: no week becoming strained ever raises a ceiling, in any sweep.\n");
