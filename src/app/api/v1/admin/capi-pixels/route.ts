import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getServiceClient } from "@/lib/supabase/service";

// admin, super_admin, or owner (or the ADMIN_SECRET script bypass)
// GET - list pixel assignments and PMS-connected tenant IDs
export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getServiceClient();
  const [assignmentsResult, pmsResult] = await Promise.all([
    db.from("meta_client_assignments").select("tenant_id, pixel_id, capi_last_sent_at, ad_account_id").order("tenant_id"),
    db.from("pms_connections").select("tenant_id").eq("is_active", true),
  ]);
  const pms_tenant_ids = (pmsResult.data ?? []).map(p => p.tenant_id);
  return NextResponse.json({ clients: assignmentsResult.data ?? [], pms_tenant_ids });
}
