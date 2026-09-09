import type { Config } from "@netlify/functions";
import { isWithinAlertWindow } from "../../src/lib/ops-agent/quiet-hours";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the Asana health update (Mon/Thu). The sweep visits every
// active board, which outlasts a scheduled function's budget, so this only
// dispatches asana-health-update-bg-background. Two ticks an hour apart cover
// the same slot as the check-ins under both EDT and EST; the second is
// harmless, since the update is a read of the board rather than a nag, and it
// simply reports the same picture if the first failed.
export default async function handler() {
  if (!isWithinAlertWindow()) {
    console.log("[asana-health] outside 9:30AM-4:30PM ET window - not dispatching");
    return;
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[asana-health] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/asana-health-update-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[asana-health] dispatched, status=${res.status}`);
}

export const config: Config = { schedule: "7 15,17 * * 1,4" };
