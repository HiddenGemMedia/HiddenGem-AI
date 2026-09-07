// WHAT "LATE" MEANS ON THE CAPACITY BOARD. One definition, and every count of late
// work on the platform is a call into this file: the sweep's per-task flag, the weekly
// rows the ceilings are calibrated from, the task lists, the trend, the sentences.
//
// ── THE RULE ──────────────────────────────────────────────────────────────────
//
//   A task is LATE when it is still open and its due date falls before the Monday of
//   the current week (America/New_York), judged against the EARLIER of the first due
//   date the platform ever saw on it and the due date it carries now.
//
// Two words in that sentence are the whole change, and both were measured before they
// were written.
//
// ── "BEFORE THE MONDAY OF THE CURRENT WEEK", NOT "BEFORE TODAY" ────────────────
// Until 6 Sep 2026 a task was overdue the calendar day after its due date, and each
// week's stored reading was frozen by the last sweep on Sunday night. So a Friday
// routine not ticked by Sunday evening read as failure. Measured on Sunday 6 Sep:
// Nicole's 26 overdue tasks, "62% late", were ALL due the Thursday or Friday just
// gone; none was more than a week late; they were recurring routines, one copy per
// client board (six "Send Friday Update", six monthly reports, seven giveaway posts).
// Ananya's seven and Chiara's five were all due that Friday. Makenna's 13 (seven over
// a week old) and Charlotte's 11 (two) were the real lateness on the board. All four
// observed weeks in the calibration window carried the same bias, so two ceilings had
// learned "strain" from unticked Friday tasks, and the fleet's top action was "do not
// add to Nicole".
//
// Counting from the week boundary means: work due in a week that has ENDED and still
// open is late; work due this week, however far into the week we are, is not yet.
// Read on a Monday morning, last week's unticked Friday tasks ARE late, and that is a
// true sentence about them: they were due last week and they are still open. Read on
// Sunday evening they are not, which is the other true sentence. The stored weekly
// reading is frozen by the last sweep of the week (Sunday night NY), so what a week's
// row records as late is work that was already carried into that week from before it.
//
// ── "THE EARLIER OF THE FIRST DUE DATE SEEN AND THE CURRENT ONE" ───────────────
// A due date can be moved, and moving it later erases lateness with no work done.
// Measured over the 28 days to 6 Sep 2026, on open tasks only (so a floor): Nicole
// moved dates 12 times, all later, on 8 of her 26 overdue tasks; Makenna 10 (9 later);
// Charlotte 11 (7 later); Alicia 6 (3 later); Ananya 3; Chiara none. The one comment
// the 26 Aug sample found on a task was "Removing the due dates". The band and the
// ceilings read the overdue share, so they were partly reading who moves dates.
//
// The sweep therefore remembers the first due date it saw on every task (migration
// 00097, capacity_task_due_dates) and lateness is judged against the earlier of that
// and the current date. A date moved LATER changes nothing here; a date moved EARLIER
// counts from the earlier day, which is what the task now says of itself; a date
// REMOVED leaves the first-seen one standing. A legitimate reschedule agreed with a
// client therefore still reads as late once the original date has passed. That is
// PLAN 8c's direction, chosen on purpose: erring toward showing more strain costs a
// little caution; erring the other way lands a client on somebody underwater.
//
// The ledger starts on the day 00097 is applied. For a task already open on that day
// the first date the platform "saw" is whatever it carried then, unless
// scripts/capacity-late-rebuild.ts has seeded an earlier one from Asana's own change
// history, which it does for every open task of every registered person.
//
// ── WHAT DID NOT CHANGE ────────────────────────────────────────────────────────
// capacity_tasks.kind (overdue / due_today / due_soon / due_later / no_due_date) is
// still the calendar bucket against the capture day and the CURRENT due date. It
// drives the Today / This week / Later / Undated tabs. The Late tab and every late
// count read the flag this file computes. The two agree because both were computed
// by the same sweep from the same rows.

import { isIsoDay, isoWeekStart } from "./week";

/**
 * The due date a task is judged by: the earlier of the first one the platform saw and
 * the one it carries now. Null when neither is a readable day. A malformed value on
 * either side is ignored rather than allowed to hide a readable one.
 */
export function effectiveDueDate(firstSeen: string | null | undefined, current: string | null | undefined): string | null {
  const a = isIsoDay(firstSeen) ? firstSeen : null;
  const b = isIsoDay(current) ? current : null;
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

/**
 * True when an open task with this effective due date is late as of `asOf` (a
 * YYYY-MM-DD in America/New_York): due before the Monday of the week `asOf` is in.
 * An undated task is never late, and an unreadable `asOf` makes nothing late rather
 * than everything.
 */
export function isLate(effectiveDue: string | null | undefined, asOf: string): boolean {
  if (!isIsoDay(effectiveDue) || !isIsoDay(asOf)) return false;
  return effectiveDue < isoWeekStart(asOf);
}

/**
 * The definition as the page states it, in one sentence, so every panel that explains a
 * late count says the same thing. Third person and plural, because it describes the
 * rule rather than a person.
 */
export const LATE_RULE =
  "Late means due before this week began and still open, judged against the first due date the platform saw on the task, so moving a date later does not clear it.";
