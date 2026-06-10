import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

// Loops over many clients/sheet tabs — extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "1oEUngQE3ZXc6U4ciRkkg55UrlR-M065kTmCzG8HFhM4";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv`;

function normalize(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Minimal CSV row parser — handles quoted fields with commas inside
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

export async function POST(req: NextRequest) {
  function isAuthorized(r: import("next/server").NextRequest) { const s = process.env.ADMIN_SECRET; return r.headers.get("X-Dashboard-Session") === "1" || (!!s && r.headers.get("X-Admin-Secret") === s); }
  if (!isAuthorized(req)) {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  // Fetch the public CSV export
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) return error("INTERNAL_ERROR", `Failed to fetch sheet: HTTP ${res.status}`);
  const csv = await res.text();

  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

  // Row 0 = header, Row 1 = alignment/sub-header — skip both.
  // Columns (0-indexed): 0=row#, 1=Client Business, 2=Account Manager, 3=Marketing Assistant
  // Stop when we hit obvious non-client rows (blank client names, section markers, staff tables).
  const STOP_MARKERS = ["copy & paste", "person", "report", "lily phanthavong", "vicky si", "kristal puguan"];

  const sheetMap: Record<string, { am: string; ma: string }> = {};
  for (let i = 2; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 4) continue;
    const clientName = cols[1]?.trim();
    const am = cols[2]?.trim() ?? "";
    const ma = cols[3]?.trim() ?? "";

    if (!clientName) continue;
    const key = normalize(clientName);
    if (STOP_MARKERS.some((m) => clientName.toLowerCase().includes(m))) continue;
    if (!am && !ma) continue; // skip rows with no assignment data

    sheetMap[key] = { am, ma };
  }

  if (!Object.keys(sheetMap).length) {
    return error("INTERNAL_ERROR", "No client data found in sheet");
  }

  // Fetch all tenants
  const db = getServiceClient();
  const { data: tenants, error: dbErr } = await db.from("tenants").select("id, name");
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);

  const matched: string[] = [];
  const unmatched: string[] = [];

  for (const tenant of tenants ?? []) {
    const key = normalize(tenant.name);
    const assignment = sheetMap[key];
    if (assignment) {
      await db
        .from("tenants")
        .update({ account_manager: assignment.am || null, marketing_assistant: assignment.ma || null })
        .eq("id", tenant.id);
      matched.push(tenant.name);
    } else {
      unmatched.push(tenant.name);
    }
  }

  return ok({ matched, unmatched, sheetClients: Object.keys(sheetMap).length });
}
