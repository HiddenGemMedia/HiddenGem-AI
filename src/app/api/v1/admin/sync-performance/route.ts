import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

const SHEET_ID = "1VnojM0GKQV7RpAvqmrU3WsEFCkA9bMqU5uOtNu4NZaY";

function gvizUrl(sheetName: string) {
  return `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}`;
}

// Parse Google's "Date(2025,2,1)" format → "2025-03-01" (month is 0-indexed)
function parseGvizDate(v: unknown): string | null {
  if (!v || typeof v !== "string") return null;
  const m = v.match(/Date\((\d+),(\d+),(\d+)\)/);
  if (!m) return null;
  const year = m[1];
  const month = String(parseInt(m[2]) + 1).padStart(2, "0");
  const day = m[3].padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getNum(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return v;
  // Some cells come as strings with commas
  const n = parseFloat(String(v).replace(/[$,%,\s]/g, ""));
  return isNaN(n) ? null : n;
}

// Columns (0-indexed) in the Paradise Pointe/client tabs
// Confirmed via gviz tq?tqx=out:json&sheet=NAME
const COL = {
  timeline: 1,            // date
  ly_total: 4,            // number
  ly_direct: 5,           // number
  ly_split: 6,            // decimal (0.29 = 29%)
  total: 7,               // number
  direct: 8,              // number
  split: 9,               // decimal (0.33 = 33%)
  website: 10,            // number
  // 11–29: retargeting + discovery — SKIPPED
  ad_spend: 30,           // number
  cpf: 31,                // number
  cpl: 32,                // number
  cpb: 33,                // number
  new_leads: 34,          // number
  ttl_leads: 35,          // number
  lead_growth: 36,        // number (stored as absolute or percent — keep as-is)
  ig_followers: 37,       // number
  fb_followers: 38,       // number
  tiktok_followers: 39,   // number
  ttl_followers: 40,      // number
  follower_growth: 41,    // decimal (0.02 = 2%)
  ig_views: 42,           // number (may have commas as string)
  fb_views: 43,           // string with commas
  tiktok_views: 44,       // string
  total_views: 45,        // string with commas
  total_view_growth: 46,  // decimal
  notes: 47,              // string
};

function cell(row: { c: ({ v: unknown } | null)[] }, idx: number): unknown {
  return row.c[idx]?.v ?? null;
}

export async function POST(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  let body: { tenant_id?: string } = {};
  try { body = await req.json(); } catch { body = {}; }

  const db = getServiceClient();
  const query = db
    .from("tenants")
    .select("id, name, performance_sheet_gid")
    .not("performance_sheet_gid", "is", null)
    .eq("is_active", true);

  const { data: tenants } = await query;
  const filtered = body.tenant_id
    ? (tenants ?? []).filter((t) => t.id === body.tenant_id)
    : tenants ?? [];

  if (!filtered.length) {
    return error("INTERNAL_ERROR", "No tenants have a performance sheet configured. Set it in Settings → Performance tab first.");
  }

  const now = new Date().toISOString();
  let totalInserted = 0;
  const results: { name: string; rows: number; error?: string }[] = [];

  for (const tenant of filtered) {
    try {
      const res = await fetch(gvizUrl(tenant.performance_sheet_gid!), { cache: "no-store" });
      if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`);
      const text = await res.text();

      // Strip JSONP wrapper: /*O_o*/\ngoogle.visualization.Query.setResponse({...});
      const json = JSON.parse(text.replace(/^[^(]+\(/, "").replace(/\);\s*$/, ""));
      const rows: { c: ({ v: unknown } | null)[] }[] = json?.table?.rows ?? [];

      if (!rows.length) throw new Error(`Sheet returned 0 data rows for "${tenant.performance_sheet_gid}" — verify the tab name matches exactly in the Google Sheet.`);

      const upsertRows = [];
      const skipped: string[] = [];
      for (const row of rows) {
        if (!row.c || row.c.length < 10) { skipped.push("short-row"); continue; }
        const rawDate = cell(row, COL.timeline);
        const monthDate = parseGvizDate(rawDate);
        if (!monthDate) { skipped.push(String(rawDate ?? "null")); continue; }

        upsertRows.push({
          tenant_id: tenant.id,
          month_date: monthDate,
          ly_total_booking_revenue: getNum(cell(row, COL.ly_total)),
          ly_direct_booking_revenue: getNum(cell(row, COL.ly_direct)),
          // stored as decimal (0.29) → multiply by 100 for percentage
          ly_direct_booking_split_pct: getNum(cell(row, COL.ly_split)) != null ? (getNum(cell(row, COL.ly_split))! * 100) : null,
          total_booking_revenue: getNum(cell(row, COL.total)),
          direct_booking_revenue: getNum(cell(row, COL.direct)),
          direct_booking_split_pct: getNum(cell(row, COL.split)) != null ? (getNum(cell(row, COL.split))! * 100) : null,
          website_traffic: getNum(cell(row, COL.website)),
          ad_spend: getNum(cell(row, COL.ad_spend)),
          cost_per_follower: getNum(cell(row, COL.cpf)),
          cost_per_lead: getNum(cell(row, COL.cpl)),
          cost_per_booking: getNum(cell(row, COL.cpb)),
          new_leads: getNum(cell(row, COL.new_leads)),
          ttl_leads: getNum(cell(row, COL.ttl_leads)),
          lead_growth_pct: getNum(cell(row, COL.lead_growth)),
          ig_followers: getNum(cell(row, COL.ig_followers)),
          fb_followers: getNum(cell(row, COL.fb_followers)),
          tiktok_followers: getNum(cell(row, COL.tiktok_followers)),
          ttl_followers: getNum(cell(row, COL.ttl_followers)),
          follower_growth_pct: getNum(cell(row, COL.follower_growth)) != null ? (getNum(cell(row, COL.follower_growth))! * 100) : null,
          ig_views: getNum(cell(row, COL.ig_views)),
          fb_views: getNum(cell(row, COL.fb_views)),
          tiktok_views: getNum(cell(row, COL.tiktok_views)),
          total_views: getNum(cell(row, COL.total_views)),
          total_view_growth: getNum(cell(row, COL.total_view_growth)) != null ? (getNum(cell(row, COL.total_view_growth))! * 100) : null,
          notes: cell(row, COL.notes) ? String(cell(row, COL.notes)) : null,
          synced_at: now,
        });
      }

      if (upsertRows.length > 0) {
        const { error: upsertErr } = await db
          .from("monthly_performance")
          .upsert(upsertRows, { onConflict: "tenant_id,month_date" });
        if (upsertErr) throw new Error(upsertErr.message);
      }

      totalInserted += upsertRows.length;
      const debug = upsertRows.length === 0 && skipped.length > 0
        ? `Parsed 0/${rows.length} rows. Skipped dates: ${skipped.slice(0,5).join(", ")}`
        : undefined;
      results.push({ name: tenant.name, rows: upsertRows.length, ...(debug ? { error: debug } : {}) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push({ name: tenant.name, rows: 0, error: msg });
    }
  }

  return ok({ totalInserted, results });
}
