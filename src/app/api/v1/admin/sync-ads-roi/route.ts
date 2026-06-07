import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

const SHEET_ID = "1zXHn-sj5R0ka4CFuc8T8sCv3d6brWmoeoQQsEakjgas";

// ── tab discovery ──────────────────────────────────────────────────────────

type TabInfo = { gid: string; title: string; monthKey: string };

const MONTH_NAMES: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function parseMonthKey(title: string): string | null {
  // Accept "January 2025", "Jan 2025", "January-2025", "1/2025", "01/2025", "2025-01", etc.
  const t = title.trim();

  // "Month Year" or "Month-Year"
  const nameYear = t.match(/^([A-Za-z]+)[\s\-]+(\d{4})$/);
  if (nameYear) {
    const m = MONTH_NAMES[nameYear[1].toLowerCase()];
    const y = parseInt(nameYear[2], 10);
    if (m && y >= 2020 && y <= 2030) return `${y}-${String(m).padStart(2, "0")}`;
  }

  // "MM/YYYY" or "M/YYYY"
  const slashFmt = t.match(/^(\d{1,2})\/(\d{4})$/);
  if (slashFmt) {
    const m = parseInt(slashFmt[1], 10);
    const y = parseInt(slashFmt[2], 10);
    if (m >= 1 && m <= 12 && y >= 2020 && y <= 2030) return `${y}-${String(m).padStart(2, "0")}`;
  }

  // "YYYY-MM"
  const isoFmt = t.match(/^(\d{4})-(\d{2})$/);
  if (isoFmt) {
    const y = parseInt(isoFmt[1], 10);
    const m = parseInt(isoFmt[2], 10);
    if (m >= 1 && m <= 12 && y >= 2020 && y <= 2030) return `${y}-${String(m).padStart(2, "0")}`;
  }

  return null;
}

/**
 * Fetch the spreadsheet HTML and extract all tab GIDs + titles.
 * Works for any public ("Anyone with the link can view") Google Sheet.
 */
async function discoverTabs(sheetId: string): Promise<TabInfo[]> {
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}`;
  const res = await fetch(url, {
    headers: {
      // Identify as a browser to avoid bot-redirect pages
      "User-Agent": "Mozilla/5.0 (compatible; HiddenGemSync/1.0)",
      "Accept": "text/html,application/xhtml+xml",
    },
    cache: "no-store",
  });

  if (!res.ok) throw new Error(`Sheet HTML fetch failed: HTTP ${res.status}`);
  const html = await res.text();

  const tabs: TabInfo[] = [];
  const seen = new Set<string>();

  // Pattern 1: JSON inside script tags — "sheetId":N,"title":"T"
  const re1 = /"sheetId"\s*:\s*(\d+)[^}]{0,200}?"title"\s*:\s*"([^"]+)"/g;
  for (const m of html.matchAll(re1)) {
    const gid = m[1], title = decodeHTMLEntities(m[2]);
    if (!seen.has(gid)) { seen.add(gid); tabs.push({ gid, title, monthKey: "" }); }
  }

  // Pattern 2: reversed order — "title":"T",...,"sheetId":N
  const re2 = /"title"\s*:\s*"([^"]+)"[^}]{0,200}?"sheetId"\s*:\s*(\d+)/g;
  for (const m of html.matchAll(re2)) {
    const gid = m[2], title = decodeHTMLEntities(m[1]);
    if (!seen.has(gid)) { seen.add(gid); tabs.push({ gid, title, monthKey: "" }); }
  }

  // Pattern 3: JSON-escaped strings — \\"sheetId\\":N,\\"title\\":\\"T\\"
  const re3 = /\\"sheetId\\":\s*(\d+)[^"]{0,200}?\\"title\\":\s*\\"([^\\"]+)\\"/g;
  for (const m of html.matchAll(re3)) {
    const gid = m[1], title = decodeHTMLEntities(m[2]);
    if (!seen.has(gid)) { seen.add(gid); tabs.push({ gid, title, monthKey: "" }); }
  }

  // Pattern 4: tab anchor links — href="#gid=N" or data-id="N">Title<
  const re4 = /(?:href=["']#gid=|data-id=["'])(\d+)["'][^>]*>([^<]{2,60})</g;
  for (const m of html.matchAll(re4)) {
    const gid = m[1], title = decodeHTMLEntities(m[2].trim());
    if (!seen.has(gid)) { seen.add(gid); tabs.push({ gid, title, monthKey: "" }); }
  }

  // Resolve month keys
  return tabs
    .map(t => ({ ...t, monthKey: parseMonthKey(t.title) ?? "" }))
    .filter(t => t.monthKey !== "");
}

function decodeHTMLEntities(s: string): string {
  return s
    .replace(/\\u003d/gi, "=")
    .replace(/\\u0026/gi, "&")
    .replace(/\\n/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

// ── CSV parsing ────────────────────────────────────────────────────────────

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

// ── row type ───────────────────────────────────────────────────────────────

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

const CAMPAIGN_TYPES: Record<string, string> = {
  followers: "followers",
  "new leads": "new_leads",
  retargeting: "retargeting",
};

// ── parse one tab's CSV into RoiRows ───────────────────────────────────────

function parseTabCSV(csv: string, monthKey: string, tenantMap: Map<string, string>, syncedAt: string): RoiRow[] {
  const lines = csv.split("\n").map(l => l.replace(/\r$/, ""));
  const rowMap = new Map<string, RoiRow>();
  const month = `${monthKey}-01`; // "YYYY-MM-01"

  let currentTenantId: string | null = null;

  function resolveTenant(sheetName: string): string | null {
    const norm = normalizeName(sheetName);
    if (tenantMap.has(norm)) return tenantMap.get(norm)!;
    for (const [k, v] of tenantMap) {
      if (norm.includes(k) || k.includes(norm)) return v;
    }
    return null;
  }

  for (let i = 2; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 4) continue;

    const rawClient = cols[0]?.trim();
    const campaignTypeRaw = cols[3]?.trim().toLowerCase();

    if (rawClient) currentTenantId = resolveTenant(rawClient);
    if (!currentTenantId) continue;

    const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
    if (!campaignType) continue;

    const key = `${currentTenantId}|${campaignType}`;
    const spend = parseMoney(cols[5]) ?? parseMoney(cols[4]);

    const row: RoiRow = {
      tenant_id: currentTenantId,
      campaign_type: campaignType,
      month,
      spend,
      impressions:                  parseInt2(cols[6]),
      website_visits:               parseInt2(cols[7]),
      followers_leads:              parseInt2(cols[8]),
      cost_per_follower_lead:       parseMoney(cols[9]),
      fb_bookings:                  parseInt2(cols[10]),
      fb_ads_revenue:               parseMoney(cols[11]),
      fb_roas:                      parseMoney(cols[12]),
      ig_bio_leads:                 parseInt2(cols[13]),
      email_bookings:               parseInt2(cols[14]),
      avg_booking_value:            parseMoney(cols[15]),
      cost_per_booking:             parseMoney(cols[16]),
      pct_booking_value_spend:      parseMoney(cols[17]),
      ad_revenue:                   parseMoney(cols[18]),
      roas:                         parseMoney(cols[19]),
      blended_roas:                 parseMoney(cols[20]),
      total_direct_booking_revenue: parseMoney(cols[21]),
      recommended_action:           cols[22]?.trim() || null,
      synced_at: syncedAt,
    };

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

  return [...rowMap.values()];
}

// ── route handler ──────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const isCron = req.headers.get("authorization") === `Bearer ${process.env.CRON_SECRET}`;
  const isDash  = req.headers.get("X-Dashboard-Session") === "1";
  if (!isCron && !isDash) return error("UNAUTHORIZED", "Unauthorized");

  const db = getServiceClient();
  const { data: tenants } = await db.from("tenants").select("id, name").eq("is_active", true);

  const tenantMap = new Map<string, string>();
  for (const t of tenants ?? []) tenantMap.set(normalizeName(t.name), t.id);

  const syncedAt = new Date().toISOString();

  // ── discover monthly tabs ──────────────────────────────────────────────

  let tabs: TabInfo[] = [];
  try {
    tabs = await discoverTabs(SHEET_ID);
  } catch (e) {
    console.warn("[sync-ads-roi] Tab discovery failed, falling back to current month:", e);
  }

  // If discovery failed or returned nothing, fall back to the known tab
  if (!tabs.length) {
    const currentMonthKey = syncedAt.slice(0, 7); // "YYYY-MM"
    tabs = [{ gid: "199779058", title: "Current Month", monthKey: currentMonthKey }];
  }

  // ── fetch and parse each tab ───────────────────────────────────────────

  const allRows: RoiRow[] = [];
  const results: { tab: string; month: string; rows: number }[] = [];
  const errors: string[] = [];

  await Promise.all(
    tabs.map(async (tab) => {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${tab.gid}`;
      try {
        const res = await fetch(csvUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const csv = await res.text();
        const rows = parseTabCSV(csv, tab.monthKey, tenantMap, syncedAt);
        if (rows.length > 0) {
          allRows.push(...rows);
          results.push({ tab: tab.title, month: tab.monthKey, rows: rows.length });
        }
      } catch (e) {
        errors.push(`${tab.title}: ${e instanceof Error ? e.message : String(e)}`);
      }
    })
  );

  if (!allRows.length) {
    return error("INTERNAL_ERROR", `No rows parsed from any tab.${errors.length ? " Errors: " + errors.join("; ") : ""}`);
  }

  // ── upsert all rows ────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dba = db as any;
  const BATCH = 100;
  for (let i = 0; i < allRows.length; i += BATCH) {
    const { error: upsertErr } = await dba
      .from("ads_roi")
      .upsert(allRows.slice(i, i + BATCH), { onConflict: "tenant_id,campaign_type,month" });
    if (upsertErr) return error("INTERNAL_ERROR", upsertErr.message);
  }

  return ok({
    upserted: allRows.length,
    tabs: results,
    ...(errors.length ? { warnings: errors } : {}),
  });
}
