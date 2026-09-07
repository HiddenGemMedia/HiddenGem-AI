// Proof for the capacity weekly snapshot writer: src/lib/capacity/snapshot.ts and
// supabase/migrations/00085_capacity_week_tables.sql.
//
//   npx tsx scripts/capacity-snapshot-proof.ts
//   npx tsx --env-file=.env scripts/capacity-snapshot-proof.ts   (adds section J live)
//
// Exits non-zero on any failed assertion.
//
// THE COLUMN SET IS PARSED OUT OF THE MIGRATION FILE, never restated here. The fake
// database below then behaves like PostgREST: writing a column 00085 does not define
// is REJECTED with the PGRST204 that production returns, and a column 00085 defines
// that the writer never populates is reported. That is what makes sections B, C and D
// assertions about the SCHEMA rather than about a TypeScript object literal. An earlier
// version of section D read `WEIGHT_INPUT_FIELDS.every((f) => f in toWeightInput(row))`,
// which is true for every possible schema because toWeightInput names all five keys
// unconditionally: it could not fail and it has been deleted.
//
// WHAT IT PROVES, and why each one is here rather than being taken on trust:
//
//  A. The pure build reproduces every weight input exactly as it was swept, per
//     PLAN 8b. Field by field, not by spot check.
//  B. A row survives storage. It is JSON-serialised, upserted into a fake whose
//     column set came out of the migration, selected back, and compared field by
//     field against the row that was built. jsonb included.
//  C. THE ACTUAL 8b PROPERTY. The round-tripped row is fed back through
//     toWeightInput() into computeClientWeight() and produces a byte-identical
//     weight to the original swept input, in BOTH modes. That is the whole reason
//     the inputs are stored rather than the weight: it says the history can be
//     recomputed in hours the day the estimates land.
//  D. The schema binding, both directions. Every column the writer emits exists in
//     00085; every column 00085 defines is either written or filled by the database;
//     no derived figure has a column in either table; and every field of
//     ClientWeightInput is backed by named columns that are demonstrably load
//     bearing, proven by deleting them from a stored row and watching the
//     reconstruction change.
//  E. PLAN 8c: an off-sheet client with live Asana work gets a row, carries its real
//     attributes, and is flagged as off the management tab.
//  F. PLAN section 7: a task assigned to somebody outside the registry is dropped
//     and counted, never joined by name.
//  G. PLAN 8b amendment: an unstamped estimate is never stored.
//  H. Every emitted row satisfies the CHECK constraints in migration 00085, so the
//     writer cannot produce a row the schema will reject at 3am.
//  I. PLAN 8a: an incomplete sweep never overwrites a complete reading of the same
//     week, a complete sweep does overwrite an incomplete one, and a person's week
//     never ends up holding two provenances at once - including when the truncated
//     sweep brings a client key the complete one never saw.
//  K. TWO COMPLETE SWEEPS, which is what production runs every hour and which every
//     state in section I excludes. A client reassigned mid-week ends up stored ONCE,
//     an off-sheet board whose work all got finished stops being stored at all, and
//     the figure computePersonLoad returns over the stored rows is the truth rather
//     than double it. The two invariants section I checks are functions now, checked
//     after every persist in this file AND proven able to fail: the same predicates
//     are run against a deliberately corrupted week and required to report it.
//  J. The live round trip against Supabase. Every failure path inside it REPORTS a
//     failure, and that is itself proven by running the same round trip against
//     three fault-injected databases and requiring it to go red on each.
//
// Sections are in file order A B C D E F G H I K J: K extends I's storage states and
// has to run before J's live arm touches a real database.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildSnapshot,
  carriesAttributes,
  isoWeekStart,
  persistSnapshot,
  toWeightInput,
  UNMAPPED_TASK_TYPE,
  type BuildSnapshotInput,
  type BuiltSnapshot,
  type CapacityPersonWeekRow,
  type CapacitySnapshotRow,
  type SnapshotDb,
  type SnapshotFilter,
  type SnapshotTable,
} from "../src/lib/capacity/snapshot";
import { computeClientWeight, computePersonLoad, type ClientWeightInput } from "../src/lib/capacity/weight";
import { WEIGHT_INPUT_FIELDS } from "../src/lib/capacity/config";
// THE REAL READER, not a copy of its rules. Retraction was replaced by a decision the
// READ side makes, so a proof of the writer that restated those rules here would prove
// the restatement. classifyRow and weekConfirmations are the same two functions
// loadFleet and loadPerson call on every page load; getOpsDb is lazy, so importing this
// module touches no environment.
import {
  classifyRow,
  countsTowardLoad,
  weekConfirmations,
  type WeekConfirmations,
} from "../src/components/capacity/read";

// ── tiny assertion harness ────────────────────────────────────────────────────────

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` - ${detail}` : ""}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}
/**
 * Deep equality with object keys sorted at every level. Postgres does NOT preserve
 * jsonb key order (it stores keys by length then bytewise), so a raw JSON.stringify
 * comparison of task_type_mix would fail against a real database even when every
 * count is identical. Sorting first means the comparison tests the CONTENT, which is
 * the thing that has to survive.
 */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object") {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) out[k] = canonical(src[k]);
    return out;
  }
  return v;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const j = (v: unknown) => JSON.stringify(v);

/** For a step whose failure makes every later assertion meaningless. */
function fatal(message: string): never {
  console.error(`\nFATAL  ${message}`);
  console.error(`\n${passed} passed, ${failures.length + 1} failed`);
  process.exit(1);
}

/**
 * A row that has to be there for the next assertions to mean anything.
 *
 * Reaching for it with `!` and letting the script die on "Cannot read properties of
 * undefined" is a failure report nobody can read, and it also throws away the summary
 * line and every assertion after it. Deleting a column from 00085 puts the script here,
 * so this is a path that actually gets walked.
 */
function mustFind<T>(what: string, row: T | undefined): T {
  if (row === undefined || row === null) fatal(`${what} is not in the database, so nothing after this can be asserted`);
  return row;
}

// ── the schema, parsed out of migration 00085 ─────────────────────────────────────
//
// Restating the column set here would make every schema assertion in this file a
// statement about this file. Reading it out of the SQL is what makes deleting a column
// from 00085 turn sections B, C and D red, which is the only mechanism by which the
// writer and the migration cannot drift apart.

const MIGRATION_FILE = "00085_capacity_week_tables.sql";
/**
 * Later migrations that ADD columns to the two tables 00085 creates.
 *
 * Parsed as well as 00085 rather than instead of it, and listed rather than globbed, so
 * that a column arriving in a new file is a deliberate line here. 00090 adds
 * last_confirmed_at to both weekly tables: without this the fake below would reject the
 * writer's own row with PGRST204 and every section of this file would go red for the
 * wrong reason, which is a schema harness lying about the schema.
 */
const COLUMN_MIGRATIONS = ["00090_capacity_last_confirmed.sql", "00097_capacity_lateness.sql"];

function migrationsDir(): string {
  // __dirname when run through tsx, cwd when run from the repo root, and a fatal
  // rather than a skip if neither is right. A proof that cannot find the schema must
  // stop, not quietly assert nothing.
  const candidates = [join(__dirname, "..", "supabase", "migrations"), join(process.cwd(), "supabase", "migrations")];
  for (const dir of candidates) if (existsSync(join(dir, MIGRATION_FILE))) return dir;
  return fatal(`cannot find ${MIGRATION_FILE}; looked in ${candidates.join(" and ")}`);
}

type TableSchema = { columns: Set<string>; unique: string[][] };

const SQL_KEYWORDS = new Set(["constraint", "unique", "primary", "check", "foreign", "references", "create", "alter", "do", "begin", "end"]);

/**
 * Column names and unique keys for every `create table if not exists` in 00085.
 *
 * Hand rolled on purpose: it only has to understand the subset this one file uses, and
 * a real SQL parser would still have to be told which columns form the grain key. It
 * fails loudly on a table it cannot parse, because a parser that silently returned an
 * empty column set would make every write pass and prove nothing.
 */
function parseMigration(): Map<string, TableSchema> {
  const dir = migrationsDir();
  const files = [MIGRATION_FILE, ...COLUMN_MIGRATIONS];
  for (const f of files) {
    if (!existsSync(join(dir, f))) fatal(`cannot find ${f} in ${dir}; the schema harness cannot be trusted without it`);
  }
  const sql = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  const clean = sql
    .split("\n")
    .map((line) => {
      const i = line.indexOf("--");
      return i === -1 ? line : line.slice(0, i);
    })
    .join("\n");

  const out = new Map<string, TableSchema>();
  const create = /create table if not exists\s+([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\);/gi;
  let m: RegExpExecArray | null;
  while ((m = create.exec(clean)) !== null) {
    const table = m[1];
    const body = m[2];
    const columns = new Set<string>();
    const unique: string[][] = [];
    for (const rawLine of body.split("\n")) {
      const line = rawLine.trim();
      if (line === "") continue;
      const first = line.split(/[\s(]/)[0].toLowerCase();
      if (SQL_KEYWORDS.has(first)) {
        const u = /unique\s*\(([^)]*)\)/i.exec(line);
        if (u) unique.push(u[1].split(",").map((c) => c.trim()));
        continue;
      }
      const name = /^([a-z_][a-z0-9_]*)\s+/.exec(line);
      if (!name) continue;
      columns.add(name[1]);
      if (/primary key/i.test(line)) unique.push([name[1]]);
    }
    if (columns.size === 0) fatal(`parsed zero columns for ${table}; the parser is broken`);
    out.set(table, { columns, unique });
  }

  const add = /alter table\s+([a-z_][a-z0-9_]*)\s+add column if not exists\s+([a-z_][a-z0-9_]*)/gi;
  while ((m = add.exec(clean)) !== null) out.get(m[1])?.columns.add(m[2]);

  return out;
}

const SCHEMA = parseMigration();
const CLIENT_WEEKS = "capacity_client_weeks";
const PERSON_WEEKS = "capacity_person_weeks";
for (const t of [CLIENT_WEEKS, PERSON_WEEKS]) {
  if (!SCHEMA.has(t)) fatal(`${MIGRATION_FILE} defines no table ${t}`);
}
const schemaOf = (t: string): TableSchema => SCHEMA.get(t)!;

/** Filled by Postgres, never by the writer. Everything else must be written. */
const DATABASE_FILLED = new Set(["id", "created_at"]);

// ── the fixture ───────────────────────────────────────────────────────────────────
//
// Hand built, and deliberately carrying the real shapes from the plan: the
// Anna/Ananya identity mismatch (section 7), a Business Tier cell holding a
// bold-formatted zero (13.1), a client with live work that is not on the sheet (8c),
// and a task assigned to an engineer who does not belong on the board (section 7).

const AS_OF = "2026-08-13"; // a Thursday
const CAPTURED_AT = "2026-08-13T14:30:00.000Z";
const ESTIMATES_READ_AT = "2026-08-13T14:28:11.000Z";
const ESTIMATE_FIELD_GID = "1208718077621889";

const fixture: BuildSnapshotInput = {
  asOf: AS_OF,
  capturedAt: CAPTURED_AT,
  people: [
    // Anna on our client records is Ananya Arora in Asana. Joined by email, never name.
    { email: "Anna@HiddenGem.media", name: "Anna", asana_gid: "1200000000000001" },
    { email: "nicole@hiddengem.media", name: "Nicole", asana_gid: "1200000000000002" },
    { email: "newstarter@hiddengem.media", name: "New Starter", asana_gid: null },
  ],
  clients: [
    {
      client_key: "11111111-1111-4111-8111-111111111111",
      tenant_id: "11111111-1111-4111-8111-111111111111",
      client_name: "Paradise Pointe",
      person_email: "anna@hiddengem.media",
      active_services: 4,
      properties: 52,
      tier: 1,
      business_type: "Vacation Rental",
    },
    {
      // The "**0**" cell from PLAN 13.1: unreadable as a tier, kept verbatim.
      client_key: "22222222-2222-4222-8222-222222222222",
      tenant_id: "22222222-2222-4222-8222-222222222222",
      client_name: "Taberg Falls",
      person_email: "anna@hiddengem.media",
      active_services: 2,
      properties: null,
      tier: "**0**",
      business_type: "Resort",
    },
    {
      // Nicole's, on the sheet, with no Asana work at all this week.
      client_key: "33333333-3333-4333-8333-333333333333",
      tenant_id: "33333333-3333-4333-8333-333333333333",
      client_name: "The Outpost",
      person_email: "nicole@hiddengem.media",
      active_services: 3,
      properties: 8,
      tier: 2,
      business_type: "Boutique Hotel",
    },
    {
      // PLAN 8c: known client, real attributes, and the sheet does not put it under
      // Nicole. Her live Asana work on it below still has to count.
      client_key: "44444444-4444-4444-8444-444444444444",
      tenant_id: "44444444-4444-4444-8444-444444444444",
      client_name: "Ponderosa Pines Resort",
      person_email: "gillian@hiddengem.media", // not on the capacity board
      active_services: 5,
      properties: 21,
      tier: 3,
      business_type: "Resort",
    },
  ],
  tasks: [
    // Anna / Paradise Pointe: 3 open, 3 dated, 1 overdue, all estimated.
    { gid: "t1", assignee_email: "anna@hiddengem.media", client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-10", completed: false, task_type: "Kick Off Call", estimated_minutes: 75 },
    { gid: "t2", assignee_email: "ANNA@hiddengem.media", client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-20", completed: false, task_type: "kick off call", estimated_minutes: 45 },
    { gid: "t3", assignee_email: "anna@hiddengem.media", client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-13", completed: false, task_type: "Client Overview Document", estimated_minutes: 30 },
    // completed: must not count anywhere.
    { gid: "t4", assignee_email: "anna@hiddengem.media", client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-01", completed: true, task_type: "Kick Off Call", estimated_minutes: 75 },
    // Anna / Taberg Falls: 2 open, 1 dated (the other has a malformed date), 0 overdue, 1 estimated.
    { gid: "t5", assignee_email: "anna@hiddengem.media", client_key: "22222222-2222-4222-8222-222222222222", due_on: "2026-08-29", completed: false, task_type: "Monthly Report", estimated_minutes: 60 },
    { gid: "t6", assignee_email: "anna@hiddengem.media", client_key: "22222222-2222-4222-8222-222222222222", due_on: "13/08/2026", completed: false, task_type: null, estimated_minutes: null },
    // Anna, no client at all: real work in her week with nowhere to attribute it.
    { gid: "t7", assignee_email: "anna@hiddengem.media", client_key: null, due_on: "2026-08-11", completed: false, task_type: "Internal", estimated_minutes: 20 },
    // Nicole / Ponderosa: off-sheet for her, live work, so it counts (8c).
    { gid: "t8", assignee_email: "nicole@hiddengem.media", client_key: "44444444-4444-4444-8444-444444444444", due_on: "2026-08-04", completed: false, task_type: "Ad Refresh", estimated_minutes: 90 },
    { gid: "t9", assignee_email: "nicole@hiddengem.media", client_key: "44444444-4444-4444-8444-444444444444", due_on: "2026-08-05", completed: false, task_type: "Ad Refresh", estimated_minutes: null },
    // An engineer. In Asana, not on the capacity board (PLAN section 7).
    { gid: "t10", assignee_email: "anhtuan@hiddengem.media", client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-01", completed: false, task_type: "Deploy", estimated_minutes: 30 },
    // No assignee at all.
    { gid: "t11", assignee_email: null, client_key: "11111111-1111-4111-8111-111111111111", due_on: "2026-08-01", completed: false, task_type: "Deploy", estimated_minutes: 30 },
  ],
  sweep: {
    complete: true,
    projects_seen: 221,
    projects_total: 221,
    estimates_read_at: ESTIMATES_READ_AT,
    estimates_field_gid: ESTIMATE_FIELD_GID,
  },
};

const built = buildSnapshot(fixture);

const rowOf = (email: string, key: string) =>
  built.rows.find((r) => r.person_email === email && r.client_key === key)!;
const weekOf = (email: string) => built.personWeeks.find((p) => p.person_email === email)!;

const PARADISE = "11111111-1111-4111-8111-111111111111";
const TABERG = "22222222-2222-4222-8222-222222222222";
const OUTPOST = "33333333-3333-4333-8333-333333333333";
const PONDEROSA = "44444444-4444-4444-8444-444444444444";

console.log("=".repeat(80));
console.log("A. THE PURE BUILD");
console.log("=".repeat(80));

check("week_start is the ISO Monday of the capture day", built.weekStart === "2026-08-10", `${AS_OF} -> ${built.weekStart}`);
check("isoWeekStart is idempotent on a Monday", isoWeekStart("2026-08-10") === "2026-08-10");
check("isoWeekStart handles Sunday", isoWeekStart("2026-08-16") === "2026-08-10", "2026-08-16 -> 2026-08-10");

const anna = rowOf("anna@hiddengem.media", PARADISE);
check("email normalised to the registry key", anna !== undefined, `person_email=${anna.person_email}`);
check(
  "counts: Paradise Pointe open/dated/overdue",
  anna.open_tasks === 3 && anna.dated_tasks === 3 && anna.overdue_tasks === 1,
  `${anna.open_tasks}/${anna.dated_tasks}/${anna.overdue_tasks}`,
);
check("completed task excluded", anna.open_tasks === 3, "t4 completed, not counted");
check(
  "due today is dated and NOT overdue",
  anna.overdue_tasks === 1,
  "t3 due 2026-08-13 == asOf",
);

const taberg = rowOf("anna@hiddengem.media", TABERG);
check(
  "malformed due date counts as open, not dated",
  taberg.open_tasks === 2 && taberg.dated_tasks === 1 && taberg.overdue_tasks === 0,
  `${taberg.open_tasks}/${taberg.dated_tasks}/${taberg.overdue_tasks}`,
);
check(
  "malformed due date is warned, not swallowed",
  built.warnings.some((w) => w.kind === "malformed_due_date" && w.detail === "13/08/2026"),
);

check(
  "unreadable tier: normalised null, raw cell kept verbatim",
  taberg.business_tier === null && taberg.business_tier_raw === "**0**",
  `business_tier=${j(taberg.business_tier)} raw=${j(taberg.business_tier_raw)}`,
);
check(
  "readable tier: normalised and raw both stored",
  anna.business_tier === 1 && anna.business_tier_raw === "1",
  `business_tier=${j(anna.business_tier)} raw=${j(anna.business_tier_raw)}`,
);

check(
  "task type mix is keyed by the coverage gate's normaliser",
  eq(anna.task_type_mix, {
    "client overview document": { open: 1, dated: 1, overdue: 0, with_estimate: 1, estimated_minutes: 30 },
    "kick off call": { open: 2, dated: 2, overdue: 1, with_estimate: 2, estimated_minutes: 120 },
  }),
  j(anna.task_type_mix),
);
check(
  "untyped tasks land under __unmapped__",
  taberg.task_type_mix[UNMAPPED_TASK_TYPE]?.open === 1,
  j(taberg.task_type_mix),
);
check(
  "estimated minutes summed over open tasks only, and stamped",
  anna.estimated_minutes === 150 && anna.estimated_minutes_tasks === 3 && anna.estimates_read_at === ESTIMATES_READ_AT,
  `${anna.estimated_minutes}m over ${anna.estimated_minutes_tasks} tasks, read_at=${anna.estimates_read_at}`,
);

const outpost = rowOf("nicole@hiddengem.media", OUTPOST);
check(
  "sheet client with no Asana work still gets a row (it carries weight)",
  outpost.open_tasks === 0 && outpost.on_management_tab === true && outpost.has_live_asana_work === false,
  `open=${outpost.open_tasks} on_tab=${outpost.on_management_tab} live=${outpost.has_live_asana_work}`,
);

console.log("");
console.log("=".repeat(80));
console.log("E. PLAN 8c: WORK THAT EXISTS IS WORK SHE IS DOING");
console.log("=".repeat(80));

const ponderosa = rowOf("nicole@hiddengem.media", PONDEROSA);
check(
  "off-sheet client with live work gets a row under the person doing it",
  ponderosa !== undefined && ponderosa.open_tasks === 2,
  `open=${ponderosa?.open_tasks}`,
);
check(
  "off-sheet client is flagged off the management tab, so the COUNT still follows the sheet",
  ponderosa.on_management_tab === false && ponderosa.has_live_asana_work === true,
  `on_tab=${ponderosa.on_management_tab} live=${ponderosa.has_live_asana_work}`,
);
check(
  "off-sheet client carries its REAL weight inputs, not a bare default",
  ponderosa.active_services === 5 && ponderosa.properties === 21 && ponderosa.business_tier === 3 && ponderosa.business_type === "Resort",
  `services=${ponderosa.active_services} properties=${ponderosa.properties} tier=${ponderosa.business_tier}`,
);
check(
  "the sheet's own owner is not on the board, and that is recorded",
  built.warnings.some((w) => w.kind === "client_person_not_in_registry" && w.detail === "gillian@hiddengem.media"),
);
const nicoleWeek = weekOf("nicole@hiddengem.media");
check(
  "the board can say '1 client, plus 1 not on the management tab'",
  nicoleWeek.clients_on_management_tab === 1 && nicoleWeek.clients_off_management_tab === 1,
  `on=${nicoleWeek.clients_on_management_tab} off=${nicoleWeek.clients_off_management_tab}`,
);

console.log("");
console.log("=".repeat(80));
console.log("F. PLAN SECTION 7: THE REGISTRY DECIDES WHO IS ON THE BOARD");
console.log("=".repeat(80));

check(
  "a task assigned outside the registry is dropped",
  !built.rows.some((r) => r.person_email === "anhtuan@hiddengem.media"),
);
check(
  "and counted, so a MISSING registry row cannot look like a quiet week",
  built.warnings.some((w) => w.kind === "unknown_assignee" && w.detail === "anhtuan@hiddengem.media" && w.count === 1),
  j(built.warnings.find((w) => w.kind === "unknown_assignee")),
);
check(
  "an unassigned task is counted separately",
  built.warnings.some((w) => w.kind === "unassigned_task" && w.detail === "t11"),
);
check(
  "the engineer's task did not leak into the client it sits on",
  anna.open_tasks === 3,
  "Paradise Pointe holds t1,t2,t3 only",
);

const annaWeek = weekOf("anna@hiddengem.media");
check(
  "person header counts ALL her open work, including work with no client",
  annaWeek.open_tasks === 6 && annaWeek.unattributed_open_tasks === 1,
  `open=${annaWeek.open_tasks} unattributed=${annaWeek.unattributed_open_tasks}`,
);
check(
  "header reconciles with its client rows: open = sum(rows) + unattributed",
  annaWeek.open_tasks ===
    built.rows.filter((r) => r.person_email === annaWeek.person_email).reduce((s, r) => s + r.open_tasks, 0) +
      annaWeek.unattributed_open_tasks,
);
const newStarter = weekOf("newstarter@hiddengem.media");
check(
  "a person with nothing gets a header row: 'observed at zero' is not 'never swept'",
  newStarter !== undefined && newStarter.clients_swept === 0 && newStarter.open_tasks === 0 && newStarter.sweep_complete === true,
  `clients_swept=${newStarter?.clients_swept} sweep_complete=${newStarter?.sweep_complete}`,
);

console.log("");
console.log("=".repeat(80));
console.log("D. THE WRITER AND MIGRATION 00085 SAY THE SAME THING (PLAN 8b)");
console.log("=".repeat(80));
console.log(
  `      parsed out of ${[MIGRATION_FILE, ...COLUMN_MIGRATIONS].join(" + ")}: ${CLIENT_WEEKS} ${schemaOf(CLIENT_WEEKS).columns.size} columns, ` +
    `${PERSON_WEEKS} ${schemaOf(PERSON_WEEKS).columns.size} columns`,
);

// Direction 1: nothing the writer emits is missing from the SQL. This is the 3am
// PGRST204 - "Could not find the 'x' column" - caught at desk height instead.
for (const [table, sample] of [
  [CLIENT_WEEKS, built.rows[0] as Record<string, unknown>],
  [PERSON_WEEKS, built.personWeeks[0] as Record<string, unknown>],
] as const) {
  const missing = Object.keys(sample).filter((k) => !schemaOf(table).columns.has(k));
  check(
    `every column the writer emits for ${table} is defined in ${[MIGRATION_FILE, ...COLUMN_MIGRATIONS].join(" + ")}`,
    missing.length === 0,
    missing.length ? `NO SUCH COLUMN: ${j(missing)}` : `${Object.keys(sample).length} columns checked`,
  );
}

// Direction 2: nothing in the SQL is left unwritten except what Postgres fills. A
// column added to the migration alone is a column that is NULL in every historical
// week, which is the failure that only shows up when somebody tries to use it.
for (const [table, sample] of [
  [CLIENT_WEEKS, built.rows[0] as Record<string, unknown>],
  [PERSON_WEEKS, built.personWeeks[0] as Record<string, unknown>],
] as const) {
  const unwritten = [...schemaOf(table).columns].filter((c) => !(c in sample) && !DATABASE_FILLED.has(c));
  check(
    `every column ${[MIGRATION_FILE, ...COLUMN_MIGRATIONS].join(" + ")} defines for ${table} is written, or filled by the database`,
    unwritten.length === 0,
    unwritten.length ? `NEVER POPULATED: ${j(unwritten)}` : `database-filled: ${j([...DATABASE_FILLED])}`,
  );
}

// The unique keys the writer upserts on are the ones the SQL actually declares.
for (const [table, onConflict] of [
  [CLIENT_WEEKS, "week_start,person_email,client_key"],
  [PERSON_WEEKS, "week_start,person_email"],
] as const) {
  check(
    `${table}: the writer's onConflict key is a UNIQUE constraint in ${MIGRATION_FILE}`,
    schemaOf(table).unique.some((k) => k.join(",") === onConflict),
    `onConflict=${onConflict} declared=${j(schemaOf(table).unique)}`,
  );
}

// Nothing derived, asserted against the SQL rather than against a TypeScript type. A
// derived column added to 00085 alone used to leave this whole section green.
const BANNED = ["load", "weight", "points", "overdue_share", "band", "ceiling", "headroom", "status", "share"];
const sqlColumns = [...schemaOf(CLIENT_WEEKS).columns, ...schemaOf(PERSON_WEEKS).columns];
const leakedSql = sqlColumns.filter((c) => BANNED.some((b) => c === b || c.endsWith(`_${b}`) || c.startsWith(`${b}_`)));
check(
  `no derived figure has a column in ${MIGRATION_FILE}`,
  leakedSql.length === 0,
  leakedSql.length ? j(leakedSql) : `${sqlColumns.length} columns checked against ${BANNED.join(", ")}`,
);
const leakedTs = Object.keys(built.rows[0])
  .concat(Object.keys(built.personWeeks[0]))
  .filter((k) => BANNED.some((b) => k === b || k.endsWith(`_${b}`) || k.startsWith(`${b}_`)));
check("and the writer emits none either", leakedTs.length === 0, leakedTs.length ? j(leakedTs) : "checked " + BANNED.join(", "));

// THE 8b CONTRACT ITSELF: every field of ClientWeightInput is backed by named columns
// in 00085, and those columns are LOAD BEARING. Proven by deleting them from a stored
// row and requiring the reconstruction to change. Key presence would prove nothing:
// toWeightInput names all eight keys unconditionally, so `f in toWeightInput(row)` is
// true for every possible schema, which is why that check is gone.
const BACKED_BY: Record<keyof ClientWeightInput, string[]> = {
  client_id: ["client_key"],
  active_services: ["active_services"],
  properties: ["properties"],
  tier: ["business_tier_raw", "business_tier"],
  business_type: ["business_type"],
  estimated_hours: ["estimated_minutes"],
  on_management_tab: ["on_management_tab"],
  has_live_asana_work: ["has_live_asana_work"],
};
const withoutColumns = (row: CapacitySnapshotRow, drop: string[]): CapacitySnapshotRow => {
  const copy = { ...(row as unknown as Record<string, unknown>) };
  for (const c of drop) delete copy[c];
  return copy as unknown as CapacitySnapshotRow;
};
const fullInput = toWeightInput(anna);
const notBacked: string[] = [];
const notLoadBearing: string[] = [];
for (const [field, columns] of Object.entries(BACKED_BY)) {
  for (const c of columns) if (!schemaOf(CLIENT_WEEKS).columns.has(c)) notBacked.push(`${field} <- ${c}`);
  if (eq(fullInput, toWeightInput(withoutColumns(anna, columns)))) notLoadBearing.push(`${field} <- ${j(columns)}`);
}
check(
  "every ClientWeightInput field is backed by columns 00085 actually defines",
  notBacked.length === 0,
  notBacked.length ? `UNBACKED: ${j(notBacked)}` : j(Object.entries(BACKED_BY).map(([f, c]) => `${f}<-${c.join("|")}`)),
);
check(
  "and each of those columns is load bearing: drop it and the reconstruction changes",
  notLoadBearing.length === 0,
  notLoadBearing.length ? `DEAD COLUMN MAPPING: ${j(notLoadBearing)}` : `${Object.keys(BACKED_BY).length} fields, each falsified by deletion`,
);
check(
  "WEIGHT_INPUT_FIELDS is a subset of what is backed, so the scoring inputs are all stored",
  WEIGHT_INPUT_FIELDS.every((f) => f in BACKED_BY),
  j([...WEIGHT_INPUT_FIELDS]),
);

console.log("");
console.log("=".repeat(80));
console.log("G. PLAN 8b AMENDMENT: AN UNSTAMPED ESTIMATE IS NEVER STORED");
console.log("=".repeat(80));

const unstamped = buildSnapshot({
  ...fixture,
  sweep: { ...fixture.sweep, estimates_read_at: null, estimates_field_gid: null },
});
check(
  "estimates_read_at null: every estimate column is null on every row",
  unstamped.rows.every((r) => r.estimated_minutes === null && r.estimated_minutes_tasks === null && r.estimates_read_at === null),
);
check(
  "and on every person week",
  unstamped.personWeeks.every((p) => p.estimated_minutes === null && p.estimates_read_at === null && p.estimates_field_gid === null),
);
check(
  "the dropped estimates are reported rather than silently lost",
  unstamped.warnings.some((w) => w.kind === "estimates_unstamped_dropped"),
  j(unstamped.warnings.find((w) => w.kind === "estimates_unstamped_dropped")),
);
check(
  "the counts are unaffected: only the pricing was undatable",
  unstamped.rows.length === built.rows.length &&
    unstamped.rows.every((r, i) => r.open_tasks === built.rows[i].open_tasks && r.overdue_tasks === built.rows[i].overdue_tasks),
);

console.log("");
console.log("=".repeat(80));
console.log("H. EVERY ROW SATISFIES MIGRATION 00085'S CHECK CONSTRAINTS");
console.log("=".repeat(80));

function violatesSnapshotChecks(r: CapacitySnapshotRow): string | null {
  if (r.person_email !== r.person_email.toLowerCase() || r.person_email.length === 0) return "capacity_client_weeks_email_lower";
  if (r.client_key.length === 0) return "capacity_client_weeks_client_key_present";
  if (r.open_tasks < 0 || r.dated_tasks < 0 || r.overdue_tasks < 0) return "capacity_client_weeks_counts_sane (negative)";
  if (r.dated_tasks > r.open_tasks) return "capacity_client_weeks_counts_sane (dated > open)";
  if (r.overdue_tasks > r.dated_tasks) return "capacity_client_weeks_counts_sane (overdue > dated)";
  if (r.business_tier !== null && (r.business_tier < 0 || r.business_tier > 9)) return "capacity_client_weeks_tier_range";
  if (r.estimated_minutes !== null && r.estimated_minutes < 0) return "capacity_client_weeks_estimates_sane";
  if (r.estimated_minutes_tasks !== null && r.estimated_minutes_tasks > r.open_tasks) return "capacity_client_weeks_estimates_sane";
  const stamped = r.estimates_read_at !== null;
  if (stamped !== (r.estimated_minutes !== null) || stamped !== (r.estimated_minutes_tasks !== null))
    return "capacity_client_weeks_estimate_stamped";
  if (typeof r.task_type_mix !== "object" || r.task_type_mix === null || Array.isArray(r.task_type_mix))
    return "capacity_client_weeks_mix_is_object";
  return null;
}
function violatesWeekChecks(p: CapacityPersonWeekRow): string | null {
  if (p.person_email !== p.person_email.toLowerCase() || p.person_email.length === 0) return "capacity_person_weeks_email_lower";
  if (p.open_tasks < 0 || p.dated_tasks < 0 || p.overdue_tasks < 0) return "capacity_person_weeks_counts_sane (negative)";
  if (p.dated_tasks > p.open_tasks || p.overdue_tasks > p.dated_tasks) return "capacity_person_weeks_counts_sane";
  if (p.unattributed_open_tasks < 0 || p.unattributed_open_tasks > p.open_tasks) return "capacity_person_weeks_counts_sane (unattributed)";
  if (p.clients_swept < 0 || p.clients_on_management_tab < 0 || p.clients_off_management_tab < 0)
    return "capacity_person_weeks_counts_sane (client counts)";
  if (p.estimated_minutes !== null && p.estimated_minutes < 0) return "capacity_person_weeks_estimates_sane";
  if (p.estimated_minutes_tasks !== null && (p.estimated_minutes_tasks < 0 || p.estimated_minutes_tasks > p.open_tasks))
    return "capacity_person_weeks_estimates_sane";
  const stamped = p.estimates_read_at !== null;
  if (stamped !== (p.estimated_minutes !== null) || stamped !== (p.estimated_minutes_tasks !== null))
    return "capacity_person_weeks_estimate_stamped";
  if (typeof p.task_type_mix !== "object" || p.task_type_mix === null || Array.isArray(p.task_type_mix))
    return "capacity_person_weeks_mix_is_object";
  return null;
}

/**
 * THE TRANSCRIPTION IS THE WEAK POINT OF THE TWO FUNCTIONS ABOVE, so it is bound to the
 * SQL by name. They restate CHECK constraints in TypeScript, which is the only way to
 * evaluate them without a Postgres, and a restatement drifts: add a constraint to 00085
 * and the writer can start violating it while this file stays green and silent.
 *
 * Comparing the NAMES is not the same as comparing the predicates and this file does not
 * pretend otherwise. What it buys is that a new CHECK cannot arrive unnoticed - the run
 * goes red naming the constraint nobody transcribed. Writing this assertion is what
 * turned up capacity_person_weeks_mix_is_object, plus six clauses of
 * capacity_person_weeks_counts_sane and estimates_sane, all of them untranscribed until
 * now: three tables' worth of CHECKs the proof was silently not proving.
 */
const TRANSCRIBED_CHECKS: Record<string, string[]> = {
  [CLIENT_WEEKS]: [
    "capacity_client_weeks_email_lower",
    "capacity_client_weeks_client_key_present",
    "capacity_client_weeks_counts_sane",
    "capacity_client_weeks_tier_range",
    "capacity_client_weeks_estimates_sane",
    "capacity_client_weeks_estimate_stamped",
    "capacity_client_weeks_mix_is_object",
  ],
  [PERSON_WEEKS]: [
    "capacity_person_weeks_email_lower",
    "capacity_person_weeks_counts_sane",
    "capacity_person_weeks_estimates_sane",
    "capacity_person_weeks_estimate_stamped",
    "capacity_person_weeks_mix_is_object",
  ],
};

/** Every `add constraint <name> check` in 00085, per table. */
function declaredChecks(table: string): string[] {
  const sql = readFileSync(join(migrationsDir(), MIGRATION_FILE), "utf8");
  const re = new RegExp(`alter table\\s+${table}\\s+add constraint\\s+([a-z_0-9]+)\\s+\\n?\\s*check`, "gi");
  const names: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) names.push(m[1]);
  return names;
}

for (const table of [CLIENT_WEEKS, PERSON_WEEKS]) {
  const declared = declaredChecks(table).sort();
  const transcribed = [...TRANSCRIBED_CHECKS[table]].sort();
  const untranscribed = declared.filter((c) => !transcribed.includes(c));
  const invented = transcribed.filter((c) => !declared.includes(c));
  check(
    `every CHECK ${MIGRATION_FILE} declares on ${table} is transcribed above`,
    declared.length > 0 && untranscribed.length === 0 && invented.length === 0,
    untranscribed.length || invented.length
      ? `NOT TRANSCRIBED: ${j(untranscribed)} NOT IN THE SQL: ${j(invented)}`
      : `${declared.length} constraints: ${declared.join(", ")}`,
  );
}
// Every numeric column in 00085 is an INTEGER. A fractional value would be rounded by
// Postgres on the way in, so the row read back would not be the row that was built and
// the round trip below would be quietly lying. The writer rounds instead, and says so.
const fractional = buildSnapshot({
  ...fixture,
  clients: fixture.clients.map((c) => (c.client_key === PARADISE ? { ...c, active_services: 4.4, properties: 52.6 } : c)),
  tasks: fixture.tasks.map((t) => (t.gid === "t1" ? { ...t, estimated_minutes: 75.5 } : t)),
});
const fracRow = fractional.rows.find((r) => r.client_key === PARADISE && r.person_email === "anna@hiddengem.media")!;
check(
  "fractional inputs are rounded to what Postgres would store, not handed over fractional",
  Number.isInteger(fracRow.active_services) && Number.isInteger(fracRow.properties) && Number.isInteger(fracRow.estimated_minutes),
  `active_services=${fracRow.active_services} properties=${fracRow.properties} estimated_minutes=${fracRow.estimated_minutes}`,
);
check(
  "and the rounding is reported, not silent",
  fractional.warnings.filter((w) => w.kind === "non_integer_input").length === 3,
  j(fractional.warnings.filter((w) => w.kind === "non_integer_input").map((w) => w.detail)),
);

const rowViolations = [...built.rows, ...unstamped.rows, ...fractional.rows].map(violatesSnapshotChecks).filter(Boolean);
const allRows = [...built.rows, ...unstamped.rows, ...fractional.rows];
const allWeeks = [...built.personWeeks, ...unstamped.personWeeks, ...fractional.personWeeks];
const weekViolations = allWeeks.map(violatesWeekChecks).filter(Boolean);
check("no snapshot row violates a CHECK", rowViolations.length === 0, rowViolations.length ? j(rowViolations) : `${allRows.length} rows checked`);
check("no person week violates a CHECK", weekViolations.length === 0, weekViolations.length ? j(weekViolations) : `${allWeeks.length} rows checked`);

// ── the fake database: faithful to the migration, the unique keys and to JSON ─────
//
// Its column set and its grain keys come out of 00085. Writing a column the migration
// does not define is REJECTED with the message PostgREST returns, so a writer field
// with no column fails here rather than at 3am against Postgres.

type Stored = Record<string, unknown>;

/** The grain key declared in the SQL: the one UNIQUE constraint that is not the id. */
function grainKey(table: string): string[] {
  const keys = schemaOf(table).unique.filter((k) => k.join(",") !== "id");
  if (keys.length !== 1) fatal(`${table}: expected one grain key in ${MIGRATION_FILE}, found ${j(schemaOf(table).unique)}`);
  return keys[0];
}
const UNIQUE: Record<string, string[]> = {
  [CLIENT_WEEKS]: grainKey(CLIENT_WEEKS),
  [PERSON_WEEKS]: grainKey(PERSON_WEEKS),
};

/**
 * Fault switches, one per way the retraction half can go wrong. A retraction that
 * cannot happen has to be REPORTED, and the only way to know that it is reported is to
 * stop it happening on purpose.
 *
 * `failUpsert` is scoped to a TABLE because the failure it models is: migrations in this
 * project are pasted by hand, so a deploy can land before the SQL and PostgREST rejects
 * the client-row write with PGRST204 while the header write, touching no new column,
 * lands fine. That is the sweep that must retract nothing.
 */
type FakeDbFaults = { failSelect?: string; failDelete?: string; failUpsert?: { table: string; message: string } };

/**
 * THE FAKE STILL OFFERS delete(), AND THAT IS THE POINT NOW.
 *
 * SnapshotTable no longer declares it: deleting from the weekly tables destroyed real
 * history in three measured ways and the capability is gone from the writer's type, so
 * `db.from(t).delete()` does not compile inside snapshot.ts. That is the compile-time
 * half of the proof and it is worth exactly nothing on its own, because a type says
 * nothing about a structural cast at a call site.
 *
 * So this fake keeps a working delete() that empties whatever the filters match, logs
 * every call, and is asserted to be called ZERO times after every persist in this file.
 * A writer that reached for it through a cast would empty rows here and be caught by the
 * state assertions rather than waved through by the type system.
 */
type FakeTable = SnapshotTable & { delete(): SnapshotFilter };

class FakeDb implements SnapshotDb {
  tables = new Map<string, Map<string, Stored>>();
  upsertCalls: Array<{ table: string; count: number; onConflict?: string }> = [];
  deleteCalls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];

  /** Public and mutable: a fault is usually injected between two sweeps, not before. */
  constructor(public faults: FakeDbFaults = {}) {}

  rows(table: string): Stored[] {
    return [...(this.tables.get(table) ?? new Map()).values()];
  }

  /** Put a row in behind the writer's back. Used to build the corrupted state. */
  seed(table: string, row: Stored): void {
    const store = this.tables.get(table) ?? new Map<string, Stored>();
    this.tables.set(table, store);
    store.set(UNIQUE[table].map((c) => String(row[c])).join("|"), JSON.parse(JSON.stringify(row)) as Stored);
  }

  from(table: string): FakeTable {
    const store = this.tables.get(table) ?? new Map<string, Stored>();
    this.tables.set(table, store);
    // The upsert log is captured by reference rather than by aliasing `this`:
    // the nested object literals below have their own `this`, and an alias would
    // trip @typescript-eslint/no-this-alias for no benefit over the array itself.
    const upsertCalls = this.upsertCalls;
    const deleteCalls = this.deleteCalls;
    const faults = this.faults;

    const makeFilter = (mode: "select" | "delete", filters: Array<[string, unknown]>): SnapshotFilter => {
      const f = {
        eq(column: string, value: unknown) {
          return makeFilter(mode, [...filters, [column, value]]);
        },
        then<R1, R2>(
          onOk?: ((v: { data: unknown[] | null; error: { message: string } | null }) => R1 | PromiseLike<R1>) | null,
          onErr?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
        ) {
          const matching = [...store.entries()].filter(([, r]) => filters.every(([c, v]) => r[c] === v));
          if (mode === "delete") {
            deleteCalls.push({ table, filters });
            if (faults.failDelete) {
              return Promise.resolve({ data: null, error: { message: faults.failDelete } }).then(onOk, onErr);
            }
            // PostgREST deletes every row the filters match, and returns no rows
            // unless asked. An unfiltered delete here would empty the table, which is
            // exactly the mistake this fake has to be able to expose.
            for (const [k] of matching) store.delete(k);
            return Promise.resolve({ data: [], error: null }).then(onOk, onErr);
          }
          if (faults.failSelect) {
            return Promise.resolve({ data: null, error: { message: faults.failSelect } }).then(onOk, onErr);
          }
          return Promise.resolve({ data: matching.map(([, r]) => r), error: null }).then(onOk, onErr);
        },
      };
      return f as unknown as SnapshotFilter;
    };

    return {
      select: () => makeFilter("select", []),
      delete: () => makeFilter("delete", []),
      upsert(values: Record<string, unknown>[], options?: { onConflict?: string }) {
        upsertCalls.push({ table, count: values.length, onConflict: options?.onConflict });
        // Rejected before anything is stored, exactly as PostgREST rejects the whole
        // request rather than applying part of it.
        if (faults.failUpsert && faults.failUpsert.table === table) {
          return Promise.resolve({ error: { message: faults.failUpsert.message } });
        }
        // PostgREST rejects the whole request on the first unknown column rather than
        // dropping it, so nothing is stored when this fires.
        for (const v of values) {
          const undefinedColumns = Object.keys(v).filter((k) => !schemaOf(table).columns.has(k));
          if (undefinedColumns.length > 0) {
            return Promise.resolve({
              error: { message: `PGRST204: Could not find the '${undefinedColumns[0]}' column of '${table}' in the schema cache` },
            });
          }
        }
        for (const v of values) {
          // Everything goes through JSON, exactly as it would over the wire and into
          // a jsonb column. Anything that cannot survive that is caught here.
          const stored = JSON.parse(JSON.stringify(v)) as Stored;
          // And the jsonb keys come back in a DIFFERENT order, because Postgres jsonb
          // stores keys by length then bytewise rather than as written. Reversing them
          // here means any assertion that secretly depends on key order fails in this
          // script rather than against the live database at 3am.
          const mix = stored.task_type_mix;
          if (mix !== null && typeof mix === "object" && !Array.isArray(mix)) {
            const src = mix as Record<string, unknown>;
            const shuffled: Record<string, unknown> = {};
            for (const k of Object.keys(src).reverse()) shuffled[k] = src[k];
            stored.task_type_mix = shuffled;
          }
          const key = UNIQUE[table].map((c) => String(stored[c])).join("|");
          store.set(key, stored);
        }
        return Promise.resolve({ error: null });
      },
    };
  }
}

// ── the two invariants a stored week has to satisfy, WHEREVER IT CAME FROM ────────
//
// These used to be written inline against one fixture - the truncated-collision one -
// where sweep 2 is withheld in full, so every stored row and header shared one
// provenance BY CONSTRUCTION and neither predicate could have failed whatever the
// writer did. They are functions now, and `auditWeek` is called on the state after
// EVERY persist in this file, including the state two COMPLETE sweeps produce, which
// is the state that occurs in production every thirty minutes.
//
// The proof that they can fail is not an argument: `auditWeek` is run against a
// deliberately corrupted week in section K and is REQUIRED to report both failures.

type WeekState = { rows: CapacitySnapshotRow[]; weeks: CapacityPersonWeekRow[] };

function stateOf(db: FakeDb): WeekState {
  return {
    rows: db.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[],
    weeks: db.rows(PERSON_WEEKS) as unknown as CapacityPersonWeekRow[],
  };
}

/**
 * A person-week whose header and THE ROWS IT CONFIRMED disagree about which sweep wrote
 * them.
 *
 * Restricted to rows sharing the header's last_confirmed_at for the same reason
 * reconciliationFailures is. Under the no-deletion rule a week legitimately holds rows a
 * truncated sweep wrote on Monday underneath a header a complete sweep wrote on
 * Thursday: that is not a split provenance, it is a stale row, and the reader labels it
 * as one. What must never happen is a header claiming a provenance the rows it counts do
 * not share, and that is exactly what this now says.
 */
function provenanceSplits(s: WeekState): string[] {
  return s.weeks.flatMap((h) =>
    s.rows
      .filter(
        (r) =>
          r.week_start === h.week_start &&
          r.person_email === h.person_email &&
          r.last_confirmed_at === h.last_confirmed_at &&
          r.sweep_complete !== h.sweep_complete,
      )
      .map((r) => `${h.person_email}/${r.client_key}: header=${h.sweep_complete} row=${r.sweep_complete}`),
  );
}

/**
 * A header that no longer adds up over THE ROWS THE SAME SWEEP CONFIRMED.
 *
 * This is the diagnostic CAPACITY_SCHEMA.md keeps the per-person table for: the counts
 * are measured independently of the client rows so that a mapping gap shows up as a
 * discrepancy rather than disappearing.
 *
 * THE SET IT RECONCILES OVER CHANGED WHEN DELETION WENT AWAY, and the change is the
 * whole reason the invariant still means something. It used to compare the header
 * against EVERY stored row for that person, which only holds if a sweep deletes the rows
 * it no longer emits - and deleting them is what destroyed three weeks of history. Under
 * the no-deletion rule a week legitimately holds rows an older sweep confirmed and a
 * newer one did not, so the old form would report every reassignment and every finished
 * board as corruption and would have to be deleted or ignored.
 *
 * Matching on last_confirmed_at is strictly stronger than counting rows. It asserts that
 * the header and the rows it counts were written by ONE sweep, which is the actual
 * property - "clients_swept equals the number of rows" was only ever a proxy for it, and
 * a proxy that a header written over an older sweep's rows can satisfy by coincidence.
 */
function reconciliationFailures(s: WeekState): string[] {
  return s.weeks
    .map((h) => {
      const mine = s.rows.filter(
        (r) =>
          r.week_start === h.week_start &&
          r.person_email === h.person_email &&
          r.last_confirmed_at === h.last_confirmed_at,
      );
      const sum = mine.reduce((acc, r) => acc + r.open_tasks, 0) + h.unattributed_open_tasks;
      if (h.clients_swept !== mine.length)
        return `${h.person_email}: clients_swept=${h.clients_swept} but ${mine.length} row(s) share the header's confirmation ${h.last_confirmed_at}`;
      if (h.open_tasks !== sum) return `${h.person_email}: header open=${h.open_tasks} but rows+unattributed=${sum}`;
      return null;
    })
    .filter((x): x is string => x !== null);
}

/**
 * THE INVARIANT THE WHOLE CHANGE EXISTS FOR: a week never loses a client row.
 *
 * Not an assertion about intent and not a count - the identity of every stored (person,
 * client) pair before a write must still be present after it. A writer that deleted
 * through a structural cast, an unfiltered delete, a retraction that came back by
 * another name: all of them land here.
 *
 * Deliberately says nothing about rows being ADDED. A week is allowed to grow.
 */
function rowsLost(before: WeekState, after: WeekState): string[] {
  const held = new Set(after.rows.map((r) => `${r.week_start}|${r.person_email}|${r.client_key}`));
  return before.rows
    .map((r) => `${r.week_start}|${r.person_email}|${r.client_key}`)
    .filter((k) => !held.has(k));
}

/** Nothing was deleted, said as an assertion rather than as a comment. */
function assertNothingLost(label: string, before: WeekState, after: WeekState, db: FakeDb): void {
  const lost = rowsLost(before, after);
  check(
    `${label}: no client row was deleted`,
    lost.length === 0 && db.deleteCalls.length === 0,
    lost.length ? `LOST ${j(lost)}` : `${before.rows.length} -> ${after.rows.length} rows, ${db.deleteCalls.length} delete calls`,
  );
}

/** Both invariants, on one stored state, as two named assertions. */
function auditWeek(label: string, s: WeekState): void {
  const splits = provenanceSplits(s);
  check(
    `${label}: no person-week holds two provenances`,
    splits.length === 0,
    splits.length ? j(splits) : `${s.weeks.length} headers over ${s.rows.length} client rows`,
  );
  const recon = reconciliationFailures(s);
  check(
    `${label}: every header reconciles with the rows underneath it`,
    recon.length === 0,
    recon.length ? j(recon) : `${s.weeks.length} headers reconciled`,
  );
}

/**
 * The figure a rebalancing decision is made on, computed the way read.ts computes it:
 * over the STORED rows, through toWeightInput, through computePersonLoad. Row counting
 * is a proxy for this; this is the number on the page.
 */
function loadOverStored(rows: CapacitySnapshotRow[]): { load: number; clientCount: number } {
  const load = computePersonLoad({ clients: rows.map((r) => toWeightInput(r)) }, "proxy");
  return { load: load.load, clientCount: load.clientCount };
}

console.log("");
console.log("=".repeat(80));
console.log("B. THE ROUND TRIP: BUILD -> UPSERT -> SELECT BACK");
console.log("=".repeat(80));

// ── the round trip ────────────────────────────────────────────────────────────────
//
// Writes to a week that cannot collide with any real history (1970-01-05, a Monday)
// under a person who does not exist, reads it back, compares every field, and deletes
// it again.
//
// IT TAKES ITS DATABASE AND ITS RECORDER AS ARGUMENTS, and that is the whole design.
// Passing `check` runs it for real against Supabase. Passing a fault-injected fake and
// a private recorder runs it as a test OF ITSELF, which is the only way to know that
// its failure paths report anything at all. Every path below that returns early calls
// record(..., false) first: there is no branch that leaves quietly.

const PROOF_WEEK = "1970-01-05";
const PROOF_EMAIL = "capacity-snapshot-proof@hiddengem.media";

/** What the round trip needs from a database. supabase-js satisfies it structurally. */
type LiveFilter = PromiseLike<{ data: unknown; error: { message: string } | null }> & {
  eq(column: string, value: unknown): LiveFilter;
  single(): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};
type LiveTable = {
  upsert(values: Record<string, unknown>[], options?: { onConflict?: string }): PromiseLike<{ error: { message: string } | null }>;
  select(columns: string): LiveFilter;
  delete(): LiveFilter;
};
type LiveDb = { from(table: string): LiveTable };

type Recorder = (name: string, ok: boolean, detail?: string) => void;

/**
 * A PostgREST-shaped fake with one fault switch each, so the three ways the live round
 * trip can go wrong are all reachable without a database. Its column set is the parsed
 * migration's, so it rejects an undefined column exactly as the real server does.
 */
class FakeLiveDb implements LiveDb {
  private store = new Map<string, Map<string, Stored>>();
  constructor(private opts: { failUpsert?: string; failRead?: string; mutate?: (row: Stored) => Stored }) {}

  from(table: string): LiveTable {
    const rows = this.store.get(table) ?? new Map<string, Stored>();
    this.store.set(table, rows);
    const opts = this.opts;

    const filter = (mode: "select" | "delete", filters: Array<[string, unknown]>): LiveFilter => {
      const matching = () => [...rows.entries()].filter(([, r]) => filters.every(([c, v]) => r[c] === v));
      // PostgREST returns an ARRAY unless .single() is asked for, and awaiting a select
      // is not the same request as awaiting .single() on it. Conflating the two made
      // this fake reject every multi-row read - including the writer's own retraction
      // pre-read - with a PGRST116 the real server would never send.
      const settleMany = () => {
        if (mode === "delete") {
          for (const [k] of matching()) rows.delete(k);
          return { data: [], error: null };
        }
        if (opts.failRead) return { data: null, error: { message: opts.failRead } };
        return { data: matching().map(([, r]) => (opts.mutate ? opts.mutate(r) : r)), error: null };
      };
      const settleOne = () => {
        if (opts.failRead) return { data: null, error: { message: opts.failRead } };
        const found = matching().map(([, r]) => (opts.mutate ? opts.mutate(r) : r));
        return { data: found[0] ?? null, error: found.length === 1 ? null : { message: "PGRST116: 0 rows" } };
      };
      return {
        eq: (c: string, v: unknown) => filter(mode, [...filters, [c, v]]),
        single: () => Promise.resolve(settleOne()),
        then<R1, R2>(onOk?: ((v: { data: unknown; error: { message: string } | null }) => R1 | PromiseLike<R1>) | null, onErr?: ((r: unknown) => R2 | PromiseLike<R2>) | null) {
          return Promise.resolve(settleMany()).then(onOk, onErr);
        },
      } as LiveFilter;
    };

    return {
      upsert: (values: Record<string, unknown>[]) => {
        if (opts.failUpsert) return Promise.resolve({ error: { message: opts.failUpsert } });
        for (const v of values) {
          const undefinedColumns = Object.keys(v).filter((k) => !schemaOf(table).columns.has(k));
          if (undefinedColumns.length > 0) {
            return Promise.resolve({ error: { message: `PGRST204: Could not find the '${undefinedColumns[0]}' column of '${table}'` } });
          }
          const stored = JSON.parse(JSON.stringify(v)) as Stored;
          rows.set(UNIQUE[table].map((c) => String(stored[c])).join("|"), stored);
        }
        return Promise.resolve({ error: null });
      },
      select: () => filter("select", []),
      delete: () => filter("delete", []),
    };
  }
}

async function roundTrip(db: LiveDb, record: Recorder, prefix = "") {
  const live = buildSnapshot({
    ...fixture,
    weekStart: PROOF_WEEK,
    people: fixture.people.map((p) => ({ ...p, email: p.email === "Anna@HiddenGem.media" ? PROOF_EMAIL : p.email })),
    clients: fixture.clients.map((c) => ({
      ...c,
      // No tenant_id: the FK is real and these client keys are invented.
      tenant_id: null,
      person_email: c.person_email === "anna@hiddengem.media" ? PROOF_EMAIL : c.person_email,
    })),
    tasks: fixture.tasks.map((t) => ({
      ...t,
      assignee_email:
        t.assignee_email && t.assignee_email.toLowerCase() === "anna@hiddengem.media" ? PROOF_EMAIL : t.assignee_email,
    })),
  });
  const target = live.rows.find((r) => r.person_email === PROOF_EMAIL && r.client_key === PARADISE)!;

  try {
    const res = await persistSnapshot(live as BuiltSnapshot, { db: db as unknown as SnapshotDb });
    // A write error here is the DDL and the writer disagreeing: a missing column, a
    // wrong type, a CHECK the writer can violate, an onConflict matching no unique
    // constraint. Every one of those used to print SKIP and exit 0, which made this
    // the one assertion in the file structurally incapable of failing. It fails now.
    if (res.errors.length > 0) {
      record(`${prefix}the weekly write is accepted by the database`, false, res.errors.join("; "));
      return;
    }
    record(
      `${prefix}the weekly write is accepted by the database`,
      true,
      `${res.rowsWritten}/${res.rowsAttempted} client rows, ${res.personWeeksWritten}/${res.personWeeksAttempted} person rows`,
    );

    const readBack = await db
      .from(CLIENT_WEEKS)
      .select("*")
      .eq("week_start", PROOF_WEEK)
      .eq("person_email", PROOF_EMAIL)
      .eq("client_key", PARADISE)
      .single();
    if (readBack.error) {
      record(`${prefix}the row written can be read back`, false, readBack.error.message);
      return;
    }
    record(`${prefix}the row written can be read back`, true, `${CLIENT_WEEKS} ${PROOF_WEEK} ${PROOF_EMAIL}`);

    const got = readBack.data as Record<string, unknown>;
    const diffs: string[] = [];
    for (const key of Object.keys(target) as Array<keyof CapacitySnapshotRow>) {
      const want = target[key];
      let have = got[key as string];
      // Postgres hands timestamps back in its own rendering; compare as instants.
      if ((key === "captured_at" || key === "updated_at" || key === "estimates_read_at") && typeof have === "string" && typeof want === "string") {
        have = new Date(have).toISOString();
        if (have === new Date(want).toISOString()) continue;
      }
      if (!eq(want, have)) diffs.push(`${String(key)}: built=${j(want)} db=${j(have)}`);
    }
    record(`${prefix}every field survives a real Postgres round trip`, diffs.length === 0, diffs.length ? j(diffs) : `${Object.keys(target).length} fields compared`);
    if (prefix) {
      console.log("      row as the database returned it:");
      console.log("      " + JSON.stringify(got, null, 2).split("\n").join("\n      "));
    }

    const w = computeClientWeight(toWeightInput(got as unknown as CapacitySnapshotRow), "proxy");
    record(`${prefix}weight recomputes from the row the database returned`, w.points > 0 && w.tierRecognised === true, `points=${w.points}`);
  } catch (err) {
    // A thrown error is not a skip either. A network failure, a client that rejects the
    // request before it leaves, an unreachable host: all of them land here and all of
    // them are the round trip failing to happen, which is the thing being asserted.
    record(`${prefix}the round trip completes without throwing`, false, err instanceof Error ? err.message : String(err));
  } finally {
    // Cleanup that throws would escape the function, take the summary line with it and
    // leave the script exiting on an unhandled rejection. Leftover rows in week
    // 1970-01-05 are also worth saying out loud rather than leaving for somebody to
    // find, so this reports rather than either throwing or swallowing.
    try {
      for (const p of live.personWeeks) {
        await db.from(PERSON_WEEKS).delete().eq("week_start", PROOF_WEEK).eq("person_email", p.person_email);
        await db.from(CLIENT_WEEKS).delete().eq("week_start", PROOF_WEEK).eq("person_email", p.person_email);
      }
    } catch (cleanupErr) {
      record(`${prefix}the proof week is deleted again afterwards`, false, cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
    }
  }
}

(async () => {
  const db = new FakeDb();
  const persisted = await persistSnapshot(built, { db });
  check(
    "every built row was written",
    persisted.rowsWritten === built.rows.length && persisted.rowsPreserved === 0 && persisted.errors.length === 0,
    `written=${persisted.rowsWritten}/${persisted.rowsAttempted} preserved=${persisted.rowsPreserved} errors=${j(persisted.errors)}`,
  );
  check(
    "every person week was written",
    persisted.personWeeksWritten === built.personWeeks.length,
    `written=${persisted.personWeeksWritten}/${persisted.personWeeksAttempted}`,
  );
  check(
    "upsert targets the unique keys from migration 00085",
    db.upsertCalls.every((c) => c.onConflict === UNIQUE[c.table].join(",")),
    j(db.upsertCalls),
  );
  check(
    "a complete sweep into an EMPTY week deletes nothing and leaves nothing unconfirmed",
    persisted.rowsUnconfirmed === 0 && persisted.rowsAttributeless === 0 && db.deleteCalls.length === 0,
    `unconfirmed=${persisted.rowsUnconfirmed} attributeless=${persisted.rowsAttributeless} deletes=${db.deleteCalls.length}`,
  );
  check(
    "every row it wrote carries a confirmation stamp, and it is this sweep's",
    (db.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[]).every((r) => r.last_confirmed_at === built.capturedAt) &&
      (db.rows(PERSON_WEEKS) as unknown as CapacityPersonWeekRow[]).every((r) => r.last_confirmed_at === built.capturedAt),
    `last_confirmed_at=${built.capturedAt} on ${db.rows(CLIENT_WEEKS).length} rows and ${db.rows(PERSON_WEEKS).length} headers`,
  );
  check(
    "the three counters add up: every attempted row was written, preserved or refused for want of attributes",
    persisted.rowsWritten + persisted.rowsPreserved + persisted.rowsAttributeless === persisted.rowsAttempted,
    `${persisted.rowsWritten}+${persisted.rowsPreserved}+${persisted.rowsAttributeless} = ${persisted.rowsAttempted}`,
  );
  auditWeek("a complete sweep into an empty week", stateOf(db));

  const storedRows = db.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[];
  const back = mustFind(
    `${CLIENT_WEEKS} row for anna@hiddengem.media / Paradise Pointe`,
    storedRows.find((r) => r.person_email === "anna@hiddengem.media" && r.client_key === PARADISE),
  );

  // Field by field, not a spot check. Every column the writer emits.
  const fieldResults: string[] = [];
  for (const key of Object.keys(anna) as Array<keyof CapacitySnapshotRow>) {
    if (!eq(anna[key], back[key])) fieldResults.push(`${String(key)}: built=${j(anna[key])} back=${j(back[key])}`);
  }
  check(
    "EVERY field of the row survives storage unchanged",
    fieldResults.length === 0,
    fieldResults.length ? j(fieldResults) : `${Object.keys(anna).length} fields compared`,
  );
  console.log("      round-tripped row:");
  console.log("      " + JSON.stringify(back, null, 2).split("\n").join("\n      "));

  const backWeek = mustFind(
    `${PERSON_WEEKS} row for anna@hiddengem.media`,
    (db.rows(PERSON_WEEKS) as unknown as CapacityPersonWeekRow[]).find((p) => p.person_email === "anna@hiddengem.media"),
  );
  const weekDiffs: string[] = [];
  for (const key of Object.keys(annaWeek) as Array<keyof CapacityPersonWeekRow>) {
    if (!eq(annaWeek[key], backWeek[key])) weekDiffs.push(`${String(key)}: built=${j(annaWeek[key])} back=${j(backWeek[key])}`);
  }
  check(
    "EVERY field of the person week survives storage unchanged",
    weekDiffs.length === 0,
    weekDiffs.length ? j(weekDiffs) : `${Object.keys(annaWeek).length} fields compared`,
  );
  console.log("      round-tripped person week:");
  console.log("      " + JSON.stringify(backWeek, null, 2).split("\n").join("\n      "));

  console.log("");
  console.log("=".repeat(80));
  console.log("C. THE 8b PROPERTY: THE HISTORY CAN BE RECOMPUTED FROM WHAT WAS STORED");
  console.log("=".repeat(80));

  // The input as the sweep held it, before anything was stored.
  const original: ClientWeightInput = {
    client_id: PARADISE,
    active_services: 4,
    properties: 52,
    tier: 1,
    business_type: "Vacation Rental",
    estimated_hours: 150 / 60,
    on_management_tab: true,
    has_live_asana_work: true,
  };
  const rebuilt = toWeightInput(back);

  const proxyOriginal = computeClientWeight(original, "proxy");
  const proxyRebuilt = computeClientWeight(rebuilt, "proxy");
  check(
    "proxy weight recomputed from the stored row is identical",
    eq(proxyOriginal, proxyRebuilt),
    `points=${proxyRebuilt.points} components=${j(proxyRebuilt.components)}`,
  );

  const hoursOriginal = computeClientWeight(original, "hours");
  const hoursRebuilt = computeClientWeight(rebuilt, "hours");
  check(
    "hours weight recomputed from the stored row is identical",
    eq(hoursOriginal, hoursRebuilt),
    `points=${hoursRebuilt.points} hours=${hoursRebuilt.hours} fellBack=${hoursRebuilt.fellBackToProxy}`,
  );
  check(
    "the same stored week yields BOTH units, which is what defers calibration safely",
    proxyRebuilt.points > 0 && hoursRebuilt.hours === 2.5,
    `proxy=${proxyRebuilt.points}pts hours=${hoursRebuilt.hours}h from ${back.estimated_minutes} stored minutes`,
  );

  // The unreadable tier has to survive as unreadable, not become a plausible number.
  const tabergBack = mustFind(`${CLIENT_WEEKS} row for Taberg Falls`, storedRows.find((r) => r.client_key === TABERG));
  const tabergWeight = computeClientWeight(toWeightInput(tabergBack), "proxy");
  check(
    "an unreadable tier is still unreadable after the round trip",
    tabergWeight.tier === null && tabergWeight.tierRecognised === false && tabergBack.business_tier_raw === "**0**",
    `tier=${j(tabergWeight.tier)} recognised=${tabergWeight.tierRecognised} raw=${j(tabergBack.business_tier_raw)}`,
  );

  console.log("");
  console.log("=".repeat(80));
  console.log("I. PLAN 8a: A PARTIAL SWEEP NEVER OVERWRITES A COMPLETE READING");
  console.log("=".repeat(80));

  const partial = buildSnapshot({
    ...fixture,
    capturedAt: "2026-08-13T15:00:00.000Z",
    // The sweep died after 12 of 221 projects: Anna looks like she has almost nothing.
    tasks: fixture.tasks.slice(0, 1),
    sweep: { ...fixture.sweep, complete: false, projects_seen: 12, projects_total: 221 },
  });
  const partialResult = await persistSnapshot(partial, { db });
  check(
    "the incomplete rows are withheld and counted",
    partialResult.rowsWritten === 0 && partialResult.rowsPreserved === partialResult.rowsAttempted,
    `written=${partialResult.rowsWritten} preserved=${partialResult.rowsPreserved}/${partialResult.rowsAttempted}`,
  );
  const afterPartial = mustFind(
    "the stored Paradise Pointe row after the partial sweep",
    (db.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[]).find(
      (r) => r.person_email === "anna@hiddengem.media" && r.client_key === PARADISE,
    ),
  );
  check(
    "the stored week is untouched: the complete reading survives",
    afterPartial.open_tasks === 3 && afterPartial.overdue_tasks === 1 && afterPartial.sweep_complete === true,
    `open=${afterPartial.open_tasks} overdue=${afterPartial.overdue_tasks}`,
  );
  check(
    "and the stored row keeps the CONFIRMATION of the complete sweep, so the page reads it as current",
    afterPartial.last_confirmed_at === built.capturedAt && afterPartial.last_confirmed_at !== partial.capturedAt,
    `stored stamp=${afterPartial.last_confirmed_at}, the partial sweep's was ${partial.capturedAt}`,
  );
  auditWeek("after an incomplete sweep onto a complete week", stateOf(db));

  // The other direction: a complete sweep must always be able to correct a partial one.
  const freshDb = new FakeDb();
  await persistSnapshot(partial, { db: freshDb });
  const beforeFix = mustFind(
    "the Paradise Pointe row written by the partial sweep",
    (freshDb.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[]).find((r) => r.client_key === PARADISE),
  );
  const fixed = await persistSnapshot(built, { db: freshDb });
  const afterFix = mustFind(
    "the Paradise Pointe row after the complete sweep corrected it",
    (freshDb.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[]).find((r) => r.client_key === PARADISE),
  );
  check(
    "a complete sweep DOES overwrite a partial one",
    beforeFix.open_tasks === 1 && afterFix.open_tasks === 3 && fixed.rowsPreserved === 0,
    `open ${beforeFix.open_tasks} -> ${afterFix.open_tasks}`,
  );
  check(
    "and the week is still one row per person per client, not two",
    freshDb.rows(CLIENT_WEEKS).filter((r) => (r as Stored).client_key === PARADISE).length === 1,
  );
  auditWeek("after a complete sweep corrected a partial one", stateOf(freshDb));

  // A pre-read failure must not let a partial sweep through.
  const blindDb: SnapshotDb = {
    from(table: string) {
      const inner = freshDb.from(table);
      return {
        select: () =>
          ({
            eq() {
              return this;
            },
            then<R1, R2>(onOk?: ((v: unknown) => R1 | PromiseLike<R1>) | null, onErr?: ((r: unknown) => R2 | PromiseLike<R2>) | null) {
              return Promise.resolve({ data: null, error: { message: "connection reset" } }).then(onOk as never, onErr);
            },
          }) as unknown as SnapshotFilter,
        upsert: inner.upsert,
        delete: inner.delete,
      };
    },
  };
  const blind = await persistSnapshot(partial, { db: blindDb });
  check(
    "pre-read failure + incomplete sweep = write nothing, and say why",
    blind.rowsWritten === 0 && blind.rowsPreserved === blind.rowsAttempted && blind.errors.length > 0,
    `preserved=${blind.rowsPreserved} errors=${j(blind.errors)}`,
  );
  auditWeek("after a blind incomplete sweep", stateOf(freshDb));

  // ── the truncated sweep that brings a client key the complete one never saw ──────
  //
  // THE TEST ABOVE CANNOT REACH THIS. Its truncated fixture is `fixture.tasks.slice(0, 1)`,
  // a strict subset of the complete one, so every key it produces already exists in the
  // stored week and matches a preserved key whatever the preservation policy is. The
  // real sweep is not a subset: it walks Asana projects, and a truncated walk returns a
  // DIFFERENT set - an off-sheet project it happened to reach before it died, carrying a
  // client_key that is new to the week.
  //
  // Preserved per (person, client) that key matches nothing, so it used to be written
  // with sweep_complete=false underneath a header that was preserved and still said
  // sweep_complete=true. Three wrong readings in one week: a header claiming a complete
  // sweep over truncated data, clients_swept disagreeing with the number of client rows,
  // and header open_tasks no longer reconciling with them. band.ts consumes that header
  // verbatim. The unit of preservation is now the person-week, which is what closes it.
  const NEW_KEY = "asana:1209999999999999";
  const collisionDb = new FakeDb();
  await persistSnapshot(built, { db: collisionDb });

  const truncatedNewKey = buildSnapshot({
    ...fixture,
    capturedAt: "2026-08-13T15:30:00.000Z",
    // The sheet loader got nothing and Asana returned one off-sheet project.
    clients: [],
    tasks: [
      { gid: "z1", assignee_email: "anna@hiddengem.media", client_key: NEW_KEY, due_on: "2026-08-21", completed: false, task_type: "Ad Refresh", estimated_minutes: 15 },
    ],
    sweep: { ...fixture.sweep, complete: false, projects_seen: 12, projects_total: 221 },
  });
  check(
    "the truncated sweep really does carry a client key the complete week never had",
    truncatedNewKey.rows.some((r) => r.client_key === NEW_KEY) &&
      !built.rows.some((r) => r.client_key === NEW_KEY),
    `new key ${NEW_KEY}`,
  );
  const collision = await persistSnapshot(truncatedNewKey, { db: collisionDb });
  const collisionRows = collisionDb.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[];
  check(
    "a client key that is NEW in a truncated sweep is withheld too, not written under a complete header",
    !collisionRows.some((r) => r.client_key === NEW_KEY) && collision.rowsWritten === 0,
    `written=${collision.rowsWritten} preserved=${collision.rowsPreserved}/${collision.rowsAttempted}, ` +
      `keys stored=${j(collisionRows.filter((r) => r.person_email === "anna@hiddengem.media").map((r) => r.client_key))}`,
  );
  // The invariant the three wrong values were three symptoms of. It is the SAME
  // function section K runs, and section K is where it is proven capable of failing:
  // here, with sweep 2 withheld in full, both predicates are true by construction.
  auditWeek("a truncated sweep with a new client key", stateOf(collisionDb));
  check(
    "and the truncated sweep deleted nothing on its way through",
    collisionDb.deleteCalls.length === 0 && collision.rowsAttributeless === 0,
    `deletes=${collisionDb.deleteCalls.length} attributeless=${collision.rowsAttributeless}`,
  );

  // The other half of the same rule, so the fix is not just "never write anything":
  // when NO complete reading of that person's week exists, a truncated sweep writes all
  // of it, new client key included. An incomplete record beats no record.
  const emptyWeekDb = new FakeDb();
  const firstEver = await persistSnapshot(truncatedNewKey, { db: emptyWeekDb });
  check(
    "into a week with no complete reading, a truncated sweep writes everything it saw",
    firstEver.rowsWritten === firstEver.rowsAttempted &&
      firstEver.personWeeksWritten === firstEver.personWeeksAttempted &&
      firstEver.rowsPreserved === 0 &&
      (emptyWeekDb.rows(CLIENT_WEEKS) as unknown as CapacitySnapshotRow[]).some((r) => r.client_key === NEW_KEY),
    `rows=${firstEver.rowsWritten}/${firstEver.rowsAttempted} weeks=${firstEver.personWeeksWritten}/${firstEver.personWeeksAttempted}`,
  );
  auditWeek("a truncated sweep into an empty week", stateOf(emptyWeekDb));

  console.log("");
  console.log("=".repeat(80));
  console.log("K. TWO COMPLETE SWEEPS: A WEEK MUST NEVER LOSE A ROW");
  console.log("=".repeat(80));

  // EVERY STATE ABOVE WAS PRODUCED BY AT MOST ONE COMPLETE SWEEP. Production runs two
  // every hour, and between them the sheet moves a client from one manager to another,
  // an off-sheet board's tasks all get finished, a board drops out of Asana's listing,
  // and a tenant's name stops resolving.
  //
  // THIS SECTION USED TO PROVE THE WRITER DELETED IN THOSE CASES. It now proves the
  // opposite, because deleting was measured destroying three weeks of real history and
  // the trade is settled: a stale row OVERSTATES load, which PLAN 8c calls the safe
  // direction; a deleted row UNDERSTATES it permanently, which 8c forbids and which
  // nothing can repair because nothing re-reads a past week.
  //
  // So the writer confirms, and the READER resolves. Both halves are asserted here: the
  // stored state after each event, and the figure src/components/capacity/read.ts derives
  // from that state - through the same exported functions the page calls, not a copy.

  const ANNA = "anna@hiddengem.media";
  const NICOLE = "nicole@hiddengem.media";
  const WEEK = built.weekStart;
  const rowsFor = (s: WeekState, key: string) => s.rows.filter((r) => r.week_start === WEEK && r.client_key === key);
  const rowsOf = (s: WeekState, email: string) => s.rows.filter((r) => r.week_start === WEEK && r.person_email === email);

  /**
   * The week's confirmation reference stamps, exactly as loadClientWeeks builds them.
   *
   * SCOPED TO ONE WEEK, because every query in read.ts carries `.eq("week_start", week)`
   * and a helper that ignored that would let last week's row supersede this week's. The
   * scoping is asserted below rather than assumed here.
   */
  const confirmationsOf = (s: WeekState, week = WEEK): WeekConfirmations =>
    weekConfirmations(
      s.rows
        .filter((r) => r.week_start === week)
        .map((r) => ({
          clientKey: r.client_key,
          lastConfirmedAt: r.last_confirmed_at,
          sweepComplete: r.sweep_complete,
        })),
    );

  const stateOfRow = (s: WeekState, r: CapacitySnapshotRow) =>
    classifyRow(
      { clientKey: r.client_key, lastConfirmedAt: r.last_confirmed_at, sweepComplete: r.sweep_complete },
      confirmationsOf(s, r.week_start),
    );

  /**
   * THE FIGURE ON THE PAGE, derived the way derivePerson derives it: rows that do not
   * count excluded, stale rows counted in full.
   *
   * THE EXCLUSION IS countsTowardLoad, IMPORTED, NOT `!== "superseded"` WRITTEN OUT.
   * This line used to be the inline test, and that is precisely how the remapped
   * defect survived: read.ts grew a fourth row state that must not be counted, and a
   * proof carrying its own copy of a three-state rule went on passing while every load
   * on the board was overstated by its duplicates. A proof that restates the rule it is
   * checking cannot see the rule change. Same reason classifyRow itself is imported
   * rather than reimplemented here - see the note at the head of this file.
   *
   * `raw` is the same set with NO resolution at all, which is what an upsert-only writer
   * with no reader-side rule produces. Keeping both means every assertion below states
   * what the resolution is worth rather than asserting it happened.
   */
  const pageLoad = (s: WeekState, email: string) => {
    const mine = rowsOf(s, email);
    const current = mine.filter((r) => countsTowardLoad(stateOfRow(s, r)));
    return {
      ...loadOverStored(current),
      raw: loadOverStored(mine),
      stale: mine.filter((r) => stateOfRow(s, r) === "stale").length,
      superseded: mine.filter((r) => stateOfRow(s, r) === "superseded").length,
      remapped: mine.filter((r) => stateOfRow(s, r) === "remapped").length,
    };
  };

  /** The same sweep, with the sheet putting Paradise Pointe under a different manager. */
  const paradiseUnder = (owner: string, capturedAt: string, complete = true): BuiltSnapshot =>
    buildSnapshot({
      ...fixture,
      capturedAt,
      clients: fixture.clients.map((c) => (c.client_key === PARADISE ? { ...c, person_email: owner } : c)),
      // Her tasks move with her. The engineer's task and the unassigned one do not.
      tasks: fixture.tasks.map((t) =>
        t.client_key === PARADISE && typeof t.assignee_email === "string" && t.assignee_email.toLowerCase() === ANNA
          ? { ...t, assignee_email: owner }
          : t,
      ),
      sweep: complete
        ? fixture.sweep
        : { ...fixture.sweep, complete: false, projects_seen: 12, projects_total: 221 },
    });

  // ── 1. REASSIGNMENT, RESOLVED ON THE READ SIDE ───────────────────────────────────
  const sweep1 = paradiseUnder(NICOLE, "2026-08-13T09:00:00.000Z");
  const sweep2 = paradiseUnder(ANNA, "2026-08-13T14:30:00.000Z");
  const reassignDb = new FakeDb();

  await persistSnapshot(sweep1, { db: reassignDb });
  const beforeReassign = stateOf(reassignDb);
  const afterSweep1 = mustFind(
    "Paradise Pointe under Nicole after complete sweep 1",
    rowsFor(beforeReassign, PARADISE).find((r) => r.person_email === NICOLE),
  );
  check(
    "sweep 1 (COMPLETE) stores Paradise Pointe under Nicole with her three open tasks",
    afterSweep1.open_tasks === 3 && afterSweep1.on_management_tab === true && afterSweep1.sweep_complete === true,
    `open=${afterSweep1.open_tasks} onSheet=${afterSweep1.on_management_tab} confirmed=${afterSweep1.last_confirmed_at}`,
  );
  auditWeek("after complete sweep 1", beforeReassign);
  const oneClient = loadOverStored([afterSweep1]);

  const r2 = await persistSnapshot(sweep2, { db: reassignDb });
  const reassigned = stateOf(reassignDb);
  const paradiseRows = rowsFor(reassigned, PARADISE);
  assertNothingLost("the reassignment", beforeReassign, reassigned, reassignDb);
  check(
    "THE REASSIGNMENT: the week now holds the client TWICE, and neither row was deleted to prevent that",
    paradiseRows.length === 2 && paradiseRows.some((r) => r.person_email === NICOLE) && paradiseRows.some((r) => r.person_email === ANNA),
    `${paradiseRows.length} row(s): ${j(paradiseRows.map((r) => `${r.person_email}@${r.last_confirmed_at}`))}`,
  );
  check(
    "the sweep says so rather than leaving it to be discovered: one stored row went unconfirmed",
    r2.rowsUnconfirmed === 1 && r2.rowsAttributeless === 0 && r2.errors.length === 0,
    `unconfirmed=${r2.rowsUnconfirmed} attributeless=${r2.rowsAttributeless} errors=${j(r2.errors)}`,
  );
  const nicoleParadise = mustFind("Nicole's row", paradiseRows.find((r) => r.person_email === NICOLE));
  const annaParadise = mustFind("Anna's row", paradiseRows.find((r) => r.person_email === ANNA));
  check(
    "THE READER RESOLVES IT: the newer confirmation is the current assignment, the older row is SUPERSEDED",
    stateOfRow(reassigned, annaParadise) === "current" && stateOfRow(reassigned, nicoleParadise) === "superseded",
    `Anna=${stateOfRow(reassigned, annaParadise)}@${annaParadise.last_confirmed_at} ` +
      `Nicole=${stateOfRow(reassigned, nicoleParadise)}@${nicoleParadise.last_confirmed_at}`,
  );
  const nicolePage = pageLoad(reassigned, NICOLE);
  const paradiseCounted = paradiseRows.filter((r) => stateOfRow(reassigned, r) !== "superseded");
  check(
    "THE FIGURE REBALANCING IS DECIDED ON: the client is counted ONCE across the week, under the person who now has it",
    paradiseCounted.length === 1 && paradiseCounted[0].person_email === ANNA,
    `counted under ${j(paradiseCounted.map((r) => r.person_email))}, and Nicole's row is ${stateOfRow(reassigned, nicoleParadise)}`,
  );
  // THE MUTATION TEST, PERMANENTLY IN THE FILE. This is the number the page would show
  // if the reader stopped resolving supersession - the defect retraction was built to
  // prevent, measured here rather than argued about. It is asserted to be WRONG and
  // asserted to be DIFFERENT from the resolved one, so a resolver that quietly became a
  // no-op turns this red instead of leaving every check above green.
  check(
    "and without that resolution the same stored week reads DOUBLE, which is why the reader must do it",
    nicolePage.raw.load === Number((nicolePage.load + oneClient.load).toFixed(2)) && nicolePage.raw.load > nicolePage.load,
    `unresolved=${nicolePage.raw.load} over ${nicolePage.raw.clientCount} clients, resolved=${nicolePage.load} over ` +
      `${nicolePage.clientCount}; one client's load is ${oneClient.load}`,
  );
  auditWeek("after complete sweep 2 moved the client", reassigned);

  // ── 2. THE OFF-SHEET BOARD WHOSE WORK ALL GOT FINISHED ───────────────────────────
  //
  // The retraction deleted this row on the grounds that the sweep could account for its
  // absence. It cannot: "her tasks are closed" and "her tasks stopped arriving" produce
  // an identical sweep, and the second one is a mapping failure. The row stays, is
  // marked stale, and STILL COUNTS - PLAN 8c, err toward showing more load, never less.
  const OFF_BOARD = "asana:1300000000000000";
  const boardTasks = (completed: boolean): BuildSnapshotInput["tasks"] =>
    [1, 2, 3, 4, 5].map((n) => ({
      gid: `board-${n}`,
      assignee_email: NICOLE,
      client_key: OFF_BOARD,
      due_on: "2026-08-12",
      completed,
      task_type: "Ad Refresh",
      estimated_minutes: 30,
    }));
  const withBoard = (completed: boolean, capturedAt: string): BuiltSnapshot =>
    buildSnapshot({ ...fixture, capturedAt, tasks: [...fixture.tasks, ...boardTasks(completed)] });

  const boardDb = new FakeDb();
  await persistSnapshot(withBoard(false, "2026-08-13T09:00:00.000Z"), { db: boardDb });
  const beforeBoard = stateOf(boardDb);
  const boardRow = mustFind("the off-sheet board's row while its tasks are open", rowsFor(beforeBoard, OFF_BOARD)[0]);
  check(
    "an off-sheet board with five open tasks gets a row and counts toward load (PLAN 8c)",
    boardRow.open_tasks === 5 && boardRow.has_live_asana_work === true && boardRow.on_management_tab === false,
    `open=${boardRow.open_tasks} live=${boardRow.has_live_asana_work} onSheet=${boardRow.on_management_tab}`,
  );
  const boardLoadBefore = pageLoad(beforeBoard, NICOLE);

  const r3 = await persistSnapshot(withBoard(true, "2026-08-13T14:30:00.000Z"), { db: boardDb });
  const boardAfter = stateOf(boardDb);
  assertNothingLost("the finished off-sheet board", beforeBoard, boardAfter, boardDb);
  const boardLoadAfter = pageLoad(boardAfter, NICOLE);
  check(
    "every task finished, the board stops appearing, AND ITS ROW SURVIVES with its old values",
    rowsFor(boardAfter, OFF_BOARD).length === 1 && rowsFor(boardAfter, OFF_BOARD)[0].open_tasks === 5,
    `rows=${rowsFor(boardAfter, OFF_BOARD).length} open=${rowsFor(boardAfter, OFF_BOARD)[0]?.open_tasks} ` +
      `unconfirmed=${r3.rowsUnconfirmed}`,
  );
  check(
    "so her load does not fall on an inference the sweep cannot actually make",
    boardLoadAfter.load === boardLoadBefore.load && boardLoadAfter.stale === 1,
    `load ${boardLoadBefore.load} -> ${boardLoadAfter.load}, ${boardLoadAfter.stale} row(s) stale`,
  );
  // Guarded rather than indexed. A writer that deleted the row would otherwise crash
  // this line on `undefined`, which loses the summary and every assertion after it -
  // and a deleting writer is exactly the mutation this file has to survive REPORTING.
  const boardRowAfter = rowsFor(boardAfter, OFF_BOARD)[0];
  check(
    "and it is not silently current either: the reader marks it stale, so the page can say so",
    boardRowAfter !== undefined && stateOfRow(boardAfter, boardRowAfter) === "stale",
    boardRowAfter === undefined ? "the row is GONE" : `state=${stateOfRow(boardAfter, boardRowAfter)}`,
  );
  auditWeek("after the off-sheet board's work was finished", boardAfter);

  // ── 3. THE BOARD THAT SIMPLY STOPPED BEING LISTED ────────────────────────────────
  //
  // DEFECT 3, measured. asana-sweep tolerates a handful of vanished boards without
  // truncating - its own text says "a board the sweep cannot see is not a board without
  // work" - so this arrives as a COMPLETE sweep in which the board's tasks are absent
  // rather than closed. It is indistinguishable from the case above, which is the point:
  // the retraction deleted the row in both, and one of them was a board that had simply
  // been re-shared.
  const vanishDb = new FakeDb();
  await persistSnapshot(withBoard(false, "2026-08-13T09:00:00.000Z"), { db: vanishDb });
  const beforeVanish = stateOf(vanishDb);
  const vanished = buildSnapshot({ ...fixture, capturedAt: "2026-08-13T14:30:00.000Z" }); // the board's tasks are simply not in the sweep
  const rVanish = await persistSnapshot(vanished, { db: vanishDb });
  const afterVanish = stateOf(vanishDb);
  assertNothingLost("a board that dropped out of the sweep's listing", beforeVanish, afterVanish, vanishDb);
  check(
    "A BOARD THE SWEEP CANNOT SEE IS NOT A BOARD WITHOUT WORK: its row survives a complete sweep",
    rowsFor(afterVanish, OFF_BOARD).length === 1 && rVanish.rowsUnconfirmed === 1 && rVanish.errors.length === 0,
    `rows=${rowsFor(afterVanish, OFF_BOARD).length} unconfirmed=${rVanish.rowsUnconfirmed}`,
  );
  auditWeek("after a board dropped out of the listing", afterVanish);

  // ── 4. THE STRIPPED CLIENT KEY ───────────────────────────────────────────────────
  //
  // DEFECT 1, the one that needed no deletion at all to destroy a week. Nicole holds
  // Paradise Pointe; somebody retypes tenants.account_manager so loadCapacityInputs stops
  // resolving that tenant, warns, and carries on with complete:true. Her three Asana
  // tasks are untouched, so the key is STILL EMITTED from the task side - it comes back
  // STRIPPED rather than missing, which defeats every guard that only inspects keys that
  // disappeared.
  const strippedDb = new FakeDb();
  await persistSnapshot(sweep1, { db: strippedDb });
  const beforeStrip = stateOf(strippedDb);
  const herLoadBeforeStrip = pageLoad(beforeStrip, NICOLE);

  const stripped = buildSnapshot({
    ...fixture,
    capturedAt: "2026-08-13T14:30:00.000Z",
    // The tenant vanishes from the client list. Nothing else changes: the tasks stay.
    clients: fixture.clients.filter((c) => c.client_key !== PARADISE),
    tasks: fixture.tasks.map((t) =>
      t.client_key === PARADISE && typeof t.assignee_email === "string" && t.assignee_email.toLowerCase() === ANNA
        ? { ...t, assignee_email: NICOLE }
        : t,
    ),
  });
  const strippedRow = mustFind(
    "the row the build emits for a stripped key",
    stripped.rows.find((r) => r.person_email === NICOLE && r.client_key === PARADISE),
  );
  check(
    "THE SETUP IS THE REPORTED ONE: the key is still emitted, with every attribute gone and on_management_tab flipped",
    strippedRow.client_name === null &&
      strippedRow.tenant_id === null &&
      strippedRow.active_services === null &&
      strippedRow.properties === null &&
      strippedRow.business_tier === null &&
      strippedRow.business_type === null &&
      eq(strippedRow.service_names, []) &&
      strippedRow.on_management_tab === false &&
      strippedRow.open_tasks === 3,
    `name=${j(strippedRow.client_name)} services=${j(strippedRow.active_services)} onSheet=${strippedRow.on_management_tab} ` +
      `open=${strippedRow.open_tasks}`,
  );
  check(
    "and carriesAttributes is what tells the two apart, on the row itself, with no extra plumbing",
    carriesAttributes(strippedRow as unknown as Record<string, unknown>) === false &&
      carriesAttributes(mustFind("a good row", sweep1.rows.find((r) => r.client_key === PARADISE)) as unknown as Record<string, unknown>) === true,
    `stripped=${carriesAttributes(strippedRow as unknown as Record<string, unknown>)}`,
  );
  const strip = await persistSnapshot(stripped, { db: strippedDb });
  const afterStrip = stateOf(strippedDb);
  const herRowAfterStrip = mustFind(
    "Nicole's Paradise Pointe row after the stripped sweep",
    rowsFor(afterStrip, PARADISE).find((r) => r.person_email === NICOLE),
  );
  assertNothingLost("a stripped client key", beforeStrip, afterStrip, strippedDb);
  check(
    "A WRITE WITHOUT ATTRIBUTES IS NOT A CONFIRMATION: it is refused, counted, and the stored row is untouched",
    strip.rowsAttributeless === 1 &&
      eq(canonical(herRowAfterStrip), canonical(mustFind("her row before", rowsFor(beforeStrip, PARADISE).find((r) => r.person_email === NICOLE)))),
    `attributeless=${strip.rowsAttributeless} stored name=${j(herRowAfterStrip.client_name)} ` +
      `services=${j(herRowAfterStrip.active_services)} onSheet=${herRowAfterStrip.on_management_tab}`,
  );
  const herLoadAfterStrip = pageLoad(afterStrip, NICOLE);
  check(
    "so her load holds instead of collapsing, and the row reads STALE rather than silently current",
    herLoadAfterStrip.load === herLoadBeforeStrip.load &&
      herLoadAfterStrip.clientCount === herLoadBeforeStrip.clientCount &&
      stateOfRow(afterStrip, herRowAfterStrip) === "stale",
    `load ${herLoadBeforeStrip.load} -> ${herLoadAfterStrip.load} over ${herLoadAfterStrip.clientCount} clients, ` +
      `state=${stateOfRow(afterStrip, herRowAfterStrip)}`,
  );
  // THE MUTATION TEST, PERMANENTLY IN THE FILE. The guard is bypassed by hand - the same
  // stripped row is upserted straight into the store - and the collapse is measured. If
  // carriesAttributes ever stops discriminating, the assertion above passes for the wrong
  // reason and THIS one goes red, because the two loads would then be equal.
  const bypassDb = new FakeDb();
  await persistSnapshot(sweep1, { db: bypassDb });
  await bypassDb.from(CLIENT_WEEKS).upsert([strippedRow as unknown as Stored], { onConflict: UNIQUE[CLIENT_WEEKS].join(",") });
  const bypassed = pageLoad(stateOf(bypassDb), NICOLE);
  check(
    "MUTATION: writing that row anyway is what the defect did, and it costs her most of the client's load",
    bypassed.load < herLoadAfterStrip.load && bypassed.clientCount < herLoadAfterStrip.clientCount,
    `guarded=${herLoadAfterStrip.load} over ${herLoadAfterStrip.clientCount} clients, unguarded=${bypassed.load} over ` +
      `${bypassed.clientCount} - a ${Math.round((1 - bypassed.load / herLoadAfterStrip.load) * 100)}% loss with no error and no delete`,
  );

  // ── 5. AND THE SWEEP AFTER THAT, which is DEFECT 2 ───────────────────────────────
  //
  // The stripped row was what converted a protected on-tab row into a deletable off-tab
  // one, so the NEXT complete sweep deleted the whole client week under the "work
  // finished" account. Nothing deletes now, and the third sweep is asserted rather than
  // reasoned about.
  const strippedGone = buildSnapshot({
    ...fixture,
    capturedAt: "2026-08-13T18:00:00.000Z",
    clients: fixture.clients.filter((c) => c.client_key !== PARADISE),
    tasks: fixture.tasks.filter((t) => t.client_key !== PARADISE),
  });
  const strip3 = await persistSnapshot(strippedGone, { db: strippedDb });
  const afterStrip3 = stateOf(strippedDb);
  assertNothingLost("the sweep after a stripped key, with the tasks gone too", afterStrip, afterStrip3, strippedDb);
  check(
    "THE WEEK SURVIVES THE THIRD SWEEP: every weight input PLAN 8b needs is still stored",
    rowsFor(afterStrip3, PARADISE).some((r) => r.person_email === NICOLE && r.active_services === 4 && r.properties === 52),
    `stored=${j(rowsFor(afterStrip3, PARADISE).map((r) => `${r.person_email} services=${r.active_services} props=${r.properties}`))} ` +
      `unconfirmed=${strip3.rowsUnconfirmed}`,
  );

  // ── 6. AN INCOMPLETE SWEEP CHANGES NOTHING, and the next complete one is additive ──
  const dirtyDb = new FakeDb();
  await persistSnapshot(paradiseUnder(NICOLE, "2026-08-13T09:00:00.000Z", false), { db: dirtyDb });
  const beforeDirty = stateOf(dirtyDb);
  const incTwo = await persistSnapshot(paradiseUnder(ANNA, "2026-08-13T09:30:00.000Z", false), { db: dirtyDb });
  const dirty = stateOf(dirtyDb);
  assertNothingLost("two incomplete sweeps", beforeDirty, dirty, dirtyDb);
  check(
    "two incomplete sweeps leave BOTH readings, and the second is not counted as a confirmation of the first",
    rowsFor(dirty, PARADISE).length === 2 && incTwo.rowsAttributeless === 0,
    `rows=${rowsFor(dirty, PARADISE).length}`,
  );
  check(
    "and that week is visibly incomplete rather than quietly wrong: every row and header says so",
    dirty.rows.every((r) => r.sweep_complete === false) && dirty.weeks.every((p) => p.sweep_complete === false),
    `complete flags=${j([...new Set(dirty.rows.map((r) => r.sweep_complete))])}`,
  );
  check(
    "with no complete sweep in the week, NOTHING is stale: an unknown reference cannot condemn a row",
    dirty.rows.every((r) => stateOfRow(dirty, r) !== "stale") && confirmationsOf(dirty).latestComplete === null,
    `latestComplete=${j(confirmationsOf(dirty).latestComplete)}`,
  );
  const repair = await persistSnapshot(paradiseUnder(ANNA, "2026-08-13T10:00:00.000Z"), { db: dirtyDb });
  const repaired = stateOf(dirtyDb);
  assertNothingLost("the repairing complete sweep", dirty, repaired, dirtyDb);
  check(
    "the next COMPLETE sweep resolves it without deleting: two rows, one current, one superseded",
    rowsFor(repaired, PARADISE).length === 2 &&
      rowsFor(repaired, PARADISE).filter((r) => stateOfRow(repaired, r) === "superseded").length === 1 &&
      repair.errors.length === 0,
    `states=${j(rowsFor(repaired, PARADISE).map((r) => `${r.person_email}=${stateOfRow(repaired, r)}`))}`,
  );
  auditWeek("after a complete sweep followed two truncated readings", repaired);

  // ── 7. THE WIPE GUARDS ───────────────────────────────────────────────────────────
  //
  // These are the two rules that survive, and their reason CHANGED. They no longer stop
  // a deletion - nothing deletes. They stop a FICTION being recorded in the header:
  // clients_swept exists to separate "zero clients, observed" from "never swept", and
  // writing zero over a week that holds rows makes the first of those sentences false
  // for ever.
  const wipeDb = new FakeDb();
  await persistSnapshot(sweep2, { db: wipeDb });
  const beforeWipe = stateOf(wipeDb);
  const emptied = buildSnapshot({ ...fixture, capturedAt: "2026-08-13T15:00:00.000Z", clients: [], tasks: [] });
  const wipe = await persistSnapshot(emptied, { db: wipeDb });
  const afterWipe = stateOf(wipeDb);
  assertNothingLost("a complete sweep that saw no clients at all", beforeWipe, afterWipe, wipeDb);
  check(
    "a COMPLETE sweep that saw no clients at all writes nothing, headers included, and counts what it left",
    wipe.rowsWritten === 0 &&
      wipe.personWeeksWritten === 0 &&
      wipe.rowsUnconfirmed === beforeWipe.rows.length &&
      wipe.personWeeksPreserved === emptied.personWeeks.length,
    `written=${wipe.rowsWritten}+${wipe.personWeeksWritten} unconfirmed=${wipe.rowsUnconfirmed} preserved=${wipe.personWeeksPreserved}`,
  );
  const wipeRowsSame = eq(canonical(afterWipe.rows), canonical(beforeWipe.rows));
  const wipeWeeksSame = eq(canonical(afterWipe.weeks), canonical(beforeWipe.weeks));
  check(
    "the week it was about to zero is byte for byte what it was",
    wipeRowsSame && wipeWeeksSame,
    wipeRowsSame && wipeWeeksSame
      ? `${afterWipe.rows.length} client rows and ${afterWipe.weeks.length} headers, unchanged`
      : `CHANGED: rows ${wipeRowsSame ? "same" : "DIFFER"}, headers ${wipeWeeksSame ? "same" : "DIFFER"} - ` +
        `clients_swept now ${j(afterWipe.weeks.map((h) => h.clients_swept))} against ${j(beforeWipe.weeks.map((h) => h.clients_swept))}`,
  );
  auditWeek("after the wipe guard refused a zero-client sweep", afterWipe);

  // A genuinely empty board is a different case and must still be written: zero clients
  // observed is what a new account manager's first week looks like, and refusing it
  // would be the "observed at zero versus not observed" collapse the person table
  // exists to prevent.
  const virginDb = new FakeDb();
  const virgin = await persistSnapshot(emptied, { db: virginDb });
  check(
    "but into a week that holds nothing, a complete zero-client sweep writes its headers",
    virgin.personWeeksWritten === emptied.personWeeks.length && virgin.rowsUnconfirmed === 0 && virgin.errors.length === 0,
    `headers=${virgin.personWeeksWritten}/${virgin.personWeeksAttempted} unconfirmed=${virgin.rowsUnconfirmed}`,
  );
  auditWeek("a complete zero-client sweep into an empty week", stateOf(virginDb));

  // And when the guard cannot see the week it is deciding about, it refuses and says so.
  const blindWipeDb = new FakeDb();
  await persistSnapshot(sweep2, { db: blindWipeDb });
  const beforeBlindWipe = stateOf(blindWipeDb);
  blindWipeDb.faults.failSelect = "08006: connection failure";
  const blindWipe = await persistSnapshot(emptied, { db: blindWipeDb });
  check(
    "a wipe guard that cannot read the week refuses the write and REPORTS it",
    blindWipe.errors.some((e) => e.includes("wipe-guard read")) &&
      blindWipe.rowsWritten === 0 &&
      blindWipe.personWeeksWritten === 0 &&
      blindWipe.rowsUnconfirmed === null &&
      eq(canonical(stateOf(blindWipeDb).rows), canonical(beforeBlindWipe.rows)),
    `errors=${j(blindWipe.errors)} unconfirmed=${j(blindWipe.rowsUnconfirmed)}`,
  );
  blindWipeDb.faults.failSelect = undefined;

  // The same rule one row down: a complete sweep that emitted nothing for ONE person.
  const zeroDb = new FakeDb();
  const offSheetOnly: BuildSnapshotInput = {
    ...fixture,
    clients: fixture.clients.filter((c) => c.client_key !== OUTPOST),
    tasks: [...fixture.tasks, ...boardTasks(false)],
  };
  await persistSnapshot(buildSnapshot({ ...offSheetOnly, capturedAt: "2026-08-13T09:00:00.000Z" }), { db: zeroDb });
  const beforeZero = stateOf(zeroDb);
  const herOffSheetBook = rowsOf(beforeZero, NICOLE);
  const noneOfHers = buildSnapshot({
    ...offSheetOnly,
    capturedAt: "2026-08-13T14:30:00.000Z",
    tasks: offSheetOnly.tasks.filter((t) => (t.assignee_email ?? "").toLowerCase() !== NICOLE),
  });
  check(
    "the setup: a COMPLETE sweep emits ZERO client rows for her while emitting rows for everybody else",
    noneOfHers.rows.filter((r) => r.person_email === NICOLE).length === 0 &&
      noneOfHers.rows.length > 0 &&
      noneOfHers.personWeeks.every((p) => p.sweep_complete === true),
    `hers=0 of ${noneOfHers.rows.length} emitted rows`,
  );
  const zero = await persistSnapshot(noneOfHers, { db: zeroDb });
  const afterZero = stateOf(zeroDb);
  assertNothingLost("a complete sweep that emitted nothing for one person", beforeZero, afterZero, zeroDb);
  const nicoleHeaderAfterZero = mustFind("Nicole's header", afterZero.weeks.find((p) => p.person_email === NICOLE));
  check(
    "her week is left entirely alone, header included, so no header records a book she does not have",
    eq(canonical(rowsOf(afterZero, NICOLE)), canonical(herOffSheetBook)) &&
      nicoleHeaderAfterZero.clients_swept === herOffSheetBook.length &&
      zero.rowsUnconfirmed === herOffSheetBook.length,
    `her keys=${j(rowsOf(afterZero, NICOLE).map((r) => r.client_key))} clients_swept=${nicoleHeaderAfterZero.clients_swept} ` +
      `unconfirmed=${zero.rowsUnconfirmed}`,
  );
  auditWeek("after a complete sweep returned nothing for one person", afterZero);

  // AND THE SAME GUARD WHEN THE WEEK CANNOT BE READ AT ALL. The per-person rule counts
  // her stored rows, and a failed read counts them as zero, which is the one value that
  // makes the guard stand down. An unreadable week cannot prove her book is empty, so the
  // unknown has to resolve the same way every other unknown in this function does: leave
  // her week alone. Without this, a select timeout on the one sweep where her name also
  // stopped resolving writes clients_swept=0 over a book nobody could see.
  const blindZeroDb = new FakeDb();
  await persistSnapshot(buildSnapshot({ ...offSheetOnly, capturedAt: "2026-08-13T09:00:00.000Z" }), { db: blindZeroDb });
  const beforeBlindZero = stateOf(blindZeroDb);
  blindZeroDb.faults.failSelect = "57014: statement timeout";
  const blindZero = await persistSnapshot(noneOfHers, { db: blindZeroDb });
  blindZeroDb.faults.failSelect = undefined;
  const afterBlindZero = stateOf(blindZeroDb);
  assertNothingLost("a complete sweep that emitted nothing for her AND could not read the week", beforeBlindZero, afterBlindZero, blindZeroDb);
  check(
    "an UNREADABLE week cannot prove her book is empty either: no zeroed header is written over it",
    !afterBlindZero.weeks.some((h) => h.person_email === NICOLE && h.clients_swept === 0) &&
      eq(canonical(rowsOf(afterBlindZero, NICOLE)), canonical(rowsOf(beforeBlindZero, NICOLE))) &&
      blindZero.personWeeksPreserved >= 1,
    `her header clients_swept=${j(afterBlindZero.weeks.filter((h) => h.person_email === NICOLE).map((h) => h.clients_swept))} ` +
      `preserved=${blindZero.personWeeksPreserved} unconfirmed=${j(blindZero.rowsUnconfirmed)}`,
  );

  // ── 8. THE HEADER FOLLOWS ITS ROWS ───────────────────────────────────────────────
  //
  // DEFECT 4. The client-row upsert is rejected on its own - PGRST204 for a column
  // PostgREST has never heard of, which is the half-pasted-migration case this project is
  // actually in - and the header write used to run unconditionally afterwards, storing
  // clients_swept=3 stamped 14:30 over two client rows captured at 09:00. band.ts
  // consumes that header verbatim.
  const upsertFailDb = new FakeDb();
  await persistSnapshot(sweep1, { db: upsertFailDb });
  const beforeUpsertFail = stateOf(upsertFailDb);
  upsertFailDb.faults.failUpsert = {
    table: CLIENT_WEEKS,
    message: `PGRST204: Could not find the 'last_confirmed_at' column of '${CLIENT_WEEKS}' in the schema cache`,
  };
  const upsertFail = await persistSnapshot(sweep2, { db: upsertFailDb });
  const afterUpsertFail = stateOf(upsertFailDb);
  assertNothingLost("a sweep whose client rows were rejected", beforeUpsertFail, afterUpsertFail, upsertFailDb);
  check(
    "a sweep that could not write its client rows WITHHOLDS ITS HEADERS TOO, rather than stamping a book it did not store",
    upsertFail.errors.some((e) => e.includes("PGRST204")) &&
      upsertFail.rowsWritten === 0 &&
      upsertFail.personWeeksWritten === 0 &&
      upsertFail.personWeeksPreserved === upsertFail.personWeeksAttempted,
    `rows=${upsertFail.rowsWritten} headers=${upsertFail.personWeeksWritten}/${upsertFail.personWeeksAttempted} ` +
      `preserved=${upsertFail.personWeeksPreserved} errors=${j(upsertFail.errors)}`,
  );
  check(
    "so the week keeps ONE provenance: no header from this sweep is sitting over the last one's rows",
    eq(canonical(afterUpsertFail.weeks), canonical(beforeUpsertFail.weeks)) &&
      reconciliationFailures(afterUpsertFail).length === 0,
    `reconciliation=${j(reconciliationFailures(afterUpsertFail))}`,
  );
  // THE MUTATION TEST, PERMANENTLY IN THE FILE. The defect is reconstructed by hand: the
  // header sweep 2 would have written is upserted on its own, exactly as the ungated code
  // did, and the reconciliation predicate is REQUIRED to report it. An invariant that
  // cannot fail is not an invariant, and this one used to be reported as a NOTE on the
  // grounds that asserting it would go red when somebody fixed it - which is an argument
  // for asserting the correct behaviour, not for not asserting.
  const splitDb = new FakeDb();
  await persistSnapshot(sweep1, { db: splitDb });
  const sweep2Header = mustFind("sweep 2's header for Nicole", sweep2.personWeeks.find((p) => p.person_email === NICOLE));
  await splitDb.from(PERSON_WEEKS).upsert([sweep2Header as unknown as Stored], { onConflict: UNIQUE[PERSON_WEEKS].join(",") });
  const splitRecon = reconciliationFailures(stateOf(splitDb));
  check(
    "MUTATION: a header written over an older sweep's rows IS caught by the reconciliation invariant",
    splitRecon.some((f) => f.startsWith(NICOLE)),
    j(splitRecon),
  );

  // ── 9. SCOPE, in both directions ─────────────────────────────────────────────────
  const priorWeekDb = new FakeDb();
  await persistSnapshot(sweep1, { db: priorWeekDb });
  const lastWeek = { ...afterSweep1, week_start: "2026-08-03" } as unknown as Stored;
  priorWeekDb.seed(CLIENT_WEEKS, lastWeek);
  const beforeScoped = stateOf(priorWeekDb);
  await persistSnapshot(sweep2, { db: priorWeekDb });
  const afterScoped = stateOf(priorWeekDb);
  assertNothingLost("a write into a week that has a predecessor", beforeScoped, afterScoped, priorWeekDb);
  check(
    "last week's row for the same person and client is untouched, and this week's write did not reach it",
    eq(
      canonical(beforeScoped.rows.filter((r) => r.week_start === "2026-08-03")),
      canonical(afterScoped.rows.filter((r) => r.week_start === "2026-08-03")),
    ),
    `weeks stored=${j([...new Set(afterScoped.rows.map((r) => r.week_start))])}`,
  );
  // SUPERSESSION IS SCOPED TO A WEEK, and it has to be said out loud because the stamps
  // are comparable across weeks and nothing in the comparison itself stops last Monday's
  // row from being buried by this Monday's. What stops it is that every query in read.ts
  // carries .eq("week_start", week), so the classifier is only ever fed one week. The
  // same row therefore reads CURRENT inside its own week and would read superseded if
  // the two weeks were pooled - which is the mistake this asserts against.
  const lastWeekRow = mustFind(
    "last week's row",
    afterScoped.rows.find((r) => r.week_start === "2026-08-03" && r.person_email === NICOLE),
  );
  const pooled = classifyRow(
    { clientKey: lastWeekRow.client_key, lastConfirmedAt: lastWeekRow.last_confirmed_at, sweepComplete: lastWeekRow.sweep_complete },
    weekConfirmations(
      afterScoped.rows.map((r) => ({ clientKey: r.client_key, lastConfirmedAt: r.last_confirmed_at, sweepComplete: r.sweep_complete })),
    ),
  );
  check(
    "supersession is scoped to the week: last week's row reads current in its own week, and only pooling them buries it",
    stateOfRow(afterScoped, lastWeekRow) === "current" && pooled === "superseded",
    `scoped=${stateOfRow(afterScoped, lastWeekRow)} pooled=${pooled}`,
  );

  // A person this sweep did not re-read is never touched, and the cost is stated.
  const departedDb = new FakeDb();
  await persistSnapshot(sweep1, { db: departedDb });
  const beforeDeparted = stateOf(departedDb);
  const withoutNicole = buildSnapshot({
    ...fixture,
    capturedAt: "2026-08-13T14:30:00.000Z",
    people: fixture.people.filter((p) => p.email.toLowerCase() !== NICOLE),
  });
  await persistSnapshot(withoutNicole, { db: departedDb });
  const departedState = stateOf(departedDb);
  assertNothingLost("a board member who left mid-week", beforeDeparted, departedState, departedDb);
  const hersInSweep1 = sweep1.rows.filter((r) => r.person_email === NICOLE).map((r) => r.client_key).sort();
  check(
    "a person this complete sweep did not re-read keeps her whole week",
    eq(rowsOf(departedState, NICOLE).map((r) => r.client_key).sort(), hersInSweep1),
    `her keys=${j(rowsOf(departedState, NICOLE).map((r) => r.client_key))}`,
  );
  auditWeek("after a board member left mid-week", departedState);
  const handedOver = rowsFor(departedState, PARADISE);
  check(
    "and the handed-over client is resolved by the READER rather than by deleting her row",
    handedOver.length === 2 &&
      handedOver.filter((r) => stateOfRow(departedState, r) === "superseded").length === 1 &&
      pageLoad(departedState, ANNA).clientCount === 2,
    `${j(handedOver.map((r) => `${r.person_email}=${stateOfRow(departedState, r)}`))}`,
  );

  // ── 10. THE SHRINK THAT USED TO DESTROY A BOOK ───────────────────────────────────
  //
  // The reported failure in its original shape: the alias table stops resolving Nicole's
  // name, so the loader skips every tenant of hers at once. Her sheet-only clients carry
  // weight from tier, properties and services rather than from open tasks, so nothing
  // re-emits them from the task side and nobody would ever have noticed them missing.
  const SHEET_ONLY = [
    "55555555-5555-4555-8555-555555555555",
    "66666666-6666-4666-8666-666666666666",
    "77777777-7777-4777-8777-777777777777",
  ];
  const bookFixture: BuildSnapshotInput = {
    ...fixture,
    clients: [
      ...fixture.clients,
      ...SHEET_ONLY.map((key, i) => ({
        client_key: key,
        tenant_id: key,
        client_name: `Sheet Only ${i + 1}`,
        person_email: NICOLE,
        active_services: 3,
        properties: 6 + i,
        tier: 2,
        business_type: "Vacation Rental",
      })),
    ],
  };
  const shrinkDb = new FakeDb();
  await persistSnapshot(buildSnapshot({ ...bookFixture, capturedAt: "2026-08-13T09:00:00.000Z" }), { db: shrinkDb });
  const beforeShrink = stateOf(shrinkDb);
  const herBook = rowsOf(beforeShrink, NICOLE);
  const herLoadBefore = pageLoad(beforeShrink, NICOLE);
  const shrunk = buildSnapshot({
    ...bookFixture,
    clients: bookFixture.clients.filter((c) => c.person_email.toLowerCase() !== NICOLE),
    capturedAt: "2026-08-13T14:30:00.000Z",
  });
  check(
    "the setup is the reported one: a COMPLETE sweep that emits 1 of her 5 stored clients",
    shrunk.personWeeks.every((p) => p.sweep_complete === true) &&
      herBook.length === 5 &&
      shrunk.rows.filter((r) => r.person_email === NICOLE).length === 1,
    `stored=${herBook.length} emitted=${shrunk.rows.filter((r) => r.person_email === NICOLE).length}`,
  );
  const shrink = await persistSnapshot(shrunk, { db: shrinkDb });
  const afterShrink = stateOf(shrinkDb);
  assertNothingLost("a complete sweep that lost most of one person's book", beforeShrink, afterShrink, shrinkDb);
  const herLoadAfter = pageLoad(afterShrink, NICOLE);
  check(
    "THE FOUR CLIENTS THE LOADER STOPPED NAMING ARE STILL STORED, with every weight input intact",
    eq(canonical(rowsOf(afterShrink, NICOLE).filter((r) => SHEET_ONLY.includes(r.client_key))), canonical(herBook.filter((r) => SHEET_ONLY.includes(r.client_key)))) &&
      shrink.rowsUnconfirmed === 4,
    `her keys=${j(rowsOf(afterShrink, NICOLE).map((r) => r.client_key).sort())} unconfirmed=${shrink.rowsUnconfirmed}`,
  );
  check(
    "so the figure band.ts would calibrate this week at is her real load, not what is left after a shrink",
    herLoadAfter.load === herLoadBefore.load && herLoadAfter.clientCount === herLoadBefore.clientCount,
    `load ${herLoadBefore.load} -> ${herLoadAfter.load} over ${herLoadAfter.clientCount} counted clients`,
  );
  check(
    "AND HER WEEK IS NOT FROZEN FOR IT: this sweep's fresh reading of the client it DID see was written",
    rowsOf(afterShrink, NICOLE).some((r) => r.last_confirmed_at === "2026-08-13T14:30:00.000Z") &&
      shrink.personWeeksWritten === shrink.personWeeksAttempted,
    `stamps=${j([...new Set(rowsOf(afterShrink, NICOLE).map((r) => r.last_confirmed_at))])} ` +
      `headers=${shrink.personWeeksWritten}/${shrink.personWeeksAttempted}`,
  );
  check(
    "and the four unconfirmed rows are visibly stale rather than quietly current",
    herLoadAfter.stale === 4 && rowsOf(afterShrink, NICOLE).filter((r) => stateOfRow(afterShrink, r) === "current").length === 1,
    `stale=${herLoadAfter.stale} current=${rowsOf(afterShrink, NICOLE).filter((r) => stateOfRow(afterShrink, r) === "current").length}`,
  );
  auditWeek("after a complete sweep lost part of one person's book", afterShrink);

  // ── 11. THE COUNTERS EXIST TO BE READ ────────────────────────────────────────────
  //
  // DEFECT 5. rowsRetracted and rowsRetractionSkipped were read by NOTHING outside this
  // file, so a sweep that deleted three client weeks printed the same log line as a
  // healthy one and stamped the ledger 'succeeded'. The replacements are asserted here to
  // be non-trivial, and netlify/functions/capacity-sweep-bg-background.mts prints both
  // and writes both to capacity_sweeps (migration 00090).
  check(
    "the counters that survive actually vary with what happened, so a log line built from them says something",
    r2.rowsUnconfirmed === 1 &&
      strip.rowsAttributeless === 1 &&
      shrink.rowsUnconfirmed === 4 &&
      virgin.rowsUnconfirmed === 0 &&
      blindWipe.rowsUnconfirmed === null,
    `reassignment=${r2.rowsUnconfirmed} stripped=${strip.rowsAttributeless} shrink=${shrink.rowsUnconfirmed} ` +
      `clean=${virgin.rowsUnconfirmed} unreadable=${j(blindWipe.rowsUnconfirmed)}`,
  );

  // ── 12. NOTHING IN THIS WHOLE FILE DELETED ANYTHING ──────────────────────────────
  //
  // Every FakeDb in section K, in one assertion. The fake still OFFERS delete() - the
  // capability is removed from SnapshotTable, and a type proves nothing about a
  // structural cast - so this is the runtime half of the no-deletion rule.
  const everyDb = [
    reassignDb, boardDb, vanishDb, strippedDb, bypassDb, dirtyDb, wipeDb, virginDb,
    blindWipeDb, zeroDb, blindZeroDb, upsertFailDb, splitDb, priorWeekDb, departedDb,
    shrinkDb, db, freshDb, collisionDb, emptyWeekDb,
  ];
  const anyDeletes = everyDb.flatMap((d) => d.deleteCalls);
  check(
    "NOT ONE DELETE, across every database this file drove, through every failure mode it injected",
    anyDeletes.length === 0,
    anyDeletes.length ? j(anyDeletes) : `${everyDb.length} databases, 0 delete calls`,
  );

  // ==========================================================================
  console.log("");
  console.log("=".repeat(80));
  console.log("L. THE REMAPPED ROW: ONE CLIENT UNDER TWO KEYS IS COUNTED ONCE");
  console.log("=".repeat(80));
  //
  // The defect this section exists to keep dead, measured live on 13 Aug 2026:
  // the sweep writes `asana:<gid>` for a board the client map cannot name; the map
  // is run by hand, so the next sweep writes that same client under its TENANT key;
  // nothing deletes rows, so both stood in the same person's week. classifyRow
  // called the older one "stale", which means COUNTED at its last known value, so
  // the client was counted twice. All seven of Makenna's stale rows were duplicates
  // of clients already in her own book: load read 40.8 against a ceiling of 38 and
  // the board said "Over, do not add" about somebody whose real load was 33.8.
  // Alicia and Charlotte were the same. Three of six verdicts were wrong.
  {
    const T0 = "2026-08-13T15:32:00.000Z"; // before the client map ran
    const T1 = "2026-08-13T20:39:00.000Z"; // after it ran, same week
    const GID = "1211495151079859";
    const TENANT = "1b8807d6-2047-4453-be7c-c1e836e8df31";

    const row = (clientKey: string, at: string) => ({
      clientKey,
      lastConfirmedAt: at,
      sweepComplete: true,
    });
    // Both rows, as they really sit in capacity_client_weeks after the map runs.
    const bothRows = [row(`asana:${GID}`, T0), row(TENANT, T1)];
    const remap = new Map([[`asana:${GID}`, TENANT]]);

    const withMap = weekConfirmations(bothRows, remap);
    const withoutMap = weekConfirmations(bothRows);

    check(
      "the old asana: row is REMAPPED, not stale, when its board now maps to a key confirmed later",
      classifyRow(row(`asana:${GID}`, T0), withMap) === "remapped",
      classifyRow(row(`asana:${GID}`, T0), withMap),
    );
    check(
      "and REMAPPED does not count toward load, so the client is counted once",
      countsTowardLoad("remapped") === false && countsTowardLoad("current") === true,
    );
    check(
      "the tenant row it was remapped to is untouched and still counts",
      classifyRow(row(TENANT, T1), withMap) === "current" && countsTowardLoad("current"),
      classifyRow(row(TENANT, T1), withMap),
    );
    check(
      "THE DEFECT REPRODUCES with no remap: the same row reads stale, which is counted",
      classifyRow(row(`asana:${GID}`, T0), withoutMap) === "stale" && countsTowardLoad("stale"),
      `${classifyRow(row(`asana:${GID}`, T0), withoutMap)} - this is the state that double-counted every duplicate`,
    );

    // A MAPPING ALONE PROVES NOTHING. capacity_client_map holds a row for every board
    // it ever matched, including boards matched on the very first sweep, so "this key
    // maps somewhere" is true of healthy rows too. What proves a row is the old copy
    // is that the key it maps to carries a NEWER confirmation than the row itself.
    const tenantOlder = [row(`asana:${GID}`, T1), row(TENANT, T0)];
    check(
      "a mapped row whose tenant row is OLDER is not remapped - it is still the live one",
      classifyRow(row(`asana:${GID}`, T1), weekConfirmations(tenantOlder, remap)) !== "remapped",
      classifyRow(row(`asana:${GID}`, T1), weekConfirmations(tenantOlder, remap)),
    );
    const aloneRows = [row(`asana:${GID}`, T0)];
    check(
      "a mapped row with NO tenant row in the week at all is not remapped",
      classifyRow(row(`asana:${GID}`, T0), weekConfirmations(aloneRows, remap)) !== "remapped",
      classifyRow(row(`asana:${GID}`, T0), weekConfirmations(aloneRows, remap)),
    );
    // The unreadable-map path: loadClientWeeks soft-fails to an empty remap, and an
    // empty remap must leave every classification exactly as it was before this
    // change. Overstated load is the direction PLAN 8c chooses everywhere else.
    check(
      "an EMPTY remap changes no classification - the degraded path is the old behaviour",
      classifyRow(row(`asana:${GID}`, T0), weekConfirmations(bothRows, new Map())) ===
        classifyRow(row(`asana:${GID}`, T0), withoutMap),
    );
    // Supersession outranks remapping: a client that genuinely changed hands must keep
    // saying so, because "moved to another manager" and "duplicate" are different
    // sentences to the person reading the book.
    const handedOver = [row(`asana:${GID}`, T0), row(`asana:${GID}`, T1), row(TENANT, T1)];
    check(
      "a row that ALSO changed hands reads superseded, not remapped - the words differ",
      classifyRow(row(`asana:${GID}`, T0), weekConfirmations(handedOver, remap)) === "superseded",
      classifyRow(row(`asana:${GID}`, T0), weekConfirmations(handedOver, remap)),
    );
    // A map row pointing a key at itself is not a remap of anything.
    check(
      "a self-referential map entry remaps nothing",
      classifyRow(
        row(`asana:${GID}`, T0),
        weekConfirmations(bothRows, new Map([[`asana:${GID}`, `asana:${GID}`]])),
      ) !== "remapped",
    );
  }

  console.log("");
  console.log("=".repeat(80));
  console.log("J. THE LIVE ROUND TRIP, AND PROOF THAT IT CAN GO RED");
  console.log("=".repeat(80));

  // FIRST, the harness is tested on itself. Every failure path inside roundTrip() used
  // to print SKIP and return, so a wrong column type, a CHECK violation or an onConflict
  // that matched no unique constraint would all have left the script printing
  // "N passed, 0 failed" and exiting 0. A green run after the migration is pasted would
  // then have proved exactly as much as a green run before it: nothing.
  //
  // So the same function is run against four in-memory databases that behave like
  // PostgREST. One is healthy and must record no failure - without that arm, an
  // always-red roundTrip would satisfy the other three. Three are faulted, one per
  // failure path, and each must record one.
  const faultCases: Array<{ name: string; db: LiveDb; expectFailure: boolean }> = [
    { name: "a healthy database records no failure", db: new FakeLiveDb({}), expectFailure: false },
    { name: "a rejected write is REPORTED, not skipped", db: new FakeLiveDb({ failUpsert: "42703: column \"service_names\" does not exist" }), expectFailure: true },
    { name: "a failed read-back is REPORTED, not skipped", db: new FakeLiveDb({ failRead: "PGRST116: no rows returned" }), expectFailure: true },
    { name: "a row that comes back WRONG is REPORTED", db: new FakeLiveDb({ mutate: (r) => ({ ...r, open_tasks: 99 }) }), expectFailure: true },
  ];
  for (const c of faultCases) {
    const recorded: Array<{ name: string; ok: boolean; detail: string }> = [];
    await roundTrip(c.db, (name, ok, detail = "") => recorded.push({ name, ok, detail }));
    const reds = recorded.filter((r) => !r.ok);
    check(
      c.name,
      c.expectFailure ? reds.length > 0 : reds.length === 0 && recorded.length > 0,
      `${recorded.length} assertions, ${reds.length} red${reds.length ? `: ${reds[0].name} - ${reds[0].detail.slice(0, 120)}` : ""}`,
    );
  }

  // THEN the real thing, when there is a real database to talk to.
  const haveCreds = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (haveCreds) {
    const { getOpsDb } = await import("../src/lib/supabase/ops-service");
    await roundTrip(getOpsDb() as unknown as LiveDb, check, "LIVE: ");
  } else if (process.env.CAPACITY_LIVE === "1") {
    // Asked for explicitly and not delivered. That is a failure, not a skip.
    check("LIVE: CAPACITY_LIVE=1 was set, so the live round trip must run", false, "no NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in the environment");
  } else {
    console.log("NOTE  the live arm did not run: no Supabase credentials in the environment.");
    console.log("      It asserts nothing here and is counted as nothing. To demand it:");
    console.log("        npx tsx --env-file=.env scripts/capacity-snapshot-proof.ts");
    console.log("      The four cases above still ran, so the round trip is known to go red when it should.");
  }

  console.log("");
  console.log("=".repeat(80));
  console.log(`${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(`  FAILED: ${f}`);
    process.exit(1);
  }
})();
