import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { RECOGNISED_TIERS } from "@/lib/capacity/config";
import { tryGetPeopleResolver, createUnresolvedTally } from "@/lib/capacity/people";
import type { Database } from "@/types/database";

type TenantUpdate = Database["public"]["Tables"]["tenants"]["Update"];

// One row of the sheet's "Management Clients" tab, as this route reads it.
// tier and businessType are the capacity inputs (plan 8b); am and ma are
// unchanged from before.
//
// tierStatus is the part that matters. "blank" and "unreadable" both produce a
// tier of null, but they mean opposite things at write time: blank is somebody
// clearing the cell on purpose, unreadable is dirt, and dirt must never be
// allowed to overwrite a tier we already have. tierRaw is the cell verbatim.
//
// "unreadable" covers a cell that was never READ WHOLE as well as one that is
// dirty: see cellAt and readableWidth. Absent, and half read because the response
// body was cut inside it, both count - all of them mean "this run did not read a
// value here", which is the only question the write site asks.
type TierStatus = "ok" | "blank" | "unreadable";
type SheetRow = {
  am: string;
  ma: string;
  tier: number | null;
  tierStatus: TierStatus;
  tierRaw: string | null;
  businessType: string;
  // False when the record never delivered a whole Business Type cell - absent,
  // or half read because the body was cut inside it - as opposed to an empty one.
  // Same rule as tierStatus, same reason: a cell this run did not read must not be
  // written as null over a stored value.
  businessTypeReadable: boolean;
};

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

// Business Tier is dirty at source (plan 13.1): the column has held dates and
// bold-formatted zeros ("**0**") where a tier number belongs. Anything that is
// not a bare integer in the plausible tier range records as "not known" rather
// than being coerced, and is counted by the caller so the dirt is visible in
// the logs instead of silently becoming a weight input.
// The range check earns its keep independently of the digit check: a date cell
// formatted as a number exports as a 5-digit serial, which passes "is it all
// digits" and would otherwise store a tier of 45881.
//
// The range check is NOT the defence against a truncated body, and must not be
// mistaken for one. Truncation cuts that same serial down INTO the range - "45881"
// arrives as "4" - so every test in this function passes and a plausible, wrong
// tier lands on top of a correct one, with business_tier_raw agreeing with it so
// even the audit column cannot expose it. Nothing readable from the text alone can
// catch that. It is caught one level up, by readableWidth, which refuses to hand a
// half read cell to this function at all.
//
// Three outcomes, not two. "blank" and "unreadable" both carry tier null, and
// collapsing them is a data-loss bug: writing null for an unreadable cell wipes
// out a tier that was read correctly on an earlier run and can never be
// recovered, because tier lives only on tenants and nothing snapshots it. See
// the write site below, which skips the column entirely for "unreadable".
//
// TIER_MIN is 0, not 1. Five rows hold the literal text "**0**" and whether that
// is a real Tier 0 or a formatting accident is an open question with Gillian; a
// range that forbids 0 would decide it by accident the day the answer arrives.
// "**0**" itself is still unreadable here, because it is not a bare integer.
//
// This range is DELIBERATELY WIDER than what the weight function scores, and the
// gap is now reported rather than silent. src/lib/capacity/weight.ts recognises the
// literal tiers 1, 2 and 3 (RECOGNISED_TIERS) and nothing else: a stored 0, or a 5,
// scores zero points and reports tierRecognised:false, i.e. it is weighted exactly
// as tier 3, the lightest tier in the book. The two vocabularies are different on
// purpose - this route's job is to record what the sheet says, and refusing to store
// a number would destroy the evidence the open question needs - but a value this
// route stores and the board cannot score has to be visible somewhere, so those rows
// are counted below as tierOutsideWeightScale. Widening THIS range does not widen
// what the board scores; see the tierPoints comment in src/lib/capacity/config.ts
// for the four edits that does take.
const TIER_MIN = 0;
const TIER_MAX = 9;
const SCORED_TIERS: ReadonlySet<number> = new Set<number>(RECOGNISED_TIERS);

// A column index the header gave us is NOT proof this record has a readable cell
// there. Records shorter than the column exist for two reasons and both are real:
// a reshaped tab, and a truncated HTTP body that still arrived with res.ok === true
// (fetch resolves on a cut response; only the read throws, and a body cut on a
// record boundary does not even do that).
//
// COUNTING THE FIELDS IS NOT ENOUGH, and that is the whole point of readableWidth.
// A cut lands on a byte, not on a comma. The field the cut lands inside is still
// PRESENT in the parsed record - parseCSV flushes whatever it had accumulated when
// the input ran out - it is just half read. If the cut lands on the first byte of
// the Business Tier cell, that field is present and equal to "", which is exactly
// the value that means "somebody cleared this cell on purpose" and clears the
// stored tier. If it lands one byte into a date serial like "45881", that field is
// present and equal to "4", which passes the digit test AND the 0..9 range test and
// stores a plausible, wrong tier over a correct one. Neither is recoverable: tier
// lives only on tenants, nothing snapshots it, and the cron repeats every four hours.
//
// So the last field of a short record is treated as unread, and the honest width of
// such a record is one less than its field count.
//
// Short is measured against the HEADER ROW, not against a constant, and the reason
// that works is a measurement rather than a promise: on 12 Aug 2026 all 51 records
// of the live export were exactly 74 fields wide, header rows included, because the
// export pads every row out to the sheet's used range. So "narrower than the header"
// reads as "this record was not fully received", and it keeps working when the tab is
// widened. If that padding ever stops, this guard weakens quietly rather than
// misfiring - a genuinely short row is treated as unread, which preserves rather than
// destroys - and the tell is a standing non-zero rowsTooShort on a healthy fetch.
//
// What this canNOT see is a body cut exactly on a record boundary: every record then
// present is full width and correct, and the rows past the cut are simply absent.
//
// Losing rows is NOT a safe failure, and calling it one was the bug this guard used to
// carry. It is safe for the tenants whose own rows went missing - they fall through to
// `unmatched` and nothing of theirs is written - but it is not safe for the tenants
// whose rows survived, because resolveAssignment's prefix fallback decides whether a
// tenant is ambiguous by counting the sheet rows that ARE present. Delete one of the two
// rows a tenant sits between and the count drops to one, the fallback stops refusing,
// and the surviving client's assignment and tier are written onto a tenant a healthy run
// never touches. Nothing per-cell can see that, because every cell involved was read
// whole. It is caught instead by sheetBodyComplete below, which asks whether the whole
// DOCUMENT arrived, and by the gate that question puts in front of the prefix fallback.
function readableWidth(cols: string[], headerWidth: number): number {
  if (headerWidth <= 0 || cols.length >= headerWidth) return cols.length;
  return Math.max(0, cols.length - 1);
}

// undefined and "" must not be the same value here. "" is a cell somebody
// cleared on purpose and it clears the stored field; undefined is a cell this
// run could not read at all and it must leave the stored field alone. That is
// exactly the distinction TierStatus was built for, one level further up, and
// collapsing it here walks the same data loss straight past the guard.
//
// null out means "this record has no fully read cell here". A string out,
// including "", means the cell was read whole.
function cellAt(cols: string[], idx: number, readable: number): string | null {
  if (idx < 0 || idx >= readable) return null;
  return cols[idx] ?? "";
}

function parseTier(raw: string | null): { tier: number | null; status: TierStatus; raw: string | null } {
  // No cell this run read whole. Not blank, not dirt - and it must not overwrite.
  // Same outcome as dirt at the write site, different cause, counted separately by
  // the caller. cellAt is what turns "absent or half read" into this null; the
  // range and digit tests below can only judge text that actually arrived.
  if (raw === null) return { tier: null, status: "unreadable", raw: null };
  const v = raw.trim();
  if (!v) return { tier: null, status: "blank", raw: null }; // blank means "not recorded", not dirty
  if (!/^[0-9]+$/.test(v)) return { tier: null, status: "unreadable", raw: v };
  const n = Number(v);
  if (n < TIER_MIN || n > TIER_MAX) return { tier: null, status: "unreadable", raw: v };
  return { tier: n, status: "ok", raw: v };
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

// The confirming fetch. Same URL, same options as the run's first fetch, so the
// two bodies are directly comparable, and every failure mode answers null, which
// the caller reads as "not confirmed" and which costs prefix matching only.
// Wrapped in try/catch because this call must never turn a working sync into a
// 500: a body that arrives cut mid-chunk makes .text() throw, and that is exactly
// the run this is trying to protect, not a run to abort.
async function refetchSheetCsv(): Promise<string | null> {
  try {
    const r = await fetch(CSV_URL, { cache: "no-store" });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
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

  // Business Tier and Business Type sit past column 3, which this route has
  // always parsed past. Plan 8b needs them stored: weekly capacity snapshots
  // record the INPUTS to the weight function, and a week written without tier
  // and business type can never be recomputed with them.
  // Resolved by header name off the header rows rather than by a fixed index.
  // The tab is 74 columns wide and grows (tier is column 8 today, type is 15,
  // and the plan's own column list is already out of date), so a pinned
  // position drifts silently. A header we cannot find leaves that field out of
  // the update entirely - it is never written as null over a good value.
  function findColumn(label: string): number {
    const want = normalize(label);
    for (const row of records.slice(0, 2)) {
      const idx = row.findIndex((h) => normalize(h) === want);
      if (idx >= 0) return idx;
    }
    return -1;
  }
  const tierCol = findColumn("Business Tier");
  const typeCol = findColumn("Business Type");
  // The sheet's row width, taken from the same two header rows findColumn resolves
  // against, so no column index it can return is ever outside this width and a
  // full-width record therefore always has a real cell at tierCol and typeCol.
  // Measured: the export pads every data record out to this same width, so a
  // narrower one was not fully received. See readableWidth.
  const headerWidth = Math.max(records[0]?.length ?? 0, records[1]?.length ?? 0);
  if (tierCol < 0 || typeCol < 0) {
    console.warn(`[sync-sheet] capacity header not found (businessTier=${tierCol}, businessType=${typeCol}) - those fields are skipped this run`);
  }

  // Did the WHOLE DOCUMENT arrive? That is a different question from readableWidth's,
  // which only asks whether a given record did, and it has to be asked separately
  // because the two failures cost different things. A half read record costs cells, and
  // cellAt withholds them. A missing record costs a ROW, and a missing row silently
  // changes the answer resolveAssignment's prefix fallback gives for OTHER tenants: a
  // tenant that prefix-relates to two sheet clients is ambiguous and is left alone, but
  // delete one of those two rows and the same tenant resolves uniquely onto the client
  // that survived. So the prefix fallback is only sound on a document known to be whole,
  // and this is where that is established.
  //
  // There is no length to check it against: measured on the live export, 13 Aug 2026,
  // Google answers `transfer-encoding: chunked` with `content-encoding: gzip` and sends
  // no content-length at all, so a cut body cannot be caught by arithmetic on the
  // headers. It is caught from the shape of the document and from a second fetch
  // instead. Three tests, each of them a measurement rather than an assumption:
  //
  //   1. Every record is exactly as wide as the header row. All 51 records of the live
  //      export were 74 fields, because the export pads every row to the sheet's used
  //      range. A cut landing anywhere inside a record leaves that record short, and a
  //      cut landing just after a record's line ending leaves parseCSV's synthesised
  //      final record one field wide. Both fail this test. Note it is stricter than
  //      rowsTooShort, which deliberately ignores an all-blank short record as evidence
  //      about no particular client; for THIS question an all-blank short record is
  //      still proof the body was cut.
  //   2. The document runs past its last client row. The live export ends with the used
  //      range's trailing padding rows, which carry no Client Business cell (records 49
  //      and 50 on 13 Aug 2026), and it ends with no trailing newline. So a cut landing
  //      exactly on the last byte of a client row - the one offset test 1 cannot see,
  //      because that record is full width and genuinely complete - leaves a client row
  //      as the final record and fails this test instead.
  //
  // Those two are tests on the SHAPE of the document, and shape alone is not enough.
  // Test 2 assumes the client rows are contiguous, so that the record ending at the cut
  // is a client row whenever a client row was lost. Measured true on 13 Aug 2026 -
  // records 2 to 48 all carry a client name, 49 and 50 carry none - but it is a fact
  // about today's sheet, not an invariant, and one ordinary edit breaks it. Selecting a
  // churned client's row and pressing Delete, as opposed to "delete row", leaves an
  // all-blank row in the middle of the block. Measured this session against the live
  // 32,090-byte export: insert one such row after record 21 and cut the body at offset
  // 15,325, the last byte of that blank row's content, and both shape tests pass
  // (everyRecordFullWidth true, endsPastLastClientRow true) with 27 of the 47 client
  // rows missing. "Treetop Hideaways" is among the missing, so the tenant "Treetop" -
  // ambiguous and untouched on a whole body - resolved onto Treetop Escapes and was
  // written its AM, MA, tier and business type.
  //
  //   3. A SECOND, independent fetch of the same URL comes back identical, character
  //      for character. This is the only one of the three that is evidence about the
  //      TRANSPORT rather than about the document, which is what lets it close a cut
  //      the shape cannot see: a prefix of the document is byte-identical to a whole
  //      document that ends there, so no test on those bytes can tell the two apart,
  //      but a second response carrying the rest of the document can. Measured this
  //      session: three consecutive exports were byte-identical to each other and to
  //      the run body, 32,090 bytes each, so the comparison has a stable baseline and
  //      needs no tolerance. It costs one extra 32KB GET per run, four-hourly.
  //
  // What test 3 does NOT close, stated rather than buried: a truncation that is
  // DETERMINISTIC - a proxy with a fixed byte cap - cuts both fetches at the same offset
  // and they agree. Its tell is a standing drop in sheetClients that never recovers,
  // which is why that count is in the response. A live edit landing between the two
  // fetches also makes them differ; that costs one run's prefix matching and is reported.
  //
  // Every failure of any of the three costs the prefix fallback and nothing else: exact
  // name matches still sync, drifted names go to `unmatched`, no wrong row is ever
  // written. Failing towards "match less" is the whole point; the failure it replaces
  // was "match wrong". Two shapes make that standing rather than occasional and are
  // worth naming: if Google stops emitting the trailing padding block, or a client row
  // becomes the last row of the used range, test 2 reads false on a healthy fetch, and
  // the tell is sheetFetch.complete === false with rowsTooShort === 0 every run.
  const lastRecord = records[records.length - 1] ?? [];
  const anyRecordShort = headerWidth > 0 && records.some((r) => r.length < headerWidth);
  const endsPastClientRows = lastRecord.length >= headerWidth && !(lastRecord[1] ?? "").trim();
  const sheetShapeWhole = headerWidth > 0 && !anyRecordShort && endsPastClientRows;
  // Only asked when the shape already passed: a run whose shape failed has prefix
  // matching switched off regardless, so there is nothing left for the second fetch to
  // decide and no reason to pay for it.
  const refetched = sheetShapeWhole ? await refetchSheetCsv() : null;
  const refetchConfirmed = refetched !== null && refetched === csv;
  const sheetBodyComplete = sheetShapeWhole && refetchConfirmed;

  const sheetMap: Record<string, SheetRow> = {};
  const tierRejected: { client: string; raw: string }[] = [];
  // Read cleanly, stored, and still worth nothing on the board. See SCORED_TIERS.
  const tierUnscored: { client: string; tier: number }[] = [];
  // Records narrower than the header row. Counted apart from tierRejected because
  // the cause is different and so is the fix: a dirty cell is somebody's typing, a
  // short record is a truncated fetch or a reshaped tab, and it is a fact about the
  // RESPONSE rather than about the row. Which columns each short record actually
  // cost is reported per tenant further down, under tierPreserved and typePreserved.
  const rowsTooShort: { client: string; width: number }[] = [];
  for (let i = 2; i < records.length; i++) {
    const cols = records[i];
    // How much of this record arrived whole. Everything from `readable` onwards is
    // absent or half read, and half read is the dangerous one - see readableWidth.
    const readable = readableWidth(cols, headerWidth);
    const shortRecord = headerWidth > 0 && cols.length < headerWidth;
    // Counted BEFORE the skip rules, and before the width test that drops the row,
    // because a short record is evidence about the fetch, not about the client: the
    // row it happens to land on may be one this route would ignore anyway, and the
    // run is still suspect. The one exception is the empty record parseCSV
    // synthesises when a document ends on a record boundary, which is evidence of
    // nothing.
    if (shortRecord && cols.some((c) => c !== "")) {
      rowsTooShort.push({ client: readable > 1 ? cols[1]?.trim() || "(unnamed row)" : "(name not read)", width: cols.length });
    }
    // Guards cols[2] and cols[3] only, which is all it ever guarded, but it now
    // guards them against a half-read cell as well as an absent one: a body cut
    // inside "Vicky" used to store the marketing assistant as "Vick". The capacity
    // columns are far to the right of 4 (tier is 8 today, type 15) and carry their
    // own per-cell guard via cellAt - a single width test here cannot cover columns
    // whose position is resolved at runtime.
    if (readable < 4) continue;
    const clientName = cols[1]?.trim();
    if (!clientName) continue;
    const key = normalize(clientName);
    if (!key) continue;
    if (SKIP_EXACT.has(key) || SKIP_PREFIXES.some((p) => key.startsWith(p))) continue;
    // Rows with blank AM+MA stay in the map: a present-but-blank row is an
    // explicit un-assignment and must clear the tenant's stored values.
    const tierCell = cellAt(cols, tierCol, readable);
    const typeCell = cellAt(cols, typeCol, readable);
    const parsed = parseTier(tierCell);
    // tierRejected stays what its name says: cells that were READ and were dirt,
    // which is why it is gated on a raw that exists rather than on the status. A
    // cell this record never reached carries a null raw and lands in neither list
    // here; it is reported per tenant as tierPreserved at the write site, because
    // that is where the decision not to overwrite is actually taken.
    if (parsed.status === "unreadable" && parsed.raw !== null) {
      tierRejected.push({ client: clientName, raw: parsed.raw });
    } else if (parsed.tier !== null && !SCORED_TIERS.has(parsed.tier)) {
      tierUnscored.push({ client: clientName, tier: parsed.tier });
    }
    // cleanStaff is the placeholder rule ("N/A" / "TBD" mean not recorded)
    // rather than a staff-only rule, so business type reuses it unchanged.
    sheetMap[key] = {
      am: cleanStaff(cols[2]),
      ma: cleanStaff(cols[3]),
      tier: parsed.tier,
      tierStatus: parsed.status,
      tierRaw: parsed.raw,
      businessType: typeCell === null ? "" : cleanStaff(typeCell),
      businessTypeReadable: typeCell !== null,
    };
  }

  if (!Object.keys(sheetMap).length) {
    return error("INTERNAL_ERROR", "No client data found in sheet");
  }

  // Count the dirt rather than swallowing it: a tier that quietly went missing
  // is a client silently mis-weighted for every week it stays missing.
  if (tierRejected.length) {
    console.warn(
      `[sync-sheet] business tier unreadable in ${tierRejected.length} of ${Object.keys(sheetMap).length} sheet rows, stored tier left untouched, cell text kept in business_tier_raw: ` +
        tierRejected.map((r) => `${r.client}="${r.raw}"`).join(", ")
    );
  }
  // A short record is louder than a dirty cell, because the usual cause is not one
  // client's typing: it is a truncated response body (fetch resolves with res.ok on a
  // cut body) or a reshaped tab, and rows past the cut are missing from the run
  // entirely. This message says only what it can prove - that records arrived
  // narrower than the header - and points at the per-tenant counters for what that
  // actually cost. It does NOT claim the capacity columns were left untouched: which
  // columns a short record reaches depends on where the cut landed, and a record cut
  // at column 40 still carries a perfectly good tier and type.
  if (rowsTooShort.length) {
    console.warn(
      `[sync-sheet] ${rowsTooShort.length} sheet records arrived narrower than the ${headerWidth}-column header row; the last field of each was discarded as half read and every column past it treated as unread (tier=${tierCol}, type=${typeCol}). Suspect a truncated CSV fetch - rows past the cut are missing from this run entirely, and see tierPreserved/typePreserved below for what was withheld: ` +
        rowsTooShort.slice(0, 8).map((r) => `${r.client}(${r.width} cols)`).join(", ")
    );
  }
  // Louder still, and separate from rowsTooShort because it is a different claim: not
  // "a record was short" but "this run cannot prove it received the whole document",
  // which is the only evidence there is that rows were LOST rather than damaged. Says
  // which of the three tests failed, because they point at different causes: a short
  // record means a cut mid-record or a reshaped tab; a client row in final position
  // means a cut exactly on a record boundary or a used range that no longer has
  // trailing padding; a second fetch that does not match means a cut the shape of the
  // document cannot see, or somebody editing the sheet between the two requests.
  if (!sheetBodyComplete) {
    console.warn(
      `[sync-sheet] the CSV body cannot be shown to be whole (records=${records.length}, clientRows=${Object.keys(sheetMap).length}, headerWidth=${headerWidth}, recordNarrowerThanHeader=${anyRecordShort}, endsPastLastClientRow=${endsPastClientRows}, secondFetchMatched=${refetchConfirmed}, secondFetchChars=${refetched === null ? "not fetched or failed" : refetched.length}, thisBodyChars=${csv.length}, lastRecordWidth=${lastRecord.length}, lastRecordClient="${(lastRecord[1] ?? "").trim()}"). Rows may be missing from this run, so name-drift prefix matching is switched off for it: only exact name matches sync, every drifted name goes to unmatched untouched, and no tenant can be given a surviving client's row. Exact matches and per-cell guards are unaffected.`
    );
  }
  // A tier this route can store but the weight function cannot score is not dirt and
  // is not fine either: it is stored, it looks right in the database, and the client
  // is silently carried at the lightest tier in the book. Say so.
  if (tierUnscored.length) {
    console.warn(
      `[sync-sheet] business tier stored but NOT scored for ${tierUnscored.length} rows (weight.ts recognises only ${RECOGNISED_TIERS.join("/")}; these are weighted as the lightest tier): ` +
        tierUnscored.map((r) => `${r.client}=${r.tier}`).join(", ")
    );
  }

  // Fetch all tenants
  const db = getServiceClient();
  const { data: tenants, error: dbErr } = await db.from("tenants").select("id, name");
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);

  // Migrations are applied by hand in this project, so this code can be live
  // before 00084 is. Probe once: if the columns are not there yet, keep writing
  // exactly what this route wrote before instead of failing every single tenant
  // update on a missing column. getOpsDb is the untyped client this codebase
  // keeps for precisely this "not in the generated Database type yet" case.
  const { error: colErr } = await getOpsDb().from("tenants").select("business_tier, business_type").limit(1);
  const capacityColumnsLive = !colErr;
  if (colErr) {
    console.warn(`[sync-sheet] tenants.business_tier/business_type not live yet (${colErr.message}) - apply migration 00084; assignment sync continues without them`);
  }
  // business_tier_raw is probed on its own rather than folded into the select
  // above. 00084 may already have been pasted into production in its first form,
  // which had the two columns but not this one, and one combined probe would
  // then report the whole capacity block as dead and stop writing tier and type
  // that are in fact live. Separate probe, separate gate, re-paste 00084 to turn
  // it on.
  let tierRawColumnLive = false;
  if (capacityColumnsLive) {
    const { error: rawErr } = await getOpsDb().from("tenants").select("business_tier_raw").limit(1);
    tierRawColumnLive = !rawErr;
    if (rawErr) {
      console.warn(`[sync-sheet] tenants.business_tier_raw not live yet (${rawErr.message}) - re-apply migration 00084; the verbatim tier cell is not being recorded`);
    }
  }

  const sheetKeys = Object.keys(sheetMap);
  // Tenants that a unique prefix match would have claimed, refused because this run
  // cannot prove the sheet arrived whole. Reported, because "your tenant stopped
  // syncing" needs a reason attached to it.
  const prefixMatchesWithheld: string[] = [];
  // Exact match first, then a unique prefix match either way to absorb name
  // drift ("Stay Saluda" vs sheet "Stay Saluda NC"). Ambiguous matches stay
  // unmatched rather than guessing: "Treetop" prefix-relates to both "Treetop
  // Escapes" and "Treetop Hideaways" on the live sheet, and neither is a safe answer.
  //
  // That refusal is only as good as the row list it counts against, which is why the
  // prefix half is gated on sheetBodyComplete and the exact half is not. Exact matching
  // is unharmed by a truncated body: a key either survived, and its row is that key's
  // own row, or it did not, and its tenant lands in `unmatched` untouched. Losing rows
  // cannot make an exact match wrong. It absolutely can make a prefix match wrong, by
  // deleting the competitor that made a tenant ambiguous - drop "Treetop Hideaways",
  // the last client row on the sheet and so the first one any cut removes, and
  // "Treetop" resolves cleanly onto Treetop Escapes and takes its AM, MA, tier and
  // business type. Measured before this gate existed: 26,729 of the 32,091 possible cut
  // offsets, 83.3%, produced exactly that write, and 291 of them reported
  // rowsTooShort === 0 while doing it.
  //
  // Ambiguity is still checked FIRST so the counter stays narrow: it holds only tenants
  // this body resolved to exactly one prefix candidate, not every tenant that failed to
  // match. It does NOT claim a whole body would have matched them - a cut body is
  // exactly the thing that can make an ambiguous name look unique, so some entries in
  // that list are tenants a whole body would have refused as ambiguous too. What every
  // entry does mean is the same either way: a uniqueness this run cannot vouch for, so
  // nothing was written.
  function resolveAssignment(tenantName: string): SheetRow | null {
    const key = normalize(tenantName);
    if (!key) return null;
    if (sheetMap[key]) return sheetMap[key];
    const candidates = sheetKeys.filter((k) => k.startsWith(key) || key.startsWith(k));
    if (candidates.length !== 1) return null;
    if (!sheetBodyComplete) {
      prefixMatchesWithheld.push(tenantName);
      return null;
    }
    return sheetMap[candidates[0]];
  }

  // ── the staff registry, consulted rather than bypassed ───────────────────────
  //
  // This route is the one live consumer of the CRM sheet's person names, and it
  // used to ignore the registry completely: it wrote `account_manager: "Anna"`
  // as a raw string and nothing anywhere said whether "Anna" was a person we
  // employ. The sheet spelling column, the admin screen built to hand-enter it
  // and the whole Ananya-is-Anna rationale fed no consumer at this end at all.
  //
  // WHAT IT DOES NOT DO, stated because the obvious change is the wrong one:
  // it does not write the resolved email over the sheet's name. tenants
  // .account_manager is free text that predates the registry and is rendered
  // verbatim as the AM badge in the chat sidebar and the settings panel;
  // replacing "Anna" with "ananya@hiddengem.media" would change three screens
  // that never asked for an identity. The capacity path already resolves this
  // exact column through bySheetName at read time (asana-sweep.ts,
  // loadCapacityInputs), so the join is not missing - what was missing was
  // anybody being TOLD when a name in the sheet resolves to nobody. That is a
  // reporting job and this is where the sheet is read, so it is done here.
  //
  // Both columns are tallied, separately. PLAN 7a counts six client-side
  // contacts sitting in the Marketing Assistant column - Kristin Ehrgott and
  // the rest - who correctly are not our staff, so an unresolved MA is often
  // the right answer and must not be mixed into the AM list, where it is
  // usually a missing alias.
  const registry = await tryGetPeopleResolver();
  if (registry.status === "unavailable") {
    console.warn(
      `[sync-sheet] the staff registry could not be read (${registry.reason}); AM and MA names are ` +
        `written as before and nothing checks them. Apply 00086_capacity_people.sql.`
    );
  }
  const amMisses = createUnresolvedTally();
  const maMisses = createUnresolvedTally();

  const matched: string[] = [];
  const unmatched: string[] = [];
  const failed: { name: string; error: string }[] = [];
  // Tenants whose stored tier was deliberately left alone this run because the
  // sheet cell was dirt or absent. Reported, so "nothing happened" is visible as
  // a decision rather than as silence.
  const tierPreserved: string[] = [];
  // Tenants whose stored business_type was left alone because the record had no
  // Business Type cell to read. Same rule, second column, reported separately so
  // it cannot hide inside the tier count.
  const typePreserved: string[] = [];
  // Tenants whose AM/MA landed but whose capacity columns were rejected by the
  // database. `dropped` says how much had to be given up to get the rest in.
  // See the write below for why this is a separate outcome from `failed`.
  const capacityWriteFailed: { name: string; error: string; dropped: string }[] = [];

  for (const tenant of tenants ?? []) {
    const assignment = resolveAssignment(tenant.name);
    if (!assignment) {
      unmatched.push(tenant.name);
      continue;
    }
    // Every AM and MA cell this run actually read, checked against the registry.
    // Recorded before the write rather than after it, because the question is
    // about the NAME and is unaffected by whether the tenant row updated. A
    // blank cell records nothing: the tally drops blank_query, which is the
    // difference between "no manager assigned" and "a manager we cannot place".
    if (registry.status === "ok") {
      amMisses.record(registry.resolver.bySheetName(assignment.am), tenant.name);
      maMisses.record(registry.resolver.bySheetName(assignment.ma), tenant.name);
    }
    // Authored against the generated type so account_manager and
    // marketing_assistant still get checked, then narrowed back for the call:
    // business_tier / business_type are real columns as of migration 00084 but
    // are not in src/types/database.ts until `supabase gen types` is re-run,
    // and supabase-js rejects unknown properties at the type level. Drop the
    // cast when the types are regenerated.
    //
    // assignmentOnly is held separately, and is byte-for-byte the payload this route
    // sent before capacity fields existed. It is what the retry below falls back to.
    const assignmentOnly: TenantUpdate = {
      account_manager: assignment.am || null,
      marketing_assistant: assignment.ma || null,
    };
    const update: TenantUpdate & {
      business_tier?: number | null;
      business_type?: string | null;
      business_tier_raw?: string | null;
    } = { ...assignmentOnly };
    if (capacityColumnsLive && tierCol >= 0) {
      // The whole point of tierStatus. A blank cell is an explicit
      // un-recording and clears the stored tier, exactly as a blank AM clears
      // the account manager. An UNREADABLE cell - dirt, or a cell this run never
      // read whole because the record stopped at or inside column 8 - does not get
      // to destroy a tier an earlier run read correctly: the column is left out of the update
      // entirely, so the stored value survives until the cell is fixed. Without
      // this, one pasted date in column H silently drops a client's weight by up
      // to 0.75 points on the next four-hourly run, with no copy of the old
      // value anywhere in the platform to restore from.
      if (assignment.tierStatus === "unreadable") tierPreserved.push(tenant.name);
      else update.business_tier = assignment.tier;
    }
    // Same rule for business type, because the same thing can happen to it: a
    // record that stopped at or inside column 15 says nothing about the business
    // type, and "says nothing" is not "says empty". business_type is a live weight input
    // (WEIGHT_TUNABLES.businessTypePoints, up to 0.5 points), so a null written
    // over a good value here is a client silently re-weighted every four hours.
    if (capacityColumnsLive && typeCol >= 0) {
      if (!assignment.businessTypeReadable) typePreserved.push(tenant.name);
      else update.business_type = assignment.businessType || null;
    }
    // The cell verbatim whenever there WAS a cell, whatever it said. It cannot
    // destroy anything because it IS the cell, and it is what makes "held a bold
    // zero" and "was empty" two different states in the database instead of one
    // shared null. It is also the audit trail for the preserve rule above: a
    // stored tier of 2 sitting next to a raw of "Oct 16, 2024" says the tier is
    // stale and why.
    //
    // The one case it must NOT be written is the one where there was no cell:
    // writing null then erases the audit trail for a tier this run has just
    // decided to preserve, which is the exact opposite of what the column is
    // for. tierStatus "unreadable" with a null raw is that case and only that
    // case - dirt keeps its text.
    if (tierRawColumnLive && tierCol >= 0 && !(assignment.tierStatus === "unreadable" && assignment.tierRaw === null)) {
      update.business_tier_raw = assignment.tierRaw;
    }

    // ONE write in the normal case, exactly as before: a tenant's row should move in
    // a single step and the two concerns should not be able to disagree with each
    // other mid-run.
    //
    // But the two concerns do not FAIL the same way, and that asymmetry is what this
    // retry is for. account_manager and marketing_assistant are free text and cannot
    // be rejected by the database. business_tier sits behind a CHECK constraint that
    // is applied BY HAND in this project - migrations are not run on deploy - so this
    // code can be talking to an older form of 00084, whose own comment records that
    // the stricter "between 1 and 9" version "has already been pasted at some sites".
    // Postgres rejects the WHOLE update statement when a CHECK fails, so a single
    // out-of-range tier would otherwise stop that tenant's AM and MA from ever being
    // updated again, silently, every four hours, visible only as one line in a cron
    // log. The pre-capacity route wrote two columns and could not fail this way;
    // adding capacity fields must not cost that.
    //
    // There is no probe that would let us avoid the failed attempt: PostgREST cannot
    // read pg_constraint, and an UPDATE matching zero rows never evaluates a CHECK at
    // all, so the write itself is the only honest test. Hence attempt-then-narrow
    // rather than test-then-write.
    //
    // The narrowing is TWO steps, not one, because the columns do not share a
    // fate. Only business_tier sits behind a CHECK; business_type and
    // business_tier_raw are plain text and cannot violate it. Jumping straight
    // to assignmentOnly on a tier rejection therefore throws away two columns
    // that would have landed - including business_tier_raw, whose entire stated
    // purpose (migration 00084) is to be the audit trail for this exact
    // situation, and business_type, a live weight input worth up to 0.5 points
    // that would then stay null and be re-lost every four hours. Step 1 drops
    // the one column that can be refused. Step 2 is the old all-or-nothing
    // fallback, reached only when step 1 fails too.
    const carriesCapacityFields = Object.keys(update).length > Object.keys(assignmentOnly).length;
    const carriesTier = "business_tier" in update;
    const carriesOtherCapacity = "business_type" in update || "business_tier_raw" in update;
    let logged = false;
    let { error: updErr } = await db
      .from("tenants")
      .update(update as TenantUpdate)
      .eq("id", tenant.id);
    if (updErr && carriesTier && carriesOtherCapacity) {
      // Step 1: drop business_tier ONLY. Keep business_type and
      // business_tier_raw, which no constraint can refuse.
      const withoutTier = { ...update };
      delete withoutTier.business_tier;
      const { error: tierlessErr } = await db.from("tenants").update(withoutTier as TenantUpdate).eq("id", tenant.id);
      if (!tierlessErr) {
        console.error(
          `[sync-sheet] business_tier rejected for "${tenant.name}" (${updErr.message}); AM/MA, business_type and business_tier_raw written anyway. If this is code 23514 the live CHECK is the pre-0 form of tenants_business_tier_range - re-apply migration 00084, and business_tier_raw holds the cell that was refused`
        );
        capacityWriteFailed.push({ name: tenant.name, error: updErr.message, dropped: "business_tier" });
        updErr = null;
      }
    }
    if (updErr && carriesCapacityFields) {
      // Step 2: strip the capacity columns and send the old payload. If THIS lands, the
      // assignment sync is intact and only the capacity write was refused, which is
      // a data-quality problem, not an outage.
      const { error: retryErr } = await db.from("tenants").update(assignmentOnly).eq("id", tenant.id);
      if (retryErr) {
        // Both failed, so the capacity fields were never the problem. Report the
        // assignment write's own verdict.
        console.error(
          `[sync-sheet] update failed for "${tenant.name}" with and without capacity fields: ${updErr.message} / ${retryErr.message}`
        );
        updErr = retryErr;
        logged = true;
      } else {
        console.error(
          `[sync-sheet] capacity columns rejected for "${tenant.name}" (${updErr.message}); AM/MA written anyway. If this is code 23514 the live CHECK is the pre-0 form of tenants_business_tier_range - re-apply migration 00084`
        );
        capacityWriteFailed.push({ name: tenant.name, error: updErr.message, dropped: "all capacity columns" });
        updErr = null;
      }
    }
    if (updErr) {
      if (!logged) console.error(`[sync-sheet] update failed for "${tenant.name}": ${updErr.message}`);
      failed.push({ name: tenant.name, error: updErr.message });
    } else {
      // `matched` keeps exactly its old meaning: this tenant's AM and MA are now what
      // the sheet says. It does not claim anything about the capacity columns.
      matched.push(tenant.name);
    }
  }

  if (unmatched.length) {
    console.warn(`[sync-sheet] tenants not matched in sheet: ${unmatched.join(", ")}`);
  }
  if (prefixMatchesWithheld.length) {
    console.warn(
      `[sync-sheet] ${prefixMatchesWithheld.length} tenants would have matched a sheet client by name prefix and were left untouched instead, because the CSV body did not look whole this run and a row missing from it is what turns an ambiguous name into a confident wrong answer: ${prefixMatchesWithheld.join(", ")}`
    );
  }

  const amUnresolved = amMisses.summary();
  const maUnresolved = maMisses.summary();
  for (const m of amUnresolved) {
    console.warn(
      `[sync-sheet] Account Manager "${m.query}" is ${m.reason} in the staff registry, on ${m.count} ` +
        `client${m.count === 1 ? "" : "s"} (${m.contexts.join(", ")}). The name is stored on the tenant ` +
        `as before; capacity attributes nothing to them until a sheet spelling is added at ` +
        `/admin/capacity-people.`
    );
  }
  if (maUnresolved.length) {
    console.warn(
      `[sync-sheet] ${maUnresolved.length} Marketing Assistant name(s) resolve to nobody: ` +
        `${maUnresolved.map((m) => `"${m.query}" x${m.count}`).join(", ")}. Some of these are ` +
        `client-side contacts who correctly are not our staff - that is what the registry gate is for.`
    );
  }

  return ok({
    matched,
    unmatched,
    failed,
    sheetClients: sheetKeys.length,
    // What the staff registry made of the names this run read. Reaches the
    // caller as well as the log for the same reason capacityFields does: the
    // settings panel shows a human the same run the cron logs.
    //
    // "unavailable" is not "everybody resolved". Migration 00086 is unapplied
    // in production as of 13 Aug 2026, so this reports unavailable there today,
    // and a panel that rendered that as a clean bill of health would be stating
    // the opposite of what happened.
    registry:
      registry.status === "ok"
        ? {
            status: "ok" as const,
            accountManagersUnresolved: amUnresolved,
            marketingAssistantsUnresolved: maUnresolved,
          }
        : { status: "unavailable" as const, reason: registry.reason },
    // Evidence about the RESPONSE rather than about any client. `complete` is the
    // gate on name-drift prefix matching: false means this run synced exact name
    // matches only. Measured 13 Aug 2026 by sweeping all 32,091 possible cut offsets
    // of the live 32,090-byte export through this handler: with the gate in place,
    // zero offsets write anything to a tenant that a whole body leaves untouched;
    // without it, 26,729 of them did. The shape half of the gate does not cover a cut
    // at an all-blank spacer row between client rows, measured this session at offset
    // 15,325 of a one-row-edited export; secondFetchMatched is what covers that.
    sheetFetch: {
      complete: sheetBodyComplete,
      records: records.length,
      headerWidth,
      // Which of the three tests failed. All three true is a whole document.
      everyRecordFullWidth: !anyRecordShort,
      endsPastLastClientRow: endsPastClientRows,
      // A second fetch of the same URL returned character-for-character what this run
      // parsed. Only asked when the two shape tests above passed, so false here with
      // either of them false means "not asked" rather than "disagreed" - read the three
      // together. The two lengths are decoded characters, not bytes: the sheet holds
      // non-ASCII client names ("Tàberg Falls"), so the live 32,090-byte export decodes
      // to 32,075 characters. The gate itself compares the strings, not the lengths.
      secondFetchMatched: refetchConfirmed,
      bodyLength: csv.length,
      secondFetchLength: refetched === null ? null : refetched.length,
      // Tenants a whole body would have prefix-matched, refused by this run. A
      // standing non-zero count here with rowsTooShort at 0 means the export's shape
      // changed rather than that a fetch was cut - see sheetBodyComplete.
      prefixMatchesWithheld: prefixMatchesWithheld.length,
      prefixMatchesWithheldSamples: prefixMatchesWithheld.slice(0, 8),
    },
    // Data quality reaches the caller as well as the log: the cron logs this
    // body, and the settings panel shows a human the same run.
    capacityFields: {
      columnsLive: capacityColumnsLive,
      tierRawColumnLive,
      tierColumn: tierCol,
      typeColumn: typeCol,
      tierRejected: tierRejected.length,
      tierRejectedSamples: tierRejected.slice(0, 8).map((r) => `${r.client}="${r.raw}"`),
      // The width every record is padded to by Google's export. Measured 74 on
      // the live tab, 12 Aug 2026. rowsTooShort is counted against this.
      headerWidth,
      // Sheet records narrower than the header row. Any non-zero count means the
      // fetched CSV was truncated or the tab was reshaped - fetch resolves with
      // res.ok on a cut body. The last field of each was thrown away as half read
      // rather than trusted, so nothing partial reached the database; what that
      // withheld is in tierPreserved and typePreserved, and rows past the cut are
      // absent from this run and show up in `unmatched`.
      // This counter is about DAMAGED records only. Whether rows went MISSING is a
      // separate question with its own answer, sheetFetch.complete: a cut landing on a
      // record boundary leaves this at 0 and sets that to false. Do not read a 0 here
      // as a clean fetch.
      rowsTooShort: rowsTooShort.length,
      rowsTooShortSamples: rowsTooShort.slice(0, 8).map((r) => `${r.client}(${r.width} cols)`),
      // Tenants whose stored tier this run refused to overwrite with null.
      tierPreserved: tierPreserved.length,
      tierPreservedSamples: tierPreserved.slice(0, 8),
      // Same, for business_type: the record had no Business Type cell to read.
      typePreserved: typePreserved.length,
      typePreservedSamples: typePreserved.slice(0, 8),
      // Read fine, stored fine, scored as the lightest tier in the book because
      // weight.ts recognises only these. Stored-but-worthless is its own state.
      scoredTiers: RECOGNISED_TIERS,
      tierOutsideWeightScale: tierUnscored.length,
      tierOutsideWeightScaleSamples: tierUnscored.slice(0, 8).map((r) => `${r.client}=${r.tier}`),
      // Tenants where AM/MA landed and some capacity column did not. NOT in `failed`:
      // `failed` means the assignment sync did not happen, and it still means only
      // that. A non-empty list here with code 23514 means the live CHECK constraint
      // is older than this route; re-apply migration 00084. `dropped` says how much
      // was given up: "business_tier" (business_type and business_tier_raw still
      // landed, so the refused cell is on record) or "all capacity columns".
      capacityWriteFailed: capacityWriteFailed.length,
      capacityWriteFailedSamples: capacityWriteFailed.slice(0, 8),
    },
  });
}
