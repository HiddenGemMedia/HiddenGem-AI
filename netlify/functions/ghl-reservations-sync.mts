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

// Pushes direct-booking reservations to GoHighLevel as CRM contacts. Runs every
// 4 hours, staggered after the PMS sync (:00) so new bookings are already stored.
// Only fires for clients that have a GHL connection AND opted in
// (push_reservations_enabled) — writing to a CRM is opt-in per client.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[ghl-reservations-sync] Missing URL or CRON_SECRET");
    return;
  }

  const db = getDb();
  const { data: conns } = await db
    .from("ghl_connections")
    .select("tenant_id")
    .eq("is_active", true)
    .eq("push_reservations_enabled", true);

  if (!conns?.length) {
    console.log("[ghl-reservations-sync] No clients opted in");
    return;
  }

  console.log(`[ghl-reservations-sync] Pushing reservations for ${conns.length} clients`);

  for (const { tenant_id } of conns) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/clients/${tenant_id}/ghl/push-reservations`, withDeadline({
        method: "POST",
        headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
      }, NET_TIMEOUT.scheduled));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error(`[ghl-reservations-sync] tenant=${tenant_id} failed:`, JSON.stringify(body).slice(0, 300));
      } else {
        console.log(`[ghl-reservations-sync] tenant=${tenant_id} sent=${body.sent ?? 0} remaining=${body.remaining ?? 0}`);
      }
    } catch (err) {
      console.error(`[ghl-reservations-sync] tenant=${tenant_id} error:`, err);
    }
  }
}

export const config: Config = {
  // :35 past every 4th hour — after PMS sync (:00); distinct from CAPI (:30) & ROI (:45).
  schedule: "35 */4 * * *",
};
