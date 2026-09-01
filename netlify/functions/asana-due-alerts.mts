import type { Config } from "@netlify/functions";
import { isWithinAlertWindow } from "../../src/lib/ops-agent/quiet-hours";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub: the real sweep lives in asana-due-alerts-bg-background (a
// background function with a 15-minute limit - the Asana sweep is far too slow
// for a scheduled function's 30s cap). Same stub->background pattern as pms-sync.
export default async function handler() {
  if (!isWithinAlertWindow()) {
    console.log("[asana-due-alerts] outside 9:30AM-4:30PM ET window - not dispatching");
    return;
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[asana-due-alerts] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/asana-due-alerts-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[asana-due-alerts] dispatched, status=${res.status}`);
}

// PAUSED 24 Aug 2026 at Leshan's request - no Asana messages in the Chat space.
// THE SCHEDULE LIVES IN TWO PLACES and both must be empty to actually stop it:
// this in-file config AND netlify.toml. Commenting out only the netlify.toml
// line left the function still registered at "37 * * * *" - verified against
// the Netlify functions API after that deploy went ready, which is how this
// second declaration was found.
// Restore with: schedule: "37 * * * *"  (and the matching netlify.toml line)
export const config: Config = { schedule: "37 * * * *" };
