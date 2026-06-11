import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

// Loops over many clients/sheet tabs - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "1zXHn-sj5R0ka4CFuc8T8sCv3d6brWmoeoQQsEakjgas";

// ── tab discovery ──────────────────────────────────────────────────────────

type TabInfo = { gid: string; title: string; monthKey: string };

// Full + abbreviated month name → month number
const MONTH_NAMES: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

function parseMonthKey(rawTitle: string): string | null {
  // Strip common prefixes/suffixes before attempting to parse a month
  let t = rawTitle.trim()
    .replace(/^ROI\s*[-–]+\s*/i, "")        // "ROI - Dec 2025" → "Dec 2025"
    .replace(/^Updated\s*[-–]+\s*/i, "")     // "Updated - April 2026" → "April 2026"
    .replace(/\s*\(.*\)\s*$/, "")            // "April 2026 (notes)" → "April 2026"
    .replace(/\s*-\s*Data Sheet\s*$/i, "")   // "Nov - Data Sheet" → "Nov"
    .trim();

  // "MonthName Year" - full or abbreviated
  const nameYear = t.match(/^([A-Za-z]+)[.\s-]+(\d{4})$/);
  if (nameYear) {
    const num = MONTH_NAMES[nameYear[1].toLowerCase()];
    const y = parseInt(nameYear[2], 10);
    if (num && y >= 2020 && y <= 2030) return `${y}-${String(num).padStart(2, "0")}`;
  }

  // "MM/YYYY" or "M/YYYY"
  const slashFmt = t.match(/^(\d{1,2})\/(\d{4})$/);
  if (slashFmt) {
    const m = parseInt(slashFmt[1], 10), y = parseInt(slashFmt[2], 10);
    if (m >= 1 && m <= 12 && y >= 2020 && y <= 2030) return `${y}-${String(m).padStart(2, "0")}`;
  }

  // "YYYY-MM"
  const isoFmt = t.match(/^(\d{4})-(\d{2})$/);
  if (isoFmt) {
    const y = parseInt(isoFmt[1], 10), m = parseInt(isoFmt[2], 10);
    if (m >= 1 && m <= 12 && y >= 2020 && y <= 2030) return `${y}-${String(m).padStart(2, "0")}`;
  }

  return null;
}

/**
 * Fetch the spreadsheet HTML and extract all tab GIDs + titles.
 * Tested against the Ads ROI sheet HTML format.
 *
 * The HTML embeds a JSON list of tabs as: [index,0,\"GID\",[{...
 * and separately renders <div class="docs-sheet-tab-caption">Title</div>
 * Both lists are in the same order, so we zip them by position.
 */
async function discoverTabs(sheetId: string): Promise<TabInfo[]> {
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; HiddenGemSync/1.0)",
      "Accept": "text/html,application/xhtml+xml",
    },
    cache: "no-store",
  });

  if (!res.ok) throw new Error(`Sheet HTML fetch failed: HTTP ${res.status}`);
  const html = await res.text();

  // Step 1: extract ordered GIDs from embedded JSON
  // Pattern: [index,0,\"GID\"  - the \" is a literal backslash+quote in the HTML
  const gidByIndex = new Map<number, string>();
  const gidRe = /\[(\d+),0,\\"(\d+)\\"/g;
  for (const m of html.matchAll(gidRe)) {
    const idx = parseInt(m[1], 10);
    if (!gidByIndex.has(idx)) gidByIndex.set(idx, m[2]);
  }

  // Step 2: extract ordered tab captions from rendered HTML
  const captions: string[] = [];
  const captionRe = /docs-sheet-tab-caption">([^<]+)</g;
  for (const m of html.matchAll(captionRe)) {
    captions.push(decodeHTMLEntities(m[1].trim()));
  }

  // Step 3: zip by position - first tab per (gid, monthKey) wins
  const tabs: TabInfo[] = [];
  const seenGid = new Set<string>();
  const seenMonth = new Set<string>();

  captions.forEach((title, idx) => {
    const gid = gidByIndex.get(idx);
    if (!gid || seenGid.has(gid)) return;
    seenGid.add(gid);
    const monthKey = parseMonthKey(title) ?? "";
    if (!monthKey || seenMonth.has(monthKey)) return;
    seenMonth.add(monthKey);
    tabs.push({ gid, title, monthKey });
  });

  // Fallback patterns if the primary approach finds nothing
  if (!tabs.length) {
    const seen2 = new Set<string>();

    // Fallback A: "sheetId":N,"title":"T"
    const re1 = /"sheetId"\s*:\s*(\d+)[^}]{0,200}?"title"\s*:\s*"([^"]+)"/g;
    for (const m of html.matchAll(re1)) {
      const gid = m[1], title = decodeHTMLEntities(m[2]);
      if (!seen2.has(gid)) { seen2.add(gid); tabs.push({ gid, title, monthKey: parseMonthKey(title) ?? "" }); }
    }

    // Fallback B: href="#gid=N">Title<
    const re4 = /(?:href=["']#gid=|data-id=["'])(\d+)["'][^>]*>([^<]{2,60})</g;
    for (const m of html.matchAll(re4)) {
      const gid = m[1], title = decodeHTMLEntities(m[2].trim());
      if (!seen2.has(gid)) { seen2.add(gid); tabs.push({ gid, title, monthKey: parseMonthKey(title) ?? "" }); }
    }
  }

  return tabs.filter(t => t.monthKey !== "");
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

// Parse the WHOLE document quote-aware, never line-by-line: client-name cells
// in the sheet contain embedded newlines, and splitting on \n first shatters
// those records (which silently dropped every client whose name cell had one).
function parseCSV(csv: string): string[][] {
  const records: string[][] = [];
  let fields: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (inQuote && csv[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === "," && !inQuote) {
      fields.push(cur.trim());
      cur = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuote) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      fields.push(cur.trim());
      records.push(fields);
      fields = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  records.push(fields);
  return records;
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
    .replace(/\s+Ad\s+Account(\s+\d+(\.\d+)?)?\s*$/i, "")
    .replace(/\s*-\s*Ad\s+Account.*$/i, "")
    .replace(/\s+Ads?\s*$/i, "")
    .replace(/\s+bnbs?\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// Sheet client names that don't resemble the tenant name at all.
const NAME_ALIASES: Record<string, string> = {
  "roundhouse residences": "roundhouse resort & spa",
};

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
  lead: "new_leads",
  "cold lead": "new_leads",
  retargeting: "retargeting",
  retarget: "retargeting",
};

// ── schema detection ───────────────────────────────────────────────────────

type TabSchema = "standard" | "legacyA" | "legacyB";

function detectSchema(records: string[][]): TabSchema {
  // Standard: header row (row 1) contains "Campaign Type"
  for (let i = 0; i <= 1 && i < records.length; i++) {
    if (records[i].some(c => c.trim().toLowerCase() === "campaign type")) {
      return "standard";
    }
  }
  // Legacy: no "Campaign Type" column; client at col[0], campaign type at col[1]
  // Legacy A: col[3] = "Impressions"
  // Legacy B: col[3] = "Leads/Visitors" / "CPL" / etc.
  const h = records[0] ?? [];
  if (h[3]?.trim().toLowerCase() === "impressions") return "legacyA";
  return "legacyB";
}

// ── parse one tab's CSV into RoiRows ───────────────────────────────────────

function parseTabCSV(csv: string, monthKey: string, tenantMap: Map<string, string>, syncedAt: string): RoiRow[] {
  const records = parseCSV(csv);
  const rowMap = new Map<string, RoiRow>();
  const month = `${monthKey}-01`;

  const schema = detectSchema(records);

  // Standard: detect column offset by finding "Campaign Type" in header row (row 1)
  let colOffset = 0;
  if (schema === "standard" && records[1]) {
    const headerCols = records[1];
    for (let c = 0; c < headerCols.length; c++) {
      if (headerCols[c].trim().toLowerCase() === "campaign type") {
        colOffset = c - 3;
        break;
      }
    }
  }
  const C = (base: number) => base + colOffset;

  let currentTenantId: string | null = null;

  function resolveTenant(sheetName: string): string | null {
    const norm = normalizeName(sheetName);
    const alias = NAME_ALIASES[norm];
    if (alias && tenantMap.has(alias)) return tenantMap.get(alias)!;
    if (tenantMap.has(norm)) return tenantMap.get(norm)!;
    const squished = norm.replace(/\s+/g, "");
    for (const [k, v] of tenantMap) {
      if (norm.includes(k) || k.includes(norm)) return v;
      // "stay luxe" vs "stayluxe" - spacing-insensitive exact match
      if (squished === k.replace(/\s+/g, "")) return v;
    }
    return null;
  }

  // Legacy: client at col[0], campaign type at col[1], data from col[2]
  // Start at row 1 (legacyB has data immediately after header; legacyA has a blank row 1)
  if (schema === "legacyA" || schema === "legacyB") {
    const dataStart = schema === "legacyA" ? 2 : 1;
    for (let i = dataStart; i < records.length; i++) {
      const cols = records[i];
      const rawClient = cols[0]?.trim();
      const campaignTypeRaw = cols[1]?.trim().toLowerCase();

      if (rawClient) currentTenantId = resolveTenant(rawClient);
      if (!currentTenantId) continue;

      const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
      if (!campaignType) continue;

      const key = `${currentTenantId}|${campaignType}`;
      let row: RoiRow;

      if (schema === "legacyA") {
        // col[2]=Spend, [3]=Impressions, [4]=Website Visits, [5]=CostPerVisit,
        // [6]=Leads/Followers, [7]=Cost/Lead, [8]=EmailBookings, [9]=FBBookings,
        // [10]=Cost/Booking, [11]=AvgBookingValue, [12]=Revenue, [13]=ROAS, [14]=Notes
        row = {
          tenant_id: currentTenantId, campaign_type: campaignType, month,
          spend:                        parseMoney(cols[2]),
          impressions:                  parseInt2(cols[3]),
          website_visits:               parseInt2(cols[4]),
          followers_leads:              parseInt2(cols[6]),
          cost_per_follower_lead:       parseMoney(cols[7]),
          email_bookings:               parseInt2(cols[8]),
          fb_bookings:                  parseInt2(cols[9]),
          cost_per_booking:             parseMoney(cols[10]),
          avg_booking_value:            parseMoney(cols[11]),
          ad_revenue:                   parseMoney(cols[12]),
          roas:                         parseMoney(cols[13]),
          blended_roas:                 parseMoney(cols[13]),
          total_direct_booking_revenue: parseMoney(cols[12]),
          recommended_action:           cols[14]?.trim() || null,
          fb_ads_revenue: null, fb_roas: null, ig_bio_leads: null,
          pct_booking_value_spend: null, synced_at: syncedAt,
        };
      } else {
        // legacyB: col[2]=Spend, [3]=Leads/Visitors, [4]=CPL, [5]=Bookings,
        // [6]=Cost/Booking, [7]=Revenue, [8]=ROAS, [9]=OverallROAS, [10]=Notes
        row = {
          tenant_id: currentTenantId, campaign_type: campaignType, month,
          spend:                        parseMoney(cols[2]),
          followers_leads:              parseInt2(cols[3]),
          cost_per_follower_lead:       parseMoney(cols[4]),
          email_bookings:               parseInt2(cols[5]),
          cost_per_booking:             parseMoney(cols[6]),
          ad_revenue:                   parseMoney(cols[7]),
          roas:                         parseMoney(cols[8]),
          blended_roas:                 parseMoney(cols[9]),
          total_direct_booking_revenue: parseMoney(cols[7]),
          recommended_action:           cols[10]?.trim() || null,
          impressions: null, website_visits: null, fb_bookings: null,
          fb_ads_revenue: null, fb_roas: null, ig_bio_leads: null,
          avg_booking_value: null, pct_booking_value_spend: null, synced_at: syncedAt,
        };
      }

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

  // Standard format
  for (let i = 2; i < records.length; i++) {
    const cols = records[i];
    if (cols.length < 4) continue;

    const rawClient = cols[0]?.trim();
    const campaignTypeRaw = cols[C(3)]?.trim().toLowerCase();

    if (rawClient) currentTenantId = resolveTenant(rawClient);
    if (!currentTenantId) continue;

    const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
    if (!campaignType) continue;

    const key = `${currentTenantId}|${campaignType}`;
    const spend = parseMoney(cols[C(5)]) ?? parseMoney(cols[C(4)]);

    const row: RoiRow = {
      tenant_id: currentTenantId,
      campaign_type: campaignType,
      month,
      spend,
      impressions:                  parseInt2(cols[C(6)]),
      website_visits:               parseInt2(cols[C(7)]),
      followers_leads:              parseInt2(cols[C(8)]),
      cost_per_follower_lead:       parseMoney(cols[C(9)]),
      fb_bookings:                  parseInt2(cols[C(10)]),
      fb_ads_revenue:               parseMoney(cols[C(11)]),
      fb_roas:                      parseMoney(cols[C(12)]),
      ig_bio_leads:                 parseInt2(cols[C(13)]),
      email_bookings:               parseInt2(cols[C(14)]),
      avg_booking_value:            parseMoney(cols[C(15)]),
      cost_per_booking:             parseMoney(cols[C(16)]),
      pct_booking_value_spend:      parseMoney(cols[C(17)]),
      ad_revenue:                   parseMoney(cols[C(18)]),
      roas:                         parseMoney(cols[C(19)]),
      blended_roas:                 parseMoney(cols[C(20)]),
      total_direct_booking_revenue: parseMoney(cols[C(21)]),
      recommended_action:           cols[C(22)]?.trim() || null,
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
  const isCron  = req.headers.get("authorization") === `Bearer ${process.env.CRON_SECRET}`;
  const isAdmin = !!process.env.ADMIN_SECRET && req.headers.get("X-Admin-Secret") === process.env.ADMIN_SECRET;
  const isDash  = req.headers.get("X-Dashboard-Session") === "1";
  if (!isCron && !isAdmin && !isDash) return error("UNAUTHORIZED", "Unauthorized");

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

  // No discovered tabs -> abort. The old fallback synced a hardcoded tab
  // labeled as the CURRENT month, which fabricated a "June" that was really
  // May's data whenever discovery hiccuped. Failing loudly beats bad data.
  if (!tabs.length) {
    return error("INTERNAL_ERROR", "Tab discovery found no monthly tabs - aborting so data isn't mislabeled.");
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
