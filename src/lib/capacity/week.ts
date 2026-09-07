// The calendar the capacity platform counts in: ISO weeks, on YYYY-MM-DD strings.
//
// Pure, UTC only, and DST-proof because every piece of arithmetic happens at UTC noon
// on a date string rather than on a local Date. These two functions used to live in
// snapshot.ts; they moved here (6 Sep 2026) because lateness.ts needs the Monday of a
// week and snapshot.ts needs lateness.ts, and a module that imports the file that
// imports it is the kind of cycle that works until the day it does not. snapshot.ts
// re-exports both, so nothing that imported them from there had to move.

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True only for a well formed calendar day that actually exists. */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DAY.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * The Monday of the ISO week containing `day`.
 */
export function isoWeekStart(day: string): string {
  if (!isIsoDay(day)) throw new Error(`isoWeekStart: not an ISO day: ${JSON.stringify(day)}`);
  const d = new Date(`${day}T12:00:00Z`);
  const dow = d.getUTCDay(); // 0 = Sunday
  const back = dow === 0 ? 6 : dow - 1;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
