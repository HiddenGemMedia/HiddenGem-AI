import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

export async function GET(req: NextRequest) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";
  let tenantId: string | null;

  if (isDashboard) {
    tenantId = req.nextUrl.searchParams.get("tenant_id");
  } else {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
    tenantId = auth.tenantId;
  }

  if (!tenantId) return error("BAD_REQUEST", "tenant_id required");

  const db = getServiceClient();
  const { data } = await db
    .from("meta_client_assignments")
    .select("ad_account_id, account_name, last_sync_at, is_active, pixel_id, capi_last_sent_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();

  return ok({ assignment: data ?? null });
}

export async function POST(req: NextRequest) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";
  let apiKeyTenantId: string | null = null;

  if (!isDashboard) {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
    apiKeyTenantId = auth.tenantId; // API key callers are scoped to their own tenant
  }

  let body: { tenant_id?: string; ad_account_id?: string; account_name?: string; pixel_id?: string };
  try {
    body = await req.json();
  } catch {
    return error("BAD_REQUEST", "Invalid JSON");
  }

  // API key callers: ignore body.tenant_id - always use the key's scoped tenant
  const tenantId = apiKeyTenantId ?? body.tenant_id;
  if (!tenantId) return error("BAD_REQUEST", "tenant_id required");
  // CAPI only needs a pixel; an ad account is only required for the
  // ads-insights sync. Accept either (or both).
  if (!body.ad_account_id && body.pixel_id === undefined) {
    return error("BAD_REQUEST", "Provide an ad_account_id, a pixel_id, or both");
  }

  const db = getServiceClient();

  const { data, error: dbErr } = await db
    .from("meta_client_assignments")
    .upsert(
      {
        tenant_id: tenantId,
        is_active: true,
        // Only touch what the caller sent - a pixel-only save must not null
        // out an existing ad account (and vice versa).
        ...(body.ad_account_id ? { ad_account_id: body.ad_account_id, account_name: body.account_name ?? null } : {}),
        ...(body.pixel_id !== undefined ? { pixel_id: body.pixel_id } : {}),
      },
      { onConflict: "tenant_id" }
    )
    .select()
    .single();

  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  return ok({ assignment: data });
}
