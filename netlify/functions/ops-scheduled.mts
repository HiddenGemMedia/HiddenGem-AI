import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Runs Jarvis's due scheduled tasks (Daily Operations Brief, Client Health
// Scan, user-created automations) every hour.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[ops-scheduled] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/cron/ops-scheduled`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));

  const body = await res.json().catch(() => ({}));
  console.log(`[ops-scheduled] status=${res.status}`, body);
}

export const config: Config = {
  schedule: "0 * * * *", // hourly
};
