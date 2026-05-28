import { NextRequest, NextResponse } from "next/server";

const SHEET_ID = "119dqewo4ozPhqFX54SpEJxiGgbxaoSUsamY3oaJpQXY";
const SHEET_GID = "547280617";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

// Minimal CSV row parser — handles quoted fields with commas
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

function parsePct(s: string): number {
  return parseFloat(s.replace("%", "")) || 0;
}

function parseSize(s: string): number {
  return parseInt(s.replace(/[^0-9]/g, ""), 10) || 0;
}

const SKIP = ["lily phanthavong", "vicky si", "kristal puguan", "created by", "client name", "reels managed"];

export async function GET(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const res = await fetch(CSV_URL, { next: { revalidate: 3600 } });
  if (!res.ok) {
    return NextResponse.json({ error: `Sheet fetch failed: HTTP ${res.status}` }, { status: 502 });
  }
  const csv = await res.text();

  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));
  const rows: { client: string; week: string; size: number; open: number; ctr: number; seg: string; subj: string }[] = [];

  // Row 0 = header, Row 1 = alignment — skip both
  for (let i = 2; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 9) continue;

    const client = cols[0]?.trim();
    const dateSent = cols[2]?.trim();
    const subj = cols[5]?.trim();
    const seg = cols[6]?.trim();
    const size = parseSize(cols[7]);
    const open = parsePct(cols[8]);
    const ctr = parsePct(cols[9]);

    if (!client || !dateSent) continue;
    if (SKIP.some((s) => client.toLowerCase().includes(s))) continue;
    if (!open && !ctr && !size) continue; // skip blank data rows

    rows.push({ client, week: dateSent, size, open, ctr, seg: seg || "Unknown", subj: subj || "" });
  }

  return NextResponse.json({ rows });
}
