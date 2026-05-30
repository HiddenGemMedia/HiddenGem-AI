import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

// Runs every 4 hours — after PMS sync finishes, new bookings get attributed to Meta.
// Only fires for clients that have a Pixel ID configured.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret  = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[meta-capi-sync] Missing URL or CRON_SECRET");
    return;
  }

  const db = getDb();

  // Find all clients with a pixel_id and an active Meta connection
  const { data: assignments } = await db
    .from("meta_client_assignments")
    .select("tenant_id, pixel_id")
    .not("pixel_id", "is", null)
    .eq("is_active", true);

  if (!assignments?.length) {
    console.log("[meta-capi-sync] No clients with Pixel ID configured");
    return;
  }

  console.log(`[meta-capi-sync] Sending reservations for ${assignments.length} clients`);

  for (const { tenant_id } of assignments) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/clients/${tenant_id}/meta-capi/sync`, {
        method: "POST",
        headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        console.error(`[meta-capi-sync] tenant=${tenant_id} failed:`, body);
      } else {
        console.log(`[meta-capi-sync] tenant=${tenant_id} sent=${body.sent ?? 0} events`);
      }
    } catch (err) {
      console.error(`[meta-capi-sync] tenant=${tenant_id} error:`, err);
    }
  }
}

export const config: Config = {
  schedule: "30 */4 * * *", // 30 min after the PMS sync (runs at :00) so bookings are already stored
};
