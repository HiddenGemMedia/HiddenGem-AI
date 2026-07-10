import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getServiceClient } from "@/lib/supabase/service";

// admin, super_admin, or owner (or the ADMIN_SECRET script bypass)
// GET - list pixel assignments and PMS-connected tenant IDs
export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getServiceClient();
  // capi_enabled (migration 00065) is applied by hand - if the column isn't
  // there yet, fall back to the legacy select (all clients render as enabled,
  // which matches actual send behavior pre-migration).
  const assignmentCols = "tenant_id, pixel_id, capi_last_sent_at, ad_account_id";
  const listAssignments = (cols: string) =>
    // is_active filter matches the sync/preview routes, so a deactivated
    // assignment doesn't look configured while Preview/Send would error
    db.from("meta_client_assignments").select(cols).eq("is_active", true).order("tenant_id");
  const [withToggle, pmsResult] = await Promise.all([
    listAssignments(`${assignmentCols}, capi_enabled`),
    db.from("pms_connections").select("tenant_id").eq("is_active", true),
  ]);
  const assignmentsResult = withToggle.error ? await listAssignments(assignmentCols) : withToggle;
  const pms_tenant_ids = (pmsResult.data ?? []).map(p => p.tenant_id);

  // How many Purchase events the last send transmitted: sent bookings are
  // stamped with the SAME timestamp the assignment's capi_last_sent_at gets
  // (stale/no-signal clears use a different one), so an exact-match count
  // recovers the per-run figure - including for past runs. capi_status
  // (migration 00054) is NULL on legacy stamps and 'sent' on real deliveries;
  // filtering on both keeps counts correct and excludes skipped_* clears
  // should their timestamp ever collide.
  type AssignmentRow = { tenant_id: string; pixel_id: string | null; capi_last_sent_at: string | null; ad_account_id: string | null; capi_enabled?: boolean };
  const assignments = (assignmentsResult.data ?? []) as unknown as AssignmentRow[];
  const counts = await Promise.all(
    assignments.map(async (a) => {
      if (!a.capi_last_sent_at) return null;
      const { count } = await db
        .from("pms_bookings")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", a.tenant_id)
        .eq("capi_sent_at", a.capi_last_sent_at)
        .or("capi_status.is.null,capi_status.eq.sent");
      return count ?? 0;
    })
  );
  const clients = assignments.map((a, i) => ({ ...a, capi_last_sent_count: counts[i] }));

  // Pixel IDs are edited in place in the admin UI; never let a browser/CDN
  // serve a stale copy that reverts a just-saved value on reload.
  return NextResponse.json({ clients, pms_tenant_ids }, { headers: { "Cache-Control": "no-store" } });
}

// PATCH - flip the per-client CAPI kill switch (capi_enabled). Only ever
// touches that one column, so the pixel/ad-account assignment is untouched.
export async function PATCH(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { tenant_id?: string; capi_enabled?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body.tenant_id || typeof body.capi_enabled !== "boolean") {
    return NextResponse.json({ error: "tenant_id and capi_enabled (boolean) are required" }, { status: 400 });
  }
  const db = getServiceClient();
  const { data, error } = await db
    .from("meta_client_assignments")
    // capi_enabled is not yet in the generated DB types (migration 00065)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ capi_enabled: body.capi_enabled } as any)
    .eq("tenant_id", body.tenant_id)
    .select("tenant_id, capi_enabled")
    .maybeSingle();
  if (error) {
    const msg = /capi_enabled/.test(error.message)
      ? "The capi_enabled column is missing - run migration 00065 in the Supabase SQL editor first"
      : error.message;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: "No Meta assignment for this client - save a Pixel ID first" }, { status: 404 });
  return NextResponse.json({ assignment: data }, { headers: { "Cache-Control": "no-store" } });
}
