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

  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) {
    return NextResponse.json({ error: `Sheet fetch failed: HTTP ${res.status}` }, { status: 502 });
  }
  const csv = await res.text();

  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));
  const rows: { client: string; week: string; size: number; open: number; ctr: number; seg: string; subj: string }[] = [];

  // Row 0 = header, data starts at row 1
  // col[0]=empty, col[1]=Client, col[3]=Date Sent, col[6]=Subject Line,
  // col[7]=Audience Segment, col[8]=Audience Size, col[9]=Open Rate, col[10]=CTR
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 10) continue;

    const client = cols[1]?.trim();
    const dateSent = cols[3]?.trim();
    const subj = cols[6]?.trim();
    const seg = cols[7]?.trim();
    const size = parseSize(cols[8]);
    const open = parsePct(cols[9]);
    const ctr = parsePct(cols[10]);

    if (!client || !dateSent) continue;
    if (SKIP.some((s) => client.toLowerCase().includes(s))) continue;
    if (!open && !ctr && !size) continue; // skip blank data rows

    rows.push({ client, week: dateSent, size, open, ctr, seg: seg || "Unknown", subj: subj || "" });
  }

  return NextResponse.json({ rows });
}
