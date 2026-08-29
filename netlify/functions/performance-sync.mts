import { NET_TIMEOUT, withDeadline } from "../../src/lib/net/timeout";
// Schedule lives in netlify.toml ([functions."performance-sync"]) - the
// single source of truth, matching the other scheduled functions.
export default async function handler() {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;

  if (!baseUrl || !secret) {
    console.error("[performance-sync] Missing URL or CRON_SECRET env vars");
    return;
  }

  const res = await fetch(`${baseUrl}/api/v1/admin/sync-performance`, withDeadline({
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({}), // sync all mapped clients
  }, NET_TIMEOUT.scheduled));

  const body = await res.json().catch(() => ({}));

  // The route returns HTTP 200 even when individual tenants fail or sync 0
  // rows - log those at error level so they stand out in the function logs
  // instead of disappearing into the success-shaped payload.
  type TenantResult = { name: string; rows: number; error?: string; warnings?: string[] };
  const results: TenantResult[] = body?.data?.results ?? [];
  const failing = results.filter((r) => r.error || r.rows === 0);
  const warned = results.filter((r) => r.warnings?.length);
  if (!res.ok || failing.length > 0) {
    console.error(`[performance-sync] ${failing.length} tenant(s) failed or synced 0 rows:`, JSON.stringify(failing));
  }
  if (warned.length > 0) {
    console.warn("[performance-sync] tenant warnings:", JSON.stringify(warned.map((r) => ({ name: r.name, warnings: r.warnings }))));
  }
  console.log(`[performance-sync] status=${res.status}`, body);
}
