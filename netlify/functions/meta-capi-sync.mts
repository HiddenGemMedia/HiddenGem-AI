import type { Config } from "@netlify/functions";

// Scheduled stub for the Meta CAPI reservation push (every 4 hours, :30, after
// the PMS sync at :00 so new bookings are already stored).
//
// The work lives in meta-capi-sync-bg-background, which gets 900s; a scheduled
// function gets 30s, and this one USED TO DO THE WORK ITSELF - a serial loop
// over ~24 clients that the platform killed mid-list every run. Each tick
// processed whatever prefix fit, and the heaviest clients starved: measured
// 18 Aug 2026, Flohom had been cut off since 28 Jul and Taberg Falls since
// 7 Jul, with 197 eligible direct bookings between them sitting unsent while
// every Meta-side check read healthy. Identical stub -> background shape to
// capacity-sweep, pms-sync, site-health, asana-due-alerts and update-nudges.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[meta-capi-sync] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/meta-capi-sync-bg-background`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  });
  console.log(`[meta-capi-sync] dispatched, status=${res.status}`);
}

export const config: Config = {
  schedule: "30 */4 * * *",
};
