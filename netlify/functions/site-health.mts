import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled stub for the Site Command collector (every 30 min at :12/:42).
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) { console.error("[site-health] missing env"); return; }
  const res = await fetch(`${baseUrl}/.netlify/functions/site-health-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive));
  console.log(`[site-health] dispatched, status=${res.status}`);
}

export const config: Config = { schedule: "12,42 * * * *" };
