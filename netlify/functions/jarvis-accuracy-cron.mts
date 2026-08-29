import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Nightly dispatcher for the Jarvis accuracy grader (03:07 UTC = overnight ET).
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) { console.error("[jarvis-accuracy-cron] missing env"); return; }
  const res = await fetch(`${baseUrl}/.netlify/functions/jarvis-accuracy`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));
  console.log(`[jarvis-accuracy-cron] dispatched, status=${res.status}`);
}

export const config: Config = { schedule: "7 3 * * *" };
