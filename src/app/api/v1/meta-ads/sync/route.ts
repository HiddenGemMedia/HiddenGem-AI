import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { syncMetaAds } from "@/lib/meta/sync";
import { dispatchWebhook } from "@/lib/webhooks/dispatcher";

// Meta sync paginates 90 days of insights + upserts - it needs more than the
// default 10s Netlify function budget or it gets killed mid-run, which the UI
// surfaces as a bare "sync error".
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";

  let tenantId: string;

  if (isDashboard) {
    let body: { tenant_id?: string };
    try { body = await req.json(); } catch { body = {}; }
    if (!body.tenant_id) return error("UNAUTHORIZED", "tenant_id required");
    tenantId = body.tenant_id;
  } else {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
    tenantId = auth.tenantId;
  }

  let syncError: string | null = null;
  const result = await syncMetaAds(tenantId).catch((err) => {
    syncError = err instanceof Error ? err.message : String(err);
    console.error("[meta-ads/sync]", syncError);
    return null;
  });

  if (!result) return error("INTERNAL_ERROR", syncError ?? "Meta Ads sync failed");

  await dispatchWebhook(tenantId, "sync.meta.finished", result).catch(() => {});
  return ok(result);
}
