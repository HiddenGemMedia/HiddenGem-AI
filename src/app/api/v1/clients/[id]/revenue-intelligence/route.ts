import { NextRequest, NextResponse } from "next/server";
import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";
import { getServiceClient } from "@/lib/supabase/service";
import { cachedJson, revintCacheKey, DATA_CACHE_TTL_SECONDS } from "@/lib/data-cache";
import { getRevenueSignal } from "@/lib/revenue/signal-service";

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
    const [data, { data: pmsConn }, signal] = await Promise.all([
      getRevenueIntelligence(id),
      db.from("pms_connections")
        .select("last_sync_at")
        .eq("tenant_id", id)
        .eq("is_active", true)
        .limit(1)
        .maybeSingle(),
      // Weekly Revenue Intelligence verdict (+ evidence). Fails soft to null until
      // migration 00069 is applied and snapshots start accumulating.
      getRevenueSignal(id),
    ]);
    return { ...data, lastSyncedAt: pmsConn?.last_sync_at ?? null, signal };
  });
  return NextResponse.json(value, { headers: { "X-Data-Cache": cache } });
}
