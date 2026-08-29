import { getDirectiveSection } from "@/lib/anthropic/response-directive";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import Anthropic from "@anthropic-ai/sdk";
import {
  SYSTEM_PROMPT,
  buildUserMessage,
  type CampaignSummary,
  type AdsRoiRow,
  type ClientIntegrations,
} from "@/lib/anthropic/campaigns-analysis-prompt";
import { getCouponReportWindowed } from "@/lib/revenue/coupons";

export const runtime = "edge";
export const maxDuration = 60;

// Meta Ads strategy folder ID — same as context-assembler
const META_ADS_FOLDER_ID = "1DGaCxld_zq0Rh7Gs-OBgA6zAnKB_i2Pb";
const MAX_DOC_CHARS = 12000;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

function detectType(name: string, objective: string): CampaignSummary["type"] {
  const n = name.toLowerCase();
  const o = (objective ?? "").toLowerCase();
  if (/retarget|remarket|re-engage|website.*retarget|boa|bottom.of.funnel|bof/i.test(n)) return "Retargeting";
  if (/giveaway|video.view|follower|keyword|discovery|top.of.funnel|tof|mid.of.funnel|mof|lookalike|lead/i.test(n)) return "Discovery";
  if (o.includes("retarget") || o.includes("conversions")) return "Retargeting";
  if (o.includes("awareness") || o.includes("traffic") || o.includes("engagement") || o.includes("lead")) return "Discovery";
  return "Unknown";
}

function getAction(actions: Array<{ action_type: string; value: string }> | null | undefined, type: string): number {
  if (!actions) return 0;
  const found = actions.find((a) => a.action_type === type);
  return found ? parseInt(found.value, 10) || 0 : 0;
}

// Bounded, for the same reason context-assembler.ts is: an export from
// docs.google.com with no timeout is a request this route cannot finish. The
// catch below only ever handled an error, never a hang. Measured 29 Aug 2026:
// 1.0-1.3s cold on the two live docs, and unbounded when Google is unwell.
const DOC_FETCH_TIMEOUT_MS = 2000;

async function fetchGoogleDocText(fileId: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://docs.google.com/document/d/${fileId}/export?format=txt`,
      { redirect: "follow", signal: AbortSignal.timeout(DOC_FETCH_TIMEOUT_MS) }
    );
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/plain")) return null;
    const raw = await res.text();
    return raw.length > MAX_DOC_CHARS ? raw.slice(0, MAX_DOC_CHARS) + "\n…[truncated]" : raw;
  } catch {
    return null;
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const rangeDays = Math.min(Math.max(parseInt(req.nextUrl.searchParams.get("range") ?? "30", 10) || 30, 7), 90);
  const rangeLabel = `Last ${rangeDays} Days`;

  const since = new Date();
  since.setDate(since.getDate() - rangeDays);
  const sinceStr = since.toISOString().split("T")[0];

  // ROI sheet: use completed months only (same rule as campaigns route)
  const now = new Date();
  const currentMonthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  const db = getServiceClient();

  // Fetch all data in parallel
  const [
    { data: campaigns },
    { data: insights },
    { data: adsRoi },
    { data: clientRow },
    { data: strategyDocMeta },
    { data: capiConn },
    { data: ghlConn },
    { data: pmsConn },
    { count: ghlContactCount },
  ] = await Promise.all([
    db
      .from("meta_campaigns")
      .select("id, name, status, objective")
      .eq("tenant_id", id)
      .eq("status", "ACTIVE"),
    db
      .from("meta_ad_insights")
      .select("campaign_id, impressions, clicks, spend, conversions, revenue, raw_data")
      .eq("tenant_id", id)
      .gte("date_start", sinceStr),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any)
      .from("ads_roi")
      .select("campaign_type, spend, ad_revenue, roas, impressions, website_visits, followers_leads, fb_bookings, email_bookings, recommended_action, month")
      .eq("tenant_id", id)
      .gte("month", sinceStr)
      .lt("month", currentMonthStart)
      .order("month", { ascending: false }),
    db
      .from("tenants")
      .select("name")
      .eq("id", id)
      .maybeSingle(),
    // Strategy docs: global folder, not tenant-scoped
    db
      .from("ai_knowledge_documents")
      .select("name, google_drive_id")
      .eq("mime_type", "application/vnd.google-apps.document")
      .filter("metadata->>parent_folder_id", "eq", META_ADS_FOLDER_ID),
    // Integrations — CAPI via meta_client_assignments.capi_last_sent_at
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any).from("meta_client_assignments").select("capi_last_sent_at").eq("tenant_id", id).eq("is_active", true).not("capi_last_sent_at", "is", null).maybeSingle(),
    db.from("ghl_connections").select("location_name").eq("tenant_id", id).eq("is_active", true).maybeSingle(),
    db.from("pms_connections").select("provider").eq("tenant_id", id).eq("is_active", true).maybeSingle(),
    db.from("client_contacts").select("id", { count: "exact", head: true }).eq("tenant_id", id),
  ]);

  if (!campaigns) return NextResponse.json({ error: "No campaign data" }, { status: 404 });

  // Fetch strategy doc content from Google Drive
  const strategyDocs: Array<{ name: string; text: string }> = [];
  if (strategyDocMeta && strategyDocMeta.length > 0) {
    const fetched = await Promise.all(
      strategyDocMeta
        .filter((d): d is typeof d & { google_drive_id: string } => !!d.google_drive_id)
        .map(async (doc) => ({
          name: doc.name as string,
          text: await fetchGoogleDocText(doc.google_drive_id),
        }))
    );
    for (const d of fetched) {
      if (d.text) strategyDocs.push({ name: d.name, text: d.text });
    }
  }

  // Aggregate insights by campaign
  type InsightRow = NonNullable<typeof insights>[number];
  const byId: Record<string, InsightRow[]> = {};
  for (const row of insights ?? []) {
    if (!row.campaign_id) continue;
    (byId[row.campaign_id] ??= []).push(row);
  }

  const campaignSummaries: CampaignSummary[] = campaigns.map((c) => {
    const rows = byId[c.id] ?? [];
    const spend = rows.reduce((s, r) => s + (r.spend ?? 0), 0);
    const revenue = rows.reduce((s, r) => s + (r.revenue ?? 0), 0);
    const impressions = rows.reduce((s, r) => s + (r.impressions ?? 0), 0);
    const clicks = rows.reduce((s, r) => s + (r.clicks ?? 0), 0);
    const purchases = rows.reduce((s, r) => {
      const raw = r.raw_data as { actions?: Array<{ action_type: string; value: string }> } | null;
      return s + getAction(raw?.actions, "purchase");
    }, 0);
    return {
      name: c.name,
      status: c.status ?? "ACTIVE",
      objective: c.objective ?? "",
      spend,
      revenue,
      roas: spend > 0 ? revenue / spend : 0,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
      impressions,
      clicks,
      purchases,
      type: detectType(c.name, c.objective ?? ""),
    };
  });

  // Aggregate ROI sheet rows over the range
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const roiAgg: Record<string, any> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of (adsRoi as any[]) ?? []) {
    const t: string = row.campaign_type;
    if (!t) continue;
    const a = (roiAgg[t] ??= { spend: 0, ad_revenue: 0, impressions: 0, website_visits: 0, followers_leads: 0, fb_bookings: 0, email_bookings: 0, latestAction: null, spend_with_rev: 0 });
    a.spend += Number(row.spend) || 0;
    a.ad_revenue += Number(row.ad_revenue) || 0;
    a.impressions += Number(row.impressions) || 0;
    a.website_visits += Number(row.website_visits) || 0;
    a.followers_leads += Number(row.followers_leads) || 0;
    a.fb_bookings += Number(row.fb_bookings) || 0;
    a.email_bookings += Number(row.email_bookings) || 0;
    if (row.ad_revenue != null) a.spend_with_rev += Number(row.spend) || 0;
    if (row.recommended_action && !a.latestAction) a.latestAction = row.recommended_action;
  }
  const adsRoiRows: AdsRoiRow[] = Object.entries(roiAgg).map(([t, a]) => ({
    campaign_type: t,
    spend: a.spend,
    ad_revenue: a.ad_revenue,
    roas: a.spend_with_rev > 0 ? a.ad_revenue / a.spend_with_rev : null,
    impressions: a.impressions,
    website_visits: a.website_visits,
    followers_leads: a.followers_leads,
    fb_bookings: a.fb_bookings,
    email_bookings: a.email_bookings,
    recommended_action: a.latestAction,
  }));

  const integrations: ClientIntegrations = {
    hasMetaCapi: !!capiConn,
    hasGhl: !!ghlConn,
    ghlContactCount: ghlContactCount ?? 0,
    hasPms: !!pmsConn,
    pmsProvider: pmsConn?.provider ?? null,
    hasAiWebsite: !!(clientRow?.name), // proxy — all tenants with a name have the AI dashboard
  };

  // Coupon usage inside the SAME window the campaigns are analysed over.
  // Soft: an undefined coupons field renders NO section, so a failed report
  // never masquerades as "promos ran and nobody used them". Edge-safe: the
  // coupons lib is WebCrypto + fetch throughout.
  const couponReport = await getCouponReportWindowed(id, sinceStr).catch(() => null);

  const userMessage = buildUserMessage({
    clientName: clientRow?.name ?? "the client",
    rangeDays,
    rangeLabel,
    campaigns: campaignSummaries,
    adsRoiRows,
    strategyDocs,
    integrations,
    coupons: couponReport ? couponReport.coupons : undefined,
  });

  const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    // The SDK's default is a 10-MINUTE timeout with retries, which is far
    // outside this route's own budget: the platform would kill the invocation
    // long first and the caller would get nothing to explain it. One attempt,
    // ending just inside the route's limit, so a stalled model surfaces as an
    // error this route wrote rather than as a dead request.
    timeout: 55_000,
    maxRetries: 0,
  });
  const directiveSuffix = await getDirectiveSection();
  const message = await anthropic.messages.create({
    model: process.env.CLAUDE_MODEL ?? "claude-opus-5",
    max_tokens: 2500,
    system: directiveSuffix + SYSTEM_PROMPT,
    messages: [{ role: "user", content: userMessage }],
  });

  const rawText = message.content.find(b => b.type === "text")?.text ?? "{}";
  let parsed: { takeaways?: string[]; recommendations?: string[] } = {};
  try {
    const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    parsed = JSON.parse(cleaned);
  } catch {
    return NextResponse.json({ error: "Failed to parse AI response", raw: rawText }, { status: 500 });
  }

  return NextResponse.json({
    takeaways: parsed.takeaways ?? [],
    recommendations: parsed.recommendations ?? [],
    rangeLabel,
    strategyDocsLoaded: strategyDocs.map(d => d.name),
    generatedAt: new Date().toISOString(),
  });
}
