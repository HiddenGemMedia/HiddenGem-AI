import type { Config } from "@netlify/functions";

// Emails the Operations Manager a morning briefing (tasks + calendar), Mon-Fri.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[ops-morning-brief] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/cron/ops-morning-brief`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  });

  const body = await res.json().catch(() => ({}));
  console.log(`[ops-morning-brief] status=${res.status}`, body);
}

export const config: Config = {
  schedule: "30 8 * * 1-5", // 8:30am Mon-Fri
};
