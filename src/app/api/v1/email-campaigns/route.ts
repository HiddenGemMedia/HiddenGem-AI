import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

export const runtime = "edge";
export const maxDuration = 45;

const STATS_API = "https://hiddengemmedia-email-copystudio-alpha.vercel.app/.netlify/functions/fetch-email-stats";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: NextRequest) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const apiKey = process.env.STATS_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "STATS_API_KEY not configured" }, { status: 500 });

  const db = getServiceClient();

  // Get all active GHL connections with their tenant names
  const { data: connections } = await db
    .from("ghl_connections")
    .select("tenant_id, location_id, location_name")
    .eq("is_active", true);

  if (!connections?.length) return NextResponse.json({ campaigns: [], clients: 0 });

  // Fetch stats for all location IDs in parallel
  const results = await Promise.allSettled(
    connections.map(async (conn) => {
      const res = await fetch(`${STATS_API}?locationId=${conn.location_id}`, {
        headers: { "x-api-key": apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return [];
      const data = await res.json() as { clients?: Array<{ campaigns?: unknown[] }> };
      return (data.clients?.[0]?.campaigns ?? []) as Array<Record<string, unknown>>;
    })
  );

  const allCampaigns: Array<Record<string, unknown>> = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      allCampaigns.push(...result.value);
    }
  }

  // Sort by sentTimestamp descending
  allCampaigns.sort((a, b) => (Number(b.sentTimestamp) || 0) - (Number(a.sentTimestamp) || 0));

  return NextResponse.json(
    { campaigns: allCampaigns, total: allCampaigns.length, clients: connections.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}
