import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import type { Json } from "@/types/database";

const API_VERSION = "v19.0";
const GRAPH_URL = `https://graph.facebook.com/${API_VERSION}`;

async function graphGet<T>(
  path: string,
  params: Record<string, string>,
  accessToken: string
): Promise<T> {
  const url = new URL(`${GRAPH_URL}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

  // Token goes in the Authorization header, never the URL (keeps it out of logs).
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000),
  }).catch((e) => {
    throw new Error(`Meta API request failed ${path}: ${e instanceof Error ? e.message : "timeout"}`);
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Meta API error ${res.status} ${path}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

export async function syncMetaAds(tenantId: string): Promise<{
  campaigns: number;
  insights: number;
  audiences: number;
}> {
  const db = getServiceClient();

  // Shared agency token
  const { data: tokenRow } = await db
    .from("meta_agency_tokens")
    .select("access_token")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!tokenRow) return { campaigns: 0, insights: 0, audiences: 0 };

  // Per-client ad account assignment
  const { data: assignment } = await db
    .from("meta_client_assignments")
    .select("ad_account_id")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .maybeSingle();

  // Pixel-only assignments (CAPI without a connected ad account) have nothing
  // to sync here.
  if (!assignment?.ad_account_id) return { campaigns: 0, insights: 0, audiences: 0 };

  const accessToken = await decryptToken(tokenRow.access_token);
  const adAccountId = assignment.ad_account_id;

  // Sync campaigns
  const campaignData = await graphGet<{ data: unknown[] }>(
    `/act_${adAccountId}/campaigns`,
    {
      fields:
        "id,name,status,objective,budget_remaining,daily_budget,lifetime_budget,start_time,stop_time",
      limit: "100",
    },
    accessToken
  );

  // Upserts keep the insert-time DEFAULT now() on conflict, so synced_at must
  // be set explicitly or row freshness goes stale after the first sync
  const syncedAt = new Date().toISOString();

  let campaigns = 0;
  for (const campaign of campaignData.data ?? []) {
    const ca = campaign as Record<string, unknown>;
    // Meta returns budgets in minor currency units (cents) - convert to dollars
    const dailyBudget = ca.daily_budget != null ? Number(ca.daily_budget) / 100 : null;
    const lifetimeBudget = ca.lifetime_budget != null ? Number(ca.lifetime_budget) / 100 : null;
    await db.from("meta_campaigns").upsert(
      {
        tenant_id: tenantId,
        connection_id: null,
        external_id: String(ca.id ?? ""),
        name: String(ca.name ?? ""),
        status: String(ca.status ?? ""),
        objective: String(ca.objective ?? ""),
        daily_budget: dailyBudget,
        lifetime_budget: lifetimeBudget,
        budget_type: lifetimeBudget != null ? "LIFETIME" : dailyBudget != null ? "DAILY" : null,
        raw_data: ca as Json,
        synced_at: syncedAt,
      },
      { onConflict: "tenant_id,external_id" }
    );
    campaigns++;
  }

  // Sync last 90 days of insights so 30D / 60D / 90D windows are all populated
  const insightStart = new Date(Date.now() - 90 * 86400000)
    .toISOString()
    .split("T")[0];
  const insightEnd = new Date().toISOString().split("T")[0];

  // Paginate through all results - 90 days × N campaigns can exceed 500 rows
  const allInsightRows: unknown[] = [];
  let insightCursor: string | null = null;
  do {
    const params: Record<string, string> = {
      fields: "campaign_id,impressions,reach,clicks,inline_link_clicks,spend,actions,action_values,cpm,cpc,ctr",
      time_range: JSON.stringify({ since: insightStart, until: insightEnd }),
      time_increment: "1",
      level: "campaign",
      limit: "500",
    };
    if (insightCursor) params.after = insightCursor;

    const page = await graphGet<{ data: unknown[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      `/act_${adAccountId}/insights`,
      params,
      accessToken
    );
    allInsightRows.push(...(page.data ?? []));
    insightCursor = page.paging?.next ? (page.paging.cursors?.after ?? null) : null;
  } while (insightCursor);

  // Build external_id → internal UUID map in one query instead of one per row
  const { data: campaignRows } = await db
    .from("meta_campaigns")
    .select("id,external_id")
    .eq("tenant_id", tenantId);

  const campaignIdMap = new Map<string, string>(
    (campaignRows ?? []).map((c) => [c.external_id, c.id])
  );

  const insightBatch: Record<string, unknown>[] = [];

  for (const row of allInsightRows) {
    const r = row as Record<string, unknown>;
    const internalId = campaignIdMap.get(String(r.campaign_id ?? ""));
    if (!internalId) continue;

    const conversions = (
      (r.actions as Array<{ action_type: string; value: string }>) ?? []
    ).filter((a) => a.action_type === "offsite_conversion.fb_pixel_purchase")
      .reduce((s, a) => s + Number(a.value ?? 0), 0);

    // No purchase action_values means value tracking is absent, not $0 - store
    // null so the UI can distinguish untracked revenue from real zero revenue
    const purchaseValues = (
      (r.action_values as Array<{ action_type: string; value: string }>) ?? []
    ).filter((a) => a.action_type === "offsite_conversion.fb_pixel_purchase");
    const revenue = purchaseValues.length > 0
      ? purchaseValues.reduce((s, a) => s + Number(a.value ?? 0), 0)
      : null;

    const spend = Number(r.spend ?? 0);
    const roas = revenue != null && spend > 0 ? revenue / spend : null;

    insightBatch.push({
      tenant_id: tenantId,
      campaign_id: internalId,
      date_start: String(r.date_start ?? ""),
      date_stop: String(r.date_stop ?? ""),
      impressions: Number(r.impressions ?? 0),
      reach: Number(r.reach ?? 0),
      clicks: Number(r.clicks ?? 0),
      spend,
      conversions,
      revenue,
      cpm: Number(r.cpm ?? 0),
      cpc: Number(r.cpc ?? 0),
      ctr: Number(r.ctr ?? 0),
      roas,
      raw_data: r as Json,
      synced_at: syncedAt,
    });
  }

  // Single batch upsert instead of one per row
  if (insightBatch.length > 0) {
    await db
      .from("meta_ad_insights")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .upsert(insightBatch as any, { onConflict: "campaign_id,date_start,date_stop" });
  }
  const insights = insightBatch.length;

  // Sync audiences - optional, system user tokens may not have permission
  let audiences = 0;
  try {
    const audienceData = await graphGet<{ data: unknown[] }>(
      `/act_${adAccountId}/customaudiences`,
      {
        fields: "id,name,subtype,description,approximate_count_lower_bound",
        limit: "100",
      },
      accessToken
    );

    const audienceBatch = (audienceData.data ?? []).map((aud) => {
      const a = aud as Record<string, unknown>;
      return {
        tenant_id: tenantId,
        connection_id: null,
        external_id: String(a.id ?? ""),
        name: String(a.name ?? ""),
        type: "custom",
        subtype: String(a.subtype ?? ""),
        description: String(a.description ?? ""),
        approximate_count: Number(a.approximate_count_lower_bound ?? 0),
        raw_data: a as Json,
      };
    });

    if (audienceBatch.length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await db.from("meta_audiences").upsert(audienceBatch as any, { onConflict: "tenant_id,external_id" });
    }
    audiences = audienceBatch.length;
  } catch (e) {
    console.warn("[meta-ads/sync] audience sync skipped:", e instanceof Error ? e.message : e);
  }

  // Update last_sync_at on client assignment
  await db
    .from("meta_client_assignments")
    .update({ last_sync_at: new Date().toISOString() })
    .eq("tenant_id", tenantId);

  return { campaigns, insights, audiences };
}
