// The client management Google Sheet, as a whole document rather than as one tab.
//
// ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
// /api/v1/admin/sync-sheet reads this spreadsheet with
// `export?format=csv` and NO gid, which returns the FIRST tab and only the
// first tab. The document has nine. Measured 14 Aug 2026:
//
//     Clients - Onboarding      <- the only one anything has ever read
//     MA Capacity               <- per-client marketing-assistant assignments
//     Reporting
//     Mastermind Clients        <- a second client segment with its own AMs
//     Client Promo Codes
//     Old Clients               <- where a churned client goes
//     AM Client Priority
//     Content Creator Roster
//     Dashboard DATA
//
// Eight ninths of the operational source of truth was invisible to the
// platform, and the cost is measurable rather than theoretical: Roundhouse
// Resort & Spa and Pine Valley Cabins sit on Old Clients, are still
// `is_active` tenants, and were still being counted on Ananya's and Nicole's
// capacity books on the day this was written.
//
// This module reads. It has no write path and must not grow one: what to do
// about drift - create a tenant, deactivate a churned one, rename - is a
// decision with consequences outside this codebase, and the sync's own
// tenant-driven design (it walks tenants and looks each up, it never inserts)
// is deliberate for the same reason.

/** The client management sheet. Same id sync-sheet uses; stated once here. */
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

export const CRM_SHEET_ID = "1oEUngQE3ZXc6U4ciRkkg55UrlR-M065kTmCzG8HFhM4";

export type SheetTab = { gid: string; name: string };

/**
 * RFC4180-ish CSV, moved here VERBATIM from sync-sheet so there is one parser.
 *
 * The trim on every field is part of the behaviour, not a tidy-up: sync-sheet
 * has always compared trimmed cells and a second parser that did not would
 * disagree with it about whether a name matches. Changing it changes the sync.
 */
export function parseCsv(csv: string): string[][] {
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

/**
 * Every tab in the document, by gid and caption.
 *
 * ── WHY NOT gviz?sheet=NAME, WHICH WOULD BE SHORTER ────────────────────────
 * Because it fails silently in the one direction that matters. sync-performance
 * documents it at length: "gviz silently serves the FIRST tab for unknown
 * names", so a renamed or mistyped tab does not error, it returns somebody
 * else's data and every downstream comparison is confidently wrong. Addressing
 * by gid cannot do that: a wrong gid is an error, not a substitution.
 *
 * The scrape is the same one sync-ads-roi already relies on. It is fragile in
 * the honest direction - if Google changes the markup this returns fewer tabs
 * or none, and the caller reports which expected tabs it could not find rather
 * than carrying on with a partial document.
 */
export async function discoverTabs(sheetId: string = CRM_SHEET_ID): Promise<SheetTab[]> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}`, withDeadline({
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; HiddenGemSync/1.0)",
      Accept: "text/html,application/xhtml+xml",
    },
    cache: "no-store",
  }, NET_TIMEOUT.bulk));
  if (!res.ok) throw new Error(`Sheet HTML fetch failed: HTTP ${res.status}`);
  const html = await res.text();

  // Ordered gids out of the embedded JSON: [index,0,\"GID\"
  const gidByIndex = new Map<number, string>();
  for (const m of html.matchAll(/\[(\d+),0,\\"(\d+)\\"/g)) {
    const idx = Number.parseInt(m[1], 10);
    if (!gidByIndex.has(idx)) gidByIndex.set(idx, m[2]);
  }
  // Ordered captions out of the rendered tab strip.
  const captions = [...html.matchAll(/class="goog-inline-block docs-sheet-tab-caption"[^>]*>([^<]+)</g)]
    .map((m) => decodeEntities(m[1].trim()));

  const gids = [...gidByIndex.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  const out: SheetTab[] = [];
  for (let i = 0; i < Math.min(gids.length, captions.length); i++) {
    out.push({ gid: gids[i], name: captions[i] });
  }
  return out;
}

/** Google escapes tab captions as HTML. "Clients &amp; Co" is not a tab name. */
function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** One tab's rows. By gid, never by name - see discoverTabs. */
export async function fetchTab(gid: string, sheetId: string = CRM_SHEET_ID): Promise<string[][]> {
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${encodeURIComponent(gid)}`;
  const res = await fetch(url, withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
  if (!res.ok) throw new Error(`Tab ${gid} fetch failed: HTTP ${res.status}`);
  return parseCsv(await res.text());
}

/** Find a tab by caption, case- and space-insensitively. Null when absent, so
 *  the caller can SAY it is absent rather than read the wrong tab. */
export function tabNamed(tabs: SheetTab[], name: string): SheetTab | null {
  const want = name.toLowerCase().replace(/\s+/g, " ").trim();
  return tabs.find((t) => t.name.toLowerCase().replace(/\s+/g, " ").trim() === want) ?? null;
}

/**
 * Comparing a sheet cell to a tenant name.
 *
 * Deliberately lossy in the ways the sheet is: trailing "**" markers, curly
 * apostrophes, & vs "and", and punctuation generally. It is NOT lossy about
 * words - "Stay Saluda" and "Stay Saluda NC" normalise differently, and they
 * should, because that difference is drift somebody has to see.
 */
export function normaliseName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\*+/g, " ")
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Rows that are furniture, not clients.
 *
 * These tabs are working documents: they carry instruction rows, template
 * scaffolding and repeated headers between blocks. "Copy & Paste incomplete
 * sections -->" was being reported as a Mastermind client with no tenant, which
 * is the sort of noise that teaches somebody to stop reading the report.
 *
 * Deliberately narrow. It matches arrows, the literal words of the two template
 * rows in this document, and repeated column headers - NOT anything that merely
 * looks odd, because a real client with an unusual name must never be filtered
 * out silently.
 */
function isFurniture(name: string): boolean {
  const n = normaliseName(name);
  if (!n) return true;
  if (n === "client business" || n === "client" || n === "old clients") return true;
  if (/-->|<--|→|←/.test(name)) return true;
  return /^(copy and paste|copy paste|template|example|instructions?)\b/.test(n);
}

/**
 * A sheet name against the platform's tenant names.
 *
 * THREE PASSES, AND THE POINT IS THE LABEL, NOT THE HIT. A report that says
 * "this client has no tenant" when the truth is "this client is spelled
 * differently in two tabs" is worse than no report: the reader checks two of
 * them, finds both are really the same client, and stops trusting the list.
 *
 *   exact   the names normalise identically
 *   prefix  one name is the other plus more words. "Stay Saluda" / "Stay Saluda
 *           NC" - a rename the sync cannot follow, since its update payload
 *           never writes name.
 *   tokens  most words in common, which catches a typo mid-word ("Cohost
 *           Comapny") and a dropped suffix ("Dwell" / "Dwell Luxury Rentals").
 *
 * Ambiguity refuses rather than guesses, the same rule sync-sheet's own prefix
 * fallback follows: if two tenants match equally well the answer is null, and
 * the caller reports it as unmatched for a human to settle.
 */
export function matchTenant<T extends { name: string }>(
  sheetName: string,
  tenants: readonly T[]
): { tenant: T; how: "exact" | "prefix" | "tokens" } | null {
  const key = normaliseName(sheetName);
  if (!key) return null;

  const exact = tenants.filter((t) => normaliseName(t.name) === key);
  if (exact.length === 1) return { tenant: exact[0], how: "exact" };
  // REDUNDANT BUT KEPT, and labelled so nobody deletes it believing a test
  // covers it. Two tenants that normalise identically also squash identically,
  // so the squash tie-break below returns null for the same input and mutating
  // this line away changes no answer - scripts/sheet-reconcile-proof.ts stays
  // green when it is removed, which was checked rather than assumed. It stays
  // because it states the intent where a reader looks for it, and because the
  // squash pass is the one most likely to be rewritten.
  if (exact.length > 1) return null;

  const prefix = tenants.filter((t) => {
    const k = normaliseName(t.name);
    return k !== key && (key.startsWith(`${k} `) || k.startsWith(`${key} `));
  });
  if (prefix.length === 1) return { tenant: prefix[0], how: "prefix" };
  if (prefix.length > 1) return null;

  // Spacing only. "StayLuxe" in the platform against "Stay Luxe" in the MA tab
  // is one client written two ways, and no token or prefix test can see it
  // because they share no whole word. Squashing whitespace is safe in a way
  // edit distance is not: it cannot invent a relationship, it can only notice
  // that two strings are the same letters. A typo still fails this - "Cohost
  // Comapny" does not squash onto "The Cohost Company" - and that is correct,
  // because a typo in the sheet is a thing somebody should be told about
  // rather than a thing this function should paper over.
  const squash = (s: string) => s.replace(/ /g, "");
  const squashed = tenants.filter((t) => squash(normaliseName(t.name)) === squash(key));
  if (squashed.length === 1) return { tenant: squashed[0], how: "tokens" };
  if (squashed.length > 1) return null;

  // Token overlap. Both directions must be mostly covered, so "Stay Saluda"
  // does not swallow "Stay Different" on the strength of one shared word.
  const want = new Set(key.split(" ").filter(Boolean));
  let best: { tenant: T; score: number } | null = null;
  let tied = false;
  for (const t of tenants) {
    const have = new Set(normaliseName(t.name).split(" ").filter(Boolean));
    if (!want.size || !have.size) continue;
    let shared = 0;
    for (const w of want) if (have.has(w)) shared++;
    const score = Math.min(shared / want.size, shared / have.size);
    if (score < 0.6) continue;
    if (!best || score > best.score) { best = { tenant: t, score }; tied = false; }
    else if (score === best.score) tied = true;
  }
  return best && !tied ? { tenant: best.tenant, how: "tokens" } : null;
}

export type SheetClient = {
  name: string;
  accountManager: string | null;
  marketingAssistant: string | null;
  /** Which tab it was read from, so a report can say where a name came from. */
  tab: string;
};

/**
 * Client rows out of a phase-style tab (Clients - Onboarding, Old Clients,
 * Mastermind Clients). All three share a layout: row 0 is a section banner,
 * row 1 is the column header, data starts at row 2, and column 1 is the client.
 *
 * Mastermind has no Marketing Assistant column - its column 3 is Client Name, a
 * person - so the caller passes maCol: null rather than reading a human's name
 * as an assistant.
 */
export function clientsFrom(
  records: string[][],
  tab: string,
  opts: { nameCol?: number; amCol?: number; maCol?: number | null; firstDataRow?: number } = {}
): SheetClient[] {
  const { nameCol = 1, amCol = 2, maCol = 3, firstDataRow = 2 } = opts;
  const out: SheetClient[] = [];
  const seen = new Set<string>();
  for (const r of records.slice(firstDataRow)) {
    const name = (r[nameCol] ?? "").trim();
    if (!name) continue;
    // Instruction rows, template scaffolding and headers repeated between
    // blocks are all real in these tabs. See isFurniture.
    if (isFurniture(name)) continue;
    const key = normaliseName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      accountManager: (r[amCol] ?? "").trim() || null,
      marketingAssistant: maCol === null ? null : (r[maCol] ?? "").trim() || null,
      tab,
    });
  }
  return out;
}

export type MaAssignment = {
  client: string;
  marketingAssistant: string;
  accountManager: string | null;
  /** Which of the three service columns this MA actually runs for this client.
   *  "Not Needed" is a real value in this sheet and is NOT a yes. */
  services: string[];
};

/**
 * The MA Capacity tab: one row per client per marketing assistant.
 *
 * This is the per-client marketing-assistant data the platform has never had.
 * The capacity board could only see an MA through the Account Manager column,
 * which by definition never names one, so every MA matched zero clients and
 * their books were assembled from unmapped Asana boards at a flat weight.
 *
 * Header row 0, data from row 1:
 *   0 Client | 1 MA | 2 AM | 3 Client # | 4 Reels | 5 Emails | 6 Stories/Carousels/TikTok
 */
export function maAssignmentsFrom(records: string[][]): MaAssignment[] {
  const SERVICE_COLS: Array<[number, string]> = [
    [4, "reels"],
    [5, "emails"],
    [6, "stories_carousels_tiktok"],
  ];
  const out: MaAssignment[] = [];
  for (const r of records.slice(1)) {
    const client = (r[0] ?? "").trim();
    const ma = (r[1] ?? "").trim();
    if (!client || !ma) continue;
    if (isFurniture(client)) continue;
    const services: string[] = [];
    for (const [col, label] of SERVICE_COLS) {
      // Only a literal yes counts. "Not Needed" is a decision that this MA does
      // NOT run that service, and reading it as truthy would weight work nobody
      // is doing.
      if ((r[col] ?? "").trim().toLowerCase() === "yes") services.push(label);
    }
    out.push({
      client,
      marketingAssistant: ma,
      accountManager: (r[2] ?? "").trim() || null,
      services,
    });
  }
  return out;
}
