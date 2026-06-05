import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

const SHEET_ID = "119dqewo4ozPhqFX54SpEJxiGgbxaoSUsamY3oaJpQXY";
const SHEET_GID = "547280617";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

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

function parsePct(s: string): number | null {
  const v = parseFloat(s.replace("%", ""));
  return isNaN(v) ? null : v;
}

function parseSize(s: string): number | null {
  const v = parseInt(s.replace(/[^0-9]/g, ""), 10);
  return isNaN(v) ? null : v;
}

const SKIP = ["lily phanthavong", "vicky si", "kristal puguan", "created by", "client name", "reels managed", "client "];

export async function POST(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  // Fetch CSV
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) return error("INTERNAL_ERROR", `Sheet fetch failed: HTTP ${res.status}`);
  const csv = await res.text();

  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

  // Build sheet-name → tenant_id map via email_sheet_client column
  const db = getServiceClient();
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name, email_sheet_client")
    .eq("is_active", true);

  const clientMap = new Map<string, string>(); // sheetName → tenantId
  for (const t of tenants ?? []) {
    if (t.email_sheet_client) clientMap.set(t.email_sheet_client, t.id);
  }

  if (!clientMap.size) {
    return error("INTERNAL_ERROR", "No tenants have an email_sheet_client mapping. Set it in Settings → Email tab first.");
  }

  // Parse rows — row 0 = header, data starts at row 1
  // col[0]=empty, col[1]=Client, col[3]=Date Sent, col[6]=Subject, col[7]=Segment, col[8]=Size, col[9]=Open Rate, col[10]=CTR, col[11]=CTOR
  const rows: {
    tenant_id: string; date_sent: string; subject_line: string | null;
    audience_segment: string | null; audience_size: number | null;
    open_rate: number | null; ctr: number | null; ctor: number | null;
    synced_at: string;
  }[] = [];

  const now = new Date().toISOString();

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 10) continue;

    const clientName = cols[1]?.trim();
    if (!clientName) continue;
    if (SKIP.some((s) => clientName.toLowerCase().includes(s))) continue;

    const tenantId = clientMap.get(clientName);
    if (!tenantId) continue; // not mapped

    const rawDate = cols[3]?.trim();
    if (!rawDate) continue;
    const dateObj = new Date(rawDate);
    if (isNaN(dateObj.getTime())) continue;
    // Reject clearly wrong dates — emails are past sends, not 1000 years in the future
    const year = dateObj.getFullYear();
    if (year < 2020 || year > new Date().getFullYear() + 1) continue;
    const dateSent = dateObj.toISOString().split("T")[0];

    rows.push({
      tenant_id: tenantId,
      date_sent: dateSent,
      subject_line: cols[6]?.trim() || null,
      audience_segment: cols[7]?.trim() || null,
      audience_size: parseSize(cols[8]),
      open_rate: parsePct(cols[9]),
      ctr: parsePct(cols[10]),
      ctor: parsePct(cols[11]),
      synced_at: now,
    });
  }

  if (!rows.length) {
    return error("INTERNAL_ERROR", "No rows matched any mapped client. Check that email_sheet_client names match the sheet exactly.");
  }

  // Deduplicate sheet rows (same date + subject per tenant)
  const dedupedRows = Object.values(
    rows.reduce<Record<string, typeof rows[0]>>((acc, r) => {
      const key = `${r.tenant_id}|${r.date_sent}|${r.subject_line ?? ""}`;
      acc[key] = r;
      return acc;
    }, {})
  );

  // Delete existing rows for all affected tenants, then insert fresh.
  // Upsert with subject_line as conflict key fails silently when subject_line is NULL
  // (PostgreSQL treats NULL != NULL so every null-subject row looks unique and duplicates pile up).
  const affectedTenantIds = [...new Set(dedupedRows.map((r) => r.tenant_id))];
  const { error: deleteErr } = await db
    .from("email_campaigns")
    .delete()
    .in("tenant_id", affectedTenantIds);
  if (deleteErr) return error("INTERNAL_ERROR", deleteErr.message);

  // Insert in batches of 200
  let inserted = 0;
  for (let i = 0; i < dedupedRows.length; i += 200) {
    const { error: insertErr } = await db
      .from("email_campaigns")
      .insert(dedupedRows.slice(i, i + 200));
    if (insertErr) return error("INTERNAL_ERROR", insertErr.message);
    inserted += Math.min(200, dedupedRows.length - i);
  }

  return ok({ inserted, mappedClients: [...clientMap.keys()] });
}
