import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Every 4 hours at :45 - after the meta (:00), pms (:00) and capi (:30)
// syncs, so generated ROI rows reflect this cycle's fresh data.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[roi-generate] Missing URL or CRON_SECRET");
    return;
  }
  const res = await fetch(`${baseUrl}/api/v1/cron/roi-generate`, withDeadline({
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.scheduled));
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`[roi-generate] failed: HTTP ${res.status}`, JSON.stringify(body).slice(0, 300));
  } else {
    console.log("[roi-generate] ok", JSON.stringify(body).slice(0, 300));
  }
}

export const config: Config = {
  schedule: "45 */4 * * *",
};
