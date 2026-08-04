import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { generateRoiMonth, recentMonthStarts, type GenerateResult } from "@/lib/roi/generate";
import { invalidateDataCache, leaderboardCacheKey } from "@/lib/data-cache";

export const maxDuration = 300;

// Regenerates ads_roi rows for the current + previous month from live
// connections (Meta insights + PMS bookings + GHL leads). Runs every 4 hours
// via the roi-generate Netlify scheduled function; can be invoked manually
// with ?months_back=N to regenerate a longer window.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const back = Math.min(Math.max(Number(req.nextUrl.searchParams.get("months_back") ?? 1), 0), 12);
  const months = recentMonthStarts(back);
  const db = getServiceClient();

  const results: GenerateResult[] = [];
  try {
    for (const month of months) {
      results.push(await generateRoiMonth(db, month));
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[cron/roi-generate]", msg);
    return NextResponse.json({ error: "ROI generation failed", detail: msg.slice(0, 200), completed: results }, { status: 500 });
  }

  // Fresh ads_roi rows -> cached leaderboard recomputes on next request
  await invalidateDataCache(leaderboardCacheKey());
  return NextResponse.json({ generated: results });
}
