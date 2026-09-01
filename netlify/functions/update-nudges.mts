import type { Config } from "@netlify/functions";
import { isWithinAlertWindow } from "../../src/lib/ops-agent/quiet-hours";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the quiet-ticket follow-up nudges (Mon/Thu). The sweep
// lives in update-nudges-bg-background (15-minute background limit); this stub
// just dispatches. Two ticks per nudge day: the second is a retry that no-ops
// when the first succeeded (the worker's daily ledger check).
export default async function handler() {
  if (!isWithinAlertWindow()) {
    console.log("[update-nudges] outside 9:30AM-4:30PM ET window - not dispatching");
    return;
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[update-nudges] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/update-nudges-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[update-nudges] dispatched, status=${res.status}`);
}

// PAUSED 24 Aug 2026 - see the note in asana-due-alerts.mts: the schedule is
// declared here AND in netlify.toml, and both have to go.
// Restore with: schedule: "7 15,17 * * 1,4"  (and the matching netlify.toml line)
export const config: Config = { schedule: "7 15,17 * * 1,4" };
