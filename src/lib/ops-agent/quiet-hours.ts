// Gate for AUTOMATED outbound messages (alerts, digests, autonomous pings):
// they only go out between 9:00 AM and 5:00 PM America/New_York. Interactive
// replies are exempt - a human asked and is waiting for the answer.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

const ALERT_TIMEZONE = "America/New_York";
const WINDOW_START_HOUR = 9; // inclusive - 9:00 AM
const WINDOW_END_HOUR = 17; // exclusive - 5:00 PM

/** Hour of day (0-23) in the alert timezone. */
export function alertWindowHour(now: Date = new Date()): number {
  const h = new Intl.DateTimeFormat("en-US", {
    timeZone: ALERT_TIMEZONE,
    hour: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((p) => p.type === "hour")?.value;
  return Number(h);
}

export function isWithinAlertWindow(now: Date = new Date()): boolean {
  const hour = alertWindowHour(now);
  return Number.isFinite(hour) && hour >= WINDOW_START_HOUR && hour < WINDOW_END_HOUR;
}
