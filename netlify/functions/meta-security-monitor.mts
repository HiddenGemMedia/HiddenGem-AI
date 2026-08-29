import type { Config } from "@netlify/functions";
import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";

// Scheduled security scan: invokes the CRON_SECRET-protected scan route, which
// walks every Meta ad account for takeover fingerprints and alerts to Google
// Chat. Kept thin (just an authenticated fetch) like the other sync crons.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[meta-security-monitor] Missing URL or CRON_SECRET env vars");
    return;
  }

  try {
    const res = await fetch(`${baseUrl}/api/v1/cron/meta-security`, withDeadline({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
    }, NET_TIMEOUT.scheduled));
    const body = await res.json().catch(() => ({}));
    console.log(`[meta-security-monitor] status=${res.status}`, body);
  } catch (err) {
    console.error("[meta-security-monitor] failed:", err);
  }
}

export const config: Config = {
  schedule: "0 * * * *", // hourly - catch takeovers fast
};
