import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

// Loops over many tenants - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

// No gid param: the export returns the spreadsheet's first tab, which is the
// "Management Clients" tab this route reads. If that tab is ever reordered,
// the sync will read the wrong tab - pin a gid here if that happens.
const SHEET_ID = "1oEUngQE3ZXc6U4ciRkkg55UrlR-M065kTmCzG8HFhM4";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv`;

function normalize(s: string) {
  // Strip diacritics before the a-z filter so accented names still match
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Cells like "N/A" / "TBD" mean "no assignment" - treat them as blank so they
// clear the field instead of rendering verbatim as a staff badge.
const PLACEHOLDERS = new Set(["n/a", "na", "-", "--", "tbd", "none"]);
function cleanStaff(s: string | undefined): string {
  const v = (s ?? "").trim();
  return PLACEHOLDERS.has(v.toLowerCase()) ? "" : v;
}

// Parse the WHOLE document quote-aware, never line-by-line: cells in this
// sheet contain embedded newlines, and splitting on \n first shatters those
// records (same bug class that silently dropped clients in sync-ads-roi).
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

export async function POST(req: NextRequest) {
  function isAuthorized(r: import("next/server").NextRequest) { const s = process.env.ADMIN_SECRET; return r.headers.get("X-Dashboard-Session") === "1" || (!!s && r.headers.get("X-Admin-Secret") === s); }
  if (!isAuthorized(req)) {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  // Fetch the public CSV export
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) return error("INTERNAL_ERROR", `Failed to fetch sheet: HTTP ${res.status}`);
  const csv = await res.text();

  const records = parseCSV(csv);

  // Row 0 = header, Row 1 = alignment/sub-header - skip both.
  // Columns (0-indexed): 0=row#, 1=Client Business, 2=Account Manager, 3=Marketing Assistant
  // Skip obvious non-client rows. Markers match the whole normalized cell (or
  // its prefix for the long "Copy & Paste ..." banner), never substrings, so a
  // real client like "Personal Touch Stays" can't be silently dropped.
  const SKIP_EXACT = new Set(["person", "report", "lily phanthavong", "vicky si", "kristal puguan"].map(normalize));
  const SKIP_PREFIXES = ["copy & paste"].map(normalize);

  const sheetMap: Record<string, { am: string; ma: string }> = {};
  for (let i = 2; i < records.length; i++) {
    const cols = records[i];
    if (cols.length < 4) continue;
    const clientName = cols[1]?.trim();
    if (!clientName) continue;
    const key = normalize(clientName);
    if (!key) continue;
    if (SKIP_EXACT.has(key) || SKIP_PREFIXES.some((p) => key.startsWith(p))) continue;
    // Rows with blank AM+MA stay in the map: a present-but-blank row is an
    // explicit un-assignment and must clear the tenant's stored values.
    sheetMap[key] = { am: cleanStaff(cols[2]), ma: cleanStaff(cols[3]) };
  }

  if (!Object.keys(sheetMap).length) {
    return error("INTERNAL_ERROR", "No client data found in sheet");
  }

  // Fetch all tenants
  const db = getServiceClient();
  const { data: tenants, error: dbErr } = await db.from("tenants").select("id, name");
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);

  const sheetKeys = Object.keys(sheetMap);
  // Exact match first, then a unique prefix match either way to absorb name
  // drift ("Stay Saluda" vs sheet "Stay Saluda NC"; one "Starlight Haven" row
  // covers both Starlight Haven tenants). Ambiguous matches stay unmatched
  // rather than guessing.
  function resolveAssignment(tenantName: string): { am: string; ma: string } | null {
    const key = normalize(tenantName);
    if (!key) return null;
    if (sheetMap[key]) return sheetMap[key];
    const candidates = sheetKeys.filter((k) => k.startsWith(key) || key.startsWith(k));
    return candidates.length === 1 ? sheetMap[candidates[0]] : null;
  }

  const matched: string[] = [];
  const unmatched: string[] = [];
  const failed: { name: string; error: string }[] = [];

  for (const tenant of tenants ?? []) {
    const assignment = resolveAssignment(tenant.name);
    if (!assignment) {
      unmatched.push(tenant.name);
      continue;
    }
    const { error: updErr } = await db
      .from("tenants")
      .update({ account_manager: assignment.am || null, marketing_assistant: assignment.ma || null })
      .eq("id", tenant.id);
    if (updErr) {
      console.error(`[sync-sheet] update failed for "${tenant.name}": ${updErr.message}`);
      failed.push({ name: tenant.name, error: updErr.message });
    } else {
      matched.push(tenant.name);
    }
  }

  if (unmatched.length) {
    console.warn(`[sync-sheet] tenants not matched in sheet: ${unmatched.join(", ")}`);
  }

  return ok({ matched, unmatched, failed, sheetClients: sheetKeys.length });
}
