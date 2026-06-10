import type { Config } from "@netlify/functions";

// Hourly check for tasks at/past their deadline (reminders/escalation).
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[ops-deadline-check] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/cron/ops-deadline-check`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  });

  const body = await res.json().catch(() => ({}));
  console.log(`[ops-deadline-check] status=${res.status}`, body);
}

export const config: Config = {
  schedule: "0 * * * *", // hourly
};
