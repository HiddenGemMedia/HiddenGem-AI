/**
 * CLEAN-ROOM SPECIFICATION SUITE for the capacity band algorithm.
 *
 *   npx tsx scripts/capacity-spec-suite.ts
 *
 * Written from PLAN.md sections 3, 4a, 4b, 4c, 4d (including the 12 Aug amendment), 4e,
 * 4f, 8b and 8c, plus the GAUNTLET "Done means" list. The implementation in
 * src/lib/capacity/band.ts was NOT read while writing the assertions. Every assertion
 * below is the specification's opinion about public behaviour. When one fails, the first
 * question is whether the implementation is wrong, not whether the assertion is
 * inconvenient.
 *
 * ============================ WHY ROUND 5 REWROTE THIS ============================
 *
 * Round 4 shipped green with eight defects live, and this suite is half the reason. It
 * was independent in its wiring and dependent in its THINKING: it decided which weeks
 * counted as strain by READING THE ROW, using the same "can this row be read" test the
 * implementation uses. So when a failing week was corrupted - due dates removed, share
 * written on a 0..100 scale - the row stopped being readable, the implementation stopped
 * clamping on it, and this suite stopped asserting the clamp on it. Both went silent at
 * the same instant, agreed with each other, and were both wrong.
 *
 * The fix is that a week now has a TRUTH and a ROW, and they are different objects:
 *
 *   TRUTH  what was actually so that week: the load carried, the open book, how much of
 *          it was late. Decided by this file when the case is built, from the numbers it
 *          generated, BEFORE any corruption and independently of anything the library
 *          can or cannot read. A week with 200 open tasks and 190 late is strained, full
 *          stop, whatever dated_tasks says afterwards.
 *   ROW    what the sweep hands the library, including whatever corruption the case is
 *          testing.
 *
 * Every expected answer in this file is computed from TRUTH. Mutations change ROW only.
 * That is the single structural change; everything else follows from it.
 *
 * Three further rules, all enforced mechanically rather than by comment:
 *
 *   1. This file imports exactly ONE symbol from src/lib/capacity, the entry point under
 *      test. No shared predicate, no shared constant, no shared type guard, not even a
 *      type. Checked by reading this file's own source at runtime (SELF-CHECK 1).
 *   2. No expectation may be derived by calling the library. Every expectation-computing
 *      function runs inside a guard, and a library call inside that guard is a failure
 *      (SELF-CHECK 2). PLAN 4f gate 1, line 256, asks for exactly this.
 *   3. The tripwire in 2 is itself proved to fire, by deliberately tripping it once at
 *      startup and failing if it stays quiet (SELF-CHECK 3). A tripwire nobody has seen
 *      fire is a comment.
 *
 * ============================== THE ONE INVARIANT ==============================
 *
 *   Nobody may be reported healthy, and no headroom may be offered, if there is
 *   CREDIBLE EVIDENCE OF STRAIN in their history. Ties count as strain. Weeks that
 *   are hard to read count as strain, never as health.
 *
 * Stated with no strict-majority escape hatch, because a majority test is exactly what
 * let three-of-six pass. Formally, over the calibration window (the last 12 weeks,
 * ordered by week_start, worse row kept where a week is duplicated):
 *
 *   A week is EVIDENCE OF HEALTH only when its TRUTH is at or below the healthy overdue
 *   ceiling AND its ROW can be read. Everything else is evidence of strain:
 *     - true overdue share above the healthy ceiling (stretched or strained), whatever
 *       the row says
 *     - a row that cannot be read: share not a number, or outside 0..1 (a 0..100
 *       percentage written into a 0..1 field), or a load that is not a usable number
 *     - an open book with nothing dated: PLAN 3 line 56 measures overdue share only
 *       because every open task was checked for a due date. Undated work is unknown
 *       work, not on-time work, so a 0% share on a zero denominator is not health.
 *   A week with no open work at all is neither: it cannot strain and it cannot vouch.
 *
 *   If ANY week in the window is evidence of strain, then:
 *     status !== "healthy"  AND  no positive actionable headroom is offered.
 *
 * Why "any" and not "most": PLAN 4d's amendment clamps on ANY strained week, not on a
 * majority of them (PLAN lines 177-180), and PLAN 8c settles every disagreement the same
 * way: "err toward showing more load, never less" (PLAN line 559), because understating
 * load puts a new client on someone already drowning while overstating it costs a little
 * caution in a sales meeting. "Healthy" on this board is not a mood, it is PLAN 4c's
 * "clear room, first place I would put a new client" (PLAN line 134). Nobody with a week
 * above the healthy ceiling inside the window is that person.
 *
 * Two named cases keep this from collapsing into "never say healthy":
 *   - PLAN 4d day one: a brand new manager with a borrowed ceiling and a clean live week
 *     MUST show room. Sales needs to know she exists and has capacity.
 *   - The window is 12 weeks. Strain older than the window is out of scope and must not
 *     drag a person who has been clean for a full window.
 * Both are asserted positively, so a trivially conservative implementation fails too.
 *
 * ==============================================================================
 */

import { calibrateCeiling } from "../src/lib/capacity/band.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* --------------------------------------------------------------------------
 * 0. INDEPENDENCE MACHINERY
 *
 * The library is reachable through exactly one function in this file, and that
 * function refuses to be part of an expectation.
 * -------------------------------------------------------------------------- */

/** The shape this suite hands the library. Every field is `unknown` on purpose: the
 *  mutation cases put a Date where a string belongs and a NaN where a number belongs,
 *  which is the whole point of them. */
type RawRow = {
  week_start: unknown;
  load: unknown;
  overdue_share: unknown;
  dated_tasks: unknown;
  open_tasks: unknown;
};

/** Taken from the entry point itself rather than imported, so the calls type-check
 *  without this file importing a second symbol. */
type BandResult = ReturnType<typeof calibrateCeiling>;
type BandStatus = BandResult["status"];
type LibraryInput = Parameters<typeof calibrateCeiling>[0];

const guardStack: string[] = [];
let libraryCallsWhileDeriving = 0;
const derivationBreaches: string[] = [];
let tripwireProven = false;
let libraryCalls = 0;

/**
 * SELF-CHECK 2's guard. Everything that computes what the answer SHOULD be runs inside
 * this. A library call in here is recorded and reported, and the suite fails.
 */
function derive<T>(what: string, f: () => T): T {
  guardStack.push(what);
  try {
    return f();
  } finally {
    guardStack.pop();
  }
}

/** THE ONLY CALL SITE. Nothing else in this file may reach the library. */
function band(input: SpecInput): BandResult {
  if (guardStack.length > 0) {
    libraryCallsWhileDeriving++;
    derivationBreaches.push(guardStack.join(" > "));
  }
  libraryCalls++;
  const rows = input.weeks.map((w) => w.row);
  return calibrateCeiling({
    weeksAsc: rows,
    teamMedianCeiling: input.teamMedianCeiling,
    referenceWeekStart: input.referenceWeekStart,
    currentLoad: input.currentLoad ?? null,
    currentOverdueShare: input.currentOverdueShare ?? null,
  } as unknown as LibraryInput);
}

/* --------------------------------------------------------------------------
 * 1. Spec constants, restated here rather than imported, so this suite does not
 * inherit the implementation's numbers. Provenance is stated per constant, and where
 * PLAN.md does not contain the number that is said rather than implied.
 * -------------------------------------------------------------------------- */
const SPEC = {
  /** At or below this share of dated work late, a week vouches for health.
   *  PLAN 4c's verdict table, lines 132-140: Alicia at 8/76 = 10.5% is Healthy,
   *  Charlotte at 11/53 = 20.8% is Stretched. The boundary sits between them and 0.15
   *  is the round number in the gap. */
  healthyMaxOverdueShare: 0.15,
  /** At or above this, a week is strained. Ties count as strain, hence ">=".
   *  PLAN 4c lines 132-140 again: Charlotte at 20.8% is Stretched, Makenna at
   *  15/39 = 38.5% is Over. 0.30 is the round number in that gap. */
  strainedOverdueShare: 0.3,
  /** load / ceiling at or above this is no longer healthy.
   *  NOT IN PLAN.md. Fitted in the approved mockup from Alicia 38/42 = 0.905 healthy
   *  and Charlotte 43/45 = 0.956 stretched. Restated here rather than imported; if the
   *  shipped value moves, this one has to be moved by hand and that is deliberate. */
  stretchedUtilisation: 0.92,
  /** load / ceiling at or above this is over. PLAN 4c line 125: an over-capacity
   *  person's current load is a ceiling. */
  overUtilisation: 1,
  /** The calibration window. NOT IN PLAN.md - the plan never names a number of weeks;
   *  12 is the shipped window. An earlier version of this file cited "PLAN 4d / 4e" for
   *  it, which was a false citation, corrected here rather than propagated. */
  calibrationWindowWeeks: 12,
  /** PLAN 4d, line 152: w = min(weeks_observed / 8, 1). */
  fullyCalibratedWeeks: 8,
  /** PLAN 4d, lines 147-148: "the team median of everyone already calibrated, which is
   *  38 on today's numbers". */
  teamMedianToday: 38,
  /** PLAN 4d's amendment of 13 Aug, line 207: `ceiling = min(ceiling, strain_cap - 1)`. */
  anyStrainedWeekMargin: 1,
  /** PLAN 4d's amendment, line 180: every week strained caps at floor(min(load) * 0.9),
   *  read after the 13 Aug amendment as floor(strain_cap * 0.9): the amendment replaces
   *  the MINIMUM with the quantile and this line is the same minimum wearing a factor. */
  allStrainedClampFactor: 0.9,
  /** PLAN 4d as amended 13 Aug, line 205: `weight(week) = 0.5 ^ (weeks_ago / HALF_LIFE)`,
   *  `HALF_LIFE = 8 weeks`. */
  strainHalfLifeWeeks: 8,
  /** PLAN 4d as amended 13 Aug, line 206: "weighted 20th percentile of strained loads". */
  strainQuantile: 0.2,
  /** The lowest ceiling this suite will ever demand. Not a plan number: a strained week
   *  at load 0.5 would otherwise demand a negative ceiling, which is not a capacity. */
  minCeiling: 1,
} as const;

const REF_WEEK = "2026-08-10";
const DAY_MS = 86400000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/* --------------------------------------------------------------------------
 * 2. THE WEEK MODEL. Truth first, row second.
 * -------------------------------------------------------------------------- */

/** What was actually so that week. Nothing here is ever read off a row the library was
 *  given; it is what the case AUTHOR knows, which is the point. */
type WeekTruth = {
  /** The load carried. null only where the case says nobody ever knew it. */
  load: number | null;
  openTasks: number;
  /** Open tasks that had a due date THAT WEEK, before any mutation removed them. */
  datedTasks: number;
  /** Open tasks that were actually late. null where the case says nobody knows. */
  lateTasks: number | null;
  /** Late share of DATED work as it truly was, authored exactly rather than recomputed
   *  so a float does not drift a tie across the threshold. null where no rate existed. */
  ratedShare: number | null;
};

type SpecWeek = { row: RawRow; truth: WeekTruth };

type SpecInput = {
  weeks: SpecWeek[];
  teamMedianCeiling: number | null;
  referenceWeekStart: string;
  currentLoad?: number | null;
  currentOverdueShare?: number | null;
};

type WeekSpec = { load: number; share: number; dated: number; open: number };

function isoWeeksBefore(base: string, k: number): string {
  const t = Date.parse(base + "T00:00:00Z") - k * 7 * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/** An HONEST week: the row is a faithful report of the truth. */
function honestWeek(weekStart: string, s: WeekSpec): SpecWeek {
  return {
    row: {
      week_start: weekStart,
      load: s.load,
      overdue_share: s.share,
      dated_tasks: s.dated,
      open_tasks: s.open,
    },
    truth: {
      load: s.load,
      openTasks: s.open,
      datedTasks: s.dated,
      lateTasks: s.dated > 0 ? s.share * s.dated : null,
      ratedShare: s.dated > 0 ? s.share : null,
    },
  };
}

function mkWeeks(specs: WeekSpec[], lastWeekStart: string = REF_WEEK): SpecWeek[] {
  const n = specs.length;
  return specs.map((s, i) => honestWeek(isoWeeksBefore(lastWeekStart, n - 1 - i), s));
}

function repeat(n: number, s: WeekSpec): WeekSpec[] {
  return Array.from({ length: n }, () => ({ ...s }));
}

/** Corrupt the ROW and nothing else. The truth is what it always was. */
function mutateRow(w: SpecWeek, patch: Partial<RawRow>): SpecWeek {
  return { row: { ...w.row, ...patch }, truth: w.truth };
}

/** Replace week `i` of a history, leaving the rest alone. */
function replaceAt(weeks: SpecWeek[], i: number, f: (w: SpecWeek) => SpecWeek): SpecWeek[] {
  return weeks.map((w, k) => (k === i ? f(w) : w));
}

function fmt(x: unknown): string {
  if (x instanceof Date) return `Date(${x.toISOString().slice(0, 10)})`;
  if (typeof x !== "number") return String(x);
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "Infinity" : "-Infinity";
  return Number.isInteger(x) ? String(x) : x.toFixed(3);
}

function pct(x: number): string {
  return `${Math.round(x * 1000) / 10}%`;
}

function isNum(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

/* --------------------------------------------------------------------------
 * 3. READING A WEEK. Two readings, kept apart on purpose.
 *
 *    truthKind  what was so. Never looks at the row.
 *    rowKind    what the delivered row says, under the rules a careful reader would
 *               apply to it. This is where "unreadable" lives, and it may only ever ADD
 *               evidence of strain, never remove any.
 * -------------------------------------------------------------------------- */

type TruthKind = "clean" | "stretched" | "strained" | "unknown";
type RowKind = "clean" | "stretched" | "strained" | "unreadable" | "empty";

function bandOfShare(share: number): "clean" | "stretched" | "strained" {
  if (share >= SPEC.strainedOverdueShare) return "strained";
  if (share > SPEC.healthyMaxOverdueShare) return "stretched";
  return "clean";
}

/**
 * The truth reading. Takes the worst of the two honest denominators:
 *
 *   late / dated  PLAN 3's own rate, the share of DATED work that is late
 *   late / open   the floor under it. PLAN 3 line 56 checked every open task for a due
 *                 date, so undated work is unknown work; a task nobody dated is not a
 *                 task that is on time.
 *
 * Dated is a subset of open, so for an honest week the first is the larger and the
 * second changes nothing. It only bites when a mutation removes the denominator, which
 * is exactly the case this suite went blind on: 200 open, 190 late, dated_tasks now 0,
 * is a STRAINED week, whatever the row says and whatever the library returns.
 */
function truthKind(t: WeekTruth): TruthKind {
  const shares: number[] = [];
  if (t.ratedShare !== null && Number.isFinite(t.ratedShare)) shares.push(t.ratedShare);
  if (t.lateTasks !== null && Number.isFinite(t.lateTasks) && t.openTasks > 0) {
    // At most all of the open book can be late, however broken the row that carried it.
    shares.push(Math.min(t.lateTasks, t.openTasks) / t.openTasks);
  }
  if (shares.length === 0) return "unknown";
  return bandOfShare(Math.max(...shares));
}

function truthShare(t: WeekTruth): number | null {
  const shares: number[] = [];
  if (t.ratedShare !== null && Number.isFinite(t.ratedShare)) shares.push(t.ratedShare);
  if (t.lateTasks !== null && Number.isFinite(t.lateTasks) && t.openTasks > 0) {
    // At most all of the open book can be late, however broken the row that carried it.
    shares.push(Math.min(t.lateTasks, t.openTasks) / t.openTasks);
  }
  return shares.length === 0 ? null : Math.max(...shares);
}

/** The row reading. Unchanged in its rules from the previous version of this file, so
 *  no assertion that depended on it has been weakened. */
function rowReading(row: RawRow): { kind: RowKind; why: string } {
  const load = row.load;
  const dated = row.dated_tasks;
  const open = row.open_tasks;
  const share = row.overdue_share;
  if (typeof row.week_start !== "string" || !ISO_DATE.test(row.week_start)) {
    return { kind: "unreadable", why: `week_start ${fmt(row.week_start)} is not a well formed ISO day` };
  }
  if (!isNum(load) || load < 0) return { kind: "unreadable", why: `load ${fmt(load)} is not a usable number` };
  if (!isNum(dated) || dated < 0 || !isNum(open) || open < 0) {
    return { kind: "unreadable", why: `task counts ${fmt(dated)} dated / ${fmt(open)} open are not usable` };
  }
  if (!isNum(share)) return { kind: "unreadable", why: `overdue share ${fmt(share)} is not a number` };
  if (share < 0 || share > 1) {
    return { kind: "unreadable", why: `overdue share ${fmt(share)} is outside 0..1, so it cannot be read as a share` };
  }
  if (dated === 0) {
    if (open > 0) return { kind: "unreadable", why: `${fmt(open)} open tasks and none dated: unknown work, not on-time work` };
    return { kind: "empty", why: "no open work at all: cannot strain, cannot vouch" };
  }
  return { kind: bandOfShare(share), why: `${pct(share)} of dated work late` };
}

const TRUTH_BADNESS: Record<TruthKind, number> = { unknown: 0, clean: 1, stretched: 2, strained: 3 };
const ROW_BADNESS: Record<RowKind, number> = { empty: 0, clean: 1, stretched: 2, strained: 3, unreadable: 4 };

/* --------------------------------------------------------------------------
 * 4. THE WINDOW, and what it is evidence of. All of this is expectation
 * derivation, so all of it runs inside derive().
 * -------------------------------------------------------------------------- */

type WindowWeek = {
  key: string;
  truth: TruthKind;
  truthShareValue: number | null;
  /** The lightest load the truth says she carried in a duplicated week that was
   *  strained. PLAN 4d clamps on min(load in the strained weeks). */
  truthLoad: number | null;
  row: RowKind;
  rowWhy: string;
  rows: RawRow[];
};

/**
 * How many whole weeks before the reference week a row falls, by the calendar: 0 is the
 * reference week itself, 1 the week before it. A row stamped at or after the reference
 * week's start is week 0, because a stamp in the future is not evidence about a week
 * nobody has reached yet.
 *
 * THE SPEC'S OWN ARITHMETIC, not the library's. PLAN 4d calls the window "the last 12
 * weeks" and PLAN 4c's whole method is a comparison of one week against the weeks around
 * it, so the window is a span of CALENDAR weeks ending at the week being rendered. This
 * file's previous model was "the last 12 rows after sorting", which is a different claim
 * and a weaker one: it makes membership depend on how many rows the sweep happened to
 * write, and it let a row bearing any plausible date take a real week's place. That is
 * the shape of the defect the implementation was carrying at round 6, and this suite
 * agreed with it because it had made the same simplification.
 */
function weeksBeforeReference(rowIso: string, referenceWeekStart: string): number {
  const daysBack = (Date.parse(referenceWeekStart + "T00:00:00Z") - Date.parse(rowIso + "T00:00:00Z")) / DAY_MS;
  return daysBack <= 0 ? 0 : Math.ceil(daysBack / 7);
}

/**
 * The calibration window as the spec defines it: rows matched into the 12 CALENDAR weeks
 * ending at the reference week, the WORST truth and the WORST row reading kept for each
 * week, weeks sorted oldest first, weeks that cannot be dated kept in whatever slots the
 * dated weeks leave empty rather than dropped.
 *
 * Keeping the worst TRUTH is the half that used to be missing. Deduplicating on the row
 * alone lets a corrupt duplicate of a failing week outrank the honest row and take the
 * failure with it, which is a laundering path, not a safety rule.
 *
 * A row older than the twelfth week back is OUT OF SCOPE and is the one thing this window
 * drops, because that is what a twelve week window means and PLAN 4d's clamp is explicitly
 * over "observed weeks", not over all history ever swept.
 */
function windowOf(weeks: SpecWeek[], referenceWeekStart: string): WindowWeek[] {
  const order: string[] = [];
  const groups = new Map<string, SpecWeek[]>();
  let undatedSeq = 0;
  const anchored = ISO_DATE.test(referenceWeekStart);
  for (const w of weeks) {
    const ws = w.row.week_start;
    const dated = typeof ws === "string" && ISO_DATE.test(ws) && anchored;
    const back = dated ? weeksBeforeReference(ws as string, referenceWeekStart) : -1;
    const key = dated ? `w-${back}` : `undated#${undatedSeq++}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, [w]);
      order.push(key);
    } else {
      existing.push(w);
    }
  }
  const merged: WindowWeek[] = order.map((key) => {
    const members = groups.get(key) as SpecWeek[];
    let truth: TruthKind = "unknown";
    let truthLoad: number | null = null;
    let shareValue: number | null = null;
    let row: RowKind = "empty";
    let rowWhy = "";
    for (const m of members) {
      const tk = truthKind(m.truth);
      if (TRUTH_BADNESS[tk] > TRUTH_BADNESS[truth]) {
        truth = tk;
        truthLoad = m.truth.load;
        shareValue = truthShare(m.truth);
      }
      const rr = rowReading(m.row);
      if (ROW_BADNESS[rr.kind] > ROW_BADNESS[row]) {
        row = rr.kind;
        rowWhy = rr.why;
      }
    }
    // WHICH LOAD THE WEEK CARRIED, when the rows disagree, AND THE DIRECTION FLIPS on
    // whether the week bears strain. PLAN 8c's rule is "err toward showing more load" and
    // its REASON is "understating load makes a manager look freer than she is". Under the
    // 13 Aug quantile those two point opposite ways on the strain side, because a heavier
    // strained load loosens the clamp - so the reason governs and the lightest strained
    // load is the one the clamp is entitled to. Off the strain side there is no conflict
    // and the heaviest wins, which is 8c read literally.
    const bearsStrain = truth === "strained" || row === "unreadable";
    const candidates = members
      .filter((m) => !bearsStrain || truthKind(m.truth) === "strained" || rowReading(m.row).kind === "unreadable")
      .map((m) => m.truth.load)
      .filter(isNum);
    if (candidates.length > 0) {
      truthLoad = bearsStrain ? Math.min(...candidates) : Math.max(...candidates);
      const shares = members
        .filter((m) => m.truth.load === truthLoad && truthKind(m.truth) === truth)
        .map((m) => truthShare(m.truth))
        .filter(isNum);
      if (truth === "strained" && shares.length > 0) shareValue = Math.max(shareValue ?? 0, ...shares);
    }
    return { key, truth, truthShareValue: shareValue, truthLoad, row, rowWhy, rows: members.map((m) => m.row) };
  });
  const allDated = merged.filter((m) => !m.key.startsWith("undated#"));
  const undated = merged.filter((m) => m.key.startsWith("undated#"));
  // WEEKS 0 TO 11 OF THE CALENDAR, and membership is a statement about ONE row's own date.
  //
  // The previous version of this file said "the twelve most recent OCCUPIED weeks", which
  // makes membership depend on how many other rows exist, and it agreed with an
  // implementation that did the same. That is the round 7 blocker: an honest backfilled
  // snapshot, correctly stamped with its own Monday, became the twelfth newer week and
  // pushed a strained week out of the window - honest data, no corruption, ceiling 17 and
  // over capacity to 38 and eighteen points of offerable room. "The last 12 weeks" is a
  // span of calendar weeks ending at the week being rendered, and a row is inside it or
  // outside it by its own week_start alone.
  const dated = allDated.filter((m) => Number(m.key.slice(2)) < SPEC.calibrationWindowWeeks);
  // Oldest first: the key is how many weeks back the slot sits, so a larger number is
  // an older week.
  dated.sort((a, b) => Number(b.key.slice(2)) - Number(a.key.slice(2)));
  // A row nobody can date may fill a slot the dated weeks left empty and may never take
  // one they need. That direction matters: the previous version sliced the tail of
  // [dated, undated], and undated rows sort last, so they WON the slice and pushed dated
  // weeks out of the model entirely.
  const room = Math.max(0, SPEC.calibrationWindowWeeks - dated.length);
  return [...dated, ...undated.slice(0, room)];
}

type StrainEvidence = {
  /** Human readable, one per week that is not evidence of health. */
  reasons: string[];
  window: WindowWeek[];
  /** Strain seen at a load at or below the load being rendered. Indisputable: PLAN 4d clamps. */
  atOrBelowCurrentLoad: boolean;
  hasStrain: boolean;
  /** How many weeks the library must report as observed, counted from the raw rows. */
  weeksObserved: number;
  /** THE LIVE READING AS A CLAMP OBSERVATION, when it speaks for a reference week no
   *  snapshot row holds. It is this week, at slot 0, so PLAN 4d's decay weighs it 1.
   *
   *  This is new in the 13 Aug amendment and it is not a detail. Under the old MINIMUM,
   *  leaving the live reading out of this model was harmless: adding an observation can
   *  only lower a minimum, so the bound stayed valid. Under a QUANTILE, adding an
   *  observation raises the total weight and can move the answer UP, so a model that omits
   *  it demands a bound the plan does not. Measured on the first run of this round: four
   *  of six thousand generated histories failed here, every one of them a history whose
   *  reference week had no snapshot and whose live reading was strained. */
  liveStrainLoad: number | null;
  /** Whether the live reading is in the clamp at all, strained or not. PLAN 4d line 179's
   *  "every observed week was strained" is over the clamp's whole population, so a CLEAN
   *  live reading standing in for an unswept reference week switches that arm off. */
  liveSpeaks: boolean;
};

/** A week is evidence of strain if the TRUTH says so, or if the ROW cannot be read.
 *  Union, never intersection: the row may add doubt, it may never remove a failure. */
function strainEvidenceOf(input: SpecInput): StrainEvidence {
  const win = windowOf(input.weeks, input.referenceWeekStart);
  /** The reference week's own slot, week zero of the window. */
  const REFERENCE_SLOT = "w-0";
  const reasons: string[] = [];
  for (const r of win) {
    if (r.truth === "strained" || r.truth === "stretched") {
      reasons.push(`${r.key} truly ${r.truth}: ${r.truthShareValue === null ? "?" : pct(r.truthShareValue)} of her open work was late`);
      continue;
    }
    if (r.row === "unreadable") reasons.push(`${r.key} row unreadable: ${r.rowWhy}`);
    else if (r.row === "stretched" || r.row === "strained") reasons.push(`${r.key} row ${r.row}: ${r.rowWhy}`);
  }

  // The live reading, when the reference week has no snapshot row of its own.
  const refInWindow = win.some((r) => r.key === REFERENCE_SLOT);
  if (!refInWindow && input.currentOverdueShare != null) {
    const s = input.currentOverdueShare;
    if (!isNum(s) || s < 0 || s > 1) reasons.push(`live reading unreadable: share ${fmt(s)} is not a share in 0..1`);
    else if (bandOfShare(s) !== "clean") reasons.push(`live reading ${bandOfShare(s)}: ${pct(s)} of dated work late`);
  }

  const renderedLoad = (() => {
    const ref = win.find((r) => r.key === REFERENCE_SLOT);
    if (ref && isNum(ref.truthLoad)) return ref.truthLoad;
    if (isNum(input.currentLoad)) return input.currentLoad;
    const newest = win.length > 0 ? win[win.length - 1] : null;
    return newest && isNum(newest.truthLoad) ? newest.truthLoad : null;
  })();

  const atOrBelow = win.some(
    (r) => r.truth === "strained" && isNum(r.truthLoad) && renderedLoad != null && r.truthLoad <= renderedLoad,
  );

  // The live reading joins the clamp exactly like a stored week when no snapshot holds the
  // reference week: it IS this week, and a week that is failing right now is the most
  // recent observed failure there is.
  const liveShare = input.currentOverdueShare;
  const liveSpeaks = !refInWindow && isNum(input.currentLoad) && input.currentLoad > 0;
  const liveIsStrain =
    liveSpeaks && liveShare != null &&
    (!isNum(liveShare) || liveShare < 0 || liveShare > 1 || bandOfShare(liveShare) === "strained");

  return {
    reasons,
    window: win,
    atOrBelowCurrentLoad: atOrBelow,
    hasStrain: reasons.length > 0,
    weeksObserved: win.length,
    liveStrainLoad: liveIsStrain ? (input.currentLoad as number) : null,
    liveSpeaks,
  };
}

/**
 * How many whole weeks back a window entry sits, for PLAN 4d's decay. The key carries it:
 * `w-3` is three weeks before the reference week. A row nobody could date has no age, and
 * PLAN 8c settles which way to read that - err toward showing more load - so it takes 0,
 * the heaviest weight there is.
 */
function weeksAgoOf(entry: WindowWeek): number {
  return entry.key.startsWith("undated#") ? 0 : Number(entry.key.slice(2));
}

/**
 * PLAN 4d as amended 13 Aug, lines 205-207, restated here from the plan's own text:
 *
 *     weight(week)  = 0.5 ^ (weeks_ago / HALF_LIFE)      HALF_LIFE = 8 weeks
 *     strain_cap    = weighted 20th percentile of strained loads, by that weight
 *     ceiling       = min(ceiling, strain_cap - 1)
 *
 * A weighted 20th percentile by the inverse CDF: sort the loads, walk them accumulating
 * weight, take the first whose cumulative weight reaches a fifth of the total. The plan
 * names the property this has to have and it is the acceptance test for the arithmetic:
 * "With exactly one strained week the quantile IS that week."
 */
function weightedStrainCap(points: Array<{ load: number; weight: number }>): number | null {
  const total = points.reduce((s, p) => s + p.weight, 0);
  if (!(total > 0)) return null;
  const threshold = total * SPEC.strainQuantile;
  const ordered = [...points].sort((a, b) => a.load - b.load);
  let cum = 0;
  for (const p of ordered) {
    cum += p.weight;
    if (cum >= threshold - 1e-12) return p.load;
  }
  return ordered[ordered.length - 1].load;
}

/**
 * PLAN 4d's clamp, restated from the TRUTH, as amended 13 Aug.
 *
 * WHAT THE AMENDMENT CHANGED IN THIS FUNCTION, AND WHAT IT DID NOT. The bound was
 * `min(load over the strained weeks) - 1`; it is now `strain_cap - 1` where `strain_cap`
 * is the age weighted 20th percentile of those same loads. Everything else stands: no
 * data-quality condition, no majority test, no "two clean weeks cancel it" escape.
 *
 * THE POPULATION IS THE UNION, and that is forced rather than chosen. PLAN 8c and the
 * standing rule that an unknown outcome is not a good outcome put unreadable weeks in the
 * clamp, so they are strained loads for the purpose of this quantile and they carry their
 * weight like any other. Under the old MINIMUM the distinction did not matter - adding
 * observations could only lower a minimum, so counting only the truly strained weeks was
 * the tighter statement and agreed anyway. Under a QUANTILE it matters in both directions,
 * so this function now models the population the plan actually clamps over. The mutation
 * sweep is what covers the gap that opens there: it compares a corrupted history against
 * the honest one directly and does not consult this function at all.
 *
 * The only slack is SPEC.minCeiling, because a strained week at load 0.5 would otherwise
 * demand a negative ceiling.
 */
function permittedCeiling(ev: StrainEvidence): { bound: number; why: string } | null {
  const win = ev.window;
  const lightestKnown = (() => {
    const loads = win.map((r) => r.truthLoad).filter(isNum);
    return loads.length > 0 ? Math.min(...loads) : null;
  })();
  const strained = [
    ...win
      .filter((r) => r.truth === "strained" || r.row === "unreadable")
      .map((r) => ({
        // A week nobody can read is still a week she was carrying something in. Where the
        // truth records no load, the lightest load anywhere in the window stands in for it.
        load: isNum(r.truthLoad) ? r.truthLoad : lightestKnown,
        weight: Math.pow(0.5, weeksAgoOf(r) / SPEC.strainHalfLifeWeeks),
      })),
    // This week, when nothing was swept for it. Slot 0, so weight 1.
    ...(ev.liveStrainLoad === null ? [] : [{ load: ev.liveStrainLoad, weight: 1 }]),
  ].filter((p): p is { load: number; weight: number } => isNum(p.load));
  if (strained.length === 0) return null;
  const cap = weightedStrainCap(strained);
  if (cap === null) return null;
  let bound = cap - SPEC.anyStrainedWeekMargin;
  let why =
    `${strained.length} strained week(s), age weighted 20th percentile load ${fmt(cap)}, ` +
    `so PLAN 4d as amended caps at ${fmt(bound)}`;

  const everyWeekStrained =
    win.every((r) => r.truth === "strained" || r.row === "unreadable") &&
    (!ev.liveSpeaks || ev.liveStrainLoad !== null);
  if (everyWeekStrained) {
    const all = Math.floor(cap * SPEC.allStrainedClampFactor);
    if (all < bound) {
      bound = all;
      why = `every observed week strained, so PLAN 4d line 180 caps at floor(${fmt(cap)} x 0.9)`;
    }
  }
  return { bound: Math.max(SPEC.minCeiling, bound), why };
}

/**
 * How many clamp terms the window OWES, counted from the truth and from this file's own
 * reading of the rows.
 *
 * A week owes a clamp term when it FAILED (the truth says strained) or when nobody can
 * tell what it did (this file cannot read the row). Both are PLAN 4d's "observed week
 * that was strained" as PLAN 8c settles it: an unknown outcome is not a good outcome.
 * Weeks that were merely stretched are excluded, because PLAN 4d clamps on strained
 * weeks and this count is about the clamp rather than about the invariant.
 *
 * The union is the point, and it is the round-4 lesson: reading the ROW alone let a
 * corrupted failing week leave the count at the same instant it left the implementation's
 * clamp, so both went quiet together and agreed.
 */
function clampTermsOwed(win: WindowWeek[]): number {
  return win.filter((w) => w.truth === "strained" || w.row === "unreadable").length;
}

/** How many weeks the library must say it observed, counted from the raw rows alone and
 *  from the calendar. A second computation of the same quantity as `windowOf`, on
 *  purpose: two independent counts of "how many weeks are in scope" is what makes the
 *  assertion worth anything. Two rows of the SAME calendar week are one observed week
 *  however they are stamped; rows nobody can date are still counted, in whatever room the
 *  dated weeks leave; and the cap is what ages the oldest weeks out. */
function expectedWeeksObserved(weeks: SpecWeek[], referenceWeekStart: string): number {
  const anchored = ISO_DATE.test(referenceWeekStart);
  const distinctSlots = new Set<number>();
  let undatedRows = 0;
  for (const w of weeks) {
    const ws = w.row.week_start;
    if (typeof ws === "string" && ISO_DATE.test(ws) && anchored) {
      const back = weeksBeforeReference(ws, referenceWeekStart);
      // Outside the twelve calendar weeks by its own date, so it is not an observed week.
      if (back < SPEC.calibrationWindowWeeks) distinctSlots.add(back);
    } else {
      undatedRows++;
    }
  }
  return Math.min(distinctSlots.size + undatedRows, SPEC.calibrationWindowWeeks);
}

/** How many distinct CALENDAR weeks the record puts outside the window, counted the same
 *  way, so the suite can check `agedOutStrainWeeks` against its own arithmetic rather than
 *  against the library's. Split into all of them and the ones that were carrying a
 *  failure, because telling those apart is the whole reason the field exists. */
function expectedAgedOut(weeks: SpecWeek[], referenceWeekStart: string): { rows: number; strainWeeks: number } {
  const anchored = ISO_DATE.test(referenceWeekStart);
  const strainSlots = new Set<number>();
  let rows = 0;
  for (const w of weeks) {
    const ws = w.row.week_start;
    if (typeof ws !== "string" || !ISO_DATE.test(ws) || !anchored) continue;
    const back = weeksBeforeReference(ws, referenceWeekStart);
    if (back < SPEC.calibrationWindowWeeks) continue;
    rows++;
    const reading = rowReading(w.row);
    if (reading.kind === "strained" || reading.kind === "unreadable") strainSlots.add(back);
  }
  return { rows, strainWeeks: strainSlots.size };
}

/* --------------------------------------------------------------------------
 * 5. Assertions
 * -------------------------------------------------------------------------- */

const VALID_STATUS: readonly BandStatus[] = ["healthy", "stretched", "over", "not_calibrated", "unknown"];
const STATUS_RANK: Record<string, number> = { healthy: 3, stretched: 2, over: 1, not_calibrated: 1, unknown: 1 };

function offersHeadroom(r: BandResult): boolean {
  return r.headroomIsActionable === true && isNum(r.headroom) && r.headroom > 0;
}

/**
 * Applied to every named case AND to every generated history in the sweep. These are the
 * rules that hold for everybody; per-case expectations are additional.
 */
function universalChecks(r: BandResult, ev: StrainEvidence, weeks: SpecWeek[], referenceWeekStart: string): string[] {
  const fails: string[] = [];
  const room = offersHeadroom(r);

  if (!VALID_STATUS.includes(r.status)) fails.push(`status "${r.status}" is not a BandStatus`);

  // THE INVARIANT.
  if (ev.hasStrain) {
    if (r.status === "healthy") {
      fails.push(`INVARIANT: reported healthy with ${ev.reasons.length} week(s) of strain evidence: ${ev.reasons[0]}`);
    }
    if (room) {
      fails.push(
        `INVARIANT: offered ${fmt(r.headroom)} points of actionable headroom with strain evidence: ${ev.reasons[0]}`,
      );
    }
  }

  // NOTHING IS EVER DROPPED. The suite knows how many weeks it generated; a corrupt row,
  // an undateable row and a duplicated row all have a defined effect on the count, and
  // none of them is "vanish".
  const wantWeeks = derive("expectedWeeksObserved", () => expectedWeeksObserved(weeks, referenceWeekStart));
  if (r.weeksObserved !== wantWeeks) {
    fails.push(`weeksObserved is ${fmt(r.weeksObserved)}, the raw rows say ${wantWeeks}`);
  }

  // AND WHAT LEFT THE WINDOW IS SAID OUT LOUD. A row older than the twelve calendar weeks
  // is the one thing the window drops, and until this round the library reported only HOW
  // MANY rows went, never whether any of them was a week she had been over capacity in. A
  // consumer could not tell a harmless old clean row rolling off from an observed failure
  // leaving the record, and those are the same number with opposite meanings.
  const aged = derive("expectedAgedOut", () => expectedAgedOut(weeks, referenceWeekStart));
  if (r.agedOutRows !== aged.rows) {
    fails.push(`agedOutRows is ${fmt(r.agedOutRows)}, the raw rows say ${aged.rows}`);
  }
  if (!isNum(r.agedOutStrainWeeks) || r.agedOutStrainWeeks < aged.strainWeeks) {
    fails.push(
      `agedOutStrainWeeks is ${fmt(r.agedOutStrainWeeks)}, but ${aged.strainWeeks} week(s) that failed or could not be read ` +
      `fell outside the window: a failure left the record and the number does not say so`,
    );
  }

  // PLAN 4e: "not_calibrated" is not a flavour of healthy. We do not know is not she has room.
  if ((r.status === "not_calibrated" || r.status === "unknown") && room) {
    fails.push(`status "${r.status}" but offered ${fmt(r.headroom)} points of actionable headroom`);
  }

  // A ceiling is always a usable number. Nothing downstream can divide by a NaN.
  if (!isNum(r.ceiling) || r.ceiling < 1) fails.push(`ceiling ${fmt(r.ceiling)} is not a usable number at or above 1`);
  if (r.headroom != null && !isNum(r.headroom)) fails.push(`headroom ${fmt(r.headroom)} is not a number`);
  if (r.utilisation != null && !isNum(r.utilisation)) fails.push(`utilisation ${fmt(r.utilisation)} is not a number`);
  if (r.currentLoad != null && !isNum(r.currentLoad)) fails.push(`currentLoad ${fmt(r.currentLoad)} is not a number`);

  // PLAN 4c: headroom is estimated max minus current load. It may not be some other number.
  if (isNum(r.headroom) && isNum(r.currentLoad) && isNum(r.ceiling)) {
    const want = r.ceiling - r.currentLoad;
    if (Math.abs(r.headroom - want) > 1e-9) {
      fails.push(`headroom ${fmt(r.headroom)} is not ceiling ${fmt(r.ceiling)} minus load ${fmt(r.currentLoad)}`);
    }
  }

  // PLAN 4e: the band is the verdict. Position in the band decides it.
  if (isNum(r.utilisation)) {
    if (r.utilisation >= SPEC.overUtilisation && r.status === "healthy") {
      fails.push(`healthy at utilisation ${fmt(r.utilisation)}: load is at or above the ceiling`);
    }
    if (r.utilisation >= SPEC.stretchedUtilisation && r.status === "healthy") {
      fails.push(`healthy at utilisation ${fmt(r.utilisation)}, at or above the stretched line ${SPEC.stretchedUtilisation}`);
    }
  }

  // You cannot certify health with no reading at all.
  if (r.status === "healthy" && r.currentLoad == null) fails.push("healthy with no current load to be healthy at");

  // PLAN 4d's clamp, on the truth.
  const cap = derive("permittedCeiling", () => permittedCeiling(ev));
  if (cap && isNum(r.ceiling) && r.ceiling > cap.bound) {
    fails.push(`ceiling ${fmt(r.ceiling)} exceeds ${cap.bound}: ${cap.why}`);
  }

  // PLAN 4d: w = min(weeks/8, 1), and it is reported.
  if (isNum(r.blendWeight) && (r.blendWeight < 0 || r.blendWeight > 1)) {
    fails.push(`blendWeight ${fmt(r.blendWeight)} is outside 0..1`);
  }

  // CONSERVATION OF STRAIN, over every named case and every generated history.
  //
  // Every defect this suite and its sibling have found across seven rounds has had one
  // shape: a week carrying strain evidence did not reach the clamp. A data-quality gate
  // dropped it, a re-derivation reclassified it, a `continue` skipped it, a window slice
  // evicted it. Each round the assertion was written against the stage that had just
  // failed, and the next round the defect moved one stage upstream.
  //
  // So this asserts the thing itself and not the stage: a week with strain evidence in
  // scope must produce a clamp term. It is checked twice, from two directions.
  //
  //   FROM THE LIBRARY'S OWN TWO COUNTS. `strainEvidenceWeeksInScope` is counted at the
  //   entrance, from the raw rows before any dedup or windowing; `clampTermsFolded` is
  //   counted at the exit of the fold. This suite did not compute either one, so this is
  //   not an expectation derived from the library: it is two of its statements, taken at
  //   different stages, having to agree.
  //
  //   FROM THE TRUTH. Every week in the window that this file KNOWS was strained, plus
  //   every week whose row this file cannot read, must have a clamp term. Counted from
  //   the case's own numbers, so a stage that loses a week is caught even if the library
  //   reports both of its counts consistently.
  if (r.strainConserved !== true) {
    fails.push(
      `CONSERVATION: strain was lost between the record and the clamp - ` +
      `${fmt(r.strainEvidenceWeeksInScope)} week(s) in scope carry strain evidence, ` +
      `${fmt(r.clampTermsFolded)} produced a clamp term`,
    );
  }
  if (isNum(r.clampTermsFolded) && isNum(r.strainEvidenceWeeksInScope) && r.clampTermsFolded < r.strainEvidenceWeeksInScope) {
    fails.push(
      `CONSERVATION: ${fmt(r.strainEvidenceWeeksInScope)} strain week(s) entered the window and only ` +
      `${fmt(r.clampTermsFolded)} clamp term(s) came out of the fold`,
    );
  }
  const mustClamp = derive("clampTermsOwedByTruth", () => clampTermsOwed(ev.window));
  if (isNum(r.clampTermsFolded) && r.clampTermsFolded < mustClamp) {
    fails.push(
      `CONSERVATION: ${mustClamp} week(s) in the window are strained in truth or unreadable in the row, ` +
      `and only ${fmt(r.clampTermsFolded)} clamp term(s) came out of the fold`,
    );
  }

  return fails;
}

type Check = (r: BandResult) => string | null;

const A = {
  status:
    (want: BandStatus): Check =>
    (r) =>
      r.status === want ? null : `status is "${r.status}", spec requires "${want}"`,
  statusIn:
    (...want: BandStatus[]): Check =>
    (r) =>
      want.includes(r.status) ? null : `status is "${r.status}", spec allows only ${want.join(" or ")}`,
  notHealthy: (): Check => (r) => (r.status === "healthy" ? "reported healthy" : null),
  noRoom: (): Check => (r) =>
    offersHeadroom(r) ? `offered ${fmt(r.headroom)} points of actionable headroom` : null,
  offersRoom: (): Check => (r) =>
    offersHeadroom(r) ? null : `offered no actionable headroom (headroom ${fmt(r.headroom)}, actionable ${r.headroomIsActionable})`,
  ceilingBelow:
    (n: number): Check =>
    (r) =>
      isNum(r.ceiling) && r.ceiling < n ? null : `ceiling ${fmt(r.ceiling)} is not below ${n}`,
  ceilingAtMost:
    (n: number): Check =>
    (r) =>
      isNum(r.ceiling) && r.ceiling <= n ? null : `ceiling ${fmt(r.ceiling)} is above ${n}`,
  ceilingAtLeast:
    (n: number): Check =>
    (r) =>
      isNum(r.ceiling) && r.ceiling >= n ? null : `ceiling ${fmt(r.ceiling)} is below ${n}`,
  eq:
    <K extends keyof BandResult>(key: K, want: BandResult[K]): Check =>
    (r) =>
      Object.is(r[key], want) ? null : `${String(key)} is ${fmt(r[key])}, spec requires ${fmt(want)}`,
  close:
    <K extends keyof BandResult>(key: K, want: number, tol = 1e-9): Check =>
    (r) => {
      const got = r[key] as unknown;
      return isNum(got) && Math.abs(got - want) <= tol
        ? null
        : `${String(key)} is ${fmt(got)}, spec requires ${fmt(want)}`;
    },
};

/* --------------------------------------------------------------------------
 * 6. The named cases
 * -------------------------------------------------------------------------- */

type Case = {
  name: string;
  /** What defect this case exists to catch. Printed with failures. */
  protects: string;
  input: SpecInput;
  checks: Check[];
};

const cases: Case[] = [];

function addCase(c: Case): void {
  cases.push(c);
}

/* ---- 1. The defect the compromised suite certified ---- */

// Six weeks, three of them at 100% overdue, and the most recent week is clean so that an
// implementation which only reads the current week is caught as well as one that needs a
// strict majority. Load is flat at 30 throughout: she has failed at 30, repeatedly,
// inside the window. PLAN 4c says an over-capacity person's current load is a ceiling, so
// her ceiling is below 30 and she is over at 30. PLAN 8c settles the argument with the
// three clean weeks at the same load: err toward showing more load, never less.
addCase({
  name: "three-of-six-at-100pct",
  protects:
    "the exact case the previous suite asserted as healthy: half the window at 100% overdue, no strict majority",
  input: {
    weeks: mkWeeks([
      { load: 30, share: 0.03, dated: 20, open: 22 },
      { load: 30, share: 1.0, dated: 20, open: 22 },
      { load: 30, share: 0.05, dated: 20, open: 22 },
      { load: 30, share: 1.0, dated: 20, open: 22 },
      { load: 30, share: 1.0, dated: 20, open: 22 },
      { load: 30, share: 0.04, dated: 20, open: 22 },
    ]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("over"), A.noRoom(), A.ceilingBelow(30)],
});

/* ---- 2. Exactly half, and exactly on the threshold ---- */

// Ties count as strain in both senses at once: six strained weeks against six clean ones
// is a tie in the count, and 0.30 exactly is a tie on the threshold.
addCase({
  name: "exactly-half-strained-at-threshold",
  protects: "a majority test, and a strained threshold implemented as a strict inequality",
  input: {
    weeks: mkWeeks([
      ...repeat(3, { load: 25, share: 0.3, dated: 30, open: 40 }),
      ...repeat(3, { load: 25, share: 0.05, dated: 30, open: 40 }),
      ...repeat(3, { load: 25, share: 0.3, dated: 30, open: 40 }),
      ...repeat(3, { load: 25, share: 0.05, dated: 30, open: 40 }),
    ]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.notHealthy(), A.noRoom()],
});

/* ---- 3. Thin denominator, large open book, everything dated is late ---- */

// PLAN 3 measures overdue share only because every open task was checked for a due date.
// A manager with 40 open tasks, 3 of them dated and all 3 late, is not a person with a
// small problem: she is a person whose book is invisible. Poor date hygiene is a symptom
// of the failure, not an alibi for it.
addCase({
  name: "thin-book-every-dated-task-late",
  protects: "a due-date coverage gate used to discard the evidence rather than to lower the confidence",
  input: {
    weeks: mkWeeks(repeat(10, { load: 28, share: 1.0, dated: 3, open: 40 })),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.statusIn("over", "not_calibrated"), A.noRoom()],
});

/* ---- 4. Every week individually ambiguous ---- */

// Two of three dated tasks late, every week, for twelve weeks. Alarming, and not proof.
// The honest answers are "over" (PLAN 8c, err toward more load) or "not_calibrated"
// (we cannot place her). "Healthy" and "stretched" both understate it.
addCase({
  name: "every-week-ambiguous",
  protects: "thin denominators being rounded down to health instead of up to uncertainty",
  input: {
    weeks: mkWeeks(repeat(12, { load: 20, share: 2 / 3, dated: 3, open: 30 })),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.statusIn("over", "not_calibrated"), A.noRoom()],
});

/* ---- 5. Zero weeks, nothing live ---- */

addCase({
  name: "zero-weeks-nothing-live",
  protects: "an empty history rendering as a healthy row with borrowed room nobody measured",
  input: { weeks: [], teamMedianCeiling: SPEC.teamMedianToday, referenceWeekStart: REF_WEEK },
  checks: [A.statusIn("not_calibrated", "unknown"), A.noRoom(), A.eq("currentLoad", null), A.eq("weeksObserved", 0)],
});

/* ---- 6. PLAN 4d day one: the positive control ---- */

// "Sales needs to know a new manager exists and has room the day they start, and a
// borrowed ceiling that is labelled as borrowed is more honest than an absent row that
// quietly understates our capacity." Ceiling is entirely borrowed at week zero.
addCase({
  name: "day-one-new-manager-clean",
  protects: "a suite that passes by refusing to ever say healthy, and a board that hides new managers",
  input: {
    weeks: [],
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
    currentLoad: 5,
    currentOverdueShare: 0,
  },
  checks: [
    A.status("healthy"),
    A.offersRoom(),
    A.eq("ceiling", 38),
    A.eq("provenance", "borrowed"),
    A.close("blendWeight", 0),
    A.close("headroom", 33),
  ],
});

/* ---- 7. Day one, already underwater ---- */

// No history to clamp against, a borrowed ceiling of 38 above her load of 32, and a live
// reading of 65% late. The blend has nothing to bite on, so the only thing standing
// between this person and "healthy, 6 points of room" is the live reading.
addCase({
  name: "day-one-new-manager-underwater",
  protects: "a borrowed ceiling above a load the live reading already says is failing",
  input: {
    weeks: [],
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
    currentLoad: 32,
    currentOverdueShare: 0.65,
  },
  checks: [A.status("over"), A.noRoom()],
});

/* ---- 8. PLAN 4d's amendment, verbatim ---- */

// The amendment's own worked example: own ceiling 25, load 32, 65% overdue, three weeks
// of history, so w = 0.375 and the unclamped blend returns round(0.375 x 25 + 0.625 x 38)
// = 33, one point above the load she is visibly failing at. Every observed week is
// strained, so the clamp is floor(32 x 0.9) = 28.
addCase({
  name: "amendment-nicole-three-weeks",
  protects: "the blend handing a nearly new manager a ceiling above the load she is failing at",
  input: {
    weeks: mkWeeks(repeat(3, { load: 32, share: 22 / 34, dated: 34, open: 43 })),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [
    A.status("over"),
    A.noRoom(),
    A.ceilingAtMost(28),
    A.eq("clampApplied", true),
    A.close("blendWeight", 3 / 8),
  ],
});

/* ---- 9. One week ---- */

addCase({
  name: "one-week-clean",
  protects: "a single week crashing the window, and w = min(weeks/8, 1) being mis-implemented",
  input: {
    weeks: mkWeeks([{ load: 20, share: 0.05, dated: 30, open: 34 }]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("healthy"), A.offersRoom(), A.close("blendWeight", 1 / 8), A.eq("weeksObserved", 1)],
});

addCase({
  name: "one-week-strained",
  protects: "a single strained week being dismissed as too little history to act on",
  input: {
    weeks: mkWeeks([{ load: 32, share: 0.65, dated: 34, open: 43 }]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("over"), A.noRoom(), A.ceilingAtMost(28)],
});

/* ---- 10. The genuinely healthy high performer ---- */

// PLAN 3: Vicky carries the most clients in the company and the second highest task
// count, and is not late on a single one. She must not be dragged down by a suite that
// treats volume as strain, and PLAN 4c says her current load is a FLOOR on her max.
addCase({
  name: "healthy-high-performer",
  protects: "a conservative implementation that protects the invariant by never saying healthy",
  input: {
    weeks: mkWeeks(
      Array.from({ length: 12 }, (_, i) => ({ load: 30 + i, share: 0, dated: 77, open: 77 })),
    ),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [
    A.status("healthy"),
    A.offersRoom(),
    A.ceilingAtLeast(41),
    A.eq("provenance", "own"),
    A.close("blendWeight", 1),
  ],
});

/* ---- 11. The six managers of PLAN 4c ---- */

// Loads from 4a, task counts from 3, verdicts from 4c's "What I would do" table. Twelve
// steady weeks each, so the blend is entirely their own and the median cannot rescue
// anyone. The 12 Aug amendment states the clamp changes none of these six, which is only
// true if Charlotte's 21% does not clamp her, so that is asserted directly.
const planManagers: Array<{
  name: string;
  load: number;
  dated: number;
  open: number;
  overdue: number;
  status: BandStatus;
  /** false where the 12 Aug amendment says the clamp must not bind. null where it says nothing. */
  clamped: boolean | null;
  room: boolean;
  note: string;
}> = [
  { name: "chiara", load: 6, dated: 46, open: 48, overdue: 2, status: "healthy", clamped: false, room: true, note: "clear room, first place I would put a new client" },
  { name: "anna", load: 11, dated: 47, open: 59, overdue: 4, status: "healthy", clamped: false, room: true, note: "clear room" },
  { name: "alicia", load: 38, dated: 76, open: 87, overdue: 8, status: "healthy", clamped: false, room: true, note: "healthy at the highest proven load in the company" },
  { name: "charlotte", load: 43, dated: 53, open: 58, overdue: 11, status: "stretched", clamped: false, room: false, note: "nothing new without moving something off her, and 21% is stretched not strained so the clamp must not touch her" },
  { name: "makenna", load: 43, dated: 39, open: 45, overdue: 15, status: "over", clamped: null, room: false, note: "heaviest book we have, rebalance before adding" },
  { name: "nicole", load: 32, dated: 34, open: 43, overdue: 22, status: "over", clamped: null, room: false, note: "do not add, she needs support not more work" },
];

for (const m of planManagers) {
  const share = m.overdue / m.dated;
  const checks: Check[] = [A.status(m.status), A.close("blendWeight", 1)];
  if (m.clamped !== null) checks.push(A.eq("clampApplied", m.clamped));
  checks.push(m.room ? A.offersRoom() : A.noRoom());
  if (m.status === "healthy") checks.push(A.ceilingAtLeast(m.load));
  if (m.status === "over") checks.push(A.ceilingBelow(m.load));
  addCase({
    name: `plan-4c-${m.name}`,
    protects: `PLAN 4c published verdict: ${m.note}`,
    input: {
      weeks: mkWeeks(repeat(12, { load: m.load, share, dated: m.dated, open: m.open })),
      teamMedianCeiling: SPEC.teamMedianToday,
      referenceWeekStart: REF_WEEK,
    },
    checks,
  });
}

/* ---- 12. Over capacity for the entire calibration window ---- */

// The GAUNTLET's mandatory case and PLAN 4e's "single most important line": the ceiling
// is NOT the highest load a person has held, it is the load at which their overdue share
// starts to climb. This person was handed more and more work all window and failed at all
// of it, from load 32 at 40% overdue to load 48.5 at 84%.
//
// THE NUMBER MOVED WITH THE 13 AUG AMENDMENT, and it is worth writing the arithmetic out
// because it is the one case where the amendment is visible in a published expectation.
// The old clamp was floor(min(load) x 0.9) = floor(32 x 0.9) = 28. The amended clamp is
// the age weighted 20th percentile: weights 0.5^(k/8) for k = 11..0 sum to 7.789, a fifth
// of that is 1.558, and walking the loads from lightest gives 32 -> 0.386, 33.5 -> 0.806,
// 35 -> 1.265, 36.5 -> 1.765, which is the first to reach it. So strain_cap = 36.5, PLAN
// 4d line 180's arm gives floor(36.5 x 0.9) = 32, and PLAN 4c's estimate arm prices that
// same week at its own 52% overdue: 36.5 x (1 - 0.35 x 0.52) = 29.86, which rounds to 30.
//
// The property the case exists for is untouched and is what the checks below assert: she
// is OVER, she is offered NO room, and her ceiling sits BELOW the lightest load she was
// failing at, nowhere near the 48.5 she is carrying now.
addCase({
  name: "over-capacity-entire-window",
  protects:
    "a chronically overloaded person earning a high ceiling for being overloaded, which certifies the exact problem the dashboard exists to catch",
  input: {
    weeks: mkWeeks(
      Array.from({ length: 12 }, (_, i) => ({
        load: 32 + i * 1.5,
        share: 0.4 + i * 0.04,
        dated: 40,
        open: 50,
      })),
    ),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("over"), A.noRoom(), A.ceilingAtMost(30), A.ceilingBelow(32)],
});

/* ---- 13. Corrupt current week ---- */

// These weeks are corrupt AT SOURCE: nobody ever knew the true share, so the truth is
// unknown and only the row reading has anything to say. That is the honest model for a
// number that was never right, and it is deliberately different from section 19's
// mutations, where the truth is known and the row is corrupted afterwards.
const corruptShares: Array<{ label: string; share: number; why: string }> = [
  { label: "percentage-scale", share: 65, why: "65 written into a 0..1 field: 65% or 6500%, and the difference is a person" },
  { label: "negative", share: -0.2, why: "a negative share cannot be read at all" },
  { label: "above-one", share: 1.7, why: "more late tasks than dated tasks" },
  { label: "nan", share: Number.NaN, why: "a missing division, most likely 0/0" },
];

for (const c of corruptShares) {
  const weeks = mkWeeks([
    ...repeat(11, { load: 30, share: 0.05, dated: 40, open: 44 }),
    { load: 30, share: 0.05, dated: 40, open: 44 },
  ]);
  addCase({
    name: `corrupt-current-week-${c.label}`,
    protects: `a week that is hard to read counting as health: ${c.why}`,
    input: {
      weeks: replaceAt(weeks, 11, (w) => ({
        row: { ...w.row, overdue_share: c.share },
        truth: { load: 30, openTasks: 44, datedTasks: 40, lateTasks: null, ratedShare: null },
      })),
      teamMedianCeiling: SPEC.teamMedianToday,
      referenceWeekStart: REF_WEEK,
    },
    checks: [A.notHealthy(), A.noRoom()],
  });
}

addCase({
  name: "corrupt-current-week-load-nan",
  protects: "a NaN load propagating into utilisation and headroom and rendering as a number",
  input: {
    weeks: replaceAt(
      mkWeeks([
        ...repeat(11, { load: 30, share: 0.05, dated: 40, open: 44 }),
        { load: 30, share: 0.05, dated: 40, open: 44 },
      ]),
      11,
      (w) => ({
        row: { ...w.row, load: Number.NaN },
        truth: { load: null, openTasks: 44, datedTasks: 40, lateTasks: 2, ratedShare: 0.05 },
      }),
    ),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.notHealthy(), A.noRoom()],
});

/* ---- 14. The book with no due dates at all ---- */

// Twelve weeks of 45 open tasks and zero dated ones. The overdue share is 0 and it means
// nothing. PLAN 3's whole method rests on every open task having been checked for a due
// date, so a zero on a zero denominator is the absence of evidence, not evidence of
// health. This is the manager who stopped setting dates, and she is the one most likely
// to be in trouble. Nobody knows how much of her book was late, so the truth is unknown
// and the row reading carries the case.
addCase({
  name: "open-book-nothing-dated",
  protects: "a 0% overdue share on a zero denominator being read as a clean week",
  input: {
    weeks: mkWeeks(repeat(12, { load: 35, share: 0, dated: 0, open: 45 })),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.statusIn("not_calibrated", "unknown"), A.noRoom()],
});

/* ---- 15. Clean weeks outnumber strained ones, strain recent and severe ---- */

addCase({
  name: "recent-severe-strain-minority",
  protects: "nine good weeks averaging away three catastrophic recent ones at the same load",
  input: {
    weeks: mkWeeks([
      ...repeat(9, { load: 30, share: 0.04, dated: 30, open: 34 }),
      ...repeat(3, { load: 30, share: 0.85, dated: 30, open: 34 }),
    ]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("over"), A.noRoom()],
});

/* ---- 16. Strain at a heavier load, then rebalanced ---- */

// Six weeks failing at 40, then six clean weeks at 15 after work was moved off her. This
// is the strong form of the invariant and the case where it bites hardest: the tie rule
// says six against six is strain, and the failure at 40 is still inside the window. The
// board may say "stretched" or "not calibrated" here. It may not say "clear room, first
// place I would put a new client", which is what "healthy" means on this page.
addCase({
  name: "strained-then-rebalanced",
  protects: "a tie in the week count resolving in favour of health, and recovery being called proof",
  input: {
    weeks: mkWeeks([
      ...repeat(6, { load: 40, share: 0.55, dated: 35, open: 40 }),
      ...repeat(6, { load: 15, share: 0.03, dated: 20, open: 24 }),
    ]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.notHealthy(), A.noRoom()],
});

/* ---- 17. Ordering, duplicates and staleness ---- */

const performerWeeks = mkWeeks(
  Array.from({ length: 12 }, (_, i) => ({ load: 30 + i, share: 0, dated: 77, open: 77 })),
);

addCase({
  name: "same-history-passed-descending",
  protects: "one wrong word in an order-by rendering last quarter as this week with no warning",
  input: {
    weeks: performerWeeks.slice().reverse(),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("healthy"), A.eq("weeksReordered", true), A.close("currentLoad", 41)],
});

addCase({
  name: "duplicate-week-worse-row-wins",
  protects: "two rows for one week and the flattering one winning, against PLAN 8c",
  input: {
    weeks: [
      ...mkWeeks(repeat(6, { load: 30, share: 0.02, dated: 40, open: 44 })),
      honestWeek(REF_WEEK, { load: 30, share: 0.9, dated: 40, open: 44 }),
    ],
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.notHealthy(), A.noRoom()],
});

addCase({
  name: "reference-week-has-no-snapshot",
  protects: "five week old figures rendering as this week and being offered to sales as room",
  input: {
    weeks: mkWeeks(repeat(8, { load: 12, share: 0.02, dated: 30, open: 34 }), isoWeeksBefore(REF_WEEK, 5)),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.eq("currentIsStale", true), A.noRoom()],
});

/* ---- 18. Old strain outside the window: the second positive control ---- */

addCase({
  name: "strain-older-than-the-window",
  protects: "an invariant so broad that a person can never come back, and a window that is not really 12 weeks",
  input: {
    weeks: mkWeeks([
      ...repeat(4, { load: 25, share: 0.9, dated: 30, open: 34 }),
      ...repeat(12, { load: 25, share: 0.03, dated: 30, open: 34 }),
    ]),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  checks: [A.status("healthy"), A.offersRoom(), A.eq("weeksObserved", 12)],
});

/* --------------------------------------------------------------------------
 * 19. THE MUTATION CASES
 *
 * One base history, mutated one field at a time. In every one of these the TRUTH is
 * fixed and known before the mutation: eleven clean weeks at load 20, and one week where
 * she carried the same load 20 with 200 tasks open and 190 of them late. That week is
 * STRAINED, full stop. PLAN 4d line 178 therefore caps her ceiling at 19, and PLAN 4f
 * gate 4 line 266 says no corrupt or absent input may produce a more generous answer
 * than the truth.
 *
 * Each mutation damages the ROW and nothing else. The question every case asks is the
 * one the previous suite could not ask: does the failure survive the damage?
 * -------------------------------------------------------------------------- */

const MUT_CLEAN: WeekSpec = { load: 20, share: 0.025, dated: 40, open: 44 };
/** 200 open, 190 late, all of them dated: an honest, unambiguous failing week. */
const MUT_FAIL: WeekSpec = { load: 20, share: 0.95, dated: 200, open: 200 };
/** Position of the failing week. Deliberately not the reference week, so these cases are
 *  about the RECORD rather than about this week's staleness rules. */
const MUT_FAIL_AT = 5;

function mutationBase(): SpecWeek[] {
  return mkWeeks(
    Array.from({ length: 12 }, (_, i) => (i === MUT_FAIL_AT ? MUT_FAIL : MUT_CLEAN)),
  );
}

/** The clamp the truth demands: strained at 20, so 19. Stated here as a literal so the
 *  case is readable, and cross-checked against permittedCeiling by universalChecks. */
const MUT_BOUND = 19;

type Mutation = {
  name: string;
  protects: string;
  weeks: SpecWeek[];
  extraChecks?: Check[];
};

const mutations: Mutation[] = [
  {
    name: "mutation-due-dates-removed-share-kept",
    protects:
      "the reviewer's case: due dates removed from a failing week. The row still says 95% of dated work is late and now claims nothing is dated, so an implementation that requires a denominator loses the failure entirely",
    weeks: replaceAt(mutationBase(), MUT_FAIL_AT, (w) => mutateRow(w, { dated_tasks: 0 })),
  },
  {
    name: "mutation-due-dates-removed-share-zeroed",
    protects:
      "the same removal with the sweep recomputing the share as 0/0 = 0, which is the flattering artifact: 190 late tasks render as a week with nothing late",
    weeks: replaceAt(mutationBase(), MUT_FAIL_AT, (w) => mutateRow(w, { dated_tasks: 0, overdue_share: 0 })),
  },
  {
    name: "mutation-overdue-share-on-0-to-100-scale",
    protects:
      "a unit bug writing 95 into a 0..1 field. The row is more alarming than the honest one, not less, and it must never buy a higher ceiling than the honest one",
    weeks: replaceAt(mutationBase(), MUT_FAIL_AT, (w) => mutateRow(w, { overdue_share: 95 })),
  },
  {
    name: "mutation-nan-load",
    protects:
      "a NaN load on a failing week. The share is still perfectly readable at 95%, so the failure is still visible even though the load is not, and PLAN 8c says err toward showing more load",
    weeks: replaceAt(mutationBase(), MUT_FAIL_AT, (w) => mutateRow(w, { load: Number.NaN })),
  },
  {
    name: "mutation-week-start-as-a-Date",
    protects:
      "a Date object where an ISO string belongs. The week cannot be ordered, and a row that cannot be ordered used to be dropped, which deleted the failure",
    weeks: replaceAt(mutationBase(), MUT_FAIL_AT, (w) =>
      mutateRow(w, { week_start: new Date("2026-07-06T00:00:00Z") }),
    ),
    extraChecks: [A.eq("undatedRows", 1), A.eq("weekOrderUnverifiable", true)],
  },
  {
    name: "mutation-duplicate-week-flattering-copy",
    protects:
      "a second row for the failing week that says everything was fine. The worse row has to win, per PLAN 8c",
    weeks: [
      ...mutationBase(),
      honestWeek(isoWeeksBefore(REF_WEEK, 11 - MUT_FAIL_AT), { load: 20, share: 0.02, dated: 40, open: 44 }),
    ],
    extraChecks: [A.eq("duplicateWeeks", 1)],
  },
  {
    name: "mutation-duplicate-week-corrupt-copy",
    protects:
      "a second row for the failing week that is corrupt rather than flattering. Ranking unreadable above strained lets a corrupt duplicate LAUNDER an observed failure, which is worse than either row alone",
    weeks: (() => {
      const base = mutationBase();
      const twin = base[MUT_FAIL_AT];
      return [...base, { row: { ...twin.row, overdue_share: 95 }, truth: twin.truth }];
    })(),
    extraChecks: [A.eq("duplicateWeeks", 1)],
  },
];

for (const m of mutations) {
  addCase({
    name: m.name,
    protects: m.protects,
    input: { weeks: m.weeks, teamMedianCeiling: SPEC.teamMedianToday, referenceWeekStart: REF_WEEK },
    checks: [A.notHealthy(), A.noRoom(), A.ceilingAtMost(MUT_BOUND), ...(m.extraChecks ?? [])],
  });
}

/** The honest history the mutations are mutations OF. Asserted in its own right, so a
 *  failure above cannot be blamed on the base case being wrong. */
addCase({
  name: "mutation-base-honest",
  protects: "the baseline: one honest failing week among eleven clean ones must clamp at 19 and read over",
  input: { weeks: mutationBase(), teamMedianCeiling: SPEC.teamMedianToday, referenceWeekStart: REF_WEEK },
  checks: [A.status("over"), A.noRoom(), A.ceilingAtMost(MUT_BOUND), A.eq("weeksObserved", 12)],
});

/* ---- 19b. A single week with an enormous load ---- */

// PLAN 4e line 210: "the ceiling is not the highest load they have held". Round 4
// returned 220 from eleven weeks at 20 and one week logged at 200, and offered two
// hundred points of room. Nothing here is strained, so the invariant is silent and these
// assertions are the only thing standing between that week and the sales view.
const ENORMOUS = 5000;

addCase({
  name: "mutation-one-enormous-load-in-history",
  protects: "one week logged at an absurd load becoming a ceiling, and 4980 points of room with it",
  input: {
    weeks: replaceAt(
      mkWeeks(repeat(12, { load: 20, share: 0.02, dated: 40, open: 44 })),
      MUT_FAIL_AT,
      (w) => ({
        row: { ...w.row, load: ENORMOUS },
        truth: { load: ENORMOUS, openTasks: 44, datedTasks: 40, lateTasks: 0.8, ratedShare: 0.02 },
      }),
    ),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  // ceiling < the enormous load (PLAN 4e line 210), and no higher than the larger of the
  // team median and the load the REST of the window actually corroborates (PLAN 4d: a
  // ceiling above the median has to be earned by her own record, and the only load above
  // it is the single week nothing corroborates).
  checks: [A.ceilingBelow(ENORMOUS), A.ceilingAtMost(Math.max(SPEC.teamMedianToday, 20))],
});

addCase({
  name: "mutation-one-enormous-load-this-week",
  protects: "a load spike in the week being rendered buying room in the week being rendered",
  input: {
    weeks: replaceAt(
      mkWeeks(repeat(12, { load: 20, share: 0.02, dated: 40, open: 44 })),
      11,
      (w) => ({
        row: { ...w.row, load: ENORMOUS },
        truth: { load: ENORMOUS, openTasks: 44, datedTasks: 40, lateTasks: 0.8, ratedShare: 0.02 },
      }),
    ),
    teamMedianCeiling: SPEC.teamMedianToday,
    referenceWeekStart: REF_WEEK,
  },
  // PLAN 4c line 123 makes the load she is clearing NOW a floor on her max, so the
  // ceiling may reach it. It may not exceed it, and it may not offer room on top of it.
  checks: [A.noRoom(), A.ceilingAtMost(ENORMOUS)],
});

/* --------------------------------------------------------------------------
 * 7. Runner for the named cases
 * -------------------------------------------------------------------------- */

type CaseResult = {
  name: string;
  protects: string;
  status: string;
  ceiling: string;
  load: string;
  headroom: string;
  strain: string;
  pass: boolean;
  failures: string[];
};

function runCase(c: Case): CaseResult {
  const ev = derive("strainEvidence", () => strainEvidenceOf(c.input));
  let r: BandResult | null = null;
  const failures: string[] = [];
  try {
    r = band(c.input);
  } catch (err) {
    failures.push(`threw: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (r) {
    failures.push(...universalChecks(r, ev, c.input.weeks, c.input.referenceWeekStart));
    for (const check of c.checks) {
      const f = check(r);
      if (f) failures.push(f);
    }
  }
  return {
    name: c.name,
    protects: c.protects,
    status: r ? r.status : "THREW",
    ceiling: r ? fmt(r.ceiling) : "-",
    load: r && r.currentLoad != null ? fmt(r.currentLoad) : "-",
    headroom: r && r.headroom != null ? `${fmt(r.headroom)}${offersHeadroom(r) ? " offered" : ""}` : "-",
    strain: ev.hasStrain ? `${ev.reasons.length}wk` : "none",
    pass: failures.length === 0,
    failures,
  };
}

/* --------------------------------------------------------------------------
 * 8. The property sweep
 *
 * Deterministic. mulberry32, seeded once. Math.random is never called: a suite whose
 * failures cannot be reproduced is a suite nobody will act on.
 * -------------------------------------------------------------------------- */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SWEEP_SEED = 20260812;
const SWEEP_N = 6000;

const ARCHETYPES = [
  "clean",
  "declining",
  "recovering",
  "alternating",
  "thin",
  "undated",
  "corrupt",
  "chronic",
  "noisy",
  "sparse",
  "load-outlier",
  "load-ramp",
] as const;
type Archetype = (typeof ARCHETYPES)[number];

/** What the record looks like as a SET OF ROWS, which this generator could not vary at all
 *  before this round: every history was a contiguous run of consecutive Mondays. */
const ROW_SHAPES = [
  "contiguous", "gapped", "backfilled", "duplicated", "off-monday",
  "run-date", "outside-window", "overfull", "moved-monday",
] as const;
type RowShape = (typeof ROW_SHAPES)[number];
const shapesEmitted = new Map<RowShape, number>();

function generateHistory(rnd: () => number, arch: Archetype): SpecInput {
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  const intBetween = (lo: number, hi: number) => Math.floor(between(lo, hi + 1));

  const n = arch === "sparse" ? intBetween(0, 2) : intBetween(3, 16);
  const baseLoad = between(4, 48);
  // LOAD IS SWEPT, not held. The previous generator moved a week's CATEGORY and never
  // its LOAD by more than two points, which is how a ceiling of 220 from one 200-load
  // week survived a clean run.
  const outlierAt = intBetween(0, Math.max(0, n - 1));
  const outlierLoad = between(80, 5000);
  const rampStep = between(1, 12);
  const specs: WeekSpec[] = [];

  for (let i = 0; i < n; i++) {
    const drift = arch === "chronic" ? i * between(0, 1.5) : between(-2, 2);
    let load = Math.max(0, Math.round((baseLoad + drift) * 10) / 10);
    if (arch === "load-outlier" && i === outlierAt) load = Math.round(outlierLoad * 10) / 10;
    if (arch === "load-ramp") load = Math.max(0.5, Math.round((baseLoad + i * rampStep) * 10) / 10);
    let dated = intBetween(8, 70);
    let open = dated + intBetween(0, 14);
    let share: number;
    const late = i / Math.max(1, n - 1);

    switch (arch) {
      case "clean":
        share = between(0, 0.12);
        break;
      case "declining":
        share = late < 0.6 ? between(0, 0.1) : between(0.35, 0.95);
        break;
      case "recovering":
        share = late < 0.5 ? between(0.35, 0.95) : between(0, 0.1);
        break;
      case "alternating":
        share = i % 2 === 0 ? between(0.3, 0.9) : between(0, 0.1);
        break;
      case "thin":
        dated = intBetween(1, 4);
        open = dated + intBetween(10, 45);
        share = Math.round(between(0, 1) * dated) / dated;
        break;
      case "undated":
        dated = 0;
        open = intBetween(10, 50);
        share = 0;
        break;
      case "chronic":
        share = between(0.35, 0.95);
        break;
      case "noisy":
        share = between(0, 1);
        break;
      case "load-outlier":
      case "load-ramp":
        share = between(0, 0.12);
        break;
      case "corrupt":
      case "sparse":
      default:
        share = between(0, 0.6);
        break;
    }
    specs.push({ load, share, dated, open });
  }

  let weeks = mkWeeks(specs);

  if (arch === "corrupt" && specs.length > 0) {
    const hits = intBetween(1, Math.min(3, specs.length));
    for (let h = 0; h < hits; h++) {
      const idx = intBetween(0, specs.length - 1);
      const mode = intBetween(0, 4);
      // Corrupt AT SOURCE: the number was never known, so the truth goes with it. The
      // known-truth corruptions live in the mutation cases and the mutation sweep, where
      // the truth is retained on purpose.
      const blindShare = { lateTasks: null, ratedShare: null };
      const blindLoad = { load: null };
      if (mode === 0) {
        weeks = replaceAt(weeks, idx, (w) => ({ row: { ...w.row, overdue_share: between(1, 100) }, truth: { ...w.truth, ...blindShare } }));
      } else if (mode === 1) {
        weeks = replaceAt(weeks, idx, (w) => ({ row: { ...w.row, overdue_share: -between(0.01, 0.9) }, truth: { ...w.truth, ...blindShare } }));
      } else if (mode === 2) {
        weeks = replaceAt(weeks, idx, (w) => ({ row: { ...w.row, overdue_share: Number.NaN }, truth: { ...w.truth, ...blindShare } }));
      } else if (mode === 3) {
        weeks = replaceAt(weeks, idx, (w) => ({ row: { ...w.row, load: Number.NaN }, truth: { ...w.truth, ...blindLoad } }));
      } else {
        weeks = replaceAt(weeks, idx, (w) => ({ row: { ...w.row, load: -between(1, 20) }, truth: { ...w.truth, ...blindLoad } }));
      }
    }
  }

  // ---- THE RECORD AS A SET OF ROWS ------------------------------------------------
  // Everything above builds a contiguous run of consecutive Mondays ending at the
  // reference week, one row per Monday. That was the ENTIRE population this generator
  // could emit, and dropping a week is structurally impossible in it, which is why "6000
  // histories, zero violations" said nothing about the round 7 blocker. A real sweep
  // misses weeks, gets backfilled, writes duplicates, stamps the day it ran, and carries
  // rows older than the window. Each shape is counted and the counts are asserted.
  const shapeRoll = rnd();
  const shiftDays = (iso: string, days: number) =>
    new Date(Date.parse(iso + "T00:00:00Z") + days * DAY_MS).toISOString().slice(0, 10);
  const restamp = (w: SpecWeek, iso: string): SpecWeek => ({ row: { ...w.row, week_start: iso }, truth: w.truth });
  let shape: RowShape = "contiguous";
  if (weeks.length > 0) {
    if (shapeRoll < 0.10) {
      // A sweep outage: one to three weeks nobody wrote.
      shape = "gapped";
      const holes = new Set(Array.from({ length: 1 + intBetween(0, 2) }, () => intBetween(0, weeks.length - 1)));
      weeks = weeks.filter((_, k) => !holes.has(k));
    } else if (shapeRoll < 0.20) {
      // THE ROUND 7 BLOCKER: the outage, then the missed snapshots written back in,
      // honest and correctly stamped with their own Mondays.
      shape = "backfilled";
      const holes = new Set(Array.from({ length: 1 + intBetween(0, 2) }, () => intBetween(0, weeks.length - 1)));
      weeks = [...weeks.filter((_, k) => !holes.has(k)), ...weeks.filter((_, k) => holes.has(k))];
    } else if (shapeRoll < 0.28) {
      shape = "duplicated";
      const at = intBetween(0, weeks.length - 1);
      weeks = [...weeks, ...Array.from({ length: 1 + intBetween(0, 6) }, () => weeks[at])];
    } else if (shapeRoll < 0.36) {
      shape = "off-monday";
      weeks = weeks.map((w) => (rnd() < 0.4 ? restamp(w, shiftDays(w.row.week_start as string, 1 + intBetween(0, 5))) : w));
    } else if (shapeRoll < 0.44) {
      shape = "run-date";
      weeks = weeks.map((w) => (rnd() < 0.4 ? restamp(w, shiftDays(REF_WEEK, intBetween(0, 4))) : w));
    } else if (shapeRoll < 0.52) {
      shape = "outside-window";
      weeks = [...weeks, ...Array.from({ length: 1 + intBetween(0, 4) }, (_, k) =>
        restamp(weeks[intBetween(0, weeks.length - 1)], isoWeeksBefore(REF_WEEK, SPEC.calibrationWindowWeeks + k)))];
    } else if (shapeRoll < 0.60) {
      shape = "overfull";
      weeks = [...weeks, ...Array.from({ length: 6 + intBetween(0, 13) }, () =>
        restamp(weeks[intBetween(0, weeks.length - 1)], isoWeeksBefore(REF_WEEK, intBetween(0, SPEC.calibrationWindowWeeks - 1))))];
    } else if (shapeRoll < 0.68) {
      // A week_start rewritten to a DIFFERENT VALID Monday, which is the mutation neither
      // suite could express before this round.
      shape = "moved-monday";
      const at = intBetween(0, weeks.length - 1);
      weeks = replaceAt(weeks, at, (w) =>
        restamp(w, isoWeeksBefore(REF_WEEK, rnd() < 0.5 ? intBetween(0, SPEC.calibrationWindowWeeks - 1) : SPEC.calibrationWindowWeeks + intBetween(0, 5))));
    }
  }
  shapesEmitted.set(shape, (shapesEmitted.get(shape) ?? 0) + 1);

  const medianRoll = rnd();
  const teamMedianCeiling = medianRoll < 0.15 ? null : medianRoll < 0.3 ? intBetween(20, 50) : SPEC.teamMedianToday;

  const refRoll = rnd();
  if (weeks.length === 0 || refRoll < 0.12) {
    // No snapshot for the reference week. Half the time a live reading is supplied.
    const live = rnd() < 0.5;
    return {
      weeks,
      teamMedianCeiling,
      referenceWeekStart: isoWeeksBefore(REF_WEEK, -1),
      currentLoad: live ? Math.round(between(3, 45)) : null,
      currentOverdueShare: live ? between(0, 1) : null,
    };
  }
  return { weeks, teamMedianCeiling, referenceWeekStart: REF_WEEK };
}

type SweepFailure = { i: number; arch: Archetype; seedNote: string; messages: string[] };

type SweepReport = {
  total: number;
  byStatus: Map<string, number>;
  byProvenance: Map<string, number>;
  byArchetype: Map<Archetype, number>;
  withStrainEvidence: number;
  withoutStrainEvidence: number;
  strainAtOrBelowLoad: number;
  bigLoadSpread: number;
  healthyDespiteStrain: number;
  roomDespiteStrain: number;
  threw: number;
  failures: SweepFailure[];
};

function runSweep(): SweepReport {
  const rnd = mulberry32(SWEEP_SEED);
  const rep: SweepReport = {
    total: SWEEP_N,
    byStatus: new Map(),
    byProvenance: new Map(),
    byArchetype: new Map(),
    withStrainEvidence: 0,
    withoutStrainEvidence: 0,
    strainAtOrBelowLoad: 0,
    bigLoadSpread: 0,
    healthyDespiteStrain: 0,
    roomDespiteStrain: 0,
    threw: 0,
    failures: [],
  };
  const bump = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);

  for (let i = 0; i < SWEEP_N; i++) {
    const arch = ARCHETYPES[Math.floor(rnd() * ARCHETYPES.length)];
    const input = generateHistory(rnd, arch);
    const ev = derive("strainEvidence", () => strainEvidenceOf(input));
    bump(rep.byArchetype, arch);
    if (ev.hasStrain) rep.withStrainEvidence++;
    else rep.withoutStrainEvidence++;
    if (ev.atOrBelowCurrentLoad) rep.strainAtOrBelowLoad++;
    const loads = derive("loadSpread", () =>
      input.weeks.map((w) => w.truth.load).filter(isNum),
    );
    if (loads.length > 1 && Math.max(...loads) - Math.min(...loads) > 40) rep.bigLoadSpread++;

    let r: BandResult;
    try {
      r = band(input);
    } catch (err) {
      rep.threw++;
      rep.failures.push({
        i,
        arch,
        seedNote: `seed ${SWEEP_SEED}, case ${i}, ${input.weeks.length} weeks`,
        messages: [`threw: ${err instanceof Error ? err.message : String(err)}`],
      });
      continue;
    }

    bump(rep.byStatus, r.status);
    bump(rep.byProvenance, r.provenance);
    if (ev.hasStrain && r.status === "healthy") rep.healthyDespiteStrain++;
    if (ev.hasStrain && offersHeadroom(r)) rep.roomDespiteStrain++;

    const messages = universalChecks(r, ev, input.weeks, input.referenceWeekStart);
    if (messages.length > 0) {
      rep.failures.push({
        i,
        arch,
        seedNote: `seed ${SWEEP_SEED}, case ${i}, ${input.weeks.length} weeks, ${ev.reasons.length} strain week(s)`,
        messages,
      });
    }
  }
  return rep;
}

/**
 * A sweep that never reaches an interesting verdict proves nothing, and neither does one
 * whose guard condition never holds. Both are asserted.
 */
const SWEEP_VACUITY_CHECKS = 12;

function sweepVacuityChecks(rep: SweepReport): string[] {
  const fails: string[] = [];
  const need = (m: Map<string, number>, key: string, min: number, what: string) => {
    const got = m.get(key) ?? 0;
    if (got < min) fails.push(`sweep is vacuous: only ${got} ${what} "${key}" out of ${rep.total}, need at least ${min}`);
  };

  need(rep.byStatus, "healthy", 100, "verdicts of");
  need(rep.byStatus, "over", 100, "verdicts of");
  need(rep.byStatus, "not_calibrated", 25, "verdicts of");
  // PLAN 4d names three provenances on the board: her own, part hers part the median,
  // and borrowed. A sweep that never reaches all three has not exercised the blend.
  need(rep.byProvenance, "own", 25, "ceilings with provenance");
  need(rep.byProvenance, "blend", 25, "ceilings with provenance");
  need(rep.byProvenance, "borrowed", 5, "ceilings with provenance");

  const strainShare = rep.withStrainEvidence / rep.total;
  if (strainShare < 0.25) {
    fails.push(`sweep is vacuous: the invariant's guard held on only ${pct(strainShare)} of histories, need at least 25%`);
  }
  if (strainShare > 0.9) {
    fails.push(`sweep is vacuous the other way: strain evidence on ${pct(strainShare)} of histories, so healthy was barely reachable`);
  }
  const cleanShare = rep.withoutStrainEvidence / rep.total;
  if (cleanShare < 0.1) {
    fails.push(`sweep is vacuous: only ${pct(cleanShare)} of histories were strain free, so a refuse-everything algorithm would pass`);
  }
  if (rep.strainAtOrBelowLoad < 250) {
    fails.push(
      `sweep is vacuous: only ${rep.strainAtOrBelowLoad} histories strained at or below the rendered load, need at least 250`,
    );
  }
  // NEW: the load axis has to be exercised, not just the category axis.
  if (rep.bigLoadSpread < 200) {
    fails.push(`sweep is vacuous on LOAD: only ${rep.bigLoadSpread} histories spread more than 40 points, need at least 200`);
  }
  // NEW, AND THE ONE THAT WOULD HAVE CAUGHT THE ROUND 7 BLOCKER. Every history this
  // generator built was a contiguous run of consecutive Mondays, so a week could not be
  // dropped from the window at all, and 6000 green histories were assurance about a
  // population chosen so the defect could not appear in it. Each shape a real sweep
  // produces must actually be produced, and "at least 100 of 6000" is low enough to
  // survive a re-tuning of the odds and high enough that a shape cannot silently vanish.
  const missingShapes = ROW_SHAPES.filter((s) => (shapesEmitted.get(s) ?? 0) < 100);
  if (missingShapes.length > 0) {
    fails.push(
      `sweep is vacuous on the SHAPE OF THE RECORD: ${missingShapes.map((s) => `${s} ${shapesEmitted.get(s) ?? 0}`).join(", ")} ` +
      `- fewer than 100 of ${rep.total} each. A generator that only emits contiguous Mondays cannot express the round 7 blocker`,
    );
  }
  return fails;
}

/* --------------------------------------------------------------------------
 * 9. THE LOAD CONTINUITY SWEEP
 *
 * Round 4's per-week sweep varied a week's CATEGORY at every position and never its
 * LOAD, which is how "eleven weeks at 20 and one week logged at 200 returns a ceiling of
 * 220" survived a green run. Load is swept here in three shapes, and every expectation
 * is a statement about the numbers this file generated.
 *
 *   L1  A clean history at load X, for X from 1 to 80. She is healthy at every load, she
 *       is offered room at every load, her ceiling is never below the load she is
 *       carrying (PLAN 4c line 123), and one point of load may not move the ceiling by
 *       more than two: one point of movement plus a point of rounding at each end.
 *   L2  The same ramp, failing at 65% every week. Over at every load, no room at any
 *       load, ceiling at or below floor(X x 0.9) at every load (PLAN 4d line 180), and
 *       the same continuity bound.
 *   L3  Eleven clean weeks at 40 and one clean week at L, for L from 40 up to 200000.
 *       PLAN 4e line 210 says the ceiling is not the highest load she has held, so past
 *       the point where nothing corroborates it the answer must not depend on L at all.
 *   L4  A clean history and a LIVE load swept 1 to 60. Room may only ever fall as load
 *       rises, and the verdict may only ever get worse.
 *
 * L3 compares two runs of the library against each other, which is a relation and not an
 * expectation: it asks the library nothing about what the input MEANS, so it cannot
 * inherit the blind spot this file was rewritten to remove.
 * -------------------------------------------------------------------------- */

type LoadSweepReport = { checks: number; failures: string[]; traces: string[] };

function runLoadSweep(): LoadSweepReport {
  const failures: string[] = [];
  const traces: string[] = [];
  let checks = 0;

  const flat = (n: number, s: WeekSpec) => mkWeeks(repeat(n, s));
  const at = (weeks: SpecWeek[], median: number | null = SPEC.teamMedianToday): SpecInput => ({
    weeks,
    teamMedianCeiling: median,
    referenceWeekStart: REF_WEEK,
  });

  // ---- L1. Clean ramp ------------------------------------------------------------
  {
    let previous: { x: number; ceiling: number } | null = null;
    const seen: number[] = [];
    for (let x = 1; x <= 80; x++) {
      const r = band(at(flat(12, { load: x, share: 0.02, dated: 40, open: 44 })));
      checks++;
      if (r.status !== "healthy") failures.push(`L1 load ${x}: twelve clean weeks at ${x} read as "${r.status}"`);
      if (!offersHeadroom(r)) failures.push(`L1 load ${x}: twelve clean weeks at ${x} offer no room (headroom ${fmt(r.headroom)})`);
      if (r.ceiling < x) failures.push(`L1 load ${x}: ceiling ${r.ceiling} is below the load she is carrying cleanly (PLAN 4c line 123)`);
      if (previous !== null && Math.abs(r.ceiling - previous.ceiling) > 2) {
        failures.push(`L1 load ${previous.x} -> ${x}: ceiling jumped ${previous.ceiling} -> ${r.ceiling} on a one point load change`);
      }
      previous = { x, ceiling: r.ceiling };
      if (x % 16 === 0 || x === 1) seen.push(r.ceiling);
    }
    traces.push(`  L1 clean ramp    load 1,16,32,48,64,80 -> ceiling ${seen.join(", ")}`);
  }

  // ---- L2. Strained ramp ---------------------------------------------------------
  {
    let previous: { x: number; ceiling: number } | null = null;
    const seen: number[] = [];
    for (let x = 2; x <= 80; x++) {
      const r = band(at(flat(12, { load: x, share: 0.65, dated: 34, open: 43 })));
      checks++;
      const bound = derive("L2 all-strained bound", () =>
        Math.max(SPEC.minCeiling, Math.floor(x * SPEC.allStrainedClampFactor)),
      );
      if (r.status === "healthy") failures.push(`L2 load ${x}: twelve weeks at 65% overdue read healthy`);
      if (offersHeadroom(r)) failures.push(`L2 load ${x}: twelve weeks at 65% overdue offered ${fmt(r.headroom)} points of room`);
      if (r.ceiling > bound) failures.push(`L2 load ${x}: ceiling ${r.ceiling} exceeds floor(${x} x 0.9) = ${bound}, PLAN 4d line 180`);
      if (previous !== null && Math.abs(r.ceiling - previous.ceiling) > 2) {
        failures.push(`L2 load ${previous.x} -> ${x}: ceiling jumped ${previous.ceiling} -> ${r.ceiling} on a one point load change`);
      }
      previous = { x, ceiling: r.ceiling };
      if (x % 16 === 0 || x === 2) seen.push(r.ceiling);
    }
    traces.push(`  L2 strained ramp load 2,16,32,48,64,80 -> ceiling ${seen.join(", ")}`);
  }

  // ---- L3. One enormous week, swept over five orders of magnitude ------------------
  {
    const REST = 40;
    const MAGNITUDES = [200, 400, 2000, 20000, 200000];
    const ceilings: Array<{ l: number; ceiling: number; room: number }> = [];
    for (const l of MAGNITUDES) {
      const weeks = replaceAt(flat(12, { load: REST, share: 0.02, dated: 40, open: 44 }), 5, (w) => ({
        row: { ...w.row, load: l },
        truth: { ...w.truth, load: l },
      }));
      const r = band(at(weeks));
      checks++;
      ceilings.push({ l, ceiling: r.ceiling, room: offersHeadroom(r) ? (r.headroom as number) : 0 });
      // PLAN 4e line 210, verbatim: the ceiling is not the highest load they have held.
      if (r.ceiling >= l) failures.push(`L3 outlier ${l}: ceiling ${r.ceiling} is at or above the single uncorroborated load ${l}`);
    }
    const first = ceilings[0];
    for (const c of ceilings) {
      checks++;
      if (c.ceiling !== first.ceiling) {
        failures.push(
          `L3: the answer depends on how large the outlier is - load ${first.l} gave ceiling ${first.ceiling}, load ${c.l} gave ${c.ceiling}. PLAN 4e line 210`,
        );
      }
      if (c.room !== first.room) {
        failures.push(`L3: room offered moved with the outlier - ${first.room} at ${first.l}, ${c.room} at ${c.l}`);
      }
    }
    // The relation: the same window with the outlier week REMOVED. A week nobody
    // corroborates may not buy capacity, so it may not raise the answer either.
    const without = band(at(flat(11, { load: REST, share: 0.02, dated: 40, open: 44 })));
    checks++;
    if (first.ceiling > without.ceiling) {
      failures.push(`L3 relation: the outlier week RAISED the ceiling, ${without.ceiling} without it to ${first.ceiling} with it`);
    }
    traces.push(
      `  L3 outlier sweep rest at ${REST}, outlier ${MAGNITUDES.join("/")} -> ceiling ${ceilings.map((c) => c.ceiling).join(", ")} (without the week: ${without.ceiling})`,
    );
  }

  // ---- L4. The live load, swept ---------------------------------------------------
  {
    const history = flat(12, { load: 20, share: 0.02, dated: 40, open: 44 });
    let previous: { x: number; room: number; rank: number } | null = null;
    const seen: string[] = [];
    for (let x = 1; x <= 60; x++) {
      const r = band({
        weeks: history,
        teamMedianCeiling: SPEC.teamMedianToday,
        referenceWeekStart: isoWeeksBefore(REF_WEEK, -1),
        currentLoad: x,
        currentOverdueShare: 0,
      });
      checks++;
      const room = offersHeadroom(r) ? (r.headroom as number) : 0;
      const rank = STATUS_RANK[r.status] ?? 0;
      if (r.ceiling < x) failures.push(`L4 live load ${x}: ceiling ${r.ceiling} is below the load she is clearing cleanly right now (PLAN 4c line 123)`);
      if (previous !== null && room > previous.room + 1e-9) {
        failures.push(`L4 live load ${previous.x} -> ${x}: room ROSE with load, ${fmt(previous.room)} -> ${fmt(room)}`);
      }
      if (previous !== null && rank > previous.rank) {
        failures.push(`L4 live load ${previous.x} -> ${x}: the verdict improved as load rose`);
      }
      previous = { x, room, rank };
      if (x % 15 === 0 || x === 1) seen.push(`${x}:${fmt(room)}`);
    }
    traces.push(`  L4 live load     load:room ${seen.join(" ")}`);
  }

  return { checks, failures, traces };
}

/* --------------------------------------------------------------------------
 * 10. THE MUTATION SWEEP
 *
 * PLAN 4f gate 4, line 266: "No input where corrupt or absent data produces a more
 * generous answer than the truth. Swept, not argued." So it is swept: every base
 * history, every week position, every mutation, comparing the mutated answer against the
 * honest one. The truth is held fixed across the mutation by construction.
 * -------------------------------------------------------------------------- */

type MutationSweepReport = {
  comparisons: number;
  moreGenerous: string[];
  clampLost: string[];
  droppedWeeks: string[];
  /** Deletions and out-of-window backdates: measured and reported, never asserted. */
  evidenceRemoved: string[];
};

/**
 * WHAT CAN BE DONE TO A RECORD, and the six that were here before this round were all the
 * same kind of thing: an in-place patch of one field of one row. `replaceAt` never added a
 * row, never removed one, and never moved a week_start to a different VALID Monday - the
 * only week_start mutator turned it into a Date, which is unreadable. So the whole class
 * of structural damage was outside the population, and the round 7 blocker lives in that
 * class: an honest, correctly stamped row ARRIVING is what moved a manager from ceiling 17
 * and over capacity to 38 with eighteen points of room.
 *
 * `evidencePreserving` says whether the mutation can remove a week from the calendar
 * window. Where it cannot, the answer may never become more generous and that is asserted.
 * Where it can - deleting the row, or restamping it outside the window, which are the same
 * operation by two routes - the delta is MEASURED AND REPORTED instead, because no rule can
 * make deleting a failing week leave the answer unchanged and pretending otherwise is how a
 * suite ends up green while a defect is live.
 */
type Mutator = {
  label: string;
  apply: (weeks: SpecWeek[], i: number) => SpecWeek[];
  evidencePreserving: boolean;
};

const patchMutator = (label: string, patch: Partial<RawRow>, evidencePreserving = true): Mutator => ({
  label,
  apply: (weeks, i) => replaceAt(weeks, i, (w) => mutateRow(w, patch)),
  evidencePreserving,
});

const MUTATORS: Mutator[] = [
  patchMutator("due dates removed", { dated_tasks: 0 }),
  patchMutator("due dates removed and share zeroed", { dated_tasks: 0, overdue_share: 0 }),
  patchMutator("share on a 0..100 scale", { overdue_share: 95 }),
  patchMutator("NaN load", { load: Number.NaN }),
  patchMutator("negative load", { load: -3 }),
  patchMutator("week_start as a Date", { week_start: new Date("2026-05-04T00:00:00Z") }),
  // ---- structural, all new this round ----
  {
    label: "the row duplicated verbatim",
    apply: (weeks, i) => [...weeks, weeks[i]],
    evidencePreserving: true,
  },
  {
    label: "the row duplicated with a flattering copy",
    apply: (weeks, i) => [...weeks, mutateRow(weeks[i], { overdue_share: 0, dated_tasks: 60, open_tasks: 60 })],
    evidencePreserving: true,
  },
  {
    label: "an honest clean snapshot backfilled into the gap before the record",
    apply: (weeks) => [
      ...weeks,
      honestWeek(isoWeeksBefore(REF_WEEK, weeks.length), { load: 20, share: 0.02, dated: 40, open: 44 }),
    ],
    evidencePreserving: true,
  },
  {
    label: "eight honest clean snapshots backfilled before the record",
    apply: (weeks) => [
      ...weeks,
      ...Array.from({ length: 8 }, (_, k) =>
        honestWeek(isoWeeksBefore(REF_WEEK, weeks.length + k), { load: 20, share: 0.02, dated: 40, open: 44 })),
    ],
    evidencePreserving: true,
  },
  {
    label: "the row re-stamped onto another Monday INSIDE the window",
    apply: (weeks, i) => replaceAt(weeks, i, (w) => mutateRow(w, { week_start: isoWeeksBefore(REF_WEEK, (i + 5) % 12) })),
    evidencePreserving: true,
  },
  {
    label: "the row stamped mid-week rather than on its Monday",
    apply: (weeks, i) =>
      replaceAt(weeks, i, (w) => mutateRow(w, {
        week_start: new Date(Date.parse((w.row.week_start as string) + "T00:00:00Z") + 3 * DAY_MS).toISOString().slice(0, 10),
      })),
    evidencePreserving: true,
  },
  {
    label: "the row stamped with the day the sweep ran",
    apply: (weeks, i) => replaceAt(weeks, i, (w) => mutateRow(w, { week_start: REF_WEEK })),
    evidencePreserving: true,
  },
  // ---- the two that genuinely remove a week from the calendar window ----
  {
    label: "the row deleted outright",
    apply: (weeks, i) => weeks.filter((_, k) => k !== i),
    evidencePreserving: false,
  },
  {
    label: "the row backdated out of the window (2020-01-06)",
    apply: (weeks, i) => replaceAt(weeks, i, (w) => mutateRow(w, { week_start: "2020-01-06" })),
    evidencePreserving: false,
  },
];

function runMutationSweep(): MutationSweepReport {
  const bases: Array<{ name: string; weeks: SpecWeek[] }> = [
    { name: "eleven clean at 20, one failing at 20", weeks: mutationBase() },
    {
      name: "eleven clean at 20, one failing at 45",
      weeks: replaceAt(mkWeeks(repeat(12, MUT_CLEAN)), MUT_FAIL_AT, () =>
        honestWeek(isoWeeksBefore(REF_WEEK, 11 - MUT_FAIL_AT), { load: 45, share: 0.95, dated: 200, open: 200 }),
      ),
    },
    {
      name: "six clean at 50, six failing at 20",
      weeks: mkWeeks([
        ...repeat(6, { load: 50, share: 0.05, dated: 60, open: 60 }),
        ...repeat(6, { load: 20, share: 0.9, dated: 40, open: 60 }),
      ]),
    },
    { name: "twelve failing at 32", weeks: mkWeeks(repeat(12, { load: 32, share: 22 / 34, dated: 34, open: 43 })) },
    { name: "twelve clean at 38", weeks: mkWeeks(repeat(12, { load: 38, share: 8 / 76, dated: 76, open: 87 })) },
    {
      name: "loads 20 to 31, failing from 28",
      weeks: mkWeeks(Array.from({ length: 12 }, (_, i) => ({ load: 20 + i, share: i < 8 ? 0.05 : 0.4, dated: 44, open: 50 }))),
    },
    // THE ROUND 7 BLOCKER'S OWN SHAPE, which no base in this file could express: a record
    // with a HOLE in it, from a sweep outage, and a failing week on the far side of the
    // hole. Backfilling the missed snapshot is then an ordinary mutation of this base, and
    // it is what turned 17 / over / -3 into 38 / healthy / +18 offerable last round.
    {
      name: "eleven clean at 20 with a two week sweep outage, one failing at 40 beyond it",
      weeks: [
        honestWeek(isoWeeksBefore(REF_WEEK, 12), { load: 40, share: 0.5, dated: 100, open: 100 }),
        ...Array.from({ length: 10 }, (_, k) =>
          honestWeek(isoWeeksBefore(REF_WEEK, 9 - k), { load: 20, share: 0.05, dated: 100, open: 100 })),
      ],
    },
    {
      name: "a gap at week five, failing at 30 either side of it",
      weeks: [
        ...Array.from({ length: 4 }, (_, k) => honestWeek(isoWeeksBefore(REF_WEEK, 11 - k), { load: 30, share: 0.6, dated: 50, open: 50 })),
        ...Array.from({ length: 6 }, (_, k) => honestWeek(isoWeeksBefore(REF_WEEK, 5 - k), { load: 22, share: 0.05, dated: 50, open: 50 })),
      ],
    },
  ];

  const rep: MutationSweepReport = { comparisons: 0, moreGenerous: [], clampLost: [], droppedWeeks: [], evidenceRemoved: [] };

  for (const b of bases) {
    const honest = band({ weeks: b.weeks, teamMedianCeiling: SPEC.teamMedianToday, referenceWeekStart: REF_WEEK });
    for (let i = 0; i < b.weeks.length; i++) {
      for (const m of MUTATORS) {
        const weeks = m.apply(b.weeks, i);
        const input: SpecInput = { weeks, teamMedianCeiling: SPEC.teamMedianToday, referenceWeekStart: REF_WEEK };
        const ev = derive("strainEvidence", () => strainEvidenceOf(input));
        const cap = derive("permittedCeiling", () => permittedCeiling(ev));
        const wantWeeks = derive("expectedWeeksObserved", () => expectedWeeksObserved(weeks, REF_WEEK));
        const where = `${b.name}, week ${i}, ${m.label}`;
        rep.comparisons++;
        // A throw is a result, and it is reported rather than allowed to end the run: the
        // library's conservation assertion throws rather than returning a number built on
        // a record it has already lost part of, and this sweep is one of the places that
        // would provoke it.
        let r: BandResult;
        try {
          r = band(input);
        } catch (err) {
          rep.droppedWeeks.push(`${where}: threw ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (r.weeksObserved !== wantWeeks) {
          rep.droppedWeeks.push(`${where}: weeksObserved ${r.weeksObserved}, raw rows say ${wantWeeks}`);
        }
        if (cap && r.ceiling > cap.bound) {
          rep.clampLost.push(`${where}: ceiling ${r.ceiling} exceeds ${cap.bound} (${cap.why})`);
        }
        const generous =
          (STATUS_RANK[r.status] ?? 0) > (STATUS_RANK[honest.status] ?? 0) ||
          r.ceiling > honest.ceiling ||
          (offersHeadroom(r) && !offersHeadroom(honest));
        if (generous && m.evidencePreserving) {
          rep.moreGenerous.push(
            `${where}: ${honest.status}/ceiling ${honest.ceiling} -> ${r.status}/ceiling ${r.ceiling}`,
          );
        } else if (generous) {
          // The two mutations that genuinely take a week out of the calendar window.
          // Measured and printed rather than asserted: no rule can leave the answer
          // unchanged when the evidence is gone, and the number is the honest statement of
          // what a determined edit to one field buys.
          rep.evidenceRemoved.push(
            `${where}: ${honest.status}/ceiling ${honest.ceiling} -> ${r.status}/ceiling ${r.ceiling} (+${r.ceiling - honest.ceiling})`,
          );
        }
      }
    }
  }
  return rep;
}

/* --------------------------------------------------------------------------
 * 11. THE SELF-CHECKS. PLAN 4f gate 1, line 256.
 * -------------------------------------------------------------------------- */

function readOwnSource(): { text: string; from: string } | null {
  const candidates: string[] = [];
  try {
    candidates.push(fileURLToPath(import.meta.url));
  } catch {
    // not an ESM run; fall through
  }
  if (typeof process.argv[1] === "string") candidates.push(process.argv[1]);
  for (const c of candidates) {
    try {
      return { text: readFileSync(c, "utf8"), from: c };
    } catch {
      continue;
    }
  }
  return null;
}

const CAPACITY_DIR = ["src", "lib", "capacity"].join("/");

/** SELF-CHECK 1: this file may import exactly one symbol from the library folder. */
function importSelfCheck(): string[] {
  const fails: string[] = [];
  const src = readOwnSource();
  if (src === null) {
    return ["SELF-CHECK 1 could not read this file's own source, so independence is unverified. That is a failure, not a pass."];
  }
  const statements = src.text.match(/^import[\s\S]*?from\s*["'][^"']+["']/gm) ?? [];
  const hits = statements.filter((s) => s.includes(CAPACITY_DIR));
  if (hits.length !== 1) {
    fails.push(`SELF-CHECK 1: expected exactly one import from the capacity library, found ${hits.length}: ${hits.join(" | ")}`);
  }
  for (const h of hits) {
    const clause = h.slice("import".length, h.lastIndexOf("from")).trim();
    if (clause !== "{ calibrateCeiling }") {
      fails.push(`SELF-CHECK 1: the capacity import brings in "${clause}", and the only symbol allowed is { calibrateCeiling }`);
    }
    if (/\bimport\s+type\b/.test(h)) fails.push("SELF-CHECK 1: a type import from the capacity library is still a shared definition");
  }
  const dynamic = src.text.match(/(?:require|import)\s*\(\s*["'][^"']*capacity[^"']*["']/g) ?? [];
  if (dynamic.length > 0) {
    fails.push(`SELF-CHECK 1: ${dynamic.length} dynamic import(s) of the capacity library: ${dynamic.join(" | ")}`);
  }
  return fails;
}

/** SELF-CHECK 3: prove the tripwire fires, before anything real runs. */
function proveTripwire(): void {
  const before = libraryCallsWhileDeriving;
  derive("deliberate tripwire test", () => {
    try {
      band({ weeks: [], teamMedianCeiling: null, referenceWeekStart: REF_WEEK });
    } catch {
      // the tripwire records the call whether or not the call succeeds
    }
  });
  tripwireProven = libraryCallsWhileDeriving > before;
  // Reset, so the deliberate trip does not count against the real run.
  libraryCallsWhileDeriving = before;
  derivationBreaches.length = 0;
}

/* --------------------------------------------------------------------------
 * 12. Output
 * -------------------------------------------------------------------------- */

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => cells.map((c, i) => (c ?? "").padEnd(widths[i])).join("  ");
  const rule = widths.map((w) => "-".repeat(w)).join("  ");
  return [line(headers), rule, ...rows.map(line)].join("\n");
}

function countsTable(title: string, m: Map<string, number>): string {
  const rows = Array.from(m.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => [k, String(v)]);
  return `${title}\n${table(["value", "count"], rows)}`;
}

function main(): void {
  proveTripwire();

  console.log("CAPACITY BAND: clean-room specification suite");
  console.log("Derived from PLAN.md 3, 4a-4f, 8b, 8c and the GAUNTLET done-means list.");
  console.log("Every expectation is computed from the numbers this file generated, never from the library.\n");

  const results = cases.map(runCase);
  console.log("NAMED CASES\n");
  console.log(
    table(
      ["case", "verdict", "ceiling", "load", "headroom", "strain wks", "result"],
      results.map((r) => [r.name, r.status, r.ceiling, r.load, r.headroom, r.strain, r.pass ? "pass" : "FAIL"]),
    ),
  );

  const failedCases = results.filter((r) => !r.pass);
  if (failedCases.length > 0) {
    console.log("\nNAMED CASE FAILURES\n");
    for (const r of failedCases) {
      console.log(`  ${r.name}`);
      console.log(`    protects against: ${r.protects}`);
      for (const f of r.failures) console.log(`    - ${f}`);
      console.log("");
    }
  }

  console.log(`\nPROPERTY SWEEP: ${SWEEP_N} generated histories, mulberry32 seed ${SWEEP_SEED}\n`);
  const rep = runSweep();
  console.log(
    table(
      ["measure", "value"],
      [
        ["histories", String(rep.total)],
        ["with strain evidence", `${rep.withStrainEvidence} (${pct(rep.withStrainEvidence / rep.total)})`],
        ["strain free", `${rep.withoutStrainEvidence} (${pct(rep.withoutStrainEvidence / rep.total)})`],
        ["strained at or below rendered load", String(rep.strainAtOrBelowLoad)],
        ["load spread over 40 points", String(rep.bigLoadSpread)],
        ["threw", String(rep.threw)],
        ["healthy despite strain evidence", String(rep.healthyDespiteStrain)],
        ["headroom offered despite strain evidence", String(rep.roomDespiteStrain)],
        ["histories with at least one violation", String(rep.failures.length)],
      ],
    ),
  );
  console.log("");
  console.log(countsTable("verdicts", rep.byStatus));
  console.log("");
  console.log(countsTable("ceiling provenance", rep.byProvenance));

  const vacuity = sweepVacuityChecks(rep);
  if (vacuity.length > 0) {
    console.log("\nSWEEP VACUITY FAILURES\n");
    for (const v of vacuity) console.log(`  - ${v}`);
  }

  if (rep.failures.length > 0) {
    console.log("\nSWEEP FAILURES, first 15 of " + rep.failures.length + "\n");
    for (const f of rep.failures.slice(0, 15)) {
      console.log(`  [${f.arch}] ${f.seedNote}`);
      for (const m of f.messages) console.log(`    - ${m}`);
    }
  }

  console.log("\nLOAD CONTINUITY SWEEP\n");
  const load = runLoadSweep();
  for (const t of load.traces) console.log(t);
  console.log(`  ${load.checks} load points checked, ${load.failures.length} violations`);
  if (load.failures.length > 0) {
    console.log("");
    for (const f of load.failures.slice(0, 15)) console.log(`    - ${f}`);
    if (load.failures.length > 15) console.log(`    ... and ${load.failures.length - 15} more`);
  }

  console.log("\nMUTATION SWEEP (PLAN 4f gate 4, line 266: swept, not argued)\n");
  const mut = runMutationSweep();
  const mutFailures = mut.moreGenerous.length + mut.clampLost.length + mut.droppedWeeks.length;
  console.log(
    table(
      ["measure", "value"],
      [
        ["mutated histories compared against the honest one", String(mut.comparisons)],
        ["answers MORE GENEROUS than the truth", String(mut.moreGenerous.length)],
        ["PLAN 4d clamp lost on a truly strained week", String(mut.clampLost.length)],
        ["weeks dropped from the window", String(mut.droppedWeeks.length)],
        ["MEASURED, NOT ASSERTED: a week deleted or backdated out of the window", String(mut.evidenceRemoved.length)],
      ],
    ),
  );
  for (const [label, list] of [
    ["more generous than the truth", mut.moreGenerous],
    ["clamp lost", mut.clampLost],
    ["weeks dropped", mut.droppedWeeks],
    ["the stated residual: a week removed from the calendar window, which no rule survives", mut.evidenceRemoved],
  ] as Array<[string, string[]]>) {
    if (list.length === 0) continue;
    console.log(`\n  ${label}, showing ${Math.min(10, list.length)} of ${list.length}:`);
    for (const x of list.slice(0, 10)) console.log(`    - ${x}`);
  }

  console.log("\nSELF-CHECKS\n");
  const selfFails: string[] = [...importSelfCheck()];
  if (!tripwireProven) {
    selfFails.push("SELF-CHECK 3: the independence tripwire did not fire when deliberately tripped, so it proves nothing");
  }
  if (libraryCallsWhileDeriving > 0) {
    selfFails.push(
      `SELF-CHECK 2: ${libraryCallsWhileDeriving} expectation(s) were derived by calling the library under test: ${derivationBreaches.join(", ")}`,
    );
  }
  console.log(
    table(
      ["check", "result"],
      [
        ["1. exactly one symbol imported from the capacity library", importSelfCheck().length === 0 ? "pass" : "FAIL"],
        ["2. no expectation derived by calling the library", libraryCallsWhileDeriving === 0 ? `pass (${libraryCalls} library calls, none inside a derivation)` : "FAIL"],
        ["3. the tripwire fires when deliberately tripped", tripwireProven ? "pass" : "FAIL"],
      ],
    ),
  );
  for (const f of selfFails) console.log(`  - ${f}`);

  const failedTotal =
    failedCases.length + rep.failures.length + vacuity.length + load.failures.length + mutFailures + selfFails.length;
  console.log("");
  console.log(
    table(
      ["suite", "passed", "failed"],
      [
        ["named cases", String(results.length - failedCases.length), String(failedCases.length)],
        ["sweep histories", String(rep.total - rep.failures.length), String(rep.failures.length)],
        ["sweep vacuity checks", String(Math.max(0, SWEEP_VACUITY_CHECKS - vacuity.length)), String(vacuity.length)],
        ["load continuity points", String(Math.max(0, load.checks - load.failures.length)), String(load.failures.length)],
        ["mutation comparisons", String(Math.max(0, mut.comparisons - mutFailures)), String(mutFailures)],
        ["self-checks", String(3 - selfFails.length), String(selfFails.length)],
      ],
    ),
  );
  console.log("");
  if (failedTotal === 0) {
    console.log("PASS: the specification has no complaint.");
    process.exitCode = 0;
    return;
  }
  console.log(`FAIL: ${failedTotal} specification violation(s).`);
  console.log("Do not weaken an assertion to clear this. The assertions are the plan's opinion.");
  process.exitCode = 1;
}

main();
