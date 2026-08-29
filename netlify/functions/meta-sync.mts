import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { NET_TIMEOUT, deadlineFetch, withDeadline } from "../../src/lib/net/timeout";

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[meta-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  // Find all tenants with an active Meta Ads assignment
  const db = getDb();
  const { data: assignments } = await db
    .from("meta_client_assignments")
    .select("tenant_id")
    .eq("is_active", true)
    .not("ad_account_id", "is", null); // pixel-only assignments have no ads to sync

  if (!assignments?.length) {
    console.log("[meta-sync] No active Meta Ads assignments found");
    return;
  }

  // Deduplicate tenant IDs and sync each
  const tenantIds = [...new Set(assignments.map((a) => a.tenant_id))];
  console.log(`[meta-sync] Syncing ${tenantIds.length} tenants`);

  for (const tenantId of tenantIds) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/meta-ads/sync`, withDeadline({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Dashboard-Session": "1",
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ tenant_id: tenantId }),
      }, NET_TIMEOUT.scheduled));
      const body = await res.json().catch(() => ({}));
      console.log(`[meta-sync] tenant=${tenantId} status=${res.status}`, body);
    } catch (err) {
      console.error(`[meta-sync] tenant=${tenantId} failed:`, err);
    }
  }
}

export const config: Config = {
  schedule: "0 */4 * * *", // every 4 hours
};
