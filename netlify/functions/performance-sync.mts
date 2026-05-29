import type { Config } from "@netlify/functions";

export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[performance-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/admin/sync-performance`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({}), // sync all mapped clients
  });

  const body = await res.json().catch(() => ({}));
  console.log(`[performance-sync] status=${res.status}`, body);
}

export const config: Config = {
  schedule: "0 */4 * * *", // every 4 hours
};
