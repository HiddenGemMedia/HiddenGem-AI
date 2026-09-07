// The only file on this route that names a table.
//
// ══════════════════════════════════════════════════════════════════════════
// THE CONTRACT IS supabase/migrations/CAPACITY_SCHEMA.md. READ IT FIRST.
//
// This file used to select fourteen columns that did not exist, from a table
// called capacity_snapshots that migration 00085 defined at a completely
// different grain. Two people built the two halves in parallel and neither saw
// the other's file. Pasting the migration would have made every query here fail
// with PostgREST 42703, and every one of those failures was caught and turned
// into `return null`, and null renders as "awaiting the first sweep". The page
// would have said it was waiting for data, forever, while rows piled up
// underneath it.
//
// Two things changed as a result and both are load bearing.
//
// 1. THE GRAIN IS IN THE NAME NOW. capacity_person_weeks is one row per person
//    per week. capacity_client_weeks is one row per client per week. The name
//    capacity_snapshots is retired rather than reassigned, because it was never
//    a grain, it was a mood, and it read as either one depending on which half
//    of the system you had built.
//
// 2. NOTHING DERIVED IS STORED, SO EVERYTHING DERIVED IS COMPUTED HERE.
//    PLAN 8b: the weekly tables hold the INPUTS to the weight function and never
//    the weight, because weight is a proxy today and becomes hours the day the
//    estimates cross the coverage gate, and a stored proxy weight would put
//    every week before that day in a different unit and reset every calibrated
//    ceiling to zero weeks of history. So load, client counts, per-client
//    weight, overdue share, band, ceiling and room are all derived on the way to
//    the page, by the same pure modules the sweep would use. There is no column
//    called load_points and there must never be one.
//
// ── A SCHEMA MISMATCH IS NOW LOUD ─────────────────────────────────────────
// Swallowing is how this stayed invisible for four rounds. Every query goes
// through one helper that classifies the error before deciding what to do:
//
//   structural (42P01 missing table, 42703 missing column, PGRST20x schema
//   cache) - the code and the database disagree and no amount of waiting fixes
//   it. In development it THROWS, so error.tsx renders it and the terminal
//   prints the table and the column. In production loadFleet returns
//   { status: "degraded", fault }, and the page says what is broken in words.
//
//   anything else - a timeout, a dropped connection - degrades that one panel
//   per PLAN 8e, logs, and marks the picture incomplete so the truncation
//   banner fires. It never silently reduces a figure.
//
//   no rows and no error is the ONLY thing that still renders "awaiting the
//   first sweep", which is what that state was always supposed to mean.
//
// loadFleet and loadPerson return a discriminated union rather than `T | null`,
// so a caller cannot collapse "broken" and "empty" back into one branch. The
// type system is what enforces the distinction now, not a comment.
//
// ── the read side of plan 8a ──────────────────────────────────────────────
// "Nothing the page renders may wait on Asana." Nothing here does. These are
// indexed selects against our own tables. If you ever find yourself importing
// an Asana client into this file, the answer is a column on the snapshot.
//
// ── why the service client ────────────────────────────────────────────────
// getOpsDb() is the untyped service-role client the ops_* tables already use;
// capacity_* will not be in src/types/database.ts until someone regenerates it.
// Service role BYPASSES RLS, so the access decision made in access.ts is the
// only boundary, and this file does not get to trust its caller: loadPerson
// takes a viewerEmail and, for a non-management viewer, filters on it IN THE
// QUERY as well. Two independent gates on the same fact, which is the codebase's
// stated pattern in supabase/service.ts ("always manually enforce tenant_id").
//
// ── relative imports, deliberately ────────────────────────────────────────
// Not required for correctness here - nothing under netlify/functions/ reaches
// this file - but it is what lets scripts/capacity-e2e.ts drive the REAL reader
// with a plain `npx tsx` and no bundler and no alias config. A proof that has to
// import a second copy of the reader is not a proof of the reader.
// ══════════════════════════════════════════════════════════════════════════

import { getOpsDb } from "../../lib/supabase/ops-service";
import { CAPACITY_THRESHOLDS } from "../../lib/capacity/config";
import { calibrateCeiling, teamMedianCeiling, type CeilingEstimate, type ObservedWeek } from "../../lib/capacity/band";
import { HARDCODED_TITLES } from "../../lib/capacity/people";
import {
  computeClientWeight,
  type ClientWeightInput,
  type WeightMode,
} from "../../lib/capacity/weight";
import type {
  ClientRow,
  FleetSnapshot,
  PersonWeek,
  SelfReportValue,
  UnassignedClients,
  WithheldRows,
} from "./model";

const PERSON_WEEKS = "capacity_person_weeks";
const CLIENT_WEEKS = "capacity_client_weeks";
const PEOPLE = "capacity_people";
const SELF_REPORTS = "capacity_self_reports";
const SWEEPS = "capacity_sweeps";
// The two current-state tables the client drill-down reads. They are NOT the
// weekly grain the rest of this file works in: capacity_tasks is overwritten by
// every sweep, so the drill-down shows what is open NOW, while the book that
// links to it shows the week's counts. loadClientTasks says so in its own doc,
// and the view prints it, because a task list that silently disagreed with the
// count on the row above it would be read as a bug in the count.
const TASKS = "capacity_tasks";
const CLIENT_MAP = "capacity_client_map";

/** Selected by name, never `*`, so a column that vanishes fails loudly here
 *  rather than silently producing an undefined that maps to zero. */
const PERSON_WEEK_COLUMNS = [
  "week_start",
  "person_email",
  "person_name",
  "open_tasks",
  "dated_tasks",
  "overdue_tasks",
  "late_tasks",
  "unattributed_open_tasks",
  "estimated_minutes",
  "estimated_minutes_tasks",
  "clients_swept",
  "clients_on_management_tab",
  "clients_off_management_tab",
  "sweep_complete",
  "captured_at",
].join(",");

const CLIENT_WEEK_COLUMNS = [
  "week_start",
  "person_email",
  "client_key",
  "client_name",
  "active_services",
  "service_names",
  "properties",
  "business_tier",
  "business_tier_raw",
  "business_type",
  "on_management_tab",
  "has_live_asana_work",
  "open_tasks",
  "dated_tasks",
  "overdue_tasks",
  "late_tasks",
  "estimated_minutes",
  // ── THE PROVENANCE OF A CLIENT ROW WAS BEING THROWN AWAY ─────────────────
  // These two were not selected, and every weight on the page comes from these
  // rows. So a client row written by a truncated run, or standing unrefreshed
  // from days ago while the person row beside it was rewritten this morning,
  // produced a load figure the header dated as current and the banner declared
  // complete. `truncated` was OR-ed across the PERSON rows only and `readAt`
  // was the oldest capture among the PERSON rows only, and neither of those is
  // where the weights live. A figure that is quietly wrong is worse than one
  // that is visibly missing, so both now enter the same two conservative folds
  // the person rows already enter.
  "sweep_complete",
  "captured_at",
  // ── NOTHING IS DELETED FROM THIS TABLE ANY MORE, SO THE READER DECIDES WHAT
  //    IS CURRENT ────────────────────────────────────────────────────────────
  // The writer used to DELETE stored client rows a complete sweep no longer
  // emitted, which destroyed three weeks of real history in three measured ways
  // and is withdrawn (see supabase/migrations/00090 and CAPACITY_SCHEMA.md). A
  // row a sweep no longer confirms now keeps its values and its old stamp, and
  // this column is that stamp. Two decisions hang off it here and nowhere else:
  // a row not confirmed by the most recent complete sweep renders STALE rather
  // than silently as current, and where one week holds one client under two
  // people the newer stamp is the current assignment and the older row is
  // reported SUPERSEDED rather than counted twice.
  "last_confirmed_at",
].join(",");

const PEOPLE_COLUMNS =["email", "display_name", "role_title", "active", "on_capacity_board"].join(",");

type Row = Record<string, unknown>;
type PgError = { code?: string | null; message?: string | null; details?: string | null };

// ---------------------------------------------------------------------------
// Faults
// ---------------------------------------------------------------------------

export type CapacityFault = {
  /** The table the query was against. Named, because "a database error" is not actionable. */
  table: string;
  code: string | null;
  message: string;
  /** True when the code and the database disagree about the schema. */
  structural: boolean;
  /** What to actually do about it. */
  fix: string;
};

/**
 * Postgres and PostgREST codes that mean the schema is wrong, not the network.
 *
 * 42P01 undefined_table, 42703 undefined_column are Postgres. PGRST200/202/204/205
 * are PostgREST's own: a relationship, a function, a column or a table missing from
 * its schema cache. The regex is the backstop for the same conditions arriving with
 * a null code, which PostgREST does when it answers from the cache rather than from
 * Postgres.
 */
const STRUCTURAL_CODES = new Set(["42P01", "42703", "PGRST200", "PGRST202", "PGRST204", "PGRST205"]);
const STRUCTURAL_TEXT = /does not exist|schema cache|could not find the (table|column|function)/i;

function classify(table: string, err: PgError): CapacityFault {
  const code = err.code ? String(err.code) : null;
  const message = err.message ? String(err.message) : "unknown database error";
  const structural = (code !== null && STRUCTURAL_CODES.has(code)) || STRUCTURAL_TEXT.test(message);
  return {
    table,
    code,
    message,
    structural,
    fix: structural
      ? `The code and the database disagree about ${table}. Paste the migrations in supabase/migrations/ ` +
        `for the capacity tables (they are NOT applied on deploy in this project), and check the column ` +
        `list against supabase/migrations/CAPACITY_SCHEMA.md.`
      : `A transient read failure against ${table}. If it persists, check the Supabase project's health.`,
  };
}

/** Thrown out of the query helper. Carries the fault so the caller can degrade with it. */
export class CapacityReadError extends Error {
  readonly fault: CapacityFault;
  constructor(fault: CapacityFault) {
    super(`[capacity] ${fault.table}: ${fault.code ?? "no code"} ${fault.message}`);
    this.name = "CapacityReadError";
    this.fault = fault;
  }
}

/**
 * One select, one place errors are classified.
 *
 * THROWS on any error rather than returning a sentinel. That is the whole change:
 * every caller now has to decide, in code, whether this particular lookup failing
 * should take the page down or cost one panel, and there is no path where the
 * decision gets made by accident because a helper returned an empty array.
 */
async function select(table: string, run: (db: ReturnType<typeof getOpsDb>) => PromiseLike<{ data: unknown; error: PgError | null }>): Promise<Row[]> {
  let res: { data: unknown; error: PgError | null };
  try {
    res = await run(getOpsDb());
  } catch (e) {
    // A thrown client error (no URL, no key, DNS) is never structural: the schema is
    // not the thing that is wrong.
    throw new CapacityReadError({
      table,
      code: null,
      message: e instanceof Error ? e.message : String(e),
      structural: false,
      fix: `Could not reach Supabase to read ${table}. Check NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.`,
    });
  }
  if (res.error) throw new CapacityReadError(classify(table, res.error));
  return Array.isArray(res.data) ? (res.data as Row[]) : [];
}

/**
 * A lookup that is allowed to fail without taking the page down (PLAN 8e), at the
 * cost of saying so.
 *
 * It records the fault rather than discarding it, and the caller ORs it into the
 * snapshot's `truncated` flag. PLAN 8a: an incomplete read that looks like good news
 * is the worst outcome this system can produce, and a self-report panel that quietly
 * shows nobody having answered is exactly that in miniature.
 */
async function softSelect(
  table: string,
  run: (db: ReturnType<typeof getOpsDb>) => PromiseLike<{ data: unknown; error: PgError | null }>,
  faults: CapacityFault[]
): Promise<Row[]> {
  try {
    return await select(table, run);
  } catch (e) {
    if (e instanceof CapacityReadError) {
      faults.push(e.fault);
      console.error(`[capacity] degraded: ${e.message}\n  fix: ${e.fault.fix}`);
      return [];
    }
    throw e;
  }
}

/**
 * In development a schema mismatch is a crash. In production it is a page that says
 * what is broken. Neither is an empty dashboard.
 *
 * NODE_ENV is the right switch here and `process.env.NODE_ENV !== "production"` is
 * the form Next sets on both the server and the edge. Throwing in development means
 * the route's error.tsx renders it and the terminal prints the table and the column,
 * which is the fastest possible feedback for the failure that took four rounds to
 * find.
 */
function degradeOrThrow<T>(e: unknown, degraded: (fault: CapacityFault) => T): T {
  if (!(e instanceof CapacityReadError)) throw e;
  if (e.fault.structural && process.env.NODE_ENV !== "production") throw e;
  // e.message already carries the "[capacity] table: code message" prefix.
  console.error(`${e.message}\n  fix: ${e.fault.fix}`);
  return degraded(e.fault);
}

// ---------------------------------------------------------------------------
// Coercion
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v); // numeric columns arrive as strings from PostgREST
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/** Null-preserving. The difference between "nobody looked" and "looked and found
 *  none" is a weight input, and collapsing it to 0 throws that away. */
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * A weekly row's late count, per lateness.ts (migration 00097, 6 Sep 2026).
 *
 * late_tasks is what every late figure on the board reads. A row written before the
 * column existed carries null there, and for THAT row only this falls back to the old
 * calendar overdue_tasks, because the alternative is a client book printing 0 late
 * for a client the week's own header says has late work. The fallback is reachable
 * only until the next sweep rewrites the current week, which happens within thirty
 * minutes of deploying the code that writes the column; past weeks are rebuilt by
 * scripts/capacity-late-rebuild.ts and the calibration and trend readers skip the
 * unrebuilt ones outright rather than fall back (see loadCeilings).
 */
function lateOf(row: Row): number {
  return row.late_tasks === null || row.late_tasks === undefined ? num(row.overdue_tasks) : num(row.late_tasks);
}

function bool(v: unknown): boolean {
  return v === true || v === "true";
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

const SELF_REPORTS_ALLOWED = new Set<SelfReportValue>(["room", "about_right", "underwater"]);
function selfReport(v: unknown): SelfReportValue | null {
  const s = str(v);
  return s && SELF_REPORTS_ALLOWED.has(s as SelfReportValue) ? (s as SelfReportValue) : null;
}

// ---------------------------------------------------------------------------
// Slugs
//
// capacity_people has no slug column and does not need one. PLAN 8d wants
// /capacity/nicole, and a slug column would put that mapping in two places.
// ---------------------------------------------------------------------------

/** Lowercase, strip anything that is not a letter, a digit or a space, hyphenate. */
function slugPart(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** The two forms a name can take in a URL. */
export function slugFormsOf(displayName: string): { short: string; full: string } {
  const full = slugPart(displayName);
  const short = full.split("-")[0] ?? full;
  return { short: short || full, full };
}

/**
 * email -> the canonical URL slug, over the whole board at once.
 *
 * First name alone when exactly one person on the board has it, otherwise the full
 * name hyphenated. That is what PLAN 8d asks for, and the collision case is the
 * reason it is computed over the set rather than per row: two Nicoles would otherwise
 * both answer to /capacity/nicole and the page would render whichever row sorted
 * first.
 *
 * loadPerson also accepts the FULL form as an alias for a person whose canonical slug
 * is the short one, so a second Nicole joining the company cannot break the first
 * Nicole's bookmark. That is the whole reason the alias exists and it is worth the
 * six lines: PLAN 8d's argument for a route at all is that Dustin pastes the link
 * into a message.
 */
export function assignSlugs(people: ReadonlyArray<{ email: string; name: string }>): Map<string, string> {
  const shortCounts = new Map<string, number>();
  for (const p of people) {
    const { short } = slugFormsOf(p.name);
    shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const p of people) {
    const { short, full } = slugFormsOf(p.name);
    out.set(p.email, shortCounts.get(short) === 1 ? short : full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

type RegistryEntry = { email: string; name: string; title: string | null };

/**
 * The registry read, WITH its own failure kept separate from everybody else's.
 *
 * `fault` is null when capacity_people was read, whatever it contained. It is set
 * when the read failed, and the caller must not treat the empty map as an answer.
 */
type RegistryResult = {
  entries: Map<string, RegistryEntry>;
  /**
   * EVERY email capacity_people holds a row for, whatever its flags say.
   *
   * `entries` answers "is she on the board". This answers a different question that
   * the board could not previously ask at all: "has anybody ever registered this
   * address". The filter in loadFleet drops a weekly row whose email is not in
   * `entries`, and until this set existed that one filter was covering four
   * different events with one silence - a manager deliberately toggled off, a
   * manager marked inactive, an address never added, and an address whose casing or
   * alias differs from what the sweep stamped. The first two are decisions somebody
   * took on the admin screen and the board is meant to honour them. The last two are
   * accidents, and they subtract a real person's whole book from every figure on the
   * page. Telling them apart needs the rows the flags exclude, so the query no
   * longer excludes them and the predicate moved into this function.
   */
  known: Set<string>;
  fault: CapacityFault | null;
};

/**
 * Board members, by email.
 *
 * SOFT. If capacity_people cannot be read the week still renders, using the
 * person_name that was stamped on each weekly row at capture time, with no titles.
 * That is a real degradation and it is flagged, but it is much better than a blank
 * dashboard: the numbers Dustin acts on - load, overdue share, who is over - do not
 * depend on the registry at all.
 *
 * THE FAULT COMES BACK ON ITS OWN CHANNEL and is deliberately NOT pushed into the
 * shared `faults` array any more. It used to be, and the consequence was a lie on
 * screen: loadFleet ORs `faults.length > 0` into `truncated`, FleetSnapshot has no
 * field that can carry a reason, and so the only banner the page could reach was
 * "This sweep did not finish / Asana did not return every board on the last read".
 * On a database where 00086 has not been pasted - which is production today - every
 * name fell back to the stamped person_name, every title vanished, and the page
 * told the operator to blame Asana and wait for a complete sweep. Waiting could
 * never fix it. A registry that cannot be read is not a truncated sweep, the two
 * have different fixes, and the page now says which one happened.
 */
async function loadRegistry(): Promise<RegistryResult> {
  // A LOCAL fault sink, not the caller's. softSelect's contract is to record and
  // continue; what changes here is only who receives the record.
  const own: CapacityFault[] = [];
  // NO .eq("active", true).eq("on_capacity_board", true) ANY MORE, AND THE FILTER
  // IS NOT GONE - IT MOVED FOUR LINES DOWN. Filtering in the query threw away the
  // one fact that separates "an operator took her off the board" from "nobody ever
  // registered this address", because both arrive at the caller as the same absent
  // key. The board still shows exactly the people it showed before; what changed is
  // that it can now say which of the two happened to a row it is not showing.
  const rows = await softSelect(PEOPLE, (db) => db.from(PEOPLE).select(PEOPLE_COLUMNS), own);
  const out = new Map<string, RegistryEntry>();
  const known = new Set<string>();
  for (const r of rows) {
    const email = str(r.email)?.toLowerCase();
    if (!email) continue;
    // Registered is registered. A row with no display_name, or with either flag
    // off, is still a row somebody created for this address, and that is the whole
    // question this set answers.
    known.add(email);
    const name = str(r.display_name);
    if (!name) continue;
    if (!bool(r.active) || !bool(r.on_capacity_board)) continue;
    // PLAN 7a's precedence, minus the sheet lane which nothing supplies here:
    // hardcoded (Dustin, Gillian) beats the row's override beats blank. Code wins
    // over the column so an accidental edit on the admin screen cannot blank "CEO".
    out.set(email, { email, name, title: HARDCODED_TITLES.get(email) ?? str(r.role_title) });
  }
  return { entries: out, known, fault: own[0] ?? null };
}

/**
 * Why a signed-in colleague has no week of her own, in the only two shapes that
 * differ to the person reading.
 *
 * /capacity/me used to answer both with "Nothing has been swept against your login
 * yet, and you are not missing anything by not seeing it." Measured 2026-08-22 that
 * sentence was FALSE for four registered people: Vicky Si (72 open tasks, 30
 * overdue), Lucca Maggiolo (61/29), Lily Phanthavong (59) and Kristal Mae Puguan
 * (19) all had work swept against their logins and were simply not on the board.
 * Telling somebody carrying thirty overdue tasks that nothing was found and she is
 * missing nothing is the worst thing this page could say to her.
 *
 * loadRegistry already draws the distinction and nothing asked it for: `entries` is
 * the people the board covers, `known` is every address anybody registered. The
 * difference between them is exactly this answer.
 */
export async function boardMembership(
  email: string
): Promise<"on-board" | "registered-off-board" | "unregistered"> {
  const reg = await loadRegistry();
  const e = email.trim().toLowerCase();
  if (reg.entries.has(e)) return "on-board";
  if (reg.known.has(e)) return "registered-off-board";
  return "unregistered";
}

/**
 * The registry fault as one sentence a view can print, or null.
 *
 * A string rather than the CapacityFault itself because FleetSnapshot and
 * PersonBundle live in model.ts, which read.ts imports; handing model.ts a type
 * from read.ts would make the pair circular. The sentence names the table, the
 * code and the fix, which is everything the operator needs to act.
 */
function registryFaultLine(fault: CapacityFault | null): string | null {
  return faultLine(fault);
}

/**
 * The same sentence for ANY soft fault a panel has to state in words.
 *
 * registryFaultLine delegates here rather than the two carrying a copy each: the
 * trend panel now states its own read failure for exactly the reason the registry
 * banner states its own, and two formatters for one sentence is two places for
 * the next edit to only land in one of.
 */
function faultLine(fault: CapacityFault | null): string | null {
  if (!fault) return null;
  return `${fault.table}: ${fault.code ?? "no code"} ${fault.message}. ${fault.fix}`;
}

// ---------------------------------------------------------------------------
// Derivation. Everything below this line is computed, never stored.
// ---------------------------------------------------------------------------

/** One stored client row into the weight function's input. The inverse of what the
 *  writer stored, per PLAN 8b, and the reason the inputs are stored at all. */
function toWeightInput(r: Row): ClientWeightInput {
  const minutes = numOrNull(r.estimated_minutes);
  return {
    client_id: str(r.client_key) ?? "",
    active_services: numOrNull(r.active_services),
    properties: numOrNull(r.properties),
    // The raw cell first, exactly as the sheet held it. normalizeTier is what decides
    // what a tier is and it has to make the same decision on the way out that it made
    // on the way in; handing it the already-normalised smallint would hide a cell that
    // said "**0**" or held a date.
    tier: str(r.business_tier_raw) ?? numOrNull(r.business_tier),
    business_type: str(r.business_type),
    estimated_hours: minutes === null ? null : minutes / 60,
    on_management_tab: bool(r.on_management_tab),
    has_live_asana_work: bool(r.has_live_asana_work),
  };
}

/**
 * CEILING CALIBRATION, live. PLAN 4f's phase-1 rule ("no calibration until the
 * five gates pass") was OVERRIDDEN by Leshan on 25 Aug 2026: "turn the ceiling
 * on now, use previous data in Asana if needed for calibration. Make it
 * continue calibrating over time", scoped to "work actually assigned to the AM
 * in Asana". So:
 *
 *   - The LOAD this board measures is now the person's ASSIGNED OPEN TASKS
 *     (capacity_person_weeks.open_tasks), not the book-weight proxy. The proxy
 *     weights survive only to rank clients inside one person's week.
 *   - History is capacity_person_weeks: live sweeps from 2026-08-10, plus
 *     rows reconstructed from Asana task history (source 'asana-backfill')
 *     before that. A person's week with no row is ABSENT from the window -
 *     never fed as load 0, which band.ts would rightly read as strain.
 *   - Calibration recomputes on every read, so it sharpens automatically as
 *     the sweep writes each new week: that is the "continue calibrating over
 *     time" half of the instruction, with no extra cron.
 *
 * TWO PASSES, per band.ts's own contract: everybody calibrates once with no
 * team median, the median is taken over the ceilings ELIGIBLE to vote
 * (band.ts:eligibleForTeamMedian - eight readable weeks, corroborated, never a
 * borrowed value voting for itself), then everybody recomputes with it so the
 * uncalibrated can borrow. calibrateCeiling is pure; two passes are two cheap
 * function calls over rows already in memory.
 */
async function loadCeilings(week: string, faults: CapacityFault[]): Promise<Map<string, CeilingEstimate>> {
  const horizon = new Date(new Date(`${week}T00:00:00Z`).getTime() - 12 * 7 * 86400000)
    .toISOString()
    .split("T")[0];
  // RECONSTRUCTED WEEKS DO NOT CALIBRATE. scripts/capacity-asana-backfill.ts
  // rebuilt ten pre-platform weeks from Asana task history so calibration could
  // start early, and its own header discloses that it reads each task's CURRENT
  // due date, making its overdue shares "a FLOOR, not an exact reading". Feeding
  // a floor to a model whose whole job is to price a ceiling BELOW an observed
  // failure was my mistake, and it decided the entire board.
  //
  // Measured 26 Aug 2026: calibrating on the ten reconstructed weeks ALONE
  // reproduces every shipped ceiling exactly (Ananya 37, Charlotte 46, Alicia 50,
  // Makenna 34, Nicole 33, Chiara 30) and reads 6 of 6 over. Calibrating on the
  // three genuinely observed weeks gives 2 over, 2 stretched, 2 healthy, with
  // Charlotte at 91 rather than 46. The three real weeks were contributing
  // nothing. Five of the six ceilings were pinned by a single reconstructed week,
  // because the strain quantile degenerates to a MINIMUM at five or fewer
  // strained weeks. The reconstruction also wrote clients_on_management_tab as a
  // literal 0, so nothing derived from a client count in that window means
  // anything either.
  //
  // The rows stay in the table. They are the trend line's history and they cost
  // nothing there. They simply may not price a limit that a person is then told
  // they are over. When eight OBSERVED weeks exist (late October), calibration
  // stands on its own without them.
  const rows = (
    await softSelect(
      PERSON_WEEKS,
      (db) =>
        db
          .from(PERSON_WEEKS)
          .select("week_start, person_email, open_tasks, dated_tasks, overdue_tasks, late_tasks, source")
          .gte("week_start", horizon)
          .lte("week_start", week)
          .order("week_start", { ascending: true }),
      faults
    )
  )
    .filter((r) => str(r.source) !== "asana-backfill")
    // A WEEK WITH NO late_tasks DOES NOT CALIBRATE EITHER. The column arrived with
    // 00097 (6 Sep 2026) and it is the count the ceilings are priced from now:
    // due before the week began, by the earlier of the first date seen and the
    // current one (lateness.ts). overdue_tasks is the old Sunday-night calendar
    // reading, and pricing a ceiling from it is what read two managers as over
    // capacity on unticked Friday routines. A row written before 00097 and not
    // yet rebuilt by scripts/capacity-late-rebuild.ts is therefore ABSENT from the
    // window, like a week nobody measured, rather than fed under the wrong rule.
    .filter((r) => r.late_tasks !== null && r.late_tasks !== undefined);
  const byPerson = new Map<string, ObservedWeek[]>();
  const current = new Map<string, { load: number; share: number }>();
  for (const r of rows) {
    const email = str(r.person_email)?.toLowerCase();
    const weekStart = str(r.week_start);
    if (!email || !weekStart) continue;
    const open = num(r.open_tasks);
    const dated = num(r.dated_tasks);
    const late = num(r.late_tasks);
    const share = dated > 0 ? late / dated : 0;
    if (!byPerson.has(email)) byPerson.set(email, []);
    byPerson.get(email)!.push({
      week_start: weekStart,
      load: open,
      overdue_share: share,
      dated_tasks: dated,
      open_tasks: open,
    });
    if (weekStart === week) current.set(email, { load: open, share });
  }
  const pass1 = new Map<string, CeilingEstimate>();
  for (const [email, weeksAsc] of byPerson) {
    pass1.set(
      email,
      calibrateCeiling({
        weeksAsc,
        teamMedianCeiling: null,
        referenceWeekStart: week,
        currentLoad: current.get(email)?.load ?? null,
        currentOverdueShare: current.get(email)?.share ?? null,
      })
    );
  }
  const median = teamMedianCeiling(
    [...pass1.values()].filter((e) => e.eligibleForTeamMedian).map((e) => e.ceiling)
  );
  if (median === null) return pass1;
  const pass2 = new Map<string, CeilingEstimate>();
  for (const [email, weeksAsc] of byPerson) {
    pass2.set(
      email,
      calibrateCeiling({
        weeksAsc,
        teamMedianCeiling: median,
        referenceWeekStart: week,
        currentLoad: current.get(email)?.load ?? null,
        currentOverdueShare: current.get(email)?.share ?? null,
      })
    );
  }
  return pass2;
}

/** Everything the page says about one person, from one weekly row and her book. */
function derivePerson(
  weekRow: Row,
  clientRows: Row[],
  registry: Map<string, RegistryEntry>,
  slugs: Map<string, string>,
  self: { value: SelfReportValue | null; unquantified: number | null },
  week: WeekConfirmations,
  estimate: CeilingEstimate | undefined
): PersonWeek | null {
  const email = str(weekRow.person_email)?.toLowerCase();
  if (!email) return null;
  const entry = registry.get(email);
  const name = entry?.name ?? str(weekRow.person_name);
  // A row we cannot name is not renderable: the name is what the page says and the
  // slug is the URL. It is dropped rather than rendered as "unknown", because an
  // unnamed bar on a capacity chart is a person somebody will guess at.
  if (!name) return null;
  const slug = slugs.get(email) ?? slugFormsOf(name).full;

  // LOAD IS ASSIGNED OPEN TASKS, per Leshan 25 Aug 2026: "only focus on work
  // actually assigned to the AM in Asana". The book-weight proxy no longer feeds
  // the headline number - it survives in deriveClients to RANK clients inside a
  // week, where relative weight is all it ever proved. This also puts the load on
  // the same scale the calibrated ceiling is measured on: both are counts of
  // assigned open tasks, this week and across the recorded window.
  //
  // self.unquantified (the self-report's off-Asana work estimate) is NOT added:
  // it is priced in weight points, and a sum of tasks and points is a number in
  // no unit at all - the exact mixed-unit failure the old hours gate existed to
  // block. The self-report still renders in words beside the band.
  const load = num(weekRow.open_tasks);

  return {
    slug,
    email,
    name,
    title: entry?.title ?? null,
    // PLAN 8c: the client COUNT follows the sheet, the difference from the whole
    // book is shown rather than folded away. Both counts come off the weekly row,
    // where the sweep already recorded them.
    clients: num(weekRow.clients_on_management_tab),
    clientsOffSheet: num(weekRow.clients_off_management_tab),
    load,
    // CALIBRATED where the record allows it. PLAN 4f's "no calibration until the
    // five gates pass" was overridden by Leshan on 25 Aug 2026 (see loadCeilings
    // above, which records the instruction). A person with no estimate - no
    // recorded weeks at all - still gets the seed, still labelled as one.
    ceiling: estimate ? estimate.ceiling : CAPACITY_THRESHOLDS.seedCeiling,
    ceilingProvenance: estimate ? estimate.provenance : "seed",
    ceilingConfidence: estimate ? estimate.confidence : null,
    ceilingWeeks: estimate ? estimate.weeksObserved : null,
    open: num(weekRow.open_tasks),
    dated: num(weekRow.dated_tasks),
    overdue: lateOf(weekRow),
    weightMode: "proxy",
    selfReport: self.value,
    // NO BAND IS SET HERE AND THERE IS NO FIELD FOR ONE. model.ts derives it from
    // load, ceiling and overdue share on every render. PersonWeek used to carry a
    // nullable storedBand that bandOf() consulted FIRST, which made the overdue
    // guard bypassable by any value that ever got written; see the note in model.ts.
    // CAPACITY_SCHEMA.md lists the band as derived-and-never-stored, so there is no
    // column to read it from either.
  };
}

/**
 * What to call a client row whose Asana project the client map never resolved.
 *
 * asana-sweep.ts writes `asana:<project gid>` as the client_key in that case, and
 * that key is correct: it is stable, it is unique, and it is what the mapping
 * screen at /admin/capacity-client-map keys off. It is not a NAME, and putting it
 * in a column headed "Client" on a page an operations lead reads makes it one.
 *
 * The gid is deliberately kept rather than dropped for a tidier label. It is the
 * only handle anybody has on which board this is, so a lead who sees the row can
 * hand the number to whoever maps it. A bare "Unmapped Asana project", repeated
 * down a book, would be tidier and useless - several rows would read identically
 * and none could be acted on.
 *
 * Any other unrecognised key shape is returned untouched. Inventing prose for a
 * key this function does not understand would be the same mistake one level up.
 */
function unmappedClientLabel(key: string): string {
  const gid = key.startsWith("asana:") ? key.slice("asana:".length).trim() : "";
  return gid ? `Unmapped Asana project ${gid}` : key;
}

function deriveClients(clientRows: Row[], mode: WeightMode, week: WeekConfirmations): ClientRow[] {
  return clientRows
    .map((r) => {
      const key = str(r.client_key);
      if (!key) return null;
      const w = computeClientWeight(toWeightInput(r), mode);
      const state = classifyRow(toConfirmationRow(r), week);
      return {
        id: key,
        // A key with no name is an Asana project the client map does not resolve.
        // It used to render as the raw key, on the grounds that this is "ugly and
        // true". It was ugly and it was NOT the whole truth: `asana:1209629839293771`
        // in the client column reads as a client called that, when what it means is
        // "an Asana board nobody has told us the client for". Same fact, in words,
        // with the gid kept because the gid is how somebody finds the board to map
        // it. See unmappedClientLabel.
        name: str(r.client_name) ?? unmappedClientLabel(key),
        weight: w.points,
        open: num(r.open_tasks),
        overdue: lateOf(r),
        services: strings(r.service_names),
        onSheet: bool(r.on_management_tab),
        // The two flags that stop a row nothing deletes from being read as this
        // morning's figure. ClientBook renders both and excludes a superseded row
        // from the weight arithmetic, exactly as derivePerson excludes it from load.
        stale: state === "stale",
        superseded: state === "superseded",
        remapped: state === "remapped",
        confirmedAt: str(r.last_confirmed_at),
      } satisfies ClientRow;
    })
    .filter((c): c is ClientRow => c !== null)
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Shared loads
// ---------------------------------------------------------------------------

/**
 * The most recent week that has been swept.
 *
 * Deliberately not "this calendar week": if the sweep has not run since Monday the
 * page shows last week's numbers and dates them, which is honest. Showing an empty
 * current week because the clock rolled over would read as "the whole team has no
 * work", which is the partial-sweep failure in a different costume.
 *
 * Returns null only when the table is readable and empty. A failure throws.
 */
async function latestWeekStart(): Promise<string | null> {
  const rows = await select(PERSON_WEEKS, (db) =>
    db.from(PERSON_WEEKS).select("week_start").order("week_start", { ascending: false }).limit(1)
  );
  return rows.length === 0 ? null : str(rows[0].week_start);
}

/**
 * The week the PAGE is currently showing, for a writer that has to agree with it.
 *
 * saveSelfReport files her answer against a week_start, and loadSelfReports only
 * ever looks in the week latestWeekStart() returned. If the two disagree by even
 * one week her answer is stored, accepted, and unjoinable in both directions - it
 * renders nowhere and it looks like she never answered. So the writer asks the
 * reader which week it is rather than computing its own and hoping they match.
 *
 * ── THREE OUTCOMES, NOT TWO, AND THE THIRD ONE USED TO BE THE SECOND ──────
 * `{ ok: true, week: null }` is "the table is readable and empty", and the action
 * must still accept her answer against the current New York week: a week with
 * nothing swept is the week she is most likely to be telling us something Asana
 * cannot show us. `{ ok: false }` is "the read failed", which is a completely
 * different fact, and collapsing the two to `null` reintroduced the exact bug
 * weekToFileAgainst was written to fix. The answer was filed against the current
 * NY week while the page was rendering an older swept week, loadSelfReports only
 * ever queries the swept week, so the row was unjoinable in both directions and
 * rendered nowhere - and the action still returned { ok: true } and the control
 * still printed "Saved against this week." Same end state as the timezone bug,
 * reached through a different door, and this time reported as a success.
 *
 * It is reachable without anything exotic: capacity_person_weeks missing while
 * capacity_self_reports exists is an ordinary intermediate state in this project,
 * because migrations are pasted into the SQL editor by hand, one file at a time.
 *
 * AND IT GOES THROUGH degradeOrThrow LIKE EVERY OTHER QUERY PATH IN THIS FILE.
 * It was the one that opted out, catching CapacityReadError and returning null in
 * EVERY environment including development, where degradeOrThrow is documented and
 * implemented to rethrow a structural fault so error.tsx and the terminal name
 * the table and the column.
 */
export async function displayedWeekStart(): Promise<
  { ok: true; week: string | null } | { ok: false; fault: CapacityFault }
> {
  try {
    return { ok: true, week: await latestWeekStart() };
  } catch (e) {
    return degradeOrThrow(e, (fault) => ({ ok: false, fault }) as const);
  }
}

/** Self-reports for a week, by email. SOFT: her answer is additional, and losing it
 *  must not cost the numbers beside it. */
async function loadSelfReports(
  week: string,
  faults: CapacityFault[],
  onlyEmail?: string
): Promise<Map<string, { value: SelfReportValue | null; unquantified: number | null }>> {
  const rows = await softSelect(
    SELF_REPORTS,
    (db) => {
      const q = db.from(SELF_REPORTS).select("person_email,value,unquantified_weight").eq("week_start", week);
      return onlyEmail ? q.eq("person_email", onlyEmail) : q;
    },
    faults
  );
  const out = new Map<string, { value: SelfReportValue | null; unquantified: number | null }>();
  for (const r of rows) {
    const email = str(r.person_email)?.toLowerCase();
    if (!email) continue;
    out.set(email, { value: selfReport(r.value), unquantified: numOrNull(r.unquantified_weight) });
  }
  return out;
}

const NO_SELF_REPORT = { value: null, unquantified: null } as const;

/**
 * True when the most recent sweep did not finish.
 *
 * SOFT, and it reads the LEDGER rather than the weekly rows because the two say
 * different things. sweep_complete on a weekly row says the run that WROTE that row
 * was partial; the ledger says whether the run that has happened SINCE finished. A
 * run that died before writing anything leaves clean weekly rows and a failed ledger
 * row, and the page has to say so - that is the whole reason the ledger is stamped
 * 'running' before the writes and finalised after them.
 */
async function latestSweepIncomplete(
  faults: CapacityFault[],
  now: Date = new Date()
): Promise<{ incomplete: boolean; stale: string | null }> {
  const rows = await softSelect(
    SWEEPS,
    (db) => db.from(SWEEPS).select("status,truncated,started_at").order("started_at", { ascending: false }).limit(1),
    faults
  );
  if (rows.length === 0) return { incomplete: false, stale: null };
  const status = str(rows[0].status);
  const incomplete = bool(rows[0].truncated) || status === "failed" || status === "partial";

  // started_at WAS ALREADY SELECTED HERE AND NEVER READ. That is worse than not
  // checking at all: the column in the query made the staleness check look done.
  // A cron that stops leaves this row complete and healthy, so `incomplete` stays
  // false, nothing on the page moves, and every figure on it quietly ages. The
  // sweep runs twice an hour, so a gap this long is a stopped function, not a slow
  // one - and the operator needs different words for it than a partial read.
  const startedAt = str(rows[0].started_at);
  const startedMs = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(startedMs)) return { incomplete, stale: null };
  const hours = (now.getTime() - startedMs) / 3_600_000;
  if (hours < CAPACITY_THRESHOLDS.staleSweepHours) return { incomplete, stale: null };
  const rounded = hours >= 48 ? `${Math.floor(hours / 24)} days` : `${Math.floor(hours)} hours`;
  return {
    incomplete,
    stale:
      `No sweep has run for ${rounded}. It is scheduled twice an hour, so the numbers below ` +
      `are as old as that and nothing on this page will change until it runs again.`,
  };
}

const SWEEP_UNASSIGNED_COLUMNS = [
  "started_at",
  "week_start",
  "clients_owner_blank",
  "clients_owner_unresolved",
  "clients_owner_off_board",
].join(",");

/**
 * The clients that are outside every figure on this page, for THIS week.
 *
 * The count exists because the sweep is looking straight at these tenants when it
 * decides to skip them: a client record with nobody in its account-manager cell, a
 * name that resolves to nobody, and an owner who is not on the capacity board. Each
 * one gets no capacity_client_weeks row, so no reader can ever recover them from the
 * weekly tables - the row that would prove they exist is the row that was not
 * written. `loadCapacityInputs` counts them and the cron stamps them onto the run's
 * ledger row along with the week it wrote.
 *
 * SCOPED TO THE WEEK, and that is not decoration. capacity_person_load is deliberately
 * not read by this page because it is a live aggregate with no week_start, and joining
 * one onto a weekly view is how a figure ends up disagreeing with the chart beside it
 * (CAPACITY_SCHEMA.md says so in those words). The ledger now carries week_start for
 * the same reason, so this reads the run that wrote THIS week rather than whichever
 * run happens to be newest.
 *
 * ITS FAULT IS ON A LOCAL SINK, NOT THE CALLER'S. Migration 00091 is pasted by hand
 * like every other migration in this project, and a database without it answers 42703.
 * Pushing that into loadFleet's `faults` would OR it into `truncated`, whose only
 * banner tells the operator that Asana did not return every board and to wait for a
 * complete sweep - a false sentence with a useless instruction, which is exactly the
 * failure the registry fault got its own field to escape. A tile that is absent
 * because nothing recorded the figure is what null has always meant here.
 *
 * The newest run for the week that actually recorded the counts, not simply the
 * newest run: a run that died before loadCapacityInputs leaves them null, and the
 * tile should not blink out for thirty minutes because of it.
 */
async function loadUnassignedClients(week: string): Promise<UnassignedClients | null> {
  const own: CapacityFault[] = [];
  const rows = await softSelect(
    SWEEPS,
    (db) =>
      db
        .from(SWEEPS)
        .select(SWEEP_UNASSIGNED_COLUMNS)
        .eq("week_start", week)
        .order("started_at", { ascending: false })
        .limit(20),
    own
  );
  for (const r of rows) {
    const blankOwner = numOrNull(r.clients_owner_blank);
    const unresolvedOwner = numOrNull(r.clients_owner_unresolved);
    const ownerOffBoard = numOrNull(r.clients_owner_off_board);
    if (blankOwner === null || unresolvedOwner === null || ownerOffBoard === null) continue;
    return {
      total: blankOwner + unresolvedOwner + ownerOffBoard,
      blankOwner,
      unresolvedOwner,
      ownerOffBoard,
      // Stated on the tile. This is a run-level count on a weekly page and the one
      // honest way to render one is to say which run produced it.
      countedAt: str(r.started_at),
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Confirmation: what a stored client row is, now that nothing deletes one
// ---------------------------------------------------------------------------

/**
 * What a stored client row is as of the most recent complete sweep.
 *
 *   current     confirmed by the most recent complete sweep. The ordinary case.
 *   stale       the most recent complete sweep did not re-confirm it. It is STILL
 *               COUNTED - PLAN 8c says err toward showing more load, never less, and
 *               dropping it would understate her week - and it is labelled on the page
 *               so nobody reads it as this morning's figure.
 *   superseded  another person's row for the SAME client in the SAME week carries a
 *               strictly newer stamp. The client moved; this row is the old manager's
 *               copy. Not counted, because counting it counts the client twice, and
 *               reported rather than hidden.
 */
export type RowConfirmation = "current" | "stale" | "superseded" | "remapped";

/** The one row shape these decisions need. Plain data so it is testable without a database. */
export type ConfirmationRow = {
  clientKey: string;
  lastConfirmedAt: string | null;
  sweepComplete: boolean;
};

/**
 * The whole week's answer to "when did the last complete sweep confirm anything", and
 * "who holds each client most recently". Both are facts about the WEEK, not about one
 * person, which is why loadPerson pays for a second narrow query rather than deciding
 * them off the rows it happens to have.
 */
export type WeekConfirmations = {
  /** client_key -> the newest last_confirmed_at any person's row for it carries. */
  newestByClient: ReadonlyMap<string, string>;
  /** The newest stamp carried by any row a COMPLETE sweep wrote. null when none. */
  latestComplete: string | null;
  /**
   * `asana:<gid>` -> the client_key that board now maps to.
   *
   * THE SAME CLIENT UNDER TWO KEYS IS THE DEFECT THIS EXISTS TO KILL. The sweep
   * writes a client row keyed `asana:<gid>` whenever the client map cannot name
   * the board. The map runs when somebody presses the button, not on a schedule,
   * so the very next sweep writes that client again under its TENANT key - and
   * because rows are append-and-confirm and nothing deletes them, both rows now
   * stand in the same person's week. The old one is not a client that stopped
   * being swept; it is the same client wearing its old name. Counted as stale it
   * added its weight to her load a second time.
   *
   * Measured on 13 Aug 2026, before this map existed: all seven of Makenna's
   * stale rows were duplicates of clients already in her own book, inflating her
   * load from 33.8 to 40.8 against a ceiling of 38 - which is the entire reason
   * the board said "Over" and "do not add" about somebody with room. Alicia and
   * Charlotte were the same story. Every Over on the board was this.
   *
   * Empty is the safe value and the default: with no entry nothing is remapped
   * and classifyRow behaves exactly as it did before.
   */
  remapOf: ReadonlyMap<string, string>;
};

/**
 * Reference stamps for a week.
 *
 * latestComplete is taken over COMPLETE rows only, not over every row. A truncated run
 * that landed at 14:30 does not make a row a complete run confirmed at 14:00 stale: the
 * question is whether the last sweep that saw the whole workspace still saw this row.
 */
export function weekConfirmations(
  rows: ConfirmationRow[],
  /** Optional, and defaulted, so every existing caller - including
   *  scripts/capacity-snapshot-proof.ts, which exercises this function directly -
   *  keeps its exact previous behaviour. */
  remapOf: ReadonlyMap<string, string> = new Map()
): WeekConfirmations {
  const newestByClient = new Map<string, string>();
  let latestComplete: string | null = null;
  for (const r of rows) {
    if (r.lastConfirmedAt === null) continue;
    const seen = newestByClient.get(r.clientKey);
    if (seen === undefined || r.lastConfirmedAt > seen) newestByClient.set(r.clientKey, r.lastConfirmedAt);
    if (r.sweepComplete && (latestComplete === null || r.lastConfirmedAt > latestComplete)) {
      latestComplete = r.lastConfirmedAt;
    }
  }
  return { newestByClient, latestComplete, remapOf };
}

/**
 * One row's state. Superseded is decided first, because a row that has been handed to
 * somebody else is not merely stale - it is somebody else's row now.
 *
 * A NULL STAMP IS NEVER SUPERSEDED AND NEVER SUPERSEDES. It means migration 00090 has
 * not been pasted or a row predates it, and an unknown stamp cannot prove another row is
 * newer. Both unknowns resolve toward keeping the row counted, which is PLAN 8c's
 * direction. A null stamp IS stale once a complete sweep has stamped anything, because
 * "we cannot show when this was last confirmed" is the definition of not fresh.
 *
 * The unique key on this table is (week_start, person_email, client_key), so a second row
 * for the same client in the same week is necessarily under a different person. That is
 * why this comparison needs no person_email and never fetches one: on the person page it
 * answers "has this client moved" without reading anything about a colleague's book.
 */
export function classifyRow(row: ConfirmationRow, week: WeekConfirmations): RowConfirmation {
  const mine = row.lastConfirmedAt;
  if (mine !== null) {
    const newest = week.newestByClient.get(row.clientKey);
    if (newest !== undefined && newest > mine) return "superseded";

    // REMAPPED: the same client, under the key it used before the client map
    // named it. Checked after supersession because supersession is about WHO
    // holds the client and this is about WHAT it is called, and a row that has
    // genuinely changed hands should keep saying so.
    //
    // The comparison is deliberately the same one supersession makes, against
    // the NEW key's newest stamp: a mapping alone proves nothing, because the
    // map is also written for boards that were mapped from the very first
    // sweep. What proves this row is the old copy is that the key it maps to
    // carries a NEWER confirmation than this row does. If the tenant row is
    // older, or absent from this week entirely, this row is still the live one
    // and is left exactly as it was.
    const nowKnownAs = week.remapOf.get(row.clientKey);
    if (nowKnownAs !== undefined && nowKnownAs !== row.clientKey) {
      const newestUnderNewKey = week.newestByClient.get(nowKnownAs);
      if (newestUnderNewKey !== undefined && newestUnderNewKey > mine) return "remapped";
    }
  }
  if (week.latestComplete === null) return "current";
  if (mine === null || mine < week.latestComplete) return "stale";
  return "current";
}

/**
 * Does this row's weight belong in the person's load?
 *
 * One expression, because there are now two states that must not be counted and
 * they were being excluded by an inline `!== "superseded"` that a third state
 * would silently slip past. That is exactly how the remapped rows got counted in
 * the first place.
 */
export function countsTowardLoad(state: RowConfirmation): boolean {
  return state !== "superseded" && state !== "remapped";
}

const toConfirmationRow = (r: Row): ConfirmationRow => ({
  clientKey: str(r.client_key) ?? "",
  lastConfirmedAt: str(r.last_confirmed_at),
  sweepComplete: bool(r.sweep_complete),
});

/** Client rows for a week, grouped by person email. NOT soft: without the weight
 *  inputs every load is zero, and a board of zeroes reads as a team with unlimited
 *  room, which is the single most expensive wrong answer this page can give. */
async function loadClientWeeks(
  week: string,
  onlyEmail?: string
): Promise<{ byPerson: Map<string, Row[]>; confirmations: WeekConfirmations }> {
  const rows = await select(CLIENT_WEEKS, (db) => {
    const q = db.from(CLIENT_WEEKS).select(CLIENT_WEEK_COLUMNS).eq("week_start", week);
    return onlyEmail ? q.eq("person_email", onlyEmail) : q;
  });
  const byPerson = new Map<string, Row[]>();
  for (const r of rows) {
    const email = str(r.person_email)?.toLowerCase();
    if (!email) continue;
    const list = byPerson.get(email) ?? [];
    list.push(r);
    byPerson.set(email, list);
  }

  // Supersession is a fact about the WHOLE week: her row is superseded by a row that,
  // by definition, is not hers. When the query above was scoped to one person it cannot
  // see that row, so this asks the week for two columns and nothing else. No
  // person_email, no weight input, no name - it cannot widen what a non-management
  // viewer is shown, and PLAN 8e's boundary is untouched.
  // The remap, read alongside. Two columns of capacity_client_map and nothing
  // else: which board, and what it is called now. It carries no person and no
  // figure, so like the query above it cannot widen what a non-management viewer
  // is shown.
  //
  // SOFT, and the fallback is the old behaviour rather than a blank page. If the
  // map cannot be read, remapOf is empty, every row classifies exactly as it did
  // before this change, and a load is overstated by its duplicates. Overstated
  // load is the direction PLAN 8c already chose everywhere else in this file: it
  // says somebody is busier than they are, which costs a conversation, where the
  // other direction hands work to somebody who is drowning.
  const remapFaults: CapacityFault[] = [];
  const mapRows = await softSelect(
    CLIENT_MAP,
    (db) => db.from(CLIENT_MAP).select("asana_project_gid,client_key"),
    remapFaults
  );
  const remapOf = new Map<string, string>();
  for (const m of mapRows) {
    const gid = str(m.asana_project_gid);
    const key = str(m.client_key);
    // A map row pointing at the same asana: key it came from remaps nothing.
    if (gid && key && key !== `asana:${gid}`) remapOf.set(`asana:${gid}`, key);
  }

  const confirmations = onlyEmail
    ? weekConfirmations(
        (await select(CLIENT_WEEKS, (db) =>
          db.from(CLIENT_WEEKS).select("client_key,last_confirmed_at,sweep_complete").eq("week_start", week)
        )).map(toConfirmationRow),
        remapOf
      )
    : weekConfirmations(rows.map(toConfirmationRow), remapOf);

  return { byPerson, confirmations };
}

// ---------------------------------------------------------------------------
// The fleet
// ---------------------------------------------------------------------------

export type FleetRead =
  /** Rows exist and the page renders. */
  | { status: "ok"; snapshot: FleetSnapshot }
  /** Tables are readable and hold nothing yet. The honest empty state. */
  | { status: "awaiting" }
  /** The code and the database disagree, or the database could not be read. */
  | { status: "degraded"; fault: CapacityFault };

export async function loadFleet(): Promise<FleetRead> {
  try {
    const faults: CapacityFault[] = [];
    const week = await latestWeekStart();
    if (!week) return { status: "awaiting" };

    const weekRows = await select(PERSON_WEEKS, (db) =>
      db.from(PERSON_WEEKS).select(PERSON_WEEK_COLUMNS).eq("week_start", week)
    );
    if (weekRows.length === 0) return { status: "awaiting" };

    const [reg, clientWeeks, reports, sweepIncomplete, unassigned, ceilings] = await Promise.all([
      loadRegistry(),
      loadClientWeeks(week),
      loadSelfReports(week, faults),
      latestSweepIncomplete(faults),
      loadUnassignedClients(week),
      loadCeilings(week, faults),
    ]);
    const registry = reg.entries;
    const { byPerson, confirmations } = clientWeeks;

    /**
     * Whether the registry is entitled to decide who is on this board.
     *
     * Two conditions, and both are load bearing:
     *
     *   fault === null - an unreadable registry knows nothing, so filtering on it
     *     would empty the board on a database where 00086 is unapplied.
     *   size > 0 - a registry that reads back with nobody on the board cannot be
     *     told apart from one nobody has filled in yet, and replacing a screen of
     *     real figures with an empty page on that basis is the wrong direction.
     *     The defect this guard is here for (one person toggled off) always leaves
     *     the others behind, so size > 0 holds in every case that matters.
     */
    const registryDecidesTheBoard = reg.fault === null && registry.size > 0;

    /**
     * WHAT THIS BOARD LEFT OUT, COUNTED WHERE IT IS LEFT OUT.
     *
     * The two filters below are both correct and both used to be silent, and a
     * silent filter on this page is PLAN 8c's forbidden direction with no trace:
     * a manager's whole book, her open work and her overdue count leave every
     * figure at once, the footer prints a smaller team, `truncated` stays false
     * and nothing on screen says a row was withheld. Understating load is what
     * lands a new client on somebody already drowning.
     *
     * So the rows that do not reach the screen are counted here, with the work
     * they carry, and FleetSnapshot carries the count to a banner. This does NOT
     * go into `truncated`: that flag has exactly one banner and it blames Asana
     * for not returning every board, which is the wrong instruction for both of
     * these. The registry fault learned the same lesson one field over.
     */
    const withheld: WithheldRows = { unknownToRegistry: 0, unnamed: 0, clients: 0, open: 0, overdue: 0 };
    const carriedBy = (row: Row, email: string): void => {
      withheld.open += num(row.open_tasks);
      withheld.overdue += lateOf(row);
      withheld.clients += (byPerson.get(email) ?? []).length;
    };

    const named: Array<{ row: Row; email: string; name: string }> = [];
    for (const row of weekRows) {
      const email = str(row.person_email)?.toLowerCase() ?? "";
      // No email is no identity: there is nobody to name, nobody to link to and
      // nothing to join her client rows on. Counted with the unnamed, because the
      // page's answer to both is the same and so is the operator's next move.
      if (email === "") {
        withheld.unnamed += 1;
        carriedBy(row, email);
        continue;
      }

      // OFF THE BOARD MEANS OFF THE BOARD, INCLUDING OFF THE CLOCK.
      //
      // capacity_person_weeks is enumerated with no registry filter and its rows are
      // never deleted, so an account manager taken off the board on Monday still had
      // a row on Thursday, still drawn on the skyline with Monday's numbers. Worse
      // than the stale row was what it did to the header: readAt is the OLDEST
      // captured_at in the set, so one abandoned row from Monday stamped "Read 3 days
      // ago" across a whole board of figures that were thirty minutes old, and
      // `truncated` never flipped because the sweep that wrote it had completed. A
      // board that understates its own freshness by days is PLAN 8a's failure
      // inverted. Dropping the row here takes it off the chart and out of the
      // freshness arithmetic in one move, because both read the same list.
      //
      // TWO EVENTS ARRIVE HERE AND ONLY ONE OF THEM IS A DECISION. `known` holds
      // every address capacity_people has a row for, whatever its flags say, so a
      // manager somebody deliberately toggled off is dropped in silence - that is
      // what the admin screen's switch is for - while an address the registry has
      // never heard of is dropped AND counted. The second is an accident every
      // time: never registered, registered under a different spelling, or a row
      // deleted out from under a week that is still being written.
      if (registryDecidesTheBoard && !registry.has(email)) {
        if (!reg.known.has(email)) {
          withheld.unknownToRegistry += 1;
          carriedBy(row, email);
        }
        continue;
      }

      // An unnamed bar on a capacity chart is a person somebody will guess at, so
      // it is still not drawn. Refusing to DRAW her and refusing to MENTION her are
      // two different decisions and only the first one was ever justified: her load,
      // her clients and her overdue tasks were subtracted from every fleet figure
      // with no banner and no counter. person_name is nullable in 00085 and an empty
      // capacity_people is a state this reader explicitly supports, so this is
      // reachable without anything being broken.
      const name = registry.get(email)?.name ?? str(row.person_name);
      if (name === null) {
        withheld.unnamed += 1;
        carriedBy(row, email);
        continue;
      }
      named.push({ row, email, name });
    }

    const slugs = assignSlugs(named.map((x) => ({ email: x.email, name: x.name })));

    const people: PersonWeek[] = [];
    const books: Record<string, ClientRow[]> = {};
    // The rows that actually reached the screen, which is the only set the header
    // may date. A row that was filtered out or that derivePerson refused is not on
    // this page and must not age it.
    const shownRows: Row[] = [];
    // The client rows behind the loads that reached the screen. Every weight on
    // this page is computed from these, so their own captured_at and
    // sweep_complete are this board's freshness and this board's completeness
    // just as much as the person rows are, and they were being read from neither.
    const shownClientRows: Row[] = [];
    for (const x of named) {
      const clientRows = byPerson.get(x.email) ?? [];
      const person = derivePerson(x.row, clientRows, registry, slugs, reports.get(x.email) ?? NO_SELF_REPORT, confirmations, ceilings.get(x.email));
      // Unreachable while the loop above holds an email and a name for every row it
      // pushed, which is exactly what derivePerson re-checks. Counted rather than
      // dropped anyway: if that ever stops being true, the row goes missing from the
      // page and the page still says so.
      if (!person) {
        withheld.unnamed += 1;
        carriedBy(x.row, x.email);
        continue;
      }
      people.push(person);
      shownRows.push(x.row);
      // ONLY CURRENT ROWS DATE THE BOARD. Nothing deletes from this table any more, so
      // a client that changed hands on Monday leaves its old row in the week until it
      // rolls, and folding that row's captured_at into the header would stamp "Read 3
      // days ago" over a board of figures that are thirty minutes old - the same
      // failure a person taken off the board produced, one table over. A stale or
      // superseded row states its own age on its own line in the client book instead,
      // which is where somebody can act on it.
      for (const c of clientRows) {
        if (classifyRow(toConfirmationRow(c), confirmations) === "current") shownClientRows.push(c);
      }
      books[person.slug] = deriveClients(clientRows, person.weightMode, confirmations);
    }
    if (people.length === 0) return { status: "awaiting" };

    return {
      status: "ok",
      snapshot: {
        weekStart: week,
        // The OLDEST capture AMONG THE ROWS ON SCREEN - the board is as fresh as its
        // stalest visible row, see oldestCapture. captured_at, not now(): the honest
        // ceiling per PLAN 8a is that a figure can be thirty minutes old and the
        // header states it in words rather than hiding it. shownRows, not weekRows,
        // so a row that is not drawn cannot date one that is.
        // Client rows count here too. A weight standing unrefreshed since Friday
        // is a stale figure on this page whether or not the person row above it
        // was rewritten this morning.
        readAt: oldestCapture([...shownRows, ...shownClientRows]) ?? `${week}T00:00:00Z`,
        // ANY reason the picture is incomplete truncates the whole view. PLAN 8a: an
        // incomplete read that looks like good news is the worst outcome this system
        // can produce, so the flag is OR-ed rather than averaged - across the sweep
        // that wrote the rows, the sweep that has run since, and any panel of this
        // page that failed to load.
        //
        // shownRows here too: a hidden row's sweep_complete is not this board's news.
        // The registry fault is NOT in this OR. It has its own field and its own
        // banner, because "Asana did not return every board" and "we cannot read who
        // works here" are different failures with different fixes.
        //
        // AND the client rows, which is where every weight came from. A client
        // row stamped by a partial run makes the load derived from it a floor,
        // and the page said nothing.
        truncated:
          shownRows.some((r) => !bool(r.sweep_complete)) ||
          shownClientRows.some((r) => !bool(r.sweep_complete)) ||
          sweepIncomplete.incomplete ||
          faults.length > 0,
        sweepStale: sweepIncomplete.stale,
        // Null in the healthy case. When set, the names on this page are the ones
        // stamped at capture time and the titles are missing, and the page says so.
        registryFault: registryFaultLine(reg.fault),
        // The clients that fall outside every figure above, counted by the sweep
        // that could see them and read back here. Null when no run this week
        // recorded it, in which case model.ts omits the tile rather than printing
        // a confident zero. See loadUnassignedClients.
        unassignedClients: unassigned,
        // Null when the whole week reached the screen, which is the ordinary case.
        withheld: withheld.unknownToRegistry + withheld.unnamed > 0 ? withheld : null,
        // Heaviest first: the chart is a skyline and a skyline is ordered.
        people: people.sort((a, b) => b.load - a.load || a.name.localeCompare(b.name)),
        books,
      },
    };
  } catch (e) {
    return degradeOrThrow(e, (fault) => ({ status: "degraded", fault }) as const);
  }
}

/**
 * The OLDEST capture in the set, which is how old the board actually is.
 *
 * This used to take the newest, and before that it took whichever row sorted
 * first alphabetically. Both are the same mistake: the header states one age over
 * a table of figures that do not share it. If the sweep refreshed Alicia's row at
 * 09:00 and failed to refresh Nicole's, which has stood since Friday, the newest
 * capture renders "Read 5 minutes ago" above three-day-old numbers, and the
 * footer stamps that same time as the board's read time.
 *
 * A board is exactly as fresh as its stalest row. That is the same conservative
 * direction already taken by `truncated` a few lines below, which is OR-ed across
 * every row rather than averaged: PLAN 8a's rule is that an incomplete read must
 * never look like good news, and an overstated freshness is an incomplete read
 * wearing a timestamp.
 *
 * captured_at is `not null` in 00085 on both weekly tables, so a null here means
 * a row that failed to parse rather than a row with no time, and skipping it is
 * right: it cannot make the answer look FRESHER than it is, only less stale, and
 * the caller falls back to the week's own Monday when nothing parses at all.
 */
function oldestCapture(rows: Row[]): string | null {
  let oldest: string | null = null;
  for (const r of rows) {
    const t = str(r.captured_at);
    if (t && (oldest === null || t < oldest)) oldest = t;
  }
  return oldest;
}

// ---------------------------------------------------------------------------
// The trend
// ---------------------------------------------------------------------------

export type LateSharePoint = { weekStart: string; share: number };

/**
 * The trend, and whether reading it worked.
 *
 * ── WHY THIS IS NOT JUST AN ARRAY ─────────────────────────────────────────
 * loadLateShareSeries declared `const faults: CapacityFault[] = []`, handed it to
 * two softSelect calls and to loadRegistry, and then never read it. softSelect's
 * own docblock states the contract that was being broken: "It records the fault
 * rather than discarding it, and the caller ORs it into the snapshot's
 * `truncated` flag."
 *
 * The cost was a specific false sentence. On a transient read failure against
 * capacity_person_weeks - a timeout, a dropped connection, a 5xx, the
 * non-structural class PLAN 8e deliberately keeps the page alive for - this
 * returned [] and TrendPanel rendered "There is no trend yet. Weekly snapshots
 * started with this dashboard, so the first line appears once a second week has
 * been recorded." over a database holding eight recorded weeks. The page stated a
 * specific reason for the missing chart and the reason was wrong. On
 * /capacity/[person] this is the only trend read, so the failure was completely
 * silent.
 *
 * It is a field on the panel's own data rather than an OR into `truncated`
 * because the two banners say different things. `truncated` says "Asana did not
 * return every board", which is a claim about the sweep; this is a claim about
 * one select this page just made. PLAN 8e's rule is that a transient failure
 * costs one panel, and the panel is where it has to be said.
 */
export type LateShareSeries = {
  points: LateSharePoint[];
  /** One sentence naming the table, the code and the fix. Null when the read
   *  worked, whatever it returned. */
  fault: string | null;
};

/**
 * Share of dated work that was late, per stored week, oldest first.
 *
 * This is the ONLY trend on the route and it is read rather than drawn. The approved
 * mockup ships a hand-plotted eight-point line captioned "illustrative until snapshots
 * run"; a caption is not enough once the thing is on a real dashboard, because the
 * shape of a line is what people remember and an invented shape is an invented
 * finding. The caller renders nothing until this returns at least two points.
 *
 * SOFT throughout: a missing trend costs a panel, and the fault is logged. It does not
 * take a page down that has real figures on it.
 */
export async function loadLateShareSeries(weeks = 8, personSlug?: string): Promise<LateShareSeries> {
  const faults: CapacityFault[] = [];
  // Every early return below carries the fault, which is the whole fix. An empty
  // series and an unreadable series are two different findings and the panel
  // states a different sentence for each.
  const said = (): string | null => faultLine(faults[0] ?? null);
  const rows = await softSelect(
    PERSON_WEEKS,
    (db) =>
      db
        .from(PERSON_WEEKS)
        .select("week_start,person_email,dated_tasks,overdue_tasks,late_tasks")
        .order("week_start", { ascending: false })
        .limit(weeks * 40), // generous: 40 people a week is far past this team
    faults
  );
  if (rows.length === 0) return { points: [], fault: said() };

  // Scoping is by EMAIL and the caller passes a SLUG, so the slug has to be resolved
  // back through the same assignment the fleet used. Filtering the query on a slug is
  // impossible - there is no slug column - and filtering it on nothing and captioning
  // it with her name would draw the TEAM's line under "Nicole, late share by week".
  // PLAN 9: she sees her own week with no comparison against a colleague, and an
  // unscoped line is a colleague comparison drawn as a picture.
  let onlyEmail: string | null = null;
  if (personSlug) {
    // THE REGISTRY FAULT IS COLLECTED. It used to be dropped here on the argument
    // that an unreadable registry resolves no slug so the guard below draws
    // nothing anyway - which is true about the DRAWING and false about the
    // SENTENCE. Drawing nothing while saying "there is no trend yet" is the
    // defect, not the fix for it.
    const reg = await loadRegistry();
    if (reg.fault) faults.push(reg.fault);
    const registry = reg.entries;
    const roster = [...registry.values()].map((p) => ({ email: p.email, name: p.name }));
    for (const [email, slug] of assignSlugs(roster)) {
      if (slug === personSlug || slugFormsOf(registry.get(email)!.name).full === personSlug) onlyEmail = email;
    }
    // A slug that resolves to nobody must draw NOTHING. Falling through to the team
    // line here is the exact failure the scoping exists to prevent.
    if (!onlyEmail) return { points: [], fault: said() };
  }

  const byWeek = new Map<string, { dated: number; overdue: number }>();
  for (const raw of rows) {
    const w = str(raw.week_start);
    if (!w) continue;
    if (onlyEmail && str(raw.person_email)?.toLowerCase() !== onlyEmail) continue;
    // A week written before 00097 and not yet rebuilt has no late_tasks. It is
    // left OUT of the line rather than drawn from overdue_tasks: one trend with
    // two definitions of late along it is a shape that means nothing.
    if (raw.late_tasks === null || raw.late_tasks === undefined) continue;
    const acc = byWeek.get(w) ?? { dated: 0, overdue: 0 };
    acc.dated += num(raw.dated_tasks);
    acc.overdue += num(raw.late_tasks);
    byWeek.set(w, acc);
  }
  return {
    points: [...byWeek.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .slice(-weeks)
      .map(([weekStart, v]) => ({ weekStart, share: v.dated > 0 ? v.overdue / v.dated : 0 })),
    fault: said(),
  };
}

// ---------------------------------------------------------------------------
// One person
// ---------------------------------------------------------------------------

export type PersonBundle = {
  person: PersonWeek;
  clients: ClientRow[];
  weekStart: string;
  readAt: string;
  truncated: boolean;
  /** Set when capacity_people could not be read, in which case this page's name came
   *  from the weekly row's capture-time stamp and the title is missing. Its own field
   *  and its own banner: a registry fault is not a truncated sweep. */
  registryFault: string | null;
  /** Everyone else on the board, for the "if you need to move work" card. Empty for
   *  a viewer who may not see colleagues. */
  others: PersonWeek[];
};

export type PersonRead =
  | { status: "ok"; bundle: PersonBundle }
  /** No row for this person, or no week at all. The caller decides whether that is a
   *  404 or her own awaiting-state, because only the caller knows if she asked for
   *  "me". */
  | { status: "none" }
  | { status: "degraded"; fault: CapacityFault };

/**
 * One person's week.
 *
 * `viewerEmail` and `isManagement` are not advisory. For a non-management viewer the
 * lookup is filtered to her own email IN THE QUERY, so even a bug in the caller cannot
 * widen it, and `others` comes back empty so nothing about a colleague is ever fetched
 * into a render she can see. Returns "none" for a person who does not exist AND for a
 * person this viewer may not see, which is what lets the route return an identical
 * notFound() for both (PLAN 8e).
 */
export async function loadPerson(
  slugOrMe: string,
  viewerEmail: string,
  isManagement: boolean
): Promise<PersonRead> {
  try {
    const faults: CapacityFault[] = [];
    const week = await latestWeekStart();
    if (!week) return { status: "none" };

    const wantsSelf = slugOrMe === "me";
    const viewer = viewerEmail.trim().toLowerCase();

    // The registry decides the slug, so it is read before the week is queried. Names
    // only: nothing about a colleague's LOAD is fetched for a non-management viewer,
    // which is the fact PLAN 7a protects.
    const reg = await loadRegistry();
    const registry = reg.entries;

    let email: string | null = null;
    if (wantsSelf || !isManagement) {
      // Her own row, by email. Never by slug for a non-management viewer: a slug is
      // guessable and an email is the thing the session proves.
      email = viewer;
      // AND THE SLUG HAS TO BE THE ONE THAT WAS ASKED FOR. Without this,
      // /capacity/nicole rendered HER OWN week under Nicole's URL for every account
      // manager. No data crossed, but PLAN 8e says that URL is notFound(), and a page
      // that renders whatever slug you type has no tested 404 path at all.
      if (!wantsSelf && !slugMatches(slugOrMe, email, registry)) return { status: "none" };
    } else {
      email = resolveSlug(slugOrMe, registry);
      if (!email) return { status: "none" };
    }

    const weekRows = await select(PERSON_WEEKS, (db) =>
      db.from(PERSON_WEEKS).select(PERSON_WEEK_COLUMNS).eq("week_start", week).eq("person_email", email).limit(1)
    );
    if (weekRows.length === 0) return { status: "none" };

    const [clientWeeks, reports, sweepIncomplete, ceilings] = await Promise.all([
      loadClientWeeks(week, email),
      // Scoped to her for a non-management viewer, so a colleague's answer is never
      // fetched into a render she can see. Management gets the whole week's answers,
      // because `others` below is management-only and a rebalancing card that cannot
      // see who said they were underwater is recommending into the dark.
      loadSelfReports(week, faults, isManagement ? undefined : email),
      latestSweepIncomplete(faults),
      // The whole team's, not just hers: the calibration's team median needs every
      // eligible ceiling no matter whose page is open, and the read is one bounded
      // query over rows already indexed by (week_start, person_email).
      loadCeilings(week, faults),
    ]);

    const roster = [...registry.values()].map((p) => ({ email: p.email, name: p.name }));
    const slugs = assignSlugs(
      roster.length > 0 ? roster : weekRows.map((r) => ({ email, name: str(r.person_name) ?? email }))
    );

    const { byPerson, confirmations } = clientWeeks;
    const clientRows = byPerson.get(email) ?? [];
    const person = derivePerson(weekRows[0], clientRows, registry, slugs, reports.get(email) ?? NO_SELF_REPORT, confirmations, ceilings.get(email));
    if (!person) return { status: "none" };

    // Belt to the query's braces. If the filter above were ever loosened, this still
    // refuses to hand a non-management viewer somebody else's row.
    if (!isManagement && person.email !== viewer) return { status: "none" };
    // A management viewer who typed /capacity/me but has no row of her own gets
    // nothing rather than somebody else's week.
    if (wantsSelf && person.email !== viewer) return { status: "none" };

    const others = isManagement ? await loadOthers(week, email, registry, slugs, reports, faults, ceilings) : [];

    return {
      status: "ok",
      bundle: {
        person,
        clients: deriveClients(clientRows, person.weightMode, confirmations),
        weekStart: week,
        // Her client rows date this page too, and only the CURRENT ones do. Same fold
        // and same reason as loadFleet: a row nothing deletes stands until the week
        // rolls, and it states its own age in the book rather than aging the header.
        readAt:
          oldestCapture([
            ...weekRows,
            ...clientRows.filter((r) => classifyRow(toConfirmationRow(r), confirmations) === "current"),
          ]) ?? `${week}T00:00:00Z`,
        // The registry fault is deliberately not in this OR. See PersonBundle.
        truncated:
          !bool(weekRows[0].sweep_complete) ||
          clientRows.some((r) => !bool(r.sweep_complete)) ||
          sweepIncomplete.incomplete ||
          faults.length > 0,
        registryFault: registryFaultLine(reg.fault),
        others,
      },
    };
  } catch (e) {
    return degradeOrThrow(e, (fault) => ({ status: "degraded", fault }) as const);
  }
}

/** Does this URL segment name this person, in either the short or the full form? */
function slugMatches(segment: string, email: string, registry: Map<string, RegistryEntry>): boolean {
  const entry = registry.get(email);
  if (!entry) return false;
  const roster = [...registry.values()].map((p) => ({ email: p.email, name: p.name }));
  const canonical = assignSlugs(roster).get(email);
  const { full } = slugFormsOf(entry.name);
  return segment === canonical || segment === full;
}

/** A URL segment back to an email, accepting the full-name alias. Null when nobody
 *  answers to it, which the caller turns into the same notFound() a real stranger
 *  gets. */
function resolveSlug(segment: string, registry: Map<string, RegistryEntry>): string | null {
  const roster = [...registry.values()].map((p) => ({ email: p.email, name: p.name }));
  const slugs = assignSlugs(roster);
  for (const [email, slug] of slugs) if (slug === segment) return email;
  for (const p of roster) if (slugFormsOf(p.name).full === segment) return p.email;
  return null;
}

/** Everyone else's week, for the rebalancing card. Management only, enforced by the
 *  caller and by the fact that this is never reached otherwise. SOFT: losing the
 *  colleague list costs one card. */
async function loadOthers(
  week: string,
  email: string,
  registry: Map<string, RegistryEntry>,
  slugs: Map<string, string>,
  reports: Map<string, { value: SelfReportValue | null; unquantified: number | null }>,
  faults: CapacityFault[],
  ceilings: Map<string, CeilingEstimate>
): Promise<PersonWeek[]> {
  const rows = await softSelect(
    PERSON_WEEKS,
    (db) => db.from(PERSON_WEEKS).select(PERSON_WEEK_COLUMNS).eq("week_start", week).neq("person_email", email),
    faults
  );
  if (rows.length === 0) return [];
  let byPerson: Map<string, Row[]>;
  let confirmations: WeekConfirmations;
  try {
    ({ byPerson, confirmations } = await loadClientWeeks(week));
  } catch (e) {
    if (e instanceof CapacityReadError) {
      faults.push(e.fault);
      console.error(`[capacity] degraded: ${e.message}`);
      return [];
    }
    throw e;
  }
  // THE SAME REGISTRY GATE loadFleet APPLIES, and it has to be applied here too or
  // the two disagree about who works here. This list feeds PersonView's "If you
  // need to move work" card, which names a colleague and links to her week, so an
  // account manager taken off the board on Monday was still being offered as
  // Thursday's rebalancing target - behind a link that resolveSlug then answers
  // with notFound(), because resolveSlug iterates the registry and this did not.
  // `registry.size > 0` is the same second condition loadFleet states: a registry
  // that reads back empty cannot be told apart from one nobody has filled in, and
  // emptying a card on that basis is the wrong direction.
  const gated = registry.size > 0 ? rows.filter((r) => registry.has(str(r.person_email)?.toLowerCase() ?? "")) : rows;
  const out: PersonWeek[] = [];
  for (const r of gated) {
    const other = str(r.person_email)?.toLowerCase();
    if (!other) continue;
    const p = derivePerson(r, byPerson.get(other) ?? [], registry, slugs, reports.get(other) ?? NO_SELF_REPORT, confirmations, ceilings.get(other));
    if (p) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The client drill-down (PLAN subsystem 9)
// ---------------------------------------------------------------------------

/** One open Asana task, as the drill-down renders it. */
/** The five tabs on a task list. `late` is the board's rule (lateness.ts); the
 *  other four are the calendar. */
export type TaskBucket = "late" | "today" | "this_week" | "later" | "undated";

export type ClientTask = {
  gid: string;
  name: string;
  /** ISO date, or null for the 934 open tasks in this workspace that carry none. */
  due: string | null;
  /** The sweep's calendar bucket against the capture day and the CURRENT due date.
   *  Drives the Today / This week / Later / Undated tabs, never the late count. */
  kind: "overdue" | "due_today" | "due_soon" | "due_later" | "no_due_date";
  /** The sweep's late flag, per src/lib/capacity/lateness.ts: due before the week
   *  began, by the earlier of the first due date the platform saw and the current
   *  one, and still open. Not recomputed here: the week's late count was made from
   *  this same flag by the same sweep, so deriving it a second way is how a list
   *  and the number above it start disagreeing. */
  late: boolean;
  /** The first due date the platform saw on this task (migration 00097), or null.
   *  Shown when it differs from `due`, so a moved date is visible on the row. */
  firstDue: string | null;
  /** The tab this task sits under. See bucketOf. */
  bucket: TaskBucket;
  estimatedMinutes: number | null;
  /** Asana's own permalink. Null is tolerated rather than assumed away: the row
   *  still renders, it just does not link out. */
  url: string | null;
  /** When Asana last saw any edit to this task. Drives the "untouched for N
   *  days" signal on an overdue row, which is the mockup's isStale rule: late
   *  AND nobody has been near it. Null when the sweep has no timestamp, in
   *  which case the row simply does not claim staleness either way. */
  modifiedAt: string | null;
};

/** A task on a person's whole-week list, which additionally says which client
 *  it is filed under. The client list needs no such field: every row on it is
 *  the same client, and printing it on each one repeats the page's own title. */
export type PersonTask = ClientTask & { sub: string | null };

export type PersonTasksRead = {
  tasks: PersonTask[];
  /** Soft, same contract as the client list: a fault means the list may be
   *  short, and the view says so rather than rendering a confident empty page. */
  fault: CapacityFault | null;
};

export type ClientTasksRead = {
  tasks: ClientTask[];
  /** The Asana boards this client resolved to, by name, for the view to state.
   *  Empty means the client map has no board for this client - which is a real
   *  and common state here (11 of Makenna's 18 clients), not an error. */
  boards: string[];
  /** Soft. A fault means the list may be short, and the view says so rather than
   *  rendering a confident empty page. */
  fault: CapacityFault | null;
};

// task_modified_at is read for the staleness signal on the row ("untouched for
// N days"). The sweep has written it on every pass since the table existed and
// nothing had ever selected it, so the one thing the design uses to tell "late
// and being worked" from "late and abandoned" was on disk and unreadable.
const TASK_COLUMNS = [
  "task_gid",
  "name",
  "due_date",
  "kind",
  // Migration 00097: the ledger's first-seen date and the board's late flag, as
  // the sweep judged them. Read, never recomputed here (see ClientTask.late).
  "first_due_date",
  "late",
  "estimated_minutes",
  "permalink_url",
  "task_modified_at",
  "project_gids",
  "project_names",
].join(",");

/** The five kinds capacity_tasks actually holds. Anything unrecognised reads as
 *  undated rather than crashing the page. */
const KINDS = new Set<ClientTask["kind"]>(["overdue", "due_today", "due_soon", "due_later", "no_due_date"]);

function taskKind(v: unknown): ClientTask["kind"] {
  const k = str(v);
  return k !== null && KINDS.has(k as ClientTask["kind"]) ? (k as ClientTask["kind"]) : "no_due_date";
}

/** The tabs, in the order a person works through them. */
const BUCKET_ORDER: Record<TaskBucket, number> = {
  late: 0,
  today: 1,
  this_week: 2,
  later: 3,
  undated: 4,
};

/**
 * Which tab a task sits under. The Late tab is the sweep's late flag and nothing
 * else; the other four are the calendar kind, with one fold: a task due earlier
 * this week and not yet late (kind "overdue" under the calendar rule, since
 * lateness.ts counts from the week boundary) is this week's work. A late task
 * whose current date has been pushed into next week is under Late, not Later,
 * because the flag is what the count above the tabs was made from.
 */
function bucketOf(late: boolean, kind: ClientTask["kind"]): TaskBucket {
  if (late) return "late";
  switch (kind) {
    case "due_today":
      return "today";
    case "overdue":
    case "due_soon":
      return "this_week";
    case "due_later":
      return "later";
    default:
      return "undated";
  }
}

/**
 * The Asana project gids that make up one client.
 *
 * Two shapes, because client_key has two shapes. A key of `asana:<gid>` IS its own
 * board - the client map never resolved it, so the board is all we have and the gid
 * is right there. Any other key is a tenant id, and the map is what knows which
 * boards were matched to it. A client can own several boards (Management and
 * Onboarding both belong to the same client), which is why this returns a list and
 * the query below is an overlap rather than an equality.
 */
async function boardsForClient(clientKey: string): Promise<{ gids: string[]; names: string[] }> {
  if (clientKey.startsWith("asana:")) {
    const gid = clientKey.slice("asana:".length).trim();
    return gid ? { gids: [gid], names: [] } : { gids: [], names: [] };
  }
  const rows = await select(CLIENT_MAP, (db) =>
    db.from(CLIENT_MAP).select("asana_project_gid,asana_project_name").eq("client_key", clientKey)
  );
  const gids: string[] = [];
  const names: string[] = [];
  for (const r of rows) {
    const gid = str(r.asana_project_gid);
    if (!gid) continue;
    gids.push(gid);
    const n = str(r.asana_project_name);
    if (n) names.push(n);
  }
  return { gids, names };
}

/**
 * The stamp of the newest sweep in capacity_tasks, or null when it cannot be read.
 *
 * WHY EVERY TASK READ IS BOUNDED BY THIS. capacity_tasks is described everywhere
 * as "overwritten by every sweep", and it is not: the prune in asana-sweep.ts
 * deletes a stale row only when EVERY board that row belongs to was read in
 * full this run. A board that stops being readable at all - an archived
 * offboarding project, say - can therefore never confirm its rows gone, and
 * they sit in the table until the age-out. Measured 26 Aug 2026: 1,556 rows
 * across THREE sweep ids, 28 of them stale and 16 older than two days.
 *
 * That conservatism is right for the table and wrong for the drill-down. The
 * week's counts come from what the sweep SAW, so they said 0 for those clients
 * while the task list, reading the table directly, showed 11 and 5 tasks. A
 * client row reading "0 open" that opens onto eleven tasks is the board
 * contradicting itself, and the reader is the safe place to fix it: nothing is
 * deleted, the sweep keeps its caution, and the list can only show work the
 * latest sweep actually confirmed.
 *
 * Null means the bound could not be read, and the caller then reads unbounded -
 * showing a few stale rows is recoverable, showing nothing is not.
 */
async function latestTaskSweep(): Promise<string | null> {
  try {
    const rows = await select(TASKS, (db) =>
      db.from(TASKS).select("swept_at").order("swept_at", { ascending: false }).limit(1)
    );
    return rows.length > 0 ? str(rows[0].swept_at) : null;
  } catch {
    return null;
  }
}

/**
 * One person's open tasks for one client.
 *
 * ── THIS FUNCTION ENFORCES NO ACCESS AND MUST NOT BE CALLED AS THOUGH IT DID ──
 * It takes an email and a client key and answers. Every question about whether the
 * caller may see that person, and whether that client is even hers, is settled by
 * loadPerson BEFORE this runs, and the route calls it only with a client key it
 * found in loadPerson's own returned book. That is deliberate: PLAN 8e's
 * enumeration defence lives in exactly one place, and a second copy here would be
 * a second thing to keep correct. If you call this from somewhere new, authorise
 * it the same way first.
 *
 * ── IT READS CURRENT STATE, NOT THE WEEK ─────────────────────────────────────
 * capacity_tasks is overwritten by every sweep. So this is "open right now", while
 * the client row that linked here carries the week's counts. They can differ by a
 * ticked task, and the view prints the sweep time so the difference reads as
 * freshness rather than as arithmetic nobody can reproduce.
 *
 * Soft-fails throughout. A drill-down that cannot read its tables says so; it does
 * not render as a client with no work, which is the one wrong answer available.
 */
export async function loadClientTasks(personEmail: string, clientKey: string): Promise<ClientTasksRead> {
  const faults: CapacityFault[] = [];
  const email = personEmail.trim().toLowerCase();
  const key = clientKey.trim();
  if (!email || !key) return { tasks: [], boards: [], fault: null };

  let gids: string[] = [];
  let names: string[] = [];
  try {
    ({ gids, names } = await boardsForClient(key));
  } catch (e) {
    return degradeOrThrow(e, (fault) => ({ tasks: [], boards: [], fault }));
  }
  // No board is not a failure. It is the client-map gap, and the view names it.
  if (gids.length === 0) return { tasks: [], boards: names, fault: null };

  const sweep = await latestTaskSweep();
  const rows = await softSelect(
    TASKS,
    (db) => {
      const q = db.from(TASKS).select(TASK_COLUMNS).eq("assignee_email", email).overlaps("project_gids", gids);
      return sweep === null ? q : q.gte("swept_at", sweep);
    },
    faults
  );

  const tasks: ClientTask[] = [];
  for (const r of rows) {
    const gid = str(r.task_gid);
    const name = str(r.name);
    if (!gid || !name) continue;
    const minutes = num(r.estimated_minutes);
    const kind = taskKind(r.kind);
    const late = bool(r.late);
    tasks.push({
      gid,
      name,
      due: str(r.due_date),
      kind,
      late,
      firstDue: str(r.first_due_date),
      bucket: bucketOf(late, kind),
      // 0 is "somebody typed nothing", not "this takes no time". num() returns 0
      // for null, so the distinction has to be made here or every unestimated task
      // renders as a zero-minute one.
      estimatedMinutes: minutes > 0 ? minutes : null,
      url: str(r.permalink_url),
      modifiedAt: str(r.task_modified_at),
    });
  }

  // Late first, oldest first inside it, so the top of the list is the thing
  // that has been wrong longest. Undated work sorts last and keeps a stable
  // alphabetical order rather than whatever the database returned.
  tasks.sort(
    (a, b) =>
      BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] ||
      (a.due ?? "").localeCompare(b.due ?? "") ||
      a.name.localeCompare(b.name)
  );

  return { tasks, boards: names, fault: faults[0] ?? null };
}

/**
 * One person's WHOLE WEEK of open work, across every client on her book.
 *
 * ── WHY THIS DID NOT EXIST ────────────────────────────────────────────────
 * The approved mockup's person page carries a segmented control - "By client"
 * and "Tasks" - over one work panel, and renderTasks() fills the second of the
 * two with this list. The port built the first and not the second, so the
 * toggle had nothing to switch to and was dropped, and an account manager
 * opening her own week could see how her load split across clients but could
 * not see a single actual task without first pressing into a client. The
 * stylesheet has carried .seg.tiny for that control since the port.
 *
 * ── IT ENFORCES NO ACCESS, EXACTLY LIKE loadClientTasks ───────────────────
 * Same contract, same reason: PLAN 8e's enumeration defence lives in loadPerson
 * and in one place only. The route calls this with the email loadPerson has
 * already cleared, and never with a segment off the URL.
 *
 * `book` is the caller's own already-loaded client book. It is passed rather
 * than re-read so the client names on these rows are the SAME strings as the
 * rows on the other tab - a task filed under "Cohost" here and a book row
 * reading "Cohost Ltd" would be two names for one client on one screen.
 */
export async function loadPersonTasks(
  personEmail: string,
  book: ReadonlyArray<{ id: string; name: string }>
): Promise<PersonTasksRead> {
  const faults: CapacityFault[] = [];
  const email = personEmail.trim().toLowerCase();
  if (!email) return { tasks: [], fault: null };

  // gid -> client key, one read. The alternative is boardsForClient per client,
  // which is one query per row of the book.
  const gidToKey = new Map<string, string>();
  for (const r of await softSelect(
    CLIENT_MAP,
    (db) => db.from(CLIENT_MAP).select("asana_project_gid,client_key"),
    faults
  )) {
    const gid = str(r.asana_project_gid);
    const key = str(r.client_key);
    if (gid && key) gidToKey.set(gid, key);
  }
  const keyToName = new Map(book.map((c) => [c.id, c.name]));

  const sweep = await latestTaskSweep();
  const rows = await softSelect(
    TASKS,
    (db) => {
      const q = db.from(TASKS).select(TASK_COLUMNS).eq("assignee_email", email);
      return sweep === null ? q : q.gte("swept_at", sweep);
    },
    faults
  );

  const tasks: PersonTask[] = [];
  for (const r of rows) {
    const gid = str(r.task_gid);
    const name = str(r.name);
    if (!gid || !name) continue;
    const minutes = num(r.estimated_minutes);

    // The client this task is filed under. Board gids first, because that is
    // the mapping the rest of the page counts by; the board's own name is the
    // fallback for the 59 boards nobody has matched to a client yet, and null
    // rather than an invented label when there is not even that.
    const gids = Array.isArray(r.project_gids) ? r.project_gids.map((g) => String(g)) : [];
    const names = Array.isArray(r.project_names) ? r.project_names.map((n) => String(n)) : [];
    let sub: string | null = null;
    for (const g of gids) {
      const key = gidToKey.get(g);
      const named = key ? keyToName.get(key) : undefined;
      if (named) {
        sub = named;
        break;
      }
    }
    if (!sub) sub = names[0] ?? null;
    // Trimmed: live Asana project names carry trailing spaces ("Client
    // Relationship Initiative "), which render as a ragged gap before the due
    // date on every row of that client's work.
    if (sub !== null) {
      sub = sub.trim();
      if (sub === "") sub = null;
    }

    const kind = taskKind(r.kind);
    const late = bool(r.late);
    tasks.push({
      gid,
      name,
      due: str(r.due_date),
      kind,
      late,
      firstDue: str(r.first_due_date),
      bucket: bucketOf(late, kind),
      estimatedMinutes: minutes > 0 ? minutes : null,
      url: str(r.permalink_url),
      modifiedAt: str(r.task_modified_at),
      sub,
    });
  }

  // Same order as the client list: most urgent first, oldest first inside it.
  tasks.sort(
    (a, b) =>
      BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] ||
      (a.due ?? "").localeCompare(b.due ?? "") ||
      a.name.localeCompare(b.name)
  );

  return { tasks, fault: faults[0] ?? null };
}
