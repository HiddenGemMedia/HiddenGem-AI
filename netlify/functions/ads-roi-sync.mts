import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[ads-roi-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/admin/sync-ads-roi`, withDeadline({
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));

  const body = await res.json().catch(() => ({}));
  console.log("[ads-roi-sync] status:", res.status, JSON.stringify(body));
}

export const config: Config = {
  schedule: "0 */4 * * *",
};
