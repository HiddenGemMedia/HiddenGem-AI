import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { GENERATED_MONTHS_FROM, GENERATOR_ENABLED } from "@/lib/roi/generate";
import { invalidateDataCache, leaderboardCacheKey } from "@/lib/data-cache";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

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
  const res = await fetch(url, withDeadline({
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; HiddenGemSync/1.0)",
      "Accept": "text/html,application/xhtml+xml",
    },
    cache: "no-store",
  }, NET_TIMEOUT.bulk));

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
  // Parse as float then round - stripping non-digits turned "8.00" into 800
  const v = parseFloat(s.replace(/[$,%]/g, ""));
  return isNaN(v) ? null : Math.round(v);
}

function normalizeName(name: string): string {
  return name
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // accent-insensitive
    .replace(/\n/g, " ")
    .replace(/['’]/g, "")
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
  "starlight hotsprings": "starlight haven hot springs",
  "starlight weiss lake": "starlight haven weiss lake",
  "greensprings": "green springs inn",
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

// Every numeric metric on a RoiRow - used to drop placeholder rows where the
// client/campaign-type labels exist but every metric cell is blank.
const METRIC_FIELDS: (keyof RoiRow)[] = [
  "spend", "impressions", "website_visits", "followers_leads", "cost_per_follower_lead",
  "fb_bookings", "fb_ads_revenue", "fb_roas", "ig_bio_leads", "email_bookings",
  "avg_booking_value", "cost_per_booking", "pct_booking_value_spend",
  "ad_revenue", "roas", "blended_roas", "total_direct_booking_revenue",
];

// Ceilings for fields where sheet data-entry slips produce impossible values
// (e.g. revenue typed into a ROAS column). Values beyond these are nulled out
// and surfaced as sync warnings instead of being served to the dashboard.
const SANITY_LIMITS: Partial<Record<keyof RoiRow, number>> = {
  fb_roas: 1000,
  roas: 1000,
  blended_roas: 1000,
  fb_bookings: 10000,
  email_bookings: 10000,
  pct_booking_value_spend: 1000,
};

// ── schema detection ───────────────────────────────────────────────────────

type TabSchema =
  | { kind: "standard"; headerRow: number }
  | { kind: "legacyA" }
  | { kind: "legacyB" };

function detectSchema(records: string[][]): TabSchema {
  // Standard: a row near the top contains "Campaign Type". The header row index
  // varies per tab (row 0, or row 1 below a banner row) - record where it is,
  // since data starts on the very next row.
  for (let i = 0; i <= 2 && i < records.length; i++) {
    if (records[i].some(c => c.trim().toLowerCase() === "campaign type")) {
      return { kind: "standard", headerRow: i };
    }
  }
  // Legacy: no "Campaign Type" column; client at col[0], campaign type at col[1]
  // Legacy A: col[3] = "Impressions"
  // Legacy B: col[3] = "Leads/Visitors" / "CPL" / etc.
  const h = records[0] ?? [];
  if (h[3]?.trim().toLowerCase() === "impressions") return { kind: "legacyA" };
  return { kind: "legacyB" };
}

// ── parse one tab's CSV into RoiRows ───────────────────────────────────────

type ParsedTab = { rows: RoiRow[]; warnings: string[] };

function parseTabCSV(csv: string, monthKey: string, tenantMap: Map<string, string>, syncedAt: string): ParsedTab {
  const records = parseCSV(csv);
  const rowMap = new Map<string, RoiRow>();
  const month = `${monthKey}-01`;

  const schema = detectSchema(records);

  let currentTenantId: string | null = null;
  let currentClientName: string | null = null;
  const unmatchedClients = new Set<string>();
  const clientNameByTenant = new Map<string, string>();

  function finalize(): ParsedTab {
    const rows = [...rowMap.values()];
    const warnings: string[] = [];
    if (unmatchedClients.size) {
      warnings.push(`skipped unmatched client name(s): ${[...unmatchedClients].join(", ")}`);
    }
    for (const row of rows) {
      for (const [field, limit] of Object.entries(SANITY_LIMITS) as [keyof RoiRow, number][]) {
        const v = row[field];
        if (typeof v === "number" && Math.abs(v) > limit) {
          const client = clientNameByTenant.get(row.tenant_id) ?? row.tenant_id;
          warnings.push(`${client} ${row.campaign_type}: ${field}=${v} fails sanity check (likely a sheet typo) - stored as null`);
          (row as Record<string, unknown>)[field] = null;
        }
      }
    }
    // Skip placeholder rows where every metric cell is blank instead of
    // upserting all-NULL noise. A recommended_action note counts as content.
    const kept = rows.filter(
      r => r.recommended_action != null || METRIC_FIELDS.some(f => r[f] != null)
    );
    if (kept.length < rows.length) {
      warnings.push(`skipped ${rows.length - kept.length} empty row(s) where every metric cell is blank`);
    }
    return { rows: kept, warnings };
  }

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
  if (schema.kind === "legacyA" || schema.kind === "legacyB") {
    const dataStart = schema.kind === "legacyA" ? 2 : 1;
    for (let i = dataStart; i < records.length; i++) {
      const cols = records[i];
      const rawClient = cols[0]?.trim();
      const campaignTypeRaw = cols[1]?.trim().toLowerCase();

      if (rawClient) {
        currentClientName = rawClient.replace(/\s+/g, " ");
        currentTenantId = resolveTenant(rawClient);
        if (currentTenantId) clientNameByTenant.set(currentTenantId, currentClientName);
      }
      const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
      if (!currentTenantId) {
        // A recognizable data row under an unresolved client name = silent drop
        if (campaignType && currentClientName) unmatchedClients.add(currentClientName);
        continue;
      }
      if (!campaignType) continue;

      const key = `${currentTenantId}|${campaignType}`;
      let row: RoiRow;

      if (schema.kind === "legacyA") {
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
    return finalize();
  }

  // Standard format: column layouts drift between monthly tabs (different
  // column orders, header at row 0 or row 1, optional unlabeled per-campaign
  // spend sub-column), so resolve every field by header name - fixed offsets
  // stored Impressions as spend and Cost/Booking as ig_bio_leads on old tabs.
  const headerRow = records[schema.headerRow] ?? [];
  const headers = headerRow.map(h =>
    h.trim().toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ")
  );

  const findCol = (match: (h: string) => boolean): number => {
    for (let c = 0; c < headers.length; c++) {
      if (headers[c] && match(headers[c])) return c;
    }
    return -1;
  };
  const firstCol = (...names: string[]): number => findCol(h => names.includes(h));

  const campaignTypeCol = firstCol("campaign type");
  const spendCol        = firstCol("spend");
  // Newer tabs pair "Spend" (monthly total) with an unlabeled per-campaign
  // spend sub-column directly to its right - prefer the per-campaign value.
  // Older tabs have a single labeled Spend column and no sub-column.
  const spendSubCol     = spendCol >= 0 && spendCol + 1 < headerRow.length && headers[spendCol + 1] === ""
    ? spendCol + 1
    : -1;
  const impressionsCol  = firstCol("impressions");
  const visitsCol       = findCol(h => h.startsWith("profile/website visits"));
  const followersCol    = firstCol("followers/leads", "leads/followers", "followers");
  const costPerLeadCol  = findCol(h => h.startsWith("cost per follower") || h.startsWith("cost per lead"));
  const fbBookingsCol   = findCol(h => h.startsWith("bookings (facebook"));
  const fbAdsRevCol     = findCol(h => h.startsWith("ads rev"));
  const igBioLeadsCol   = firstCol("instagram bio leads");
  const emailBookCol    = findCol(h => h.startsWith("bookings (email"));
  const avgBookValCol   = findCol(h => h.startsWith("avg") && h.includes("booking value"));
  const costPerBookCol  = firstCol("cost per booking", "cost/booking");
  const pctSpendCol     = findCol(h => h.startsWith("% of avg booking value"));
  let adRevenueCol      = firstCol("ad revenue");
  if (adRevenueCol < 0) adRevenueCol = firstCol("revenue");
  // Up to three ROAS columns exist (after FB ads revenue, after ad revenue,
  // and blended) - anchor each to the column it follows.
  const fbRoasCol = fbAdsRevCol >= 0 && headers[fbAdsRevCol + 1] === "roas" ? fbAdsRevCol + 1 : -1;
  let roasCol = adRevenueCol >= 0 && headers[adRevenueCol + 1] === "roas" ? adRevenueCol + 1 : -1;
  if (roasCol < 0) {
    for (let c = headers.length - 1; c >= 0; c--) {
      if (headers[c] === "roas" && c !== fbRoasCol) { roasCol = c; break; }
    }
  }
  const blendedRoasCol  = firstCol("blended roas");
  const totalRevCol     = firstCol("total direct booking revenue");
  let actionCol = -1;
  for (const name of ["recommended action", "comments", "notes"]) {
    actionCol = firstCol(name);
    if (actionCol >= 0) break;
  }

  const cell = (cols: string[], c: number): string => (c >= 0 ? cols[c] ?? "" : "");

  for (let i = schema.headerRow + 1; i < records.length; i++) {
    const cols = records[i];
    if (cols.length < 4) continue;

    const rawClient = cols[0]?.trim();
    const campaignTypeRaw = cell(cols, campaignTypeCol).trim().toLowerCase();

    if (rawClient) {
      currentClientName = rawClient.replace(/\s+/g, " ");
      currentTenantId = resolveTenant(rawClient);
      if (currentTenantId) clientNameByTenant.set(currentTenantId, currentClientName);
    }
    const campaignType = CAMPAIGN_TYPES[campaignTypeRaw];
    if (!currentTenantId) {
      // A recognizable data row under an unresolved client name = silent drop
      if (campaignType && currentClientName) unmatchedClients.add(currentClientName);
      continue;
    }
    if (!campaignType) continue;

    const key = `${currentTenantId}|${campaignType}`;
    const spend = spendSubCol >= 0
      ? parseMoney(cell(cols, spendSubCol)) ?? parseMoney(cell(cols, spendCol))
      : parseMoney(cell(cols, spendCol));

    const row: RoiRow = {
      tenant_id: currentTenantId,
      campaign_type: campaignType,
      month,
      spend,
      impressions:                  parseInt2(cell(cols, impressionsCol)),
      website_visits:               parseInt2(cell(cols, visitsCol)),
      followers_leads:              parseInt2(cell(cols, followersCol)),
      cost_per_follower_lead:       parseMoney(cell(cols, costPerLeadCol)),
      fb_bookings:                  parseInt2(cell(cols, fbBookingsCol)),
      fb_ads_revenue:               parseMoney(cell(cols, fbAdsRevCol)),
      fb_roas:                      parseMoney(cell(cols, fbRoasCol)),
      ig_bio_leads:                 parseInt2(cell(cols, igBioLeadsCol)),
      email_bookings:               parseInt2(cell(cols, emailBookCol)),
      avg_booking_value:            parseMoney(cell(cols, avgBookValCol)),
      cost_per_booking:             parseMoney(cell(cols, costPerBookCol)),
      pct_booking_value_spend:      parseMoney(cell(cols, pctSpendCol)),
      ad_revenue:                   parseMoney(cell(cols, adRevenueCol)),
      roas:                         parseMoney(cell(cols, roasCol)),
      blended_roas:                 parseMoney(cell(cols, blendedRoasCol)),
      total_direct_booking_revenue: parseMoney(cell(cols, totalRevCol)),
      recommended_action:           cell(cols, actionCol).trim() || null,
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

  return finalize();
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
  const results: { tab: string; month: string; rows: number; skipped?: string }[] = [];
  const errors: string[] = [];

  await Promise.all(
    tabs.map(async (tab) => {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${tab.gid}`;
      try {
        const res = await fetch(csvUrl, withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const csv = await res.text();
        const { rows, warnings } = parseTabCSV(csv, tab.monthKey, tenantMap, syncedAt);
        for (const w of warnings) errors.push(`${tab.title}: ${w}`);
        if (rows.length > 0) {
          allRows.push(...rows);
          results.push({ tab: tab.title, month: tab.monthKey, rows: rows.length });
        } else {
          errors.push(`${tab.title}: parsed 0 rows`);
        }
      } catch (e) {
        errors.push(`${tab.title}: ${e instanceof Error ? e.message : String(e)}`);
      }
    })
  );

  if (!allRows.length) {
    return error("INTERNAL_ERROR", `No rows parsed from any tab.${errors.length ? " Errors: " + errors.join("; ") : ""}`);
  }

  // ── cede generator-owned rows ──────────────────────────────────────────
  // Months >= GENERATED_MONTHS_FROM for tenants with LIVE connections (Meta
  // ad account or active PMS) are computed by cron/roi-generate from real
  // data - the manual sheet must not overwrite them. Sheet rows for tenants
  // WITHOUT live connections still flow through for any month: the sheet is
  // their only data source.
  const [{ data: metaTenants }, { data: pmsTenants }] = await Promise.all([
    db.from("meta_client_assignments").select("tenant_id").eq("is_active", true).not("ad_account_id", "is", null),
    db.from("pms_connections").select("tenant_id").eq("is_active", true),
  ]);
  const liveTenants = new Set([
    ...(metaTenants ?? []).map((t) => t.tenant_id),
    ...(pmsTenants ?? []).map((t) => t.tenant_id),
  ]);
  const beforeCede = allRows.length;
  const rowsToUpsert = allRows.filter(
    // When the generator is disabled the sheet owns every month, so cede nothing.
    (r) => !(GENERATOR_ENABLED && String(r.month) >= GENERATED_MONTHS_FROM && liveTenants.has(r.tenant_id))
  );
  const ceded = beforeCede - rowsToUpsert.length;

  // ── upsert all rows ────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dba = db as any;
  const BATCH = 100;
  for (let i = 0; i < rowsToUpsert.length; i += BATCH) {
    const { error: upsertErr } = await dba
      .from("ads_roi")
      .upsert(rowsToUpsert.slice(i, i + BATCH), { onConflict: "tenant_id,campaign_type,month" });
    if (upsertErr) return error("INTERNAL_ERROR", upsertErr.message);
  }
  if (ceded > 0) console.log(`[sync-ads-roi] ceded ${ceded} rows in generator-owned months to cron/roi-generate`);

  // Fresh ads_roi -> cached leaderboard recomputes on next request
  await invalidateDataCache(leaderboardCacheKey());

  return ok({
    upserted: rowsToUpsert.length,
    ceded_to_generator: ceded,
    tabs: results,
    ...(errors.length ? { warnings: errors } : {}),
  });
}
