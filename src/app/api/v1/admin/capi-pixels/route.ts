import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getServiceClient } from "@/lib/supabase/service";

// admin, super_admin, or owner (or the ADMIN_SECRET script bypass)
// GET - list pixel assignments and PMS-connected tenant IDs
export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getServiceClient();
  const [assignmentsResult, pmsResult] = await Promise.all([
    // is_active filter matches the sync/preview routes, so a deactivated
    // assignment doesn't look configured while Preview/Send would error
    db.from("meta_client_assignments").select("tenant_id, pixel_id, capi_last_sent_at, ad_account_id").eq("is_active", true).order("tenant_id"),
    db.from("pms_connections").select("tenant_id").eq("is_active", true),
  ]);
  const pms_tenant_ids = (pmsResult.data ?? []).map(p => p.tenant_id);

  // How many Purchase events the last send transmitted: sent bookings are
  // stamped with the SAME timestamp the assignment's capi_last_sent_at gets
  // (stale/no-signal clears use a different one), so an exact-match count
  // recovers the per-run figure - including for past runs. capi_status
  // (migration 00054) is NULL on legacy stamps and 'sent' on real deliveries;
  // filtering on both keeps counts correct and excludes skipped_* clears
  // should their timestamp ever collide.
  const assignments = assignmentsResult.data ?? [];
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
