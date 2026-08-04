import { NextRequest, NextResponse } from "next/server";
import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";
import { getServiceClient } from "@/lib/supabase/service";
import { cachedJson, revintCacheKey, DATA_CACHE_TTL_SECONDS } from "@/lib/data-cache";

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
  // Source data (pms_bookings) changes only on PMS sync; the sync invalidates
  // this key, so a hit is exactly as fresh as a live read. TTL is the ceiling.
  const { value, cache } = await cachedJson(revintCacheKey(id), DATA_CACHE_TTL_SECONDS, async () => {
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
    return { ...data, lastSyncedAt: pmsConn?.last_sync_at ?? null };
  });
  return NextResponse.json(value, { headers: { "X-Data-Cache": cache } });
}
