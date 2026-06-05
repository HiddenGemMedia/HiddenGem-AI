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

  const now = new Date().toISOString();
  // tenant_id+campaign_type → merged row (accumulate across Followers/New Leads/Retargeting sub-rows)
  const rowMap = new Map<string, RoiRow>();

  let currentTenantId: string | null = null;

  const CAMPAIGN_TYPES: Record<string, string> = {
    followers:  "followers",
    "new leads": "new_leads",
    retargeting: "retargeting",
  };

  // Skip header rows (rows 0 and 1)
  for (let i = 2; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 5) continue;

    const rawClient = cols[0]?.trim();
    const campaignTypeRaw = cols[4]?.trim().toLowerCase();

    // New client section: col[0] is non-empty (client name appears on first row
    // of each section, even when there's also a campaign type on that same row)
    if (rawClient) {
      currentTenantId = resolveTenant(rawClient);
    }

    if (!currentTenantId) continue;

    const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
    if (!campaignType) continue;

    const key = `${currentTenantId}|${campaignType}`;

    // col[6] = per-campaign spend; col[5] = total (only on first row)
    const spend = parseMoney(cols[6]) ?? parseMoney(cols[5]);

    const row: RoiRow = {
      tenant_id: currentTenantId,
      campaign_type: campaignType,
      spend,
      impressions:                parseInt2(cols[7]),
      website_visits:             parseInt2(cols[8]),
      followers_leads:            parseInt2(cols[9]),
      cost_per_follower_lead:     parseMoney(cols[10]),
      fb_bookings:                parseInt2(cols[11]),
      fb_ads_revenue:             parseMoney(cols[12]),
      fb_roas:                    parseMoney(cols[13]),
      ig_bio_leads:               parseInt2(cols[14]),
      email_bookings:             parseInt2(cols[15]),
      avg_booking_value:          parseMoney(cols[16]),
      cost_per_booking:           parseMoney(cols[17]),
      pct_booking_value_spend:    parseMoney(cols[18]),
      ad_revenue:                 parseMoney(cols[19]),
      roas:                       parseMoney(cols[20]),
      blended_roas:               parseMoney(cols[21]),
      total_direct_booking_revenue: parseMoney(cols[22]),
      recommended_action:         cols[23]?.trim() || null,
      synced_at: now,
    };

    // Merge: if same type appears twice, keep non-null values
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

  // Delete all existing ads_roi rows for affected tenants, then insert fresh
  const tenantIds = [...new Set(rows.map((r) => r.tenant_id))];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dba = db as any;
  const { error: delErr } = await dba.from("ads_roi").delete().in("tenant_id", tenantIds);
  if (delErr) return error("INTERNAL_ERROR", delErr.message);

  const { error: insErr } = await dba.from("ads_roi").insert(rows);
  if (insErr) return error("INTERNAL_ERROR", insErr.message);

  return ok({ inserted: rows.length, tenants: tenantIds.length });
}
