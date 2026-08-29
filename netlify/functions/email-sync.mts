import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[email-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/admin/sync-email-campaigns`, withDeadline({
    method: "POST",
    headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));

  const body = await res.json().catch(() => ({}));
  // Stringify so nested diagnostics (skipped counts, warnings, unmatched
  // clients) appear in the function log instead of "[Object]".
  console.log(`[email-sync] status=${res.status} ${JSON.stringify(body)}`);
}

export const config: Config = {
  schedule: "0 */4 * * *", // every 4 hours/ Pending
};
