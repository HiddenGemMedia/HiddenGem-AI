import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Syncs AM/MA staff assignments from the client management Google Sheet
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[sheet-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/admin/sync-sheet`, withDeadline({
    method: "POST",
    headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));

  const body = await res.json().catch(() => ({}));
  console.log(`[sheet-sync] status=${res.status}`, body);
}

export const config: Config = {
  schedule: "0 */4 * * *", // every 4 hours
};
