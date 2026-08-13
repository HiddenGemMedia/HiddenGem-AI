// Asana project -> client, by auto-matching with a human review screen.
//
// THE PROBLEM, in one number: capacity_client_map has a migration (00087) and a
// reader (loadCapacityInputs in asana-sweep.ts) and no writer at all, so it is
// empty on every database. Empty, every Asana project resolves to itself -
// client_key falls back to `asana:<project gid>` - and the client book renders
// about 221 boards as work against a project rather than against a client.
//
// THE RULE THIS FILE INHERITS, and it is not negotiable: no fuzzy matching. PLAN
// section 7 records what a name join cost one table over (Anna on our client
// records is Ananya Arora in Asana; joining by name produced two rows that both
// looked fine and were both wrong), and a client-side version of that mistake is
// not better for being about a company. So the matcher here is the EXACT one
// already running in src/app/api/v1/admin/sync-sheet/route.ts: exact on a
// normalized key first, then a unique prefix match either way, and a refusal -
// never a pick - when more than one candidate answers.
//
// A board that does not resolve stays UNRESOLVED and visible. It gets no row in
// capacity_client_map, so the sweep keeps reporting it under its own project key,
// which is true and useless-but-safe, and the review screen lists it at the top
// of the queue weighted by how much open work is riding on it.
//
// Relative imports only. Nothing under netlify/functions/ reaches this module
// today, but asana-sweep.ts (which does) is one import away and the esbuild
// bundle has no alias configuration, so an "@/" here is a production-only
// runtime failure waiting for the first person who wires it into the cron.
import type { SupabaseClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// The normalizer, copied deliberately from the sync-sheet route
// ---------------------------------------------------------------------------

/**
 * A client or board name to its comparison key.
 *
 * BYTE FOR BYTE THE SAME FUNCTION as `normalize` in
 * src/app/api/v1/admin/sync-sheet/route.ts, and it is copied rather than
 * imported because that file is a Next route handler using "@/" aliases: pulling
 * it into a capacity module would drag a route's import graph into anything that
 * later reaches this one from a Netlify function, which is the failure
 * CAPACITY_SCHEMA.md's last section is about.
 *
 * A copy of a fact is a liability unless something checks the two copies agree,
 * so scripts/capacity-client-map-proof.ts reads the body of `normalize` out of
 * the route's source and asserts it is identical to this one. The day somebody
 * changes one, the proof goes red rather than the two matchers quietly
 * disagreeing about which client a board belongs to.
 *
 * Diacritics are stripped BEFORE the a-z filter, so an accented name still
 * matches. Everything that is not a letter or a digit is removed, so "Stay
 * Saluda, NC" and "stay saluda nc" are one key.
 */
export function normalizeClientName(s: string): string {
  // Strip diacritics before the a-z filter so accented names still match
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The same name, as the WORDS the normalizer welded together.
 *
 * `normalizeClientName("Stay Saluda NC")` is "staysaludanc" and the spaces are
 * gone, which is the point of it - "Stay Saluda, NC" and "stay saluda nc" have to
 * be one key. The cost is that a prefix test over that key cannot tell "Stay" +
 * "Saluda NC" from "Stay" + "bridge Suites", and both answer `startsWith`.
 *
 * INVARIANT, asserted in scripts/capacity-client-map-proof.ts section G2b:
 * `nameWords(s).join("") === normalizeClientName(s)` for every string. The word
 * list is a different VIEW of the same key, never a different key, so a boundary
 * measured here is a boundary in the string the matcher actually compares. The
 * day somebody edits one of these two functions and not the other, that assertion
 * goes red instead of the boundaries quietly landing in the wrong places.
 */
export function nameWords(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * The shortest key a prefix match may be made on, in normalized characters.
 *
 * A one or two character client name is a prefix of a large share of the
 * workspace and is word-aligned in plenty of it ("A" against "A Team"), so the
 * boundary rule alone does not save it. Below this length the relation carries
 * no evidence and the board goes to the queue for a human, which is what the
 * queue is for.
 */
export const MIN_PREFIX_KEY = 3;

/**
 * Does `shortKey` end where a WORD of `longName` ends?
 *
 * "stay" against "Stay Saluda NC" -> the words are stay|saluda|nc, so the legal
 * cut points are 4, 10 and 12, and 4 is one of them: aligned.
 * "stay" against "Staybridge Suites" -> staybridge|suites, cut points 10 and 16:
 * NOT aligned, and this is the whole defect. Staybridge's entire open-task load
 * was being attributed to a client called "Stay" at confidence "prefix", written
 * without a human ever seeing it, and never re-proposed afterwards because
 * buildReview filters out every gid that already has a stored row.
 *
 * Name drift, which the prefix half exists for, is unaffected: it is drift at the
 * END of a name ("Stay Saluda" vs "Stay Saluda NC", "Treetop Escapes" vs "Treetop
 * Escapes LLC") and every one of those cuts on a word.
 *
 * THE COST, stated rather than discovered later: a board written with no spaces
 * at all ("StaySaludaNCMarketing") is one word, so it has one cut point and its
 * client no longer prefix-matches it. That board goes to the review queue as
 * loose_prefix with the client named, and somebody maps it in one click. A
 * refusal a person can see and fix is the direction this module is built in; the
 * alternative was a mapping nobody ever sees.
 */
export function prefixIsWordAligned(shortKey: string, longName: string): boolean {
  if (!shortKey) return false;
  let at = 0;
  for (const word of nameWords(longName)) {
    at += word.length;
    if (at === shortKey.length) return true;
    if (at > shortKey.length) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The shapes
// ---------------------------------------------------------------------------

/** One active Asana board, with the open work riding on it. */
export type AsanaBoard = {
  gid: string;
  name: string;
  /** Open tasks the sweep has seen on this board. The size of the decision. */
  openTasks: number;
};

/**
 * One client we could map a board to.
 *
 * `key` is the client_key CAPACITY_SCHEMA.md defines: the tenant uuid as text
 * where there is a tenant, else `name:<lowercased trimmed name>`. It is resolved
 * by the caller rather than here, because the preference order belongs to the
 * schema contract and not to a matcher.
 */
export type ClientRecord = {
  key: string;
  name: string;
  tenantId: string | null;
};

/** How confident the mapping is, and it is the only vocabulary the column takes. */
export type MatchConfidence = "exact" | "prefix" | "manual";

/** A board this run is prepared to map, and why. */
export type Proposal = {
  gid: string;
  boardName: string;
  openTasks: number;
  clientKey: string;
  clientName: string;
  tenantId: string | null;
  confidence: Exclude<MatchConfidence, "manual">;
};

/**
 * A board this run REFUSED to map, and why.
 *
 * Refusals are not stored. capacity_client_map's CHECK constraint requires a row
 * to name a tenant or a key, so there is no way to record "this board maps to
 * nothing" without inventing a mapping, and a row that said so would be a claim
 * the run is not making. The absence of a row IS the refusal, the sweep reads it
 * as "report this under its own project key", and this list is recomputed on
 * every read of the review screen so it can never go stale against the table.
 */
export type Refusal = {
  gid: string;
  boardName: string;
  openTasks: number;
  /**
   *  ambiguous          - more than one client answered. Picking one is the exact
   *                       guess this module refuses to make.
   *  no_match           - no client answered at all. Usually an internal board.
   *  withheld_incomplete - a unique prefix match was available and was refused,
   *                       because this run could not prove it had read the whole
   *                       client list. Uniqueness measured against a partial list
   *                       is not uniqueness. Same gate the sync route puts in
   *                       front of its own prefix half.
   *  loose_prefix       - exactly one client answered, and the only thing it had
   *                       in common with the board was the middle of a word
   *                       ("Stay" against "Staybridge Suites") or a key too short
   *                       to mean anything. A unique candidate is not evidence
   *                       when the relation that produced it is not evidence.
   */
  reason: "ambiguous" | "no_match" | "withheld_incomplete" | "loose_prefix";
  /** The clients that answered, by name, sorted. Empty for no_match. */
  candidates: string[];
};

export type MatchRun = {
  proposals: Proposal[];
  refusals: Refusal[];
};

// ---------------------------------------------------------------------------
// The matcher. PURE.
// ---------------------------------------------------------------------------

/**
 * Every board against every client, exact then unique prefix, refusing ties.
 *
 * PURE, and it takes both lists as arguments, because every interesting case
 * here is a shape of input ("Treetop" against "Treetop Escapes" and "Treetop
 * Hideaways") and a matcher that can only be exercised through a database is a
 * matcher nobody exercises.
 *
 * THREE DELIBERATE DIFFERENCES FROM THE SYNC ROUTE'S COPY, each because the
 * direction of the join is reversed and the cost of a wrong answer is different:
 *
 *  1. A key claimed by TWO clients is ambiguous here. The sync route builds
 *     `sheetMap[key] = row` and the last row wins, which is survivable there
 *     because the sheet is one row per client by construction. Here the client
 *     list comes from `tenants`, where two rows can genuinely normalize to the
 *     same key, and silently taking the last one would attach a board's whole
 *     load to whichever tenant the database returned second. It falls out of the
 *     prefix half rather than needing a branch of its own - see the exact block.
 *  2. Ambiguity is recorded with its candidates rather than only counted, because
 *     the whole point of this run is to hand a human a queue they can act on, and
 *     "ambiguous" with no names attached is not actionable.
 *  3. `clientListComplete` is a parameter rather than a closure variable, so the
 *     withheld case is reachable from a test without a truncated HTTP body.
 *  4. The prefix half has a MINIMUM LENGTH and a WORD BOUNDARY. The sync route's
 *     copy has neither (route.ts, `sheetKeys.filter(k => k.startsWith(key) ||
 *     key.startsWith(k))`), and it survives there because both sides of that join
 *     are client names off one document: a sheet client and a tenant are the same
 *     kind of thing spelled two ways. Here one side is an Asana BOARD, and boards
 *     are named for teams, retainers and internal process as often as for clients,
 *     so the loose relation fires on pairs that are not two spellings of anything.
 *     Measured: a client named "Stay" claimed "Staybridge Suites" and all of its
 *     open work, at confidence "prefix", with no human in the loop. See
 *     `prefixIsWordAligned`. The normalizer is still character for character the
 *     route's, and G1 still asserts that; this is a rule ON TOP of the same key.
 *
 * @param clientListComplete false when the caller could not prove it read every
 *   client. The exact half still runs - losing rows cannot make an exact match
 *   wrong, it can only make it absent - and the prefix half stands down, because
 *   deleting the competitor that made a name ambiguous is exactly what turns a
 *   refusal into a confident wrong answer.
 */
export function matchBoards(
  boards: ReadonlyArray<AsanaBoard>,
  clients: ReadonlyArray<ClientRecord>,
  clientListComplete = true
): MatchRun {
  // key -> every client claiming it. A list, not a client, so a collision is
  // detectable instead of being resolved by insertion order.
  const byKey = new Map<string, ClientRecord[]>();
  for (const c of clients) {
    const key = normalizeClientName(c.name ?? "");
    if (!key) continue;
    const bucket = byKey.get(key);
    if (bucket) {
      if (!bucket.some((x) => x.key === c.key)) bucket.push(c);
    } else {
      byKey.set(key, [c]);
    }
  }
  const keys = [...byKey.keys()];

  const proposals: Proposal[] = [];
  const refusals: Refusal[] = [];

  const names = (bucket: ClientRecord[]): string[] => bucket.map((c) => c.name).sort();

  for (const board of boards) {
    const key = normalizeClientName(board.name ?? "");
    const base = { gid: board.gid, boardName: board.name, openTasks: board.openTasks };

    if (!key) {
      refusals.push({ ...base, reason: "no_match", candidates: [] });
      continue;
    }

    // Exact first, and ONLY when exactly one client claims the key. Unaffected by
    // an incomplete client list: losing rows cannot make an exact match wrong, it
    // can only make it absent.
    //
    // Two clients claiming one key falls through to the prefix half below, which
    // refuses it - the exact key is always among its own candidate keys, so the
    // candidate list is a superset of this bucket and its length is always > 1.
    // There WAS a separate refusal here for that case and it has been deleted:
    // scripts/capacity-client-map-proof.ts could not make it fail, because
    // removing it changed no outcome, and an unfalsifiable branch is the thing
    // eleven rounds of this project have shipped false greens on. The assertion
    // about two clients normalizing to one key stayed; it is protected by
    // cm1-ambiguous-prefix-picks-first instead.
    const exact = byKey.get(key);
    if (exact && exact.length === 1) {
      proposals.push({
        ...base,
        clientKey: exact[0].key,
        clientName: exact[0].name,
        tenantId: exact[0].tenantId,
        confidence: "exact",
      });
      continue;
    }

    // Then a unique prefix match, either way, to absorb the name drift that is
    // routine between an Asana board title and a client record ("Stay Saluda" vs
    // "Stay Saluda NC").
    const candidateKeys = keys.filter((k) => k.startsWith(key) || key.startsWith(k));
    const candidates = candidateKeys.flatMap((k) => byKey.get(k) ?? []);
    if (candidates.length === 0) {
      refusals.push({ ...base, reason: "no_match", candidates: [] });
      continue;
    }
    if (candidates.length > 1) {
      refusals.push({ ...base, reason: "ambiguous", candidates: names(candidates) });
      continue;
    }

    // ── the prefix relation has to be worth something ────────────────────────
    //
    // `startsWith` either way, with no minimum length and no word boundary, is a
    // matcher that answers CONFIDENTLY and WRONGLY. Measured on this module before
    // this gate existed: a client named "Stay" claimed both "Stay Saluda NC" and
    // "Staybridge Suites" at confidence "prefix", and a client named "A" claimed
    // "Acme Rentals". Nothing recovers from that on its own - the row is written
    // with no human in the loop, and buildReview filters out every gid that
    // already has a stored row, so a wrong auto row is never re-proposed and never
    // re-examined.
    //
    // This gate only ever turns a proposal into a REFUSAL. It is applied AFTER the
    // ambiguity test, deliberately and not as an accident of ordering: dropping a
    // candidate before that test would let a two-candidate refusal become a
    // one-candidate proposal, which is the direction this file exists to refuse.
    // Every proposal that survives here was already a proposal before the gate.
    //
    // Ahead of the clientListComplete gate too. Both are refusals, so only the
    // reason differs, and "withheld because the list was partial" tells the
    // operator to re-run with a whole list - which would change nothing here,
    // because a relation this weak is refused on a whole list as well.
    const only = candidates[0];
    // The key it was bucketed under, recomputed from the one function that
    // decides what a key is rather than carried alongside it in a second shape.
    const onlyKey = normalizeClientName(only.name ?? "");
    const boardIsShorter = key.length <= onlyKey.length;
    const shortKey = boardIsShorter ? key : onlyKey;
    const longName = boardIsShorter ? only.name : board.name ?? "";
    if (shortKey.length < MIN_PREFIX_KEY || !prefixIsWordAligned(shortKey, longName)) {
      refusals.push({ ...base, reason: "loose_prefix", candidates: names(candidates) });
      continue;
    }

    if (!clientListComplete) {
      refusals.push({ ...base, reason: "withheld_incomplete", candidates: names(candidates) });
      continue;
    }
    proposals.push({
      ...base,
      clientKey: candidates[0].key,
      clientName: candidates[0].name,
      tenantId: candidates[0].tenantId,
      confidence: "prefix",
    });
  }

  // Heaviest first, so the review queue is ordered by how much load is riding on
  // an unresolved board rather than by whatever order Asana returned.
  refusals.sort((a, b) => b.openTasks - a.openTasks || a.boardName.localeCompare(b.boardName));
  proposals.sort((a, b) => b.openTasks - a.openTasks || a.boardName.localeCompare(b.boardName));
  return { proposals, refusals };
}

// ---------------------------------------------------------------------------
// Reading what there is to match
// ---------------------------------------------------------------------------

/** A read that knows whether it got everything. */
type PagedRead<T> = { rows: T[]; complete: boolean; error: string | null };

/**
 * Every row of a table, paged, with an explicit completeness answer.
 *
 * PostgREST caps a response and supabase-js does not complain about it, so a
 * single .select() over capacity_tasks silently returns the first page and the
 * caller counts open tasks over a fraction of the workspace. That is not a
 * cosmetic error here: the review queue is ORDERED by open task count, and the
 * prefix half of the matcher decides uniqueness by counting the client rows it
 * can see. Both need to know whether the list is whole, which is what the exact
 * count is for.
 */
async function readAll<T extends Record<string, unknown>>(
  db: SupabaseClient,
  table: string,
  columns: string
): Promise<PagedRead<T>> {
  const PAGE = 1000;
  const rows: T[] = [];
  let expected: number | null = null;
  for (let from = 0; ; from += PAGE) {
    const res = await db
      .from(table)
      .select(columns, { count: "exact" })
      .range(from, from + PAGE - 1);
    if (res.error) return { rows, complete: false, error: res.error.message };
    if (expected === null && typeof res.count === "number") expected = res.count;
    const page = (res.data ?? []) as unknown as T[];
    rows.push(...page);
    if (page.length < PAGE) break;
    // A defensive stop. Without it a stand-in that ignores range() loops for ever.
    if (expected !== null && rows.length >= expected) break;
    if (from > 200_000) return { rows, complete: false, error: `${table}: refused to page past 200000 rows` };
  }
  return { rows, complete: expected === null ? false : rows.length >= expected, error: null };
}

/** Boards the sweep has actually seen, with their open task counts. */
export type BoardRead = {
  boards: AsanaBoard[];
  complete: boolean;
  /** Null when the read worked. A sentence naming the table when it did not. */
  fault: string | null;
};

/**
 * Every Asana board carrying open work, from capacity_tasks.
 *
 * capacity_tasks rather than a live Asana call, deliberately. It is the sweep's
 * 30-minute mirror of every open task with `project_gids` and `project_names`
 * beside each one, so it already knows both the board list and the load on each
 * board, and it needs no Asana token in a request handler. The cost is stated
 * rather than hidden: a board with NO open tasks does not appear here at all. It
 * is also not a board anybody needs to map this week, since nothing would be
 * attributed through it, and the next sweep after work lands on it puts it in the
 * queue.
 */
export async function loadBoards(db: SupabaseClient): Promise<BoardRead> {
  const read = await readAll<{ project_gids?: unknown; project_names?: unknown }>(
    db,
    "capacity_tasks",
    "project_gids, project_names"
  );
  if (read.error) {
    return {
      boards: [],
      complete: false,
      fault:
        `capacity_tasks could not be read (${read.error}). It is defined in ` +
        `00087_capacity_sweep_state.sql and written by the 30-minute sweep; until that ` +
        `migration is applied and a sweep has run, there is no board list to match against.`,
    };
  }

  const seen = new Map<string, { name: string; openTasks: number }>();
  for (const row of read.rows) {
    const gids = Array.isArray(row.project_gids) ? (row.project_gids as unknown[]).map(String) : [];
    const namesArr = Array.isArray(row.project_names) ? (row.project_names as unknown[]).map(String) : [];
    for (let i = 0; i < gids.length; i++) {
      const gid = gids[i].trim();
      if (!gid) continue;
      const name = (namesArr[i] ?? "").trim();
      const entry = seen.get(gid);
      if (entry) {
        entry.openTasks += 1;
        // A board whose name arrived blank on one task and populated on another
        // keeps the populated one. The gid is the identity; the name is display.
        if (!entry.name && name) entry.name = name;
      } else {
        seen.set(gid, { name, openTasks: 1 });
      }
    }
  }

  const boards = [...seen.entries()]
    .map(([gid, v]) => ({ gid, name: v.name, openTasks: v.openTasks }))
    .sort((a, b) => b.openTasks - a.openTasks || a.name.localeCompare(b.name));
  return { boards, complete: read.complete, fault: null };
}

export type ClientRead = {
  clients: ClientRecord[];
  complete: boolean;
  fault: string | null;
};

/**
 * The client list: every tenant, keyed the way CAPACITY_SCHEMA.md says to key one.
 *
 * `tenants` is the CRM sheet's client list as it exists in this database -
 * /api/v1/admin/sync-sheet is what fills its name, account manager, tier and
 * business type columns from the sheet every four hours. This matcher does NOT
 * re-fetch the sheet CSV: doing so would put a second copy of that route's
 * quote-aware parser, its truncation detection and its skip lists in a second
 * place, and two parsers of one document is how they drift.
 *
 * The consequence, said out loud: a client that is on the sheet and has no
 * tenants row cannot be matched here. It shows up as an unresolved board with
 * reason no_match, which is the correct answer - "we have no client record for
 * this" - and the fix is to create the tenant, not to invent a mapping.
 */
export async function loadClients(db: SupabaseClient): Promise<ClientRead> {
  const read = await readAll<{ id?: unknown; name?: unknown }>(db, "tenants", "id, name");
  if (read.error) {
    return { clients: [], complete: false, fault: `tenants could not be read (${read.error})` };
  }
  const clients: ClientRecord[] = [];
  for (const row of read.rows) {
    const id = row.id == null ? "" : String(row.id).trim();
    const name = row.name == null ? "" : String(row.name).trim();
    if (!id || !name) continue;
    // The schema contract's preference order: the tenant uuid as text.
    clients.push({ key: id, name, tenantId: id });
  }
  return { clients, complete: read.complete, fault: null };
}

// ---------------------------------------------------------------------------
// What is already stored
// ---------------------------------------------------------------------------

/** One stored row of capacity_client_map, as this module reads it. */
export type StoredMapping = {
  gid: string;
  tenantId: string | null;
  clientKey: string | null;
  clientName: string | null;
  confidence: MatchConfidence | null;
  manualOverride: boolean;
  note: string | null;
};

export type StoredRead = {
  rows: StoredMapping[];
  fault: string | null;
  /**
   * False when 00089 has not been pasted, so the provenance columns are missing.
   * The mapping still reads; what is lost is the ability to tell an auto row from
   * a hand-made one, which is exactly the fact a re-run must not get wrong. The
   * writer refuses to run in that state rather than overwriting somebody's work.
   */
  provenanceColumnsLive: boolean;
};

const PROVENANCE_COLUMNS = "match_confidence, manual_override, matched_at, asana_project_name";

export async function loadStoredMappings(db: SupabaseClient): Promise<StoredRead> {
  const withProvenance = await db
    .from("capacity_client_map")
    .select(`asana_project_gid, tenant_id, client_key, client_name, note, ${PROVENANCE_COLUMNS}`);

  if (!withProvenance.error) {
    return {
      rows: (withProvenance.data ?? []).map(toStored),
      fault: null,
      provenanceColumnsLive: true,
    };
  }

  // 00089 unapplied. Fall back to the 00087 column set so the screen can still
  // show what is mapped and say why it cannot write.
  const bare = await db
    .from("capacity_client_map")
    .select("asana_project_gid, tenant_id, client_key, client_name, note");
  if (bare.error) {
    return {
      rows: [],
      fault:
        `capacity_client_map could not be read (${bare.error.message}). It is defined in ` +
        `00087_capacity_sweep_state.sql - paste that, then 00089_capacity_client_map_provenance.sql.`,
      provenanceColumnsLive: false,
    };
  }
  return { rows: (bare.data ?? []).map(toStored), fault: null, provenanceColumnsLive: false };
}

function toStored(r: Record<string, unknown>): StoredMapping {
  const conf = r.match_confidence == null ? null : String(r.match_confidence);
  return {
    gid: String(r.asana_project_gid ?? ""),
    tenantId: r.tenant_id == null ? null : String(r.tenant_id),
    clientKey: r.client_key == null ? null : String(r.client_key),
    clientName: r.client_name == null ? null : String(r.client_name),
    confidence: conf === "exact" || conf === "prefix" || conf === "manual" ? conf : null,
    // Absent column and stored false are both "not hand-made", which is the safe
    // reading in one direction only: it is why applyProposals refuses to run at
    // all while the column is missing rather than trusting this default.
    manualOverride: r.manual_override === true,
    note: r.note == null ? null : String(r.note),
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export type ApplyResult = {
  /** Rows written this run. */
  written: number;
  /** Gids skipped because a human had already decided them. */
  preservedManual: string[];
  /** Gids skipped because the stored auto row already says the same thing. */
  unchanged: number;
  /** Anything that stopped a write. Reported, never swallowed. */
  errors: string[];
};

/**
 * Write the proposals, and NEVER over a human.
 *
 * `manual_override = true` is the one flag in this table that no re-run may
 * touch. The whole design is "machine proposes, human disposes", and a matcher
 * that quietly reverted last week's manual decision on its next scheduled run
 * would make the review screen pointless the second time somebody used it. Those
 * gids are counted and returned so the screen can say how many decisions were
 * left alone rather than implying the run covered everything.
 *
 * REFUSES TO RUN AT ALL while 00089 is unapplied. Without `manual_override` there
 * is no way to tell a hand-made row from an auto one, so every write would be a
 * coin flip on somebody else's work. An error naming the migration is the correct
 * outcome; a "successful" run that erased three manual mappings is not.
 */
export async function applyProposals(
  db: SupabaseClient,
  proposals: ReadonlyArray<Proposal>
): Promise<ApplyResult> {
  const stored = await loadStoredMappings(db);
  if (stored.fault) return { written: 0, preservedManual: [], unchanged: 0, errors: [stored.fault] };
  if (!stored.provenanceColumnsLive) {
    return {
      written: 0,
      preservedManual: [],
      unchanged: 0,
      errors: [
        "capacity_client_map has no manual_override column, so an auto row cannot be told " +
          "apart from one somebody decided by hand. Nothing was written. Paste " +
          "supabase/migrations/00089_capacity_client_map_provenance.sql and run this again.",
      ],
    };
  }

  const byGid = new Map(stored.rows.map((r) => [r.gid, r]));
  const preservedManual: string[] = [];
  const payload: Array<Record<string, unknown>> = [];
  let unchanged = 0;
  const now = new Date().toISOString();

  for (const p of proposals) {
    const current = byGid.get(p.gid);
    if (current?.manualOverride) {
      preservedManual.push(p.gid);
      continue;
    }
    if (
      current &&
      current.tenantId === p.tenantId &&
      current.clientKey === p.clientKey &&
      current.clientName === p.clientName &&
      current.confidence === p.confidence
    ) {
      unchanged++;
      continue;
    }
    payload.push({
      asana_project_gid: p.gid,
      tenant_id: p.tenantId,
      // The key is written alongside the tenant even though the reader prefers
      // tenant_id, so a tenant deleted later (ON DELETE SET NULL) leaves a row
      // that still resolves rather than one that resolves to nothing.
      client_key: p.clientKey,
      client_name: p.clientName,
      asana_project_name: p.boardName,
      match_confidence: p.confidence,
      manual_override: false,
      matched_at: now,
      updated_at: now,
    });
  }

  const errors: string[] = [];
  let written = 0;
  // Chunked, because a single upsert of every board is one statement whose
  // failure loses every row in it. 200 keeps the failure blast radius small and
  // named.
  for (let i = 0; i < payload.length; i += 200) {
    const chunk = payload.slice(i, i + 200);
    const { error } = await db
      .from("capacity_client_map")
      .upsert(chunk, { onConflict: "asana_project_gid" });
    if (error) {
      errors.push(`capacity_client_map upsert [${i}..${i + chunk.length}): ${error.message}`);
      continue;
    }
    written += chunk.length;
  }

  return { written, preservedManual, unchanged, errors };
}

/**
 * One board, decided by a person.
 *
 * `manual_override` goes on and stays on. A human who has looked at an ambiguous
 * board and picked between two clients knows something the matcher structurally
 * cannot, and the next auto run must not have an opinion about it.
 */
export async function setManualMapping(
  db: SupabaseClient,
  input: {
    gid: string;
    boardName: string | null;
    clientKey: string;
    clientName: string | null;
    tenantId: string | null;
    note: string | null;
  }
): Promise<void> {
  const gid = input.gid.trim();
  if (!gid) throw new Error("An Asana project gid is required");
  const clientKey = input.clientKey.trim();
  if (!clientKey) {
    throw new Error(
      "A client key is required. A row that names neither a tenant nor a key maps nothing, " +
        "and capacity_client_map's CHECK constraint refuses it."
    );
  }
  const now = new Date().toISOString();
  const { error } = await db.from("capacity_client_map").upsert(
    {
      asana_project_gid: gid,
      tenant_id: input.tenantId,
      client_key: clientKey,
      client_name: input.clientName,
      asana_project_name: input.boardName,
      note: input.note,
      match_confidence: "manual",
      manual_override: true,
      matched_at: now,
      updated_at: now,
    },
    { onConflict: "asana_project_gid" }
  );
  if (error) throw new Error(`Could not save the mapping: ${error.message}`);
}

/** Remove a mapping. The board goes straight back into the unresolved queue. */
export async function clearMapping(db: SupabaseClient, gid: string): Promise<void> {
  const key = gid.trim();
  if (!key) throw new Error("An Asana project gid is required");
  const { error } = await db.from("capacity_client_map").delete().eq("asana_project_gid", key);
  if (error) throw new Error(`Could not remove the mapping: ${error.message}`);
}

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

/** A board that is already mapped, as the screen shows it. */
export type MappedBoard = {
  gid: string;
  boardName: string;
  openTasks: number;
  clientName: string | null;
  confidence: MatchConfidence | null;
  manualOverride: boolean;
  note: string | null;
};

/**
 * Everything the review screen renders, computed on every read.
 *
 * Nothing here is stored except the mappings themselves. The unresolved queue is
 * re-derived from the live board list and the live client list every time, so it
 * cannot disagree with the table it is describing, and a board that becomes
 * matchable because somebody created a tenant leaves the queue without anybody
 * clearing a cache.
 */
export type ClientMapReview = {
  /** Boards with a stored mapping. */
  mapped: MappedBoard[];
  /** Boards this run could map and has not written yet. */
  matchable: Proposal[];
  /** Boards that need a person. Heaviest first. */
  needsAHuman: Refusal[];
  /** Every client, for the picker on the review screen. */
  clients: ClientRecord[];
  boardsSeen: number;
  /** Open tasks riding on boards nobody has resolved. The size of the gap. */
  unresolvedOpenTasks: number;
  provenanceColumnsLive: boolean;
  /** Anything that makes an answer above less than complete. Never swallowed. */
  warnings: string[];
};

export async function buildReview(db: SupabaseClient): Promise<ClientMapReview> {
  const warnings: string[] = [];
  const [boardRead, clientRead, stored] = await Promise.all([
    loadBoards(db),
    loadClients(db),
    loadStoredMappings(db),
  ]);

  if (boardRead.fault) warnings.push(boardRead.fault);
  if (clientRead.fault) warnings.push(clientRead.fault);
  if (stored.fault) warnings.push(stored.fault);
  if (!boardRead.fault && !boardRead.complete) {
    warnings.push(
      "The task mirror was read only in part, so open-task counts understate the load on every " +
        "board and this queue may not be in the right order."
    );
  }
  if (!clientRead.fault && !clientRead.complete) {
    warnings.push(
      "The client list was read only in part. Prefix matches are WITHHELD for this run: a name " +
        "looks unique the moment the client that made it ambiguous is missing, and that is how a " +
        "board gets attached to the wrong client."
    );
  }
  if (!stored.provenanceColumnsLive && !stored.fault) {
    warnings.push(
      "capacity_client_map has no manual_override column yet, so hand-made rows cannot be told " +
        "apart from auto ones and nothing can be written. Paste " +
        "supabase/migrations/00089_capacity_client_map_provenance.sql."
    );
  }

  const mappedGids = new Set(stored.rows.map((r) => r.gid));
  const byGid = new Map(boardRead.boards.map((b) => [b.gid, b]));

  const mapped: MappedBoard[] = stored.rows
    .map((r) => ({
      gid: r.gid,
      boardName: byGid.get(r.gid)?.name ?? "",
      openTasks: byGid.get(r.gid)?.openTasks ?? 0,
      clientName: r.clientName,
      confidence: r.confidence,
      manualOverride: r.manualOverride,
      note: r.note,
    }))
    .sort((a, b) => b.openTasks - a.openTasks || a.boardName.localeCompare(b.boardName));

  // Only the boards nobody has decided yet go through the matcher. A mapped board
  // is a settled question and re-proposing it would put manual decisions back in
  // the queue every time the screen loaded.
  const undecided = boardRead.boards.filter((b) => !mappedGids.has(b.gid));
  const run = matchBoards(undecided, clientRead.clients, clientRead.complete);

  return {
    mapped,
    matchable: run.proposals,
    needsAHuman: run.refusals,
    clients: [...clientRead.clients].sort((a, b) => a.name.localeCompare(b.name)),
    boardsSeen: boardRead.boards.length,
    unresolvedOpenTasks: run.refusals.reduce((n, r) => n + r.openTasks, 0),
    provenanceColumnsLive: stored.provenanceColumnsLive,
    warnings,
  };
}

/** Run the matcher over everything undecided and write what it is sure of. */
export async function runAutoMatch(db: SupabaseClient): Promise<ApplyResult & { proposed: number; refused: number }> {
  const review = await buildReview(db);
  const result = await applyProposals(db, review.matchable);
  return { ...result, proposed: review.matchable.length, refused: review.needsAHuman.length };
}
