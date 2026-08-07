// Gate for AUTOMATED outbound messages (alerts, digests, autonomous pings):
// they only go out on WEEKDAYS between 9:30 AM and 4:30 PM America/New_York
// (per Leshan 2026-08-07: no weekend alerts). Interactive replies are exempt -
// a human asked and is waiting for the answer.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

const ALERT_TIMEZONE = "America/New_York";
const WINDOW_START_MINUTES = 9 * 60 + 30; // inclusive - 9:30 AM
const WINDOW_END_MINUTES = 16 * 60 + 30; // exclusive - 4:30 PM

/** Minutes since midnight (0-1439) in the alert timezone. */
export function alertWindowMinutes(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ALERT_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return NaN;
  return hour * 60 + minute;
}

/** Weekday name in the alert timezone, e.g. "Sat". */
export function alertWeekday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: ALERT_TIMEZONE, weekday: "short" }).format(now);
}

export function isWithinAlertWindow(now: Date = new Date()): boolean {
  if (["Sat", "Sun"].includes(alertWeekday(now))) return false;
  const m = alertWindowMinutes(now);
  return Number.isFinite(m) && m >= WINDOW_START_MINUTES && m < WINDOW_END_MINUTES;
}

/**
 * UTC ISO timestamp of the current New York day's midnight - the anchor for
 * "already sent today" checks. (On the two DST-change days a year this can be
 * off by an hour around midnight itself; alerts run 9:30-4:30 so it never
 * affects them.)
 */
export function alertDayStartIso(now: Date = new Date()): string {
  const sinceMidnightMs =
    alertWindowMinutes(now) * 60000 + now.getUTCSeconds() * 1000 + now.getUTCMilliseconds();
  return new Date(now.getTime() - sinceMidnightMs).toISOString();
}
