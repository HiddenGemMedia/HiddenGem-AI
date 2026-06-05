import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

const SHEET_ID  = "1zXHn-sj5R0ka4CFuc8T8sCv3d6brWmoeoQQsEakjgas";
const SHEET_GID = "199779058";
const CSV_URL   = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

function parseCSVRow(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === "," && !inQuote) {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseMoney(s: string): number | null {
  if (!s || s === "#DIV/0!" || s.toUpperCase() === "NA" || s.toUpperCase() === "N/A") return null;
  const v = parseFloat(s.replace(/[$,%]/g, "").replace(/,/g, ""));
  return isNaN(v) ? null : v;
}

function parseInt2(s: string): number | null {
  if (!s || s === "#DIV/0!" || s.toUpperCase() === "NA" || s.toUpperCase() === "N/A") return null;
  const v = parseInt(s.replace(/[^0-9]/g, ""), 10);
  return isNaN(v) ? null : v;
}

// Strip common sheet name suffixes to normalize for tenant matching
function normalizeName(name: string): string {
  return name
    .replace(/\n/g, " ")
    .replace(/\s+Ad\s+Account\s*$/i, "")
    .replace(/\s+Ads\s*$/i, "")
    .replace(/\s+bnbs?\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export async function POST(req: NextRequest) {
  const isCron = req.headers.get("authorization") === `Bearer ${process.env.CRON_SECRET}`;
  const isDash  = req.headers.get("X-Dashboard-Session") === "1";
  if (!isCron && !isDash) return error("UNAUTHORIZED", "Unauthorized");

  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) return error("INTERNAL_ERROR", `Sheet fetch failed: HTTP ${res.status}`);
  const csv = await res.text();
  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

  const db = getServiceClient();
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name")
    .eq("is_active", true);

  // Build normalized name → tenantId map
  const tenantMap = new Map<string, string>();
  for (const t of tenants ?? []) {
    tenantMap.set(normalizeName(t.name), t.id);
  }

  // Resolve sheet client name → tenantId with fuzzy fallback
  function resolveTenant(sheetName: string): string | null {
    const norm = normalizeName(sheetName);
    if (tenantMap.has(norm)) return tenantMap.get(norm)!;
    // Try partial match
    for (const [k, v] of tenantMap) {
      if (norm.includes(k) || k.includes(norm)) return v;
    }
    return null;
  }

  type RoiRow = {
    tenant_id: string;
    campaign_type: string;
    month: string;
    spend: number | null;
    impressions: number | null;
    website_visits: number | null;
    followers_leads: number | null;
    cost_per_follower_lead: number | null;
    fb_bookings: number | null;
    fb_ads_revenue: number | null;
    fb_roas: number | null;
    ig_bio_leads: number | null;
    email_bookings: number | null;
    avg_booking_value: number | null;
    cost_per_booking: number | null;
    pct_booking_value_spend: number | null;
    ad_revenue: number | null;
    roas: number | null;
    blended_roas: number | null;
    total_direct_booking_revenue: number | null;
    recommended_action: string | null;
    synced_at: string;
  };

  // Month for this sync run = first day of the current calendar month
  const now = new Date().toISOString();
  const syncMonth = now.slice(0, 7) + "-01"; // e.g. "2026-06-01"

  // tenant_id+campaign_type → merged row (accumulate across Followers/New Leads/Retargeting sub-rows)
  const rowMap = new Map<string, RoiRow>();

  let currentTenantId: string | null = null;

  const CAMPAIGN_TYPES: Record<string, string> = {
    followers:   "followers",
    "new leads": "new_leads",
    retargeting: "retargeting",
  };

  // Sheet column layout (0-indexed):
  //  [0] Client name   [1] PMS received?  [2] Stats done?  [3] Campaign Type
  //  [4] Spend (total) [5] Spend (per-campaign)            [6] Impressions
  //  [7] Website visits [8] Followers/Leads  [9] Cost/follower
  //  [10] FB bookings  [11] FB ads revenue  [12] FB ROAS
  //  [13] IG bio leads [14] Email bookings  [15] Avg booking value
  //  [16] Cost/booking [17] % booking value spent [18] Ad revenue
  //  [19] ROAS  [20] Blended ROAS  [21] Total direct booking revenue
  //  [22] Recommended action
  // Skip header rows (rows 0 and 1)
  for (let i = 2; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 4) continue;

    const rawClient = cols[0]?.trim();
    const campaignTypeRaw = cols[3]?.trim().toLowerCase();

    // New client section whenever col[0] is non-empty
    if (rawClient) {
      currentTenantId = resolveTenant(rawClient);
    }

    if (!currentTenantId) continue;

    const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
    if (!campaignType) continue;

    const key = `${currentTenantId}|${campaignType}`;

    // col[5] = per-campaign spend; col[4] = total (only on first campaign row per client)
    const spend = parseMoney(cols[5]) ?? parseMoney(cols[4]);

    const row: RoiRow = {
      tenant_id: currentTenantId,
      campaign_type: campaignType,
      month: syncMonth,
      spend,
      impressions:                parseInt2(cols[6]),
      website_visits:             parseInt2(cols[7]),
      followers_leads:            parseInt2(cols[8]),
      cost_per_follower_lead:     parseMoney(cols[9]),
      fb_bookings:                parseInt2(cols[10]),
      fb_ads_revenue:             parseMoney(cols[11]),
      fb_roas:                    parseMoney(cols[12]),
      ig_bio_leads:               parseInt2(cols[13]),
      email_bookings:             parseInt2(cols[14]),
      avg_booking_value:          parseMoney(cols[15]),
      cost_per_booking:           parseMoney(cols[16]),
      pct_booking_value_spend:    parseMoney(cols[17]),
      ad_revenue:                 parseMoney(cols[18]),
      roas:                       parseMoney(cols[19]),
      blended_roas:               parseMoney(cols[20]),
      total_direct_booking_revenue: parseMoney(cols[21]),
      recommended_action:         cols[22]?.trim() || null,
      synced_at: now,
    };

    // Merge: if same type appears twice, keep non-null values from subsequent rows
    if (rowMap.has(key)) {
      const existing = rowMap.get(key)!;
      for (const [k, v] of Object.entries(row) as [keyof RoiRow, unknown][]) {
        if (v !== null && v !== undefined && (existing[k] === null || existing[k] === undefined)) {
          (existing as Record<string, unknown>)[k] = v;
        }
      }
    } else {
      rowMap.set(key, row);
    }
  }

  const rows = [...rowMap.values()];
  if (!rows.length) return error("INTERNAL_ERROR", "No rows parsed from sheet. Check column mapping.");

  // Upsert by (tenant_id, campaign_type, month) — preserves previous months, updates current
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dba = db as any;
  const { error: upsertErr } = await dba
    .from("ads_roi")
    .upsert(rows, { onConflict: "tenant_id,campaign_type,month" });
  if (upsertErr) return error("INTERNAL_ERROR", upsertErr.message);

  return ok({ upserted: rows.length, tenants: [...new Set(rows.map((r: RoiRow) => r.tenant_id))].length, month: syncMonth });
}
