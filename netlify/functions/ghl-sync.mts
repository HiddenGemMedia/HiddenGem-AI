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
    console.error("[ghl-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  // Find all tenants with an active GHL connection
  const db = getDb();
  const { data: connections } = await db
    .from("ghl_connections")
    .select("tenant_id")
    .eq("is_active", true);

  if (!connections?.length) {
    console.log("[ghl-sync] No active GHL connections found");
    return;
  }

  const tenantIds = [...new Set(connections.map((c) => c.tenant_id))];
  console.log(`[ghl-sync] Syncing ${tenantIds.length} tenants`);

  for (const tenantId of tenantIds) {
    try {
      // Keep syncing pages until done (GHL function has 7s deadline per request)
      let page = 1;
      let total = 0;
      let keepGoing = true;

      while (keepGoing) {
        const res = await fetch(`${baseUrl}/api/v1/clients/${tenantId}/ghl/sync`, withDeadline({
          method: "POST",
          headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
        }, NET_TIMEOUT.scheduled));
        const body = await res.json().catch(() => ({}));

        if (!res.ok) {
          console.error(`[ghl-sync] tenant=${tenantId} page=${page} failed:`, body);
          break;
        }

        total += body.synced?.contacts ?? 0;
        console.log(`[ghl-sync] tenant=${tenantId} page=${page} synced=${body.synced?.contacts ?? 0} partial=${body.partial}`);

        // If partial=true the sync hit the deadline - call again for next batch
        keepGoing = body.partial === true;
        page++;

        // Safety cap: max 10 pages per tenant per run (~1000 contacts)
        if (page > 10) { console.warn(`[ghl-sync] tenant=${tenantId} hit 10-page cap`); break; }
      }

      console.log(`[ghl-sync] tenant=${tenantId} total=${total} contacts synced`);
    } catch (err) {
      console.error(`[ghl-sync] tenant=${tenantId} error:`, err);
    }
  }
}

export const config: Config = {
  schedule: "0 */4 * * *", // every 4 hours
};
