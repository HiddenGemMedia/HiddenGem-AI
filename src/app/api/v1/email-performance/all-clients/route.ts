import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";
import { EXCLUDE_TEST_SENDS_FILTER } from "@/lib/email/test-sends";

export const runtime = "edge";

const GHL_CUTOVER = "2026-07-01";

export async function GET(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getServiceClient();
  const cutoff = sheetDataCutoff();

  // Client name map from active GHL connections
  const { data: connections } = await db
    .from("ghl_connections")
    .select("tenant_id, location_name")
    .eq("is_active", true);

  const nameMap = new Map((connections ?? []).map((c) => [c.tenant_id, c.location_name ?? c.tenant_id]));

  // Three parallel queries:
  // 1. Sheet data pre-July (primary for that era)
  // 2. GHL pre-July (supplement missing CTR/CTOR/segment)
  // 3. GHL July 2026+ (sole source of truth)
  const [ecRes, ghlPreRes, ghlPostRes] = await Promise.all([
    db.from("email_campaigns")
      .select("tenant_id, date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor, send_day, send_time, email_link")
      .lt("date_sent", GHL_CUTOVER)
      .lt("date_sent", cutoff)
      .or(EXCLUDE_TEST_SENDS_FILTER)
      .not("open_rate", "is", null)
      .gt("open_rate", 0)
      .order("date_sent", { ascending: false })
      .limit(3000),
    db.from("ghl_email_campaigns")
      .select("tenant_id, date_sent, audience_segment, ctr, ctor")
      .lt("date_sent", GHL_CUTOVER)
      .limit(3000),
    db.from("ghl_email_campaigns")
      .select("tenant_id, date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor, email_link, sent_timestamp")
      .gte("date_sent", GHL_CUTOVER)
      .or(EXCLUDE_TEST_SENDS_FILTER)
      // No sheetDataCutoff() here - that's only for the manually-maintained
      // Sheet, which lags for the in-progress month. GHL auto-syncs every 4
      // hours, so applying the same cutoff was hiding this month's campaigns
      // for no reason (every "All Clients" client's newest sends never showed).
      .not("open_rate", "is", null)
      .gt("open_rate", 0)
      .order("date_sent", { ascending: false })
      .limit(3000),
  ]);

  // GHL pre-July lookup: tenant+date → metrics
  const ghlPreMap = new Map<string, { ctr: number | null; ctor: number | null; audience_segment: string | null }>();
  for (const g of (ghlPreRes.data ?? [])) {
    const k = `${g.tenant_id}|${g.date_sent}`;
    if (!ghlPreMap.has(k)) ghlPreMap.set(k, { ctr: g.ctr, ctor: g.ctor, audience_segment: g.audience_segment });
  }

  // Sheet rows supplemented by GHL where missing
  const sheetRows = (ecRes.data ?? []).map((r) => {
    const ghl = r.date_sent ? ghlPreMap.get(`${r.tenant_id}|${r.date_sent}`) : undefined;
    return {
      client:   nameMap.get(r.tenant_id) ?? r.tenant_id,
      date:     r.date_sent ?? "",
      subject:  r.subject_line ?? "",
      segment:  r.audience_segment || (ghl?.audience_segment ?? ""),
      sent:     r.audience_size ?? 0,
      openRate: r.open_rate ?? 0,
      ctr:      (r.ctr ?? 0) > 0 ? (r.ctr ?? 0) : (ghl?.ctr ?? 0),
      ctor:     (r.ctor ?? 0) > 0 ? (r.ctor ?? 0) : (ghl?.ctor ?? 0),
      sendDay:  r.send_day ?? "",
      sendTime: r.send_time ?? "",
      link:     r.email_link ?? "",
    };
  });

  // Format Unix ms timestamp → "10:00 AM" in Eastern time
  function fmtTime(ts: number | null): string {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleTimeString("en-US", {
        hour: "numeric", minute: "2-digit", hour12: true,
        timeZone: "America/New_York",
      });
    } catch { return ""; }
  }

  // GHL July 2026+ rows — derive send time from sent_timestamp
  const ghlRows = (ghlPostRes.data ?? []).map((r) => ({
    client:   nameMap.get(r.tenant_id) ?? r.tenant_id,
    date:     r.date_sent ?? "",
    subject:  r.subject_line ?? "",
    segment:  r.audience_segment ?? "",
    sent:     r.audience_size ?? 0,
    openRate: r.open_rate ?? 0,
    ctr:      r.ctr ?? 0,
    ctor:     r.ctor ?? 0,
    sendDay:  "",
    sendTime: fmtTime((r as { sent_timestamp?: number | null }).sent_timestamp ?? null),
    link:     r.email_link ?? "",
  }));

  const rows = [...sheetRows, ...ghlRows]
    .filter((r) => r.date && r.openRate > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  return NextResponse.json(
    { rows, count: rows.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}
