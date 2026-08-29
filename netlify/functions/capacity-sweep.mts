import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the capacity Asana sweep (PLAN 8a, every 30 minutes).
//
// The work lives in capacity-sweep-bg-background, which gets 900s; a scheduled
// function gets 30s (SYNCHRONOUS_FUNCTION_TIMEOUT in @netlify/functions) and a
// measured full sweep is 14.2s, which is inside the cap today and would not be
// after one slow morning. Identical stub -> background shape to pms-sync,
// site-health, asana-due-alerts and update-nudges, all four of which dispatch
// rather than schedule the background function directly.
//
// No quiet-hours gate here, unlike the alert crons: this writes to a database
// and posts nothing to anyone, so it runs around the clock.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[capacity-sweep] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/capacity-sweep-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[capacity-sweep] dispatched, status=${res.status}`);
}

export const config: Config = {
  schedule: "9,39 * * * *", // every 30 min, off the :00/:30 crowd already in netlify.toml
};
