import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the Meta CAPI reservation push (every 4 hours, :30, after
// the PMS sync at :00 so new bookings are already stored).
//
// The work lives in meta-capi-sync-bg-background, which gets 900s where a
// scheduled function gets 30s. NOTE: this split was first shipped under a
// wrong outage story (see the correction note in the background function -
// the "starved" clients were paused via capi_enabled=false, working as
// designed). It is kept as headroom: a serial ~20-client fan-out in a 30s
// window has no margin, and this is the identical stub -> background shape
// capacity-sweep, pms-sync, site-health, asana-due-alerts and update-nudges
// already use.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[meta-capi-sync] Missing URL or CRON_SECRET env vars");
    return;
  }
  const res = await fetch(`${baseUrl}/.netlify/functions/meta-capi-sync-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[meta-capi-sync] dispatched, status=${res.status}`);
}

export const config: Config = {
  schedule: "30 */4 * * *",
};
