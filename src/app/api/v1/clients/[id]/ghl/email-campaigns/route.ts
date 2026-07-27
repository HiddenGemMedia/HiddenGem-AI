import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

export const runtime = "edge";

const STATS_API = "https://hiddengemmedia-email-copystudio-alpha.vercel.app/.netlify/functions/fetch-email-stats";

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

  // ghl_email_campaigns (migration 00068) isn't in the generated Database types
  // yet, so read it through an untyped handle.
  const ghlDb = db as unknown as import("@supabase/supabase-js").SupabaseClient;

  // Fetch this tenant's GHL rows with audience data; filter in JS:
  // July 2026+ → show regardless of ctr/ctor (GHL-only data)
  // Pre-July   → require ctr + ctor (Google Sheet enriched)
  const { data: stored } = await ghlDb
    .from("ghl_email_campaigns")
    .select("*")
    .eq("tenant_id", id)
    .not("audience_size", "is", null)
    .order("date_sent", { ascending: false });

  const filtered = (stored ?? []).filter((r) =>
    r.date_sent >= "2026-07-01" || (r.ctr != null && r.ctor != null)
  );

  if (filtered.length > 0) {
    const campaigns = filtered.map((r) => ({
      id:              r.campaign_id,
      bulkRequestId:   r.bulk_request_id,
      name:            r.campaign_name,
      subject:         r.subject_line,
      sentDate:        r.date_sent,
      sentTimestamp:   r.sent_timestamp,
      status:          r.ghl_status,
      sent:            r.audience_size,
      delivered:       r.delivered,
      opened:          r.opened,
      clicked:         r.clicked,
      unsubscribed:    r.unsubscribed,
      complained:      r.complained,
      failed:          r.failed,
      openRate:        r.open_rate,
      clickRate:       r.click_rate,
      unsubscribeRate: r.unsubscribe_rate,
      bounceRate:      r.bounce_rate,
      complaintRate:   r.complaint_rate,
      replyRate:       r.reply_rate,
      previewUrl:      r.email_link,
      templateType:    r.template_type,
    }));
    return NextResponse.json(
      { locationId: filtered[0].location_id, count: campaigns.length, campaigns, source: "db", syncedAt: filtered[0].synced_at },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  // Fall back to live API if DB not yet populated
  const apiKey = process.env.STATS_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "STATS_API_KEY not configured" }, { status: 500 });

  const { data: conn } = await db
    .from("ghl_connections")
    .select("location_id, location_name")
    .eq("tenant_id", id)
    .eq("is_active", true)
    .maybeSingle();

  if (!conn) return NextResponse.json({ error: "No active GHL connection for this client" }, { status: 404 });

  const res = await fetch(`${STATS_API}?locationId=${conn.location_id}`, {
    headers: { "x-api-key": apiKey },
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return NextResponse.json({ error: `Stats API ${res.status}: ${text.slice(0, 200)}` }, { status: 502 });
  }

  const data = await res.json() as { clients?: Array<{ campaigns?: unknown[] }> };
  const campaigns = data.clients?.[0]?.campaigns ?? [];

  return NextResponse.json(
    { location: conn.location_name, locationId: conn.location_id, count: campaigns.length, campaigns, source: "live" },
    { headers: { "Cache-Control": "no-store" } }
  );
}
