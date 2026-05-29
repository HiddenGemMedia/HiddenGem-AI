import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

const SHEET_ID = "1VnojM0GKQV7RpAvqmrU3WsEFCkA9bMqU5uOtNu4NZaY";

// Sheet tabs are named after the client — use the name directly
function csvUrl(sheetName: string) {
  return `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&sheet=${encodeURIComponent(sheetName)}`;
}

function parseCSVRow(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else { inQuote = !inQuote; }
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

// Strip $ , % and parse as float. Returns null for empty/unknown
function parseMoney(s: string): number | null {
  const clean = s.replace(/[$,\s]/g, "");
  if (!clean || clean === "?") return null;
  const v = parseFloat(clean);
  return isNaN(v) ? null : v;
}

function parsePct(s: string): number | null {
  const clean = s.replace(/[%\s]/g, "");
  if (!clean || clean === "?") return null;
  const v = parseFloat(clean);
  return isNaN(v) ? null : v;
}

function parseInt2(s: string): number | null {
  const clean = s.replace(/[,\s]/g, "");
  if (!clean || clean === "?") return null;
  const v = parseInt(clean, 10);
  return isNaN(v) ? null : v;
}

// Parse "March 2025" → "2025-03-01"
function parseMonthDate(s: string): string | null {
  const months: Record<string, string> = {
    january: "01", february: "02", march: "03", april: "04",
    may: "05", june: "06", july: "07", august: "08",
    september: "09", october: "10", november: "11", december: "12",
  };
  const parts = s.trim().toLowerCase().split(" ");
  if (parts.length < 2) return null;
  const month = months[parts[0]];
  const year = parts[1];
  if (!month || !year) return null;
  return `${year}-${month}-01`;
}

// Column indices (0-based) from the sheet header
const COL = {
  timeline: 1,
  ly_total: 4, ly_direct: 5, ly_split: 6,
  total: 7, direct: 8, split: 9,
  website: 10,
  // 11-30: retargeting + discovery — SKIPPED per "avoid these metrics"
  ad_spend: 30, cpf: 31, cpl: 32, cpb: 33,
  new_leads: 34, ttl_leads: 35, lead_growth: 36,
  ig_followers: 37, fb_followers: 38, tiktok_followers: 39, ttl_followers: 40, follower_growth: 41,
  ig_views: 42, fb_views: 43, tiktok_views: 44, total_views: 45, total_view_growth: 46,
  notes: 47,
};

export async function POST(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  // Accept optional tenant_id to sync just one client, or sync all mapped clients
  let body: { tenant_id?: string } = {};
  try { body = await req.json(); } catch { body = {}; }

  const db = getServiceClient();
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name, performance_sheet_gid")
    .not("performance_sheet_gid", "is", null)
    .eq("is_active", true)
    .then((r) => body.tenant_id
      ? { ...r, data: r.data?.filter((t) => t.id === body.tenant_id) }
      : r
    );

  if (!tenants?.length) {
    return error("INTERNAL_ERROR", "No tenants have a performance_sheet_gid configured. Set it in Settings → Performance tab first.");
  }

  const now = new Date().toISOString();
  let totalInserted = 0;
  const results: { name: string; rows: number; error?: string }[] = [];

  for (const tenant of tenants) {
    try {
      const res = await fetch(csvUrl(tenant.performance_sheet_gid!), { cache: "no-store" }); // performance_sheet_gid stores the tab name
      if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`);
      const csv = await res.text();
      const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

      // Row 0 = header, data from row 1
      const rows = [];
      for (let i = 1; i < lines.length; i++) {
        const cols = parseCSVRow(lines[i]);
        if (cols.length < 10) continue;
        const timeline = cols[COL.timeline]?.trim();
        if (!timeline) continue;
        const monthDate = parseMonthDate(timeline);
        if (!monthDate) continue;

        rows.push({
          tenant_id: tenant.id,
          month_date: monthDate,
          ly_total_booking_revenue: parseMoney(cols[COL.ly_total] ?? ""),
          ly_direct_booking_revenue: parseMoney(cols[COL.ly_direct] ?? ""),
          ly_direct_booking_split_pct: parsePct(cols[COL.ly_split] ?? ""),
          total_booking_revenue: parseMoney(cols[COL.total] ?? ""),
          direct_booking_revenue: parseMoney(cols[COL.direct] ?? ""),
          direct_booking_split_pct: parsePct(cols[COL.split] ?? ""),
          website_traffic: parseInt2(cols[COL.website] ?? ""),
          ad_spend: parseMoney(cols[COL.ad_spend] ?? ""),
          cost_per_follower: parseMoney(cols[COL.cpf] ?? ""),
          cost_per_lead: parseMoney(cols[COL.cpl] ?? ""),
          cost_per_booking: parseMoney(cols[COL.cpb] ?? ""),
          new_leads: parseInt2(cols[COL.new_leads] ?? ""),
          ttl_leads: parseInt2(cols[COL.ttl_leads] ?? ""),
          lead_growth_pct: parsePct(cols[COL.lead_growth] ?? ""),
          ig_followers: parseInt2(cols[COL.ig_followers] ?? ""),
          fb_followers: parseInt2(cols[COL.fb_followers] ?? ""),
          tiktok_followers: parseInt2(cols[COL.tiktok_followers] ?? ""),
          ttl_followers: parseInt2(cols[COL.ttl_followers] ?? ""),
          follower_growth_pct: parsePct(cols[COL.follower_growth] ?? ""),
          ig_views: parseInt2(cols[COL.ig_views] ?? ""),
          fb_views: parseInt2(cols[COL.fb_views] ?? ""),
          tiktok_views: parseInt2(cols[COL.tiktok_views] ?? ""),
          total_views: parseInt2(cols[COL.total_views] ?? ""),
          total_view_growth: parsePct(cols[COL.total_view_growth] ?? ""),
          notes: cols[COL.notes]?.trim() || null,
          synced_at: now,
        });
      }

      if (rows.length > 0) {
        const { error: upsertErr } = await db
          .from("monthly_performance")
          .upsert(rows, { onConflict: "tenant_id,month_date" });
        if (upsertErr) throw new Error(upsertErr.message);
      }

      totalInserted += rows.length;
      results.push({ name: tenant.name, rows: rows.length });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push({ name: tenant.name, rows: 0, error: msg });
    }
  }

  return ok({ totalInserted, results });
}
