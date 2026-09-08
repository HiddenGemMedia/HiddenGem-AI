import type { Config } from "@netlify/functions";
import { isWithinAlertWindow, alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the capacity self-report nudge (Mon/Thu). The work lives in
// capacity-self-report-nudge-bg-background (15-minute background limit); this
// stub only dispatches. Two ticks per nudge day, one an hour after the other,
// so that the same New York morning is covered whether the clocks are on EDT
// (13:35 UTC is 9:35) or EST (14:35 UTC is 9:35); the second is a retry that
// no-ops when the first succeeded, through the worker's per-day ledger.
export default async function handler() {
  if (!["Mon", "Thu"].includes(alertWeekday())) {
    console.log("[capacity-self-report-nudge] not a nudge day - not dispatching");
    return;
  }
  if (!isWithinAlertWindow()) {
    console.log("[capacity-self-report-nudge] outside 9:30AM-4:30PM ET window - not dispatching");
    return;
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[capacity-self-report-nudge] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(
    `${baseUrl}/.netlify/functions/capacity-self-report-nudge-bg-background`,
    withDeadline({ method: "POST", headers: { Authorization: `Bearer ${secret}` } }, NET_TIMEOUT.interactive)
  );
  console.log(`[capacity-self-report-nudge] dispatched, status=${res.status}`);
}

// Declared here AND in netlify.toml, like every other scheduled function in this
// repo; both have to change together.
export const config: Config = { schedule: "35 13,14 * * 1,4" };
