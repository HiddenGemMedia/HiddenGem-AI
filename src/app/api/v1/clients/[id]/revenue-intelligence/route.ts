import { NextRequest, NextResponse } from "next/server";
import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";
import { getServiceClient } from "@/lib/supabase/service";

export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();
  const [data, { data: pmsConn }] = await Promise.all([
    getRevenueIntelligence(id),
    db.from("pms_connections")
      .select("last_sync_at")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle(),
  ]);
  return NextResponse.json({ ...data, lastSyncedAt: pmsConn?.last_sync_at ?? null });
}
