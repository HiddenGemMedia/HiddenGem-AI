import type { Config } from "@netlify/functions";
import { isWithinAlertWindow } from "../../src/lib/ops-agent/quiet-hours";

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
  const res = await fetch(`${baseUrl}/.netlify/functions/asana-due-alerts-bg-background`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  });
  console.log(`[asana-due-alerts] dispatched, status=${res.status}`);
}

export const config: Config = {
  schedule: "37 * * * *", // hourly at :37 (first in-window run lands ~9:37 ET); the quiet-hours gate decides delivery
};
