// End-to-end proof of the capacity SEAM: fixture Asana data -> the real sweep parser
// -> the real writers -> storage that enforces the real migrations -> the real
// reader -> the numbers on the page.
//
//   npx tsx scripts/capacity-e2e.ts
//
// EXITS NON-ZERO ON ANY FAILURE. There is no SKIP in this file and that is deliberate:
// the previous live round trip in scripts/capacity-snapshot-proof.ts logs
// "SKIP  live round trip - ..." on every one of its failure paths and still exits 0, so
// a reviewer running it in CI would have seen green while the migration was unpasted,
// the tables were missing and the reader was querying columns that did not exist. A
// proof that reports success when it proved nothing is worse than no proof.
//
// ── WHAT MAKES THIS DIFFERENT FROM THE OTHER THREE SCRIPTS ────────────────────────
// capacity-snapshot-proof.ts, capacity-spec-suite.ts and capacity-calibration-proof.ts
// each exercise ONE module against a fake of its neighbour. Every one of them was
// green while the three failures this file exists to catch were live, because the
// failures were all in the JOINS: a table name that meant two grains, three tables
// with no migration, and a writer with no caller. A module tested against a fake of
// its neighbour cannot see any of that.
//
// So this runs the actual chain and nothing in it is stubbed except Asana itself:
//
//   fixture Asana task JSON
//     -> mapAsanaTask()               the real parser, extracted from the sweep loop
//     -> aggregatePeople()            the real aggregation
//     -> persistSweep()               the real live writer
//     -> loadCapacityInputs()         the real platform reader
//     -> buildSnapshotInputFromSweep()the real bridge (this had no caller at all)
//     -> buildSnapshot()              the real pure builder
//     -> persistSnapshot()            the real weekly writer
//     -> loadFleet() / loadPerson()   the real reader, over supabase-js
//
// ── THE STORAGE IS A REAL HTTP SERVER, NOT A FAKE CLIENT ──────────────────────────
// A fake supabase client would let the writer and the reader agree with each other
// about a schema neither of them checks, which is precisely the bug. Instead this
// starts a minimal PostgREST over Node's http, points NEXT_PUBLIC_SUPABASE_URL at it,
// and lets the REAL @supabase/supabase-js talk to it. So the URL building, the filter
// encoding, the Prefer headers, the upsert-on-conflict semantics and the PostgREST
// error shapes are all exercised rather than imagined.
//
// AND ITS COLUMN SET IS PARSED OUT OF THE MIGRATION FILES. Not restated here. Writing
// a column the migration does not define returns the same PGRST204 production would
// return, and selecting one returns 42703. That is failure 1 of 3 reproduced as a
// test: if somebody reintroduces load_points into read.ts, this goes red. Delete a
// column from 00085 and this goes red too, which is the only way a schema document
// stays true.
//
// Production was probed directly on 13 Aug 2026 with the service role key and holds
// NONE of these tables yet, so a live round trip is not available to be run. This is
// the strongest proof that exists today, and it is honest about being an in-process
// Postgres stand-in rather than Postgres.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

// ── FIXTURE DATES ARE DERIVED, NOT FIXED (17 Aug 2026) ─────────────────────────
// This file was written in the ISO week of 2026-08-10 with that week's dates spelled
// out literally, and one stamp in the pipeline under test is the REAL clock: the cron
// ledger row (see the note where the cron is invoked). The morning the calendar left
// that ISO week, the cron's rows landed in the new week, latestWeekStart() followed
// them, and the reader rendered an empty week: 17 assertions red on a pristine
// checkout, with not one line of code at fault. The dates were always relative in
// intent ("the Monday of that ISO week", "eight days back from RUN_NOW"), so they are
// now relative in fact: every 2026-08-XX literal below is shifted by whole weeks to
// land in the CURRENT ISO week, which preserves every weekday, every gap and every
// age-bound relationship the fixtures encode.
function mondayOfUtc(d: Date): number {
  const day = d.getUTCDay(); // 0 Sun .. 6 Sat; ISO Monday start
  const back = day === 0 ? 6 : day - 1;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back);
}
const FIXTURE_MONDAY = Date.UTC(2026, 7, 10); // the week the literals were written in
// THE CURRENT WEEK AS THE CRON RECKONS IT: by the New York calendar day (nyToday in
// asana.ts, then isoWeekStart), never by UTC's. Between 20:00 New York on a Sunday and
// midnight, UTC is already Monday; this line used `new Date()` directly and in that
// window put every fixture literal one week ahead of the tokenless cron run below,
// which writes the week nyToday is in. The store then held two weeks, the reads
// picked the cron's empty one, and five assertions went red at 20:30 New York on
// Sunday 6 Sep 2026 with nothing in the code under test at fault. Noon UTC of the New
// York day, so mondayOfUtc's UTC arithmetic lands on the New York week.
const NY_TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const WEEK_SHIFT_MS = mondayOfUtc(new Date(`${NY_TODAY}T12:00:00Z`)) - FIXTURE_MONDAY;
function shifted(iso: string): string {
  const dateOnly = !iso.includes("T");
  const t = Date.parse(dateOnly ? `${iso}T00:00:00.000Z` : iso) + WEEK_SHIFT_MS;
  const out = new Date(t).toISOString();
  return dateOnly ? out.slice(0, 10) : out;
}

const REPO = join(__dirname, "..");
const MIGRATIONS = join(REPO, "supabase", "migrations");

// ══════════════════════════════════════════════════════════════════════════════════
// 1. Assertions. Loud, counted, and fatal.
// ══════════════════════════════════════════════════════════════════════════════════

let passed = 0;
const failures: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` - ${detail}` : ""}`);
  } else {
    failures.push(name);
    console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(name, a === b, a === b ? `${a}` : `got ${a}, expected ${b}`);
}

/**
 * @types/node declares NODE_ENV readonly, and read.ts branches on it: a structural
 * fault throws in development and degrades in production, and both arms have to be
 * proven. Written through the index signature rather than the declared property, which
 * is the assignment Node actually performs.
 */
function setNodeEnv(value: "development" | "production"): void {
  (process.env as Record<string, string>)["NODE_ENV"] = value;
}

/** For a step whose failure makes every later assertion meaningless. */
function fatal(message: string): never {
  console.error(`\nFATAL  ${message}`);
  console.error(`\n${passed} passed, ${failures.length + 1} failed`);
  process.exit(1);
}

// ══════════════════════════════════════════════════════════════════════════════════
// 2. The schema, parsed out of the migration files.
// ══════════════════════════════════════════════════════════════════════════════════

type TableSchema = { columns: Set<string>; unique: string[][] };

const SQL_KEYWORDS = new Set([
  "constraint", "unique", "primary", "check", "foreign", "references", "create", "alter", "do", "begin", "end",
]);

/**
 * Column names and unique keys for every `create table` in the capacity migrations.
 *
 * Deliberately a small hand-rolled parser rather than a SQL library. It only has to
 * understand the subset these files use, and a dependency that understood all of SQL
 * would still have to be told which columns are the unique key. It fails loudly on a
 * table it cannot parse, so it can never silently produce an empty column set - which
 * would make every write pass and prove nothing.
 */
function parseMigrations(): Map<string, TableSchema> {
  const out = new Map<string, TableSchema>();
  // Numbered 00085 and up. Compared as a NUMBER rather than by a prefix pattern: the
  // files are five digits wide today and a `^00(8[5-9])` style filter silently matches
  // nothing the moment that changes, which is a test that passes by finding no work.
  const files = readdirSync(MIGRATIONS)
    .filter((f) => {
      const n = /^(\d+)_/.exec(f);
      return f.endsWith(".sql") && n !== null && Number(n[1]) >= 85;
    })
    .sort();
  if (files.length === 0) fatal(`no capacity migrations found in ${MIGRATIONS}`);

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), "utf8");
    // Strip line comments, but not inside the string literals these files use
    // ('{}'::jsonb and so on). None of those contain "--", checked.
    const clean = sql
      .split("\n")
      .map((line) => {
        const i = line.indexOf("--");
        return i === -1 ? line : line.slice(0, i);
      })
      .join("\n");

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
        else if (/\bunique\b/i.test(line)) unique.push([name[1]]);
      }
      // A multi-line unique constraint, e.g. `constraint x_key\n  unique (a, b)`.
      const standalone = /constraint\s+[a-z_0-9]+\s*\n?\s*unique\s*\(([^)]*)\)/gi;
      let u2: RegExpExecArray | null;
      while ((u2 = standalone.exec(body)) !== null) {
        const cols = u2[1].split(",").map((c) => c.trim());
        if (!unique.some((k) => k.join(",") === cols.join(","))) unique.push(cols);
      }

      if (columns.size === 0) fatal(`parsed zero columns for ${table} in ${file}; the parser is broken`);
      out.set(table, { columns, unique });
    }

    const add = /alter table\s+([a-z_][a-z0-9_]*)\s+add column if not exists\s+([a-z_][a-z0-9_]*)/gi;
    while ((m = add.exec(clean)) !== null) {
      const t = out.get(m[1]);
      if (t) t.columns.add(m[2]);
    }
  }
  return out;
}

/**
 * The platform tables the sweep bridge reads. NOT parsed, because their migrations
 * predate this work and several are spread over a dozen files.
 *
 * Every column list here was READ OFF PRODUCTION on 13 Aug 2026 by selecting one row
 * through PostgREST with the service role key, so it is a measurement rather than a
 * guess. `tenants` genuinely does NOT have business_tier, business_tier_raw or
 * business_type today - migration 00084 is unapplied - and that is reproduced here on
 * purpose, because it is what makes the loader's wide-then-narrow fallback get
 * exercised instead of being dead code nobody has run.
 */
const PLATFORM_SCHEMA: Record<string, string[]> = {
  tenants: [
    "id", "agency_id", "name", "slug", "account_manager", "marketing_assistant", "is_active",
    "email_sheet_client", "performance_sheet_gid", "pms_included_property_ids", "pms_property_filter",
    "settings", "system_prompt", "created_at", "updated_at",
  ],
  pms_connections: ["id", "tenant_id", "provider", "is_active", "sync_status", "last_sync_at", "last_error", "credentials", "created_at"],
  ghl_connections: ["id", "tenant_id", "location_id", "location_name", "is_active", "access_token", "created_at", "updated_at"],
  meta_client_assignments: ["id", "tenant_id", "ad_account_id", "account_name", "pixel_id", "is_active", "created_at"],
  pms_properties: ["id", "tenant_id", "connection_id", "external_id", "name", "is_active", "bedrooms", "bathrooms", "base_price", "synced_at"],
};

// ══════════════════════════════════════════════════════════════════════════════════
// 3. A minimal PostgREST over http, enforcing that schema.
// ══════════════════════════════════════════════════════════════════════════════════

type Row = Record<string, unknown>;

const OPERATORS = ["eq", "neq", "lt", "lte", "gt", "gte", "is", "in"] as const;

function pgError(res: ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ code, details: null, hint: null, message }));
}

function coerce(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  return raw;
}

/** PostgREST compares dates and text with the same operators; string compare is
 *  correct for the ISO forms every column here uses. */
function compare(op: string, a: unknown, b: unknown): boolean {
  if (op === "eq") return String(a) === String(b) || a === b;
  if (op === "neq") return !(String(a) === String(b) || a === b);
  if (op === "is") return a === b || (b === null && (a === null || a === undefined));
  if (op === "in") {
    // supabase-js encodes .in("c", [x, y]) as `c=in.(x,y)`, quoting only values
    // that contain a comma or a bracket.
    //
    // THIS WAS MISSING, AND ITS ABSENCE WAS SILENT. An unrecognised operator hit
    // the `continue` in the filter loop and the whole clause was dropped, so
    // every prune DELETE degraded from "these two task ids, and only if stale"
    // to "everything stale". Nothing failed, because the prune paths were never
    // reached with a non-empty table. Reintroducing the drop makes the retention
    // assertions below go red, which is the point: the harness has to be able to
    // tell a prune that deleted the right two rows from one that emptied the
    // table.
    const inner = String(b).replace(/^\(/, "").replace(/\)$/, "");
    if (inner.trim() === "") return false; // PostgREST's in.() matches nothing
    return inner
      .split(",")
      .map((s) => s.trim().replace(/^"(.*)"$/, "$1"))
      .includes(String(a));
  }
  const x = String(a ?? "");
  const y = String(b ?? "");
  if (op === "lt") return x < y;
  if (op === "lte") return x <= y;
  if (op === "gt") return x > y;
  if (op === "gte") return x >= y;
  return false;
}

type Store = Map<string, Row[]>;

// ── 00087's CHECK constraints, enforced ───────────────────────────────────────────
//
// The column set is parsed out of the migrations; the constraints are not, because a
// hand-rolled parser that understood `check (overdue + due_today + ... = open_tasks)`
// would be a SQL expression evaluator. They are transcribed instead, and the four
// probes in section 9 prove each one actually bites - a constraint this harness does
// not enforce is a constraint production discovers, and until now every one of them
// was unexercised: the fake validated column existence only.
type Check = { name: string; ok: (r: Row) => boolean };

/** Postgres reads a missing column as its DEFAULT, and every count here defaults to 0. */
const num = (v: unknown): number => (v === undefined || v === null ? 0 : Number(v));
const lowerOk = (v: unknown): boolean =>
  v === undefined || v === null || String(v) === String(v).toLowerCase();

const CHECKS: Record<string, Check[]> = {
  capacity_sweeps: [
    {
      name: "capacity_sweeps_status_known",
      ok: (r) =>
        r.status === undefined || ["running", "succeeded", "partial", "failed"].includes(String(r.status)),
    },
    {
      // The exact state PLAN 8a forbids: a partial read presented as a complete one.
      name: "capacity_sweeps_succeeded_is_complete",
      ok: (r) => String(r.status ?? "running") !== "succeeded" || r.truncated !== true,
    },
  ],
  capacity_tasks: [
    {
      name: "capacity_tasks_kind_known",
      ok: (r) =>
        r.kind === undefined ||
        r.kind === null ||
        ["overdue", "due_today", "due_soon", "due_later", "no_due_date"].includes(String(r.kind)),
    },
    { name: "capacity_tasks_email_lower", ok: (r) => lowerOk(r.assignee_email) },
    {
      name: "capacity_tasks_estimate_stamped",
      ok: (r) =>
        r.estimated_minutes === undefined ||
        r.estimated_minutes === null ||
        (r.estimate_read_at !== undefined && r.estimate_read_at !== null),
    },
  ],
  capacity_person_load: [
    { name: "capacity_person_load_email_lower", ok: (r) => lowerOk(r.assignee_email) },
    {
      name: "capacity_person_load_buckets_partition",
      ok: (r) => {
        const open = num(r.open_tasks);
        const buckets = [r.overdue, r.due_today, r.due_soon, r.due_later, r.no_due_date].map(num);
        const withEstimate = num(r.with_estimate);
        return (
          open >= 0 &&
          buckets.every((b) => b >= 0) &&
          buckets.reduce((a, b) => a + b, 0) === open &&
          withEstimate >= 0 &&
          withEstimate <= open
        );
      },
    },
  ],
};

/** The name of the first constraint this row violates, or null. */
function violatedCheck(table: string, row: Row): string | null {
  for (const c of CHECKS[table] ?? []) if (!c.ok(row)) return c.name;
  return null;
}

function startPostgrest(schema: Map<string, TableSchema>, store: Store) {
  const known = (table: string): { columns: Set<string>; unique: string[][] } | null => {
    const parsed = schema.get(table);
    if (parsed) return parsed;
    const platform = PLATFORM_SCHEMA[table];
    return platform ? { columns: new Set(platform), unique: [["id"]] } : null;
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    // ── THE ONE RPC: capacity_remember_due_dates (00097) ──────────────────────────
    // The SQL function's four rules, restated: a new gid is inserted with the date
    // it carries; an existing gid keeps its first date, except that a null one is
    // filled the first time the task carries a date; duplicates inside one call
    // collapse to the first; the move counters are diagnostics. Returns
    // {task_gid, first_due_date, moves} per row, the shape rememberDueDates parses.
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/capacity_remember_due_dates") {
      let rawArgs = "";
      req.on("data", (c) => (rawArgs += c));
      req.on("end", () => {
        let args: { p_rows?: Array<{ task_gid?: unknown; due_date?: unknown }>; p_sweep_id?: unknown; p_seen_at?: unknown };
        try {
          args = JSON.parse(rawArgs || "{}");
        } catch {
          return pgError(res, 400, "PGRST102", "failed to parse the request body as JSON");
        }
        if (!Array.isArray(args.p_rows)) return pgError(res, 400, "HG001", "p_rows must be a JSON array of {task_gid, due_date}");
        const ledger = store.get("capacity_task_due_dates") ?? [];
        const seen = new Set<string>();
        const out: Row[] = [];
        for (const r of args.p_rows) {
          const gid = typeof r.task_gid === "string" ? r.task_gid : "";
          if (!gid || seen.has(gid)) continue;
          seen.add(gid);
          const due = typeof r.due_date === "string" ? r.due_date : null;
          const i = ledger.findIndex((x) => x.task_gid === gid);
          if (i === -1) {
            const row: Row = {
              task_gid: gid, first_due_date: due, first_seen_at: args.p_seen_at ?? null, first_seen_sweep: args.p_sweep_id ?? null,
              last_due_date: due, last_seen_at: args.p_seen_at ?? null, moves: 0, moved_later: 0,
            };
            ledger.push(row);
            out.push({ task_gid: gid, first_due_date: due, moves: 0 });
            continue;
          }
          const x = ledger[i];
          const last = typeof x.last_due_date === "string" ? x.last_due_date : null;
          x.first_due_date = x.first_due_date ?? due;
          x.moves = Number(x.moves ?? 0) + (last !== due ? 1 : 0);
          x.moved_later = Number(x.moved_later ?? 0) + (last !== null && due !== null && due > last ? 1 : 0);
          x.last_due_date = due;
          x.last_seen_at = args.p_seen_at ?? null;
          out.push({ task_gid: gid, first_due_date: x.first_due_date, moves: x.moves });
        }
        store.set("capacity_task_due_dates", ledger);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
      });
      return;
    }

    const table = url.pathname.replace(/^\/rest\/v1\//, "");
    const meta = known(table);
    if (!meta) {
      // Exactly what production returned when probed for these tables today.
      return pgError(res, 404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
    }
    const rows = store.get(table) ?? [];

    // ── filters ──────────────────────────────────────────────────────────────
    const filters: Array<{ column: string; op: string; value: unknown }> = [];
    let selectCols: string[] | null = null;
    let orderBy: { column: string; desc: boolean } | null = null;
    let limit: number | null = null;
    let onConflict: string[] | null = null;

    for (const [key, value] of url.searchParams) {
      if (key === "select") {
        selectCols = value.split(",").map((c) => c.trim()).filter(Boolean);
        continue;
      }
      if (key === "order") {
        const [column, dir] = value.split(".");
        orderBy = { column, desc: (dir ?? "asc").startsWith("desc") };
        continue;
      }
      if (key === "limit") {
        limit = Number(value);
        continue;
      }
      if (key === "on_conflict") {
        onConflict = value.split(",").map((c) => c.trim());
        continue;
      }
      // PostgREST's own reserved query parameters. `columns` in particular is sent by
      // supabase-js on every insert and upsert to declare the payload's key set, and
      // treating it as a filter makes every write fail with "column x.columns does not
      // exist" - which is a very convincing wrong answer.
      if (key === "offset" || key === "columns" || key === "and" || key === "or") continue;
      const dot = value.indexOf(".");
      const op = dot === -1 ? "eq" : value.slice(0, dot);
      if (!(OPERATORS as readonly string[]).includes(op)) continue;
      filters.push({ column: key, op, value: coerce(dot === -1 ? value : value.slice(dot + 1)) });
    }

    for (const col of [...(selectCols ?? []), ...filters.map((f) => f.column), ...(orderBy ? [orderBy.column] : [])]) {
      if (col === "*" || col === "count") continue;
      if (!meta.columns.has(col)) {
        return pgError(res, 400, "42703", `column ${table}.${col} does not exist`);
      }
    }

    const match = (r: Row) => filters.every((f) => compare(f.op, r[f.column], f.value));

    if (req.method === "GET" || req.method === "HEAD") {
      let found = rows.filter(match);
      if (orderBy) {
        const { column, desc } = orderBy;
        found = [...found].sort((a, b) => {
          const x = String(a[column] ?? "");
          const y = String(b[column] ?? "");
          return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1);
        });
      }
      if (limit !== null) found = found.slice(0, limit);
      const projected = selectCols
        ? found.map((r) => Object.fromEntries(selectCols!.map((c) => [c, r[c] ?? null])))
        : found;
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (String(req.headers["prefer"] ?? "").includes("count=exact")) {
        headers["content-range"] = `0-${Math.max(0, projected.length - 1)}/${rows.filter(match).length}`;
      }
      res.writeHead(200, headers);
      return res.end(req.method === "HEAD" ? "" : JSON.stringify(projected));
    }

    if (req.method === "DELETE") {
      const kept: Row[] = [];
      const removed: Row[] = [];
      for (const r of rows) (match(r) ? removed : kept).push(r);
      store.set(table, kept);
      res.writeHead(200, { "content-type": "application/json" });
      const body = selectCols ? removed.map((r) => Object.fromEntries(selectCols!.map((c) => [c, r[c] ?? null]))) : removed;
      return res.end(JSON.stringify(body));
    }

    // POST (insert/upsert) and PATCH (update) both carry a body.
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: unknown;
      try {
        body = raw === "" ? [] : JSON.parse(raw);
      } catch {
        return pgError(res, 400, "PGRST102", "failed to parse the request body as JSON");
      }
      const incoming = (Array.isArray(body) ? body : [body]) as Row[];

      // THE CHECK THIS WHOLE FILE EXISTS FOR. A writer emitting a column the
      // migration does not define gets exactly what PostgREST gives it.
      for (const r of incoming) {
        for (const col of Object.keys(r)) {
          if (!meta.columns.has(col)) {
            return pgError(
              res,
              400,
              "PGRST204",
              `Could not find the '${col}' column of '${table}' in the schema cache`
            );
          }
        }
      }

      // The CHECK constraints are evaluated on the row that would RESULT, which is
      // what Postgres does: an UPDATE or an ON CONFLICT DO UPDATE has to satisfy them
      // after the merge, not before it. Checking `incoming` alone would let a PATCH
      // that sets status='succeeded' past a constraint about status and truncated
      // together - and that PATCH is exactly how persistSweep finalises a run.
      if (req.method === "PATCH") {
        const next = rows.map((r) => (match(r) ? { ...r, ...incoming[0] } : r));
        for (const r of next) {
          const bad = violatedCheck(table, r);
          if (bad) {
            return pgError(res, 400, "23514", `new row for relation "${table}" violates check constraint "${bad}"`);
          }
        }
        store.set(table, next);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end("[]");
      }

      const key = onConflict ?? meta.unique[0] ?? null;
      const next = [...rows];
      const resulting: Row[] = [];
      for (const r of incoming) {
        if (key) {
          const i = next.findIndex((existing) => key.every((c) => String(existing[c]) === String(r[c])));
          if (i >= 0) {
            next[i] = { ...next[i], ...r };
            resulting.push(next[i]);
            continue;
          }
        }
        next.push({ ...r });
        resulting.push(next[next.length - 1]);
      }
      for (const r of resulting) {
        const bad = violatedCheck(table, r);
        if (bad) {
          return pgError(res, 400, "23514", `new row for relation "${table}" violates check constraint "${bad}"`);
        }
      }
      store.set(table, next);
      res.writeHead(201, { "content-type": "application/json" });
      res.end("[]");
    });
  });

  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

// ══════════════════════════════════════════════════════════════════════════════════
// 4. The fixtures. Asana JSON exactly as the API returns it.
// ══════════════════════════════════════════════════════════════════════════════════

const TODAY = shifted("2026-08-13");
const WEEK_START = shifted("2026-08-10"); // the Monday of that ISO week
const SOON = shifted("2026-08-20");
const ESTIMATE_FIELD = "1208718077621889";

const NICOLE = "nicole@hiddengem.media";
const ANNA = "anna@hiddengem.media";
const OUTSIDER = "kyle@hiddengem.media"; // real login, deliberately not on the board

// ── The prior state the sweep runs INTO ───────────────────────────────────────────
//
// capacity_tasks, capacity_person_load and capacity_sweeps used to be seeded empty,
// which meant pruneConfirmedRows' stale query, markCarriedRowsUnconfirmed's UPDATE
// and detectSuspectSweep's baseline query each matched zero rows on the only call in
// the file. All three could be deleted outright and every assertion still passed:
// measured on 13 Aug, three separate mutants of asana-sweep.ts (the mark call
// removed, `confirmed` forced true, the shrink branch disabled) each produced
// "82 passed, 0 failed", byte-identical to the real code.
//
// A sweep never runs into an empty table in production. It runs into thirty minutes
// ago, and the interesting rows are the ones it does NOT rewrite.
const MORGAN = "morgan@hiddengem.media"; // her only work sits on a board this run cannot read
const PRIYA = "priya@hiddengem.media"; // her work was on a board read in full, and is gone
const DEPARTED = "old@hiddengem.media"; // nobody has re-confirmed her rows in over a week
/**
 * Her one task is MULTI-HOMED: one board this run read to its last page, one it
 * never listed. She exists because every other seeded prior task sits on exactly
 * one board, which makes `gids.every(readInFull)` and `gids.some(readInFull)`
 * indistinguishable across the whole suite - measured, the `.some` mutant of
 * pruneConfirmedRows ran 127 passed, 0 failed. A task is only confirmed finished
 * when EVERY board it sits on was read in full; one unseen board is enough to
 * keep it, and deleting it is the understate-load direction PLAN 8c forbids.
 */
const DANA = "dana@hiddengem.media";
/** A board the previous run read and this one does not list at all: archived, or the PAT lost access. */
const GONE_BOARD = "1400";
/** The run before this one, half an hour earlier. */
const PRIOR_SWEEP = shifted("2026-08-13T13:30:00.000Z");
/** Eight days back, past TASK_MAX_AGE_MS (7 days) measured from RUN_NOW. */
const ANCIENT = shifted("2026-08-05T13:30:00.000Z");
/** Fixed, so the age-out cutoff does not move with the wall clock. */
const RUN_NOW = new Date(shifted("2026-08-13T14:00:14.200Z"));

function priorTask(
  gid: string,
  email: string | null,
  projectGids: string[],
  sweptAt: string
): Record<string, unknown> {
  return {
    task_gid: gid,
    name: `carried ${gid}`,
    assignee_gid: null,
    assignee_email: email,
    assignee_name: email,
    due_date: shifted("2026-08-11"),
    kind: "overdue",
    task_created_at: "2026-07-01T10:00:00.000Z",
    task_modified_at: shifted("2026-08-01T10:00:00.000Z"),
    permalink_url: `https://app.asana.com/0/0/${gid}`,
    project_gids: projectGids,
    project_names: projectGids.map((g) => `board ${g}`),
    private_only: false,
    estimated_minutes: null,
    estimate_read_at: sweptAt,
    team: null,
    swept_at: sweptAt,
    sweep_id: sweptAt,
  };
}

function priorLoad(email: string, sweptAt: string, projectGids: string[]): Record<string, unknown> {
  return {
    assignee_email: email,
    assignee_name: email,
    assignee_gid: null,
    open_tasks: 1,
    overdue: 1,
    due_today: 0,
    due_soon: 0,
    due_later: 0,
    no_due_date: 0,
    overdue_share: 1,
    due_date_coverage: 1,
    with_estimate: 0,
    estimate_coverage: 0,
    estimated_minutes: 0,
    oldest_overdue_date: shifted("2026-08-11"),
    project_gids: projectGids,
    // FALSE on every carried row on purpose. This is what a complete previous run
    // leaves behind, and it is the value markCarriedRowsUnconfirmed has to change.
    truncated: false,
    swept_at: sweptAt,
    sweep_id: sweptAt,
  };
}

function priorSweep(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sweep_id: PRIOR_SWEEP,
    started_at: PRIOR_SWEEP,
    finished_at: shifted("2026-08-13T13:30:14.000Z"),
    duration_ms: 14000,
    status: "succeeded",
    truncated: false,
    truncation_reasons: [],
    projects_total: 3,
    projects_swept: 3,
    projects_failed: 0,
    projects_pagination_truncated: 0,
    asana_calls: 4,
    open_tasks: 5,
    unassigned_tasks: 1,
    tasks_with_estimate: 0,
    estimate_coverage: 0,
    assigned_open_tasks: 4,
    assigned_with_estimate: 0,
    assigned_estimate_coverage: 0,
    estimate_read_at: PRIOR_SWEEP,
    stale_rows_deleted: 0,
    ...over,
  };
}

const PROJ_PARADISE = { gid: "1100", name: "Paradise Pointe", privacy: "public_to_workspace" };
const PROJ_RIDGE = { gid: "1200", name: "Ridge and Falls", privacy: "public_to_workspace" };
const PROJ_INTERNAL = { gid: "1300", name: "Internal - Ops", privacy: "private" };

/** Raw Asana task objects, in the shape opt_fields returns them. */
function asanaTask(over: Record<string, unknown>): Record<string, unknown> {
  return {
    gid: "0",
    name: "task",
    completed: false,
    due_on: null,
    due_at: null,
    created_at: "2026-07-01T10:00:00.000Z",
    modified_at: shifted("2026-08-01T10:00:00.000Z"),
    permalink_url: "https://app.asana.com/0/0/0",
    assignee: null,
    custom_fields: [],
    ...over,
  };
}

const estimate = (minutes: number) => [{ gid: ESTIMATE_FIELD, name: "Estimated time", number_value: minutes }];
const assignee = (email: string, name: string, gid: string) => ({ gid, name, email });

const FIXTURE: Array<{ project: typeof PROJ_PARADISE; task: Record<string, unknown> }> = [
  // Nicole on Paradise Pointe: 4 open, 3 dated, 2 overdue.
  { project: PROJ_PARADISE, task: asanaTask({ gid: "1", name: "Overdue A", due_on: shifted("2026-08-01"), assignee: assignee(NICOLE, "Nicole Brown", "9001"), custom_fields: estimate(30) }) },
  { project: PROJ_PARADISE, task: asanaTask({ gid: "2", name: "Overdue B", due_on: shifted("2026-08-05"), assignee: assignee(NICOLE, "Nicole Brown", "9001") }) },
  { project: PROJ_PARADISE, task: asanaTask({ gid: "3", name: "Due later", due_on: shifted("2026-08-25"), assignee: assignee(NICOLE, "Nicole Brown", "9001") }) },
  { project: PROJ_PARADISE, task: asanaTask({ gid: "4", name: "Undated", assignee: assignee(NICOLE, "Nicole Brown", "9001") }) },
  // Nicole on an unmapped internal board: 1 open, dated, not overdue. PLAN 8c work
  // that exists is work she is doing, and it has no client.
  { project: PROJ_INTERNAL, task: asanaTask({ gid: "5", name: "Ops chore", due_on: shifted("2026-08-19"), assignee: assignee(NICOLE, "Nicole Brown", "9001") }) },
  // Anna on Ridge and Falls: 2 open, 2 dated, 0 overdue.
  { project: PROJ_RIDGE, task: asanaTask({ gid: "6", name: "Kick Off Call", due_on: shifted("2026-08-18"), assignee: assignee(ANNA, "Ananya Arora", "9002"), custom_fields: estimate(75) }) },
  { project: PROJ_RIDGE, task: asanaTask({ gid: "7", name: "Client Overview", due_on: shifted("2026-08-14"), assignee: assignee(ANNA, "Ananya Arora", "9002") }) },
  // Due the Tuesday of the capture week, still open on the Thursday: past its date
  // by the calendar, not late by the board's rule (lateness.ts). The one fixture
  // on which overdue_tasks and late_tasks differ.
  { project: PROJ_RIDGE, task: asanaTask({ gid: "11", name: "Due Tuesday", due_on: shifted("2026-08-11"), assignee: assignee(ANNA, "Ananya Arora", "9002") }) },
  // Somebody not on the capacity board. PLAN section 7: dropped from the snapshot and
  // counted, never joined by name.
  { project: PROJ_RIDGE, task: asanaTask({ gid: "8", name: "Engineering", due_on: shifted("2026-08-02"), assignee: assignee(OUTSIDER, "Kyle", "9003") }) },
  // Unassigned. Real work nobody owns; counted, never dropped.
  { project: PROJ_RIDGE, task: asanaTask({ gid: "9", name: "Nobody's" }) },
  // Completed. Not this week's load, and it must not appear anywhere.
  { project: PROJ_PARADISE, task: asanaTask({ gid: "10", name: "Done", completed: true, due_on: shifted("2026-08-02"), assignee: assignee(NICOLE, "Nicole Brown", "9001") }) },
];

const TENANT_PARADISE = "aaaaaaaa-0000-4000-8000-000000000001";
const TENANT_RIDGE = "aaaaaaaa-0000-4000-8000-000000000002";

function seed(store: Store): void {
  store.set("capacity_people", [
    { email: NICOLE, display_name: "Nicole Brown", asana_gid: "9001", sheet_aliases: ["nicole", "nicole brown"], role_title: "Account Manager", active: true, on_capacity_board: true, created_at: TODAY, updated_at: TODAY },
    // PLAN section 7's actual failure case: our records say Anna, Asana says Ananya
    // Arora. The alias is what joins them, and it joins on EMAIL either way.
    { email: ANNA, display_name: "Ananya Arora", asana_gid: "9002", sheet_aliases: ["anna", "ananya arora"], role_title: "Account Manager", active: true, on_capacity_board: true, created_at: TODAY, updated_at: TODAY },
    { email: OUTSIDER, display_name: "Kyle", asana_gid: "9003", sheet_aliases: ["kyle"], role_title: null, active: true, on_capacity_board: false, created_at: TODAY, updated_at: TODAY },
  ]);
  store.set("tenants", [
    { id: TENANT_PARADISE, name: "Paradise Pointe", slug: "paradise-pointe", account_manager: "Nicole", marketing_assistant: null, is_active: true },
    { id: TENANT_RIDGE, name: "Ridge and Falls", slug: "ridge-and-falls", account_manager: "Anna", marketing_assistant: null, is_active: true },
  ]);
  store.set("pms_connections", [{ id: "p1", tenant_id: TENANT_PARADISE, provider: "hostfully", is_active: true }]);
  store.set("ghl_connections", [{ id: "g1", tenant_id: TENANT_PARADISE, location_id: "loc", is_active: true }]);
  store.set("meta_client_assignments", [{ id: "m1", tenant_id: TENANT_RIDGE, ad_account_id: "act_1", is_active: true }]);
  store.set("pms_properties", [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `prop${i}`, tenant_id: TENANT_PARADISE, is_active: true })),
    { id: "propR", tenant_id: TENANT_RIDGE, is_active: true },
  ]);
  // Two of the three boards map to a client. The third does not, on purpose.
  store.set("capacity_client_map", [
    { asana_project_gid: PROJ_PARADISE.gid, tenant_id: TENANT_PARADISE, client_key: null, client_name: "Paradise Pointe", note: "fixture", created_at: TODAY, updated_at: TODAY },
    { asana_project_gid: PROJ_RIDGE.gid, tenant_id: TENANT_RIDGE, client_key: null, client_name: "Ridge and Falls", note: "fixture", created_at: TODAY, updated_at: TODAY },
  ]);
  // ── thirty minutes ago ────────────────────────────────────────────────────
  // One prior run, and five stored task rows that between them cover every arm of
  // the deletion rule. The run about to happen reads boards 1100, 1200 and 1300 to
  // their last page and does not list 1400 at all.
  store.set("capacity_sweeps", [priorSweep()]);
  store.set("capacity_tasks", [
    // Read in full, not found: positively confirmed finished. DELETE.
    priorTask("901", NICOLE, [PROJ_PARADISE.gid], PRIOR_SWEEP),
    // On a board this run never listed. Absence is evidence of nothing. KEEP.
    priorTask("902", MORGAN, [GONE_BOARD], PRIOR_SWEEP),
    // No board recorded at all, so it can never be confirmed. KEEP, and age out.
    priorTask("903", null, [], PRIOR_SWEEP),
    // Read in full, not found, and its owner has nothing else. DELETE, and her
    // person row goes with it.
    priorTask("904", PRIYA, [PROJ_RIDGE.gid], PRIOR_SWEEP),
    // Retained by the board rule for over a week. Only the age bound clears it.
    priorTask("905", DEPARTED, [GONE_BOARD], ANCIENT),
    // MULTI-HOMED: board 1100 was read to its last page, board 1400 was never
    // listed. `every` keeps it, `some` deletes it. KEEP, and Dana keeps her load.
    priorTask("906", DANA, [PROJ_PARADISE.gid, GONE_BOARD], PRIOR_SWEEP),
  ]);
  store.set("capacity_person_load", [
    // Rewritten by this run, so it must NOT be stamped unconfirmed.
    priorLoad(NICOLE, PRIOR_SWEEP, [PROJ_PARADISE.gid]),
    // Not rewritten and not pruned: carried. This is the row that has to change.
    priorLoad(MORGAN, PRIOR_SWEEP, [GONE_BOARD]),
    // Every one of her tasks was confirmed gone. Pruned.
    priorLoad(PRIYA, PRIOR_SWEEP, [PROJ_RIDGE.gid]),
    // Retained by the board rule, then dropped by the age bound.
    priorLoad(DEPARTED, ANCIENT, [GONE_BOARD]),
    // Her only task is the multi-homed one. Retained by `every`; under `some`
    // her task is confirmed gone, she has nothing left, and this row is pruned -
    // so the whole of her load disappears from a run that never saw board 1400.
    priorLoad(DANA, PRIOR_SWEEP, [PROJ_PARADISE.gid, GONE_BOARD]),
  ]);
  store.set("capacity_client_weeks", []);
  store.set("capacity_person_weeks", []);
  store.set("capacity_self_reports", [
    { id: "sr1", week_start: WEEK_START, person_email: NICOLE, value: "underwater", note: "three escalations", unquantified_weight: 2, reported_at: `${TODAY}T09:00:00.000Z`, created_at: `${TODAY}T09:00:00.000Z` },
  ]);
}

// ══════════════════════════════════════════════════════════════════════════════════
// 5. Expectations, computed here and NEVER by calling the code under test.
//
// PLAN 4f's first calibration gate: "the spec suite carries a self-check that fails if
// it ever derives an expectation by calling the library under test. Round 4 passed both
// suites while eight defects were live, because both were deciding what counted as
// strain using the implementation's own predicate." Same rule applies here. Every
// number below is counted off the FIXTURE array by hand, or arithmetic from the
// tunables, and nothing in this section imports a function from src/lib/capacity/.
// ══════════════════════════════════════════════════════════════════════════════════

const openFixture = FIXTURE.filter((f) => !f.task.completed);
const forEmail = (email: string) =>
  openFixture.filter((f) => (f.task.assignee as { email?: string } | null)?.email === email);
const dueOf = (t: Record<string, unknown>) => (t.due_on as string | null) ?? null;

// `overdue` below is the board's LATE count (src/lib/capacity/lateness.ts, 6 Sep
// 2026): due before the Monday of the capture week and still open. Anna's "Due
// Tuesday" task is the case that tells the two rules apart: due before TODAY, so
// the calendar kind is "overdue", and due inside the week, so it is NOT late. It is
// asserted both ways further down.
const EXPECT = {
  nicole: {
    open: forEmail(NICOLE).length,
    dated: forEmail(NICOLE).filter((f) => dueOf(f.task) !== null).length,
    overdue: forEmail(NICOLE).filter((f) => {
      const d = dueOf(f.task);
      return d !== null && d < WEEK_START;
    }).length,
    /** The one on the unmapped internal board. */
    unattributed: forEmail(NICOLE).filter((f) => f.project.gid === PROJ_INTERNAL.gid).length,
  },
  anna: {
    open: forEmail(ANNA).length,
    dated: forEmail(ANNA).filter((f) => dueOf(f.task) !== null).length,
    overdue: forEmail(ANNA).filter((f) => {
      const d = dueOf(f.task);
      return d !== null && d < WEEK_START;
    }).length,
  },
  /** Every open task, including the outsider's and the unassigned one. */
  totalOpenTasks: openFixture.length,
  unassignedTasks: openFixture.filter((f) => f.task.assignee === null).length,
};

// Weight, by hand from WEIGHT_TUNABLES' documented formula:
//   clientBase 1.0 + perActiveService 0.6 x services + portfolio band + tier + type
// tenants in this fixture carries no tier and no business type, because migration
// 00084 is unapplied in production and the fixture schema reproduces that, so both of
// those terms are 0 and the loader's narrow fallback is what runs.
//   Paradise Pointe: pms + ghl = 2 services, 12 properties -> band (<=20) 0.5
//                    1.0 + 1.2 + 0.5 = 2.7
//   Ridge and Falls: meta = 1 service, 1 property -> band (<=5) 0.0
//                    1.0 + 0.6 + 0.0 = 1.6
//   Internal - Ops:  unmapped project, no attributes at all -> 1.0 + 0 + 0 = 1.0
const W_PARADISE = 1.0 + 0.6 * 2 + 0.5;
const W_RIDGE = 1.0 + 0.6 * 1 + 0.0;
const W_INTERNAL = 1.0;
/** Plus PLAN section 5's self-reported unquantified work, which is load too. */
const NICOLE_UNQUANTIFIED = 2;

// ══════════════════════════════════════════════════════════════════════════════════
// 6. Run it.
// ══════════════════════════════════════════════════════════════════════════════════

async function main(): Promise<void> {
  // ══════════════════════════════════════════════════════════════════════════
  // 0. THE SOURCE FILES ARE STILL TEXT.
  //
  // A raw NUL byte (0x00) in a string literal in asana-sweep.ts made that file
  // BINARY to every grep-family tool. `grep -rln "aggregatePeople" src/` printed
  // nothing, `grep -c export` on the file exited 1, ripgrep said "binary file
  // matches" and listed no lines, and `file` reported "data". Three separate
  // repo-wide audits - no @/ imports in the cron tree, no em or en dashes in the
  // touched files, no surviving capacity_snapshots identifier - therefore
  // returned clean without reading a line of it. tsc was clean and esbuild
  // normalised the byte away in the bundle, so nothing else in the toolchain
  // could see it either. Nothing protected the fix; this does.
  //
  // Scoped to this track's own files rather than the whole tree, so a
  // concurrent edit to a neighbouring module cannot turn this red.
  for (const rel of [
    "src/lib/capacity/asana-sweep.ts",
    "scripts/capacity-e2e.ts",
    "netlify/functions/capacity-sweep.mts",
    "netlify/functions/capacity-sweep-bg-background.mts",
  ]) {
    const raw = readFileSync(join(REPO, rel));
    const nul = raw.indexOf(0);
    check(`${rel} is text a grep can read: no NUL byte`, nul === -1, nul === -1 ? "" : `NUL at byte ${nul}`);
    // Written as escapes, not as the characters themselves, so this file passes
    // its own check.
    const dash = /[\u2013\u2014]/.exec(raw.toString("utf8"));
    check(`${rel} keeps to hyphens: no em or en dash`, dash === null, dash ? `at index ${dash.index}` : "");
  }

  const schema = parseMigrations();
  console.log(`\n── schema parsed from supabase/migrations ──`);
  for (const [table, s] of [...schema].sort()) {
    console.log(`   ${table}: ${s.columns.size} columns, unique ${JSON.stringify(s.unique)}`);
  }

  // The three tables that had no migration at all, and the two whose name collided.
  for (const required of [
    "capacity_person_weeks",
    "capacity_client_weeks",
    "capacity_sweeps",
    "capacity_tasks",
    "capacity_person_load",
    "capacity_self_reports",
  ]) {
    check(`migration defines ${required}`, schema.has(required));
  }
  check(
    "the ambiguous name capacity_snapshots is not defined by any migration",
    !schema.has("capacity_snapshots")
  );

  const store: Store = new Map();
  seed(store);
  const server = await startPostgrest(schema, store);

  // Set BEFORE anything constructs a client. getOpsDb caches on first call.
  process.env.NEXT_PUBLIC_SUPABASE_URL = server.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  setNodeEnv("production"); // the degraded path; flipped to dev later

  const { createClient } = await import("@supabase/supabase-js");
  const db = createClient(server.url, "test-service-role-key", { auth: { persistSession: false } });

  const sweepMod = await import("../src/lib/capacity/asana-sweep");
  const snapMod = await import("../src/lib/capacity/snapshot");

  // ══════════════════════════════════════════════════════════════════════════
  //  THE RATE LIMITER'S INPUT, WHICH AN OPERATOR IS INVITED TO SET BY HAND.
  //
  // CAPACITY_SWEEP_RPM is documented as an override in asana-sweep.ts, so a typo
  // in it is a reachable input, and it used to be the worst failure this cron
  // has. `Number("6oo")` is NaN; every comparison against NaN is false, so the
  // old `rpm <= 0` did not disable pacing and `stamps.length < rpm` never
  // granted, and the FIRST take() - which happens before the first Asana call -
  // span for ever on a 1ms timer. Zero requests, no ledger row at all (the
  // writer is downstream), no throw for the handler's catch to record, killed
  // silently at the 900s cap, and the previous run's row still reading
  // 'succeeded'. A totally silent stall of the 30-minute cron, from a typo.
  //
  // The race below is the assertion that can actually fail: it is measured
  // behaviour, not a code shape. Against the pre-fix Pacer it reports
  // "still spinning after 500ms".
  const raced = async (p: Promise<unknown>, label: string): Promise<string> =>
    Promise.race([
      p.then(() => "returned"),
      new Promise<string>((r) => setTimeout(() => r(`still spinning after 500ms (${label})`), 500)),
    ]);

  eq("an unset CAPACITY_SWEEP_RPM uses the documented default", sweepMod.resolveRpm(undefined), 600);
  eq("an empty one does too, rather than parsing to 0 and disabling pacing", sweepMod.resolveRpm(""), 600);
  eq("a good value is honoured", sweepMod.resolveRpm("150"), 150);
  eq("and 0 still disables pacing, exactly as the docstring promises", sweepMod.resolveRpm("0"), 0);
  eq("a typo falls back to the default instead of becoming NaN", sweepMod.resolveRpm("6oo"), 600);
  eq("so does a value that is not finite", sweepMod.resolveRpm("Infinity"), 600);
  // THREE takes, not one, and that is the whole assertion. A first version raced a
  // single take() and went GREEN against a mutant with the fix reverted: an empty
  // rolling window grants its first token whatever the rate, so the first take()
  // returns even when the rate is NaN. The damage starts at the second one. Measured
  // against the reverted Pacer: take 1 returns, take 2 sleeps 60s, so 229 requests
  // would need 3.8 hours and the run dies at the 900s cap with no ledger row.
  const takeThrice = async (rpm: number): Promise<void> => {
    const p = new sweepMod.Pacer(rpm);
    await p.take();
    await p.take();
    await p.take();
  };
  eq(
    "a pacer handed a NaN rate keeps granting instead of stalling the sweep before its first Asana call",
    await raced(takeThrice(Number("6oo")), "NaN rpm"),
    "returned"
  );
  eq(
    "and a real rate still paces without stalling",
    await raced(takeThrice(600), "rpm 600"),
    "returned"
  );

  // ── the real parser over fixture Asana JSON ────────────────────────────────
  const swept = FIXTURE.map((f) => sweepMod.mapAsanaTask(f.task, f.project, TODAY, SOON)).filter(
    (t): t is NonNullable<typeof t> => t !== null
  );
  eq("mapAsanaTask drops the completed task", swept.length, EXPECT.totalOpenTasks);
  const people = sweepMod.aggregatePeople(swept);

  // ── THE BUCKET NOBODY OWNS ─────────────────────────────────────────────────
  //
  // aggregatePeople keys on `t.assigneeEmail ?? "\0unassigned"`, and mapAsanaTask
  // returns null for BOTH an unassigned task and a task assigned to a real Asana
  // account with no email address. Those two share one bucket, persistSweep writes
  // it as the row with assignee_email = '', and listUnregisteredAssignees renders
  // that row as UNATTRIBUTED LOAD on /admin/capacity-people - 917 open tasks on
  // this workspace, per CAPACITY_SCHEMA.md.
  //
  // NOTHING PINNED IT. Measured 13 Aug: `if (!t.assigneeEmail) continue;` at the
  // top of that loop ran 135 passed, 0 failed, byte-identical. The scenario 10a
  // assertion that PRINTS ["",true] only checks `truncated === true` for every row
  // present, so deleting the row leaves it green. The comment in the source calls
  // hiding this work PLAN 8c's forbidden direction and there was no assertion
  // underneath it, which is the same shape as a rule that is not enforced.
  const nobody = people.find((p) => p.assigneeEmail === null);
  check(
    "aggregatePeople keeps the unassigned bucket as a row of its own rather than dropping it",
    nobody !== undefined,
    JSON.stringify(people.map((p) => p.assigneeEmail))
  );
  eq("and that bucket carries every open task nobody owns", nobody?.openTasks, EXPECT.unassignedTasks);

  const startedAt = `${TODAY}T14:00:00.000Z`;
  const result = {
    sweepId: startedAt,
    startedAt,
    finishedAt: `${TODAY}T14:00:14.200Z`,
    durationMs: 14200,
    truncated: false,
    truncationReasons: [] as string[],
    projectsTotal: 3,
    projectsSwept: 3,
    projectsFailed: 0,
    projectsPaginationTruncated: 0,
    // The identities of the boards this run read to their last page. persistSweep
    // prunes a stored task only where it re-read EVERY board that task sits on, so
    // a count is not enough: without the gids, a board that quietly stops being
    // listed is indistinguishable from a board whose work got finished.
    sweptProjectGids: [PROJ_PARADISE.gid, PROJ_RIDGE.gid, PROJ_INTERNAL.gid],
    asanaCalls: 4,
    tasks: swept,
    people,
    unassignedTasks: swept.filter((t) => !t.assigneeEmail).length,
    openTasks: swept.length,
    tasksWithEstimate: swept.filter((t) => t.estimatedMinutes !== null).length,
    estimateCoverage: 0,
    assignedOpenTasks: swept.filter((t) => t.assigneeEmail).length,
    assignedWithEstimate: swept.filter((t) => t.assigneeEmail && t.estimatedMinutes !== null).length,
    assignedEstimateCoverage: 0,
    estimateReadAt: startedAt,
    today: TODAY,
    soonHorizon: SOON,
  };
  eq("the sweep counts the unassigned task rather than dropping it", result.unassignedTasks, EXPECT.unassignedTasks);

  // ── THE DUE-DATE LEDGER ROUND TRIP (migration 00097) ────────────────────────────
  // rememberDueDates asks capacity_remember_due_dates for every task's first-seen
  // date and re-judges lateness against it. The fake PostgREST answers the RPC with
  // the SQL function's four rules (the SQL itself was smoke-tested live on 6 Sep
  // 2026); this is the TypeScript half of the seam: the parse of the answer, the
  // re-judgement, and the re-bucketing. A date pushed into the future is the case
  // the ledger exists for, so it is the case exercised.
  const memory = await sweepMod.rememberDueDates(db as any, result as any);
  eq("the ledger answered", memory.failed, null);
  eq("for every task the sweep sent", memory.remembered, swept.length);
  const overdueA = result.tasks.find((t) => t.gid === "1")!;
  eq("a first sighting records the date the task carries", overdueA.firstDueDate, shifted("2026-08-01"));
  eq("and the task is late", overdueA.late, true);
  const pushed = {
    ...result,
    tasks: result.tasks.map((t) =>
      t.gid === "1" ? { ...t, dueDate: shifted("2026-08-25"), kind: "due_later" as const, late: false } : t
    ),
  };
  const again = await sweepMod.rememberDueDates(db as any, pushed as any);
  eq("the second sighting answers too", again.failed, null);
  const pushedA = pushed.tasks.find((t) => t.gid === "1")!;
  eq("the first date seen stands", pushedA.firstDueDate, shifted("2026-08-01"));
  eq("so a date pushed three weeks out does not clear the lateness", pushedA.late, true);
  eq("and the calendar bucket follows the judged date, not the pushed one", pushedA.kind, "overdue");
  eq(
    "the ledger counted the move",
    (store.get("capacity_task_due_dates") ?? []).find((r) => r.task_gid === "1")?.moves,
    1
  );

  // ── the real LIVE writer, over the state the previous run left ─────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const outcome = await sweepMod.persistSweep(db as any, result as any, { now: RUN_NOW });

  const taskGids = new Set((store.get("capacity_tasks") ?? []).map((r) => String(r.task_gid)));
  const loadFor = (email: string) =>
    (store.get("capacity_person_load") ?? []).find((r) => r.assignee_email === email);

  eq(
    "capacity_tasks holds every open task PLUS the carried rows this run could not confirm",
    (store.get("capacity_tasks") ?? []).length,
    EXPECT.totalOpenTasks + 3
  );

  // The other half of the unassigned bucket: it has to REACH the table, under the
  // empty-string key the registry screen looks for. Asserted separately from the
  // aggregation above because the two can fail apart - a writer that filtered
  // `assignee_email` truthy would keep the bucket and lose the row.
  check(
    "the unassigned bucket reaches capacity_person_load as the '' row the registry screen reads as unattributed load",
    loadFor("") !== undefined,
    JSON.stringify((store.get("capacity_person_load") ?? []).map((r) => r.assignee_email))
  );
  eq("carrying its open task count rather than being rounded to nobody", loadFor("")?.open_tasks, EXPECT.unassignedTasks);

  // ── the deletion rule, one arm at a time (PLAN 8a + 8c) ────────────────────
  check("a stored task on a board read to its last page, and not found, is deleted", !taskGids.has("901"));
  check("so is one whose owner has nothing left at all", !taskGids.has("904"));
  check(
    "but a task on a board this run never listed is KEPT - a board we cannot see is not a board without work",
    taskGids.has("902"),
    [...taskGids].sort().join(",")
  );
  check("and so is one with no board recorded, which can never be confirmed", taskGids.has("903"));
  check("while a row nobody has re-confirmed for over a week ages out anyway", !taskGids.has("905"));
  // EVERY, not SOME. Board 1100 was read to its last page and board 1400 was not
  // listed at all, so one of this task's two boards is evidence and the other is
  // silence. Silence does not finish a task. With `.some` this row is deleted and
  // the assertion below goes red; it is the only row in the suite that separates
  // the two, because every other seeded task sits on exactly one board.
  check(
    "a task on TWO boards, only one of which was read in full, is KEPT - one unseen board is enough",
    taskGids.has("906"),
    [...taskGids].sort().join(",")
  );
  eq("the writer reports both deletions and the age-out", outcome.deletedStale, 3);
  eq("and counts what it deliberately kept", outcome.retainedStale, 4);

  // ── the carried-row truncation stamp ───────────────────────────────────────
  // The half of PLAN 8a that a per-person read path depends on: the upsert only
  // touches people this run saw, so everybody else keeps a row that says
  // truncated=false and looks like a healthy, current week.
  check(
    "a person this run did not see, whose work was kept, is stamped UNCONFIRMED rather than left looking healthy",
    loadFor(MORGAN)?.truncated === true,
    `morgan truncated=${JSON.stringify(loadFor(MORGAN)?.truncated)}`
  );
  check(
    "and a person this run DID rewrite is not stamped, because her counts are this run's",
    loadFor(NICOLE)?.truncated === false,
    `nicole truncated=${JSON.stringify(loadFor(NICOLE)?.truncated)}`
  );
  check("a person whose every task was confirmed finished loses her row", loadFor(PRIYA) === undefined);
  check("and so does one whose row aged out", loadFor(DEPARTED) === undefined);
  // The consequence of the EVERY rule, on a person rather than a row. Person rows
  // are pruned by their tasks' evidence, so a `some` that deletes task 906 also
  // takes Dana's only load with it and the team reads lighter than it is.
  check(
    "and the owner of the multi-homed task KEEPS her row, stamped unconfirmed rather than deleted",
    loadFor(DANA)?.truncated === true,
    `dana row=${JSON.stringify(loadFor(DANA) ?? null)}`
  );

  const newLedger = (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === result.sweepId);
  eq("capacity_sweeps holds the previous run's row and this one", (store.get("capacity_sweeps") ?? []).length, 2);
  eq("the ledger says the run succeeded", newLedger?.status, "succeeded");
  eq("a run that kept rows is still a complete run, not a partial one", outcome.truncated, false);
  check(
    "and the ledger carries the standing explanation for the rows it kept",
    (newLedger?.truncation_reasons as string[] | undefined)?.some((r) => /kept rather than pruned/.test(r)) === true,
    JSON.stringify(newLedger?.truncation_reasons)
  );

  // ── the real bridge, which had no caller before this ───────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inputs = await sweepMod.loadCapacityInputs(db as any);
  eq("the registry gates the board to two people", inputs.people.length, 2);
  eq("both sheet clients resolved their manager by alias", inputs.clients.length, 2);
  const paradise = inputs.clients.find((c) => c.tenant_id === TENANT_PARADISE);
  eq("Paradise Pointe carries two services", paradise?.active_services, 2);
  eq("and names them", paradise?.service_names, ["pms", "ghl"]);
  eq("and twelve properties", paradise?.properties, 12);
  check(
    "the loader warns that tenants has no tier column, rather than assuming one",
    inputs.warnings.some((w) => w.includes("business_tier")),
    inputs.warnings.find((w) => w.includes("business_tier")) ?? "(no such warning)"
  );

  const built = snapMod.buildSnapshot({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...sweepMod.buildSnapshotInputFromSweep(result as any, inputs),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    clients: [...inputs.clients, ...sweepMod.unmappedProjectClients(result as any, inputs)],
  });
  eq("the snapshot lands on the right ISO week", built.weekStart, WEEK_START);
  check(
    "the off-board assignee is dropped and counted, never joined by name",
    built.warnings.some((w) => w.kind === "unknown_assignee" && w.detail === OUTSIDER),
    JSON.stringify(built.warnings.filter((w) => w.kind === "unknown_assignee"))
  );

  // ══════════════════════════════════════════════════════════════════════════
  //  THE CRON ACTUALLY CALLS THE WEEKLY WRITER, AND IT IS TESTED ON AN EMPTY
  //  DATABASE ON PURPOSE.
  //
  // "The snapshot writer has no caller" was one of the three failures: snapshot.ts
  // was imported by its own proof script and by nothing else, so the migration could
  // have been pasted, a week could have passed, and both weekly tables would still
  // have been empty. Proving the bridge FUNCTIONS work proves nothing about that.
  //
  // So the real Netlify background handler is imported and invoked, with
  // ASANA_ACCESS_TOKEN cleared - which makes the sweep return its "no token is not no
  // work" truncated result with zero tasks, no network call, and still a full weekly
  // write of header rows for every person on the board.
  //
  // IT RUNS BEFORE THE EXPLICIT persistSnapshot BELOW, WHILE THE WEEKLY TABLES ARE
  // EMPTY, and that ordering is the entire value of the test. Run it afterwards and
  // the preservation rule means an incomplete sweep writes nothing, so deleting the
  // persistSnapshot call from the handler changes no observable state and the
  // assertion passes with the wiring cut. Measured: with the call stubbed out, the
  // later-ordered version of this test reported 77 passed, 0 failed.
  delete process.env.ASANA_ACCESS_TOKEN;
  process.env.CRON_SECRET = "e2e-secret";
  eq("the weekly tables start empty", (store.get("capacity_person_weeks") ?? []).length, 0);

  // Through a variable, so tsc does not reject the .mts extension under
  // allowImportingTsExtensions:false. tsx resolves it at runtime, which is the whole
  // point: this is the REAL cron entry point, not a copy of its body.
  const CRON_ENTRY = "../netlify/functions/capacity-sweep-bg-background.mts";
  const handlerMod = (await import(CRON_ENTRY)) as { default: (req: Request) => Promise<Response> };
  const invokeCron = async (): Promise<Response> =>
    handlerMod.default(
      new Request("http://localhost/.netlify/functions/capacity-sweep-bg-background", {
        method: "POST",
        headers: { authorization: "Bearer e2e-secret" },
      })
    );

  const firstRun = await invokeCron();
  check(
    "the scheduled sweep runs end to end and reports its partial state rather than throwing",
    firstRun.status === 200,
    `HTTP ${firstRun.status}: ${await firstRun.text()}`
  );
  eq(
    "THE CRON WROTE THE WEEK. A person row exists for every board member, which is the " +
      "eight weeks of PLAN 4f history starting to accrue",
    (store.get("capacity_person_weeks") ?? []).length,
    2
  );
  eq(
    "and a client row for every client the sheet assigns, even with no Asana work",
    (store.get("capacity_client_weeks") ?? []).length,
    2
  );
  check(
    "and every one of those rows is stamped incomplete, because the sweep was",
    (store.get("capacity_person_weeks") ?? []).every((r) => r.sweep_complete === false),
    JSON.stringify((store.get("capacity_person_weeks") ?? []).map((r) => r.sweep_complete))
  );

  // ── the real WEEKLY writer, against the real migration's columns ───────────
  // A COMPLETE reading now overwrites the incomplete one the cron just wrote, which
  // is the other half of the PLAN 8a rule and the direction that is always safe.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const persisted = await snapMod.persistSnapshot(built, { db: db as any });
  eq("no write error from the weekly writer", persisted.errors, []);
  eq("every client row was written", persisted.rowsWritten, persisted.rowsAttempted);
  eq("every person row was written", persisted.personWeeksWritten, persisted.personWeeksAttempted);
  check("some client rows exist", (store.get("capacity_client_weeks") ?? []).length > 0, `${(store.get("capacity_client_weeks") ?? []).length} rows`);

  // ══════════════════════════════════════════════════════════════════════════
  // 7. READ BACK THROUGH THE REAL READER. The numbers that arrive must equal the
  //    numbers that went in.
  // ══════════════════════════════════════════════════════════════════════════
  const read = await import("../src/components/capacity/read");
  const model = await import("../src/components/capacity/model");

  // ── THE LEDGER IS PINNED FOR THE ROUND TRIP, AND THE CLOCK IS WHY ──────────
  //
  // The cron invoked above stamps its own ledger row with `new Date()`, and that
  // run is truncated by design because ASANA_ACCESS_TOKEN is cleared. Every other
  // ledger row in this file is fixed at a time on 2026-08-13, the same calendar
  // day the fixture calls TODAY. latestSweepIncomplete takes the row with the
  // newest started_at, so WHICH row wins depended on the wall clock: before
  // 14:00Z the complete 14:00 row won and "the fleet is not falsely truncated"
  // passed, after 14:00Z the cron's own partial row won and it failed. Measured
  // red at 14:53Z on 13 Aug, green when the same code was run against a clock
  // before 14:00Z. An assertion whose verdict moves with the time of day is not
  // an assertion.
  //
  // The cron's row is asserted first, on the fact that does not move - a run with
  // no token stamps itself truncated - and only then is the ledger replaced with
  // one clean row, so that everything below measures the WEEKLY rows and the
  // reader rather than the hour. The ledger's own contribution to `truncated` has
  // a deterministic pair of its own in 8f.
  const knownLedgerIds = new Set([PRIOR_SWEEP, result.sweepId]);
  const cronLedger = (store.get("capacity_sweeps") ?? []).filter(
    (r) => !knownLedgerIds.has(String(r.sweep_id))
  );
  check(
    "the tokenless cron stamped a ledger row of its own, and stamped it incomplete",
    cronLedger.length === 1 && cronLedger.every((r) => r.truncated === true),
    JSON.stringify(cronLedger.map((r) => [r.sweep_id, r.status, r.truncated]))
  );
  const ledgerBeforeRoundTrip = store.get("capacity_sweeps") ?? [];
  store.set("capacity_sweeps", [
    priorSweep({
      sweep_id: "round-trip",
      started_at: `${TODAY}T23:59:00.000Z`,
      finished_at: `${TODAY}T23:59:14.000Z`,
    }),
  ]);

  const fleet = await read.loadFleet();
  if (fleet.status !== "ok") {
    fatal(
      `loadFleet returned "${fleet.status}" after a successful write` +
        (fleet.status === "degraded" ? `: ${fleet.fault.table} ${fleet.fault.code} ${fleet.fault.message}` : "") +
        `. This is the exact failure the seam work exists to prevent: rows in the database and an empty page.`
    );
  }
  const snapshot = fleet.snapshot;
  eq("the fleet renders the week the sweep wrote", snapshot.weekStart, WEEK_START);
  eq("the fleet renders both board members", snapshot.people.length, 2);
  eq("the fleet is not falsely truncated", snapshot.truncated, false);

  const nicole = snapshot.people.find((p) => p.email === NICOLE);
  const anna = snapshot.people.find((p) => p.email === ANNA);
  if (!nicole || !anna) fatal(`both people must be on the board; got ${snapshot.people.map((p) => p.email).join(", ")}`);

  eq("Nicole's open count survives the round trip", nicole.open, EXPECT.nicole.open);
  eq("Nicole's dated count survives the round trip", nicole.dated, EXPECT.nicole.dated);
  eq("Nicole's overdue count survives the round trip", nicole.overdue, EXPECT.nicole.overdue);
  eq("Anna's open count survives the round trip", anna.open, EXPECT.anna.open);
  eq("Anna's dated count survives the round trip", anna.dated, EXPECT.anna.dated);
  eq("Anna's overdue count survives the round trip", anna.overdue, EXPECT.anna.overdue);

  // ── THE TWO RULES, TOLD APART ON ONE TASK (lateness.ts, migration 00097) ────────
  // Anna's "Due Tuesday" (gid 11) is past its date by the calendar and inside the
  // capture week, so it is kind "overdue" and NOT late. Every table has to say both
  // things: the task row carries the flag, the load table counts it with this week's
  // work, the weekly row stores the calendar count and the late count side by side,
  // and the page reads the late one. Nicole's two are late under both rules.
  const tuesday = (store.get("capacity_tasks") ?? []).find((r) => String(r.task_gid) === "11");
  eq("the Tuesday task is 'overdue' by the calendar kind", tuesday?.kind, "overdue");
  eq("and NOT late by the board's rule", tuesday?.late, false);
  eq("a task due last month is late", (store.get("capacity_tasks") ?? []).find((r) => String(r.task_gid) === "1")?.late, true);
  const annaLoad = (store.get("capacity_person_load") ?? []).find((r) => r.assignee_email === ANNA);
  eq("the load table counts Anna's late work as none", annaLoad?.overdue, 0);
  eq("and files the Tuesday task with this week's work", annaLoad?.due_soon, 3);
  // Scoped to the fixture week: the tokenless cron run above wrote its own rows too.
  const weekRowOf = (email: string) =>
    (store.get("capacity_person_weeks") ?? []).find((r) => r.person_email === email && r.week_start === WEEK_START);
  const annaWeek = weekRowOf(ANNA);
  eq("the weekly row keeps the calendar count", annaWeek?.overdue_tasks, 1);
  eq("beside the late count the board reads", annaWeek?.late_tasks, 0);
  const nicoleWeek = weekRowOf(NICOLE);
  eq("Nicole's late count is stored", nicoleWeek?.late_tasks, EXPECT.nicole.overdue);
  eq("and the page read it from late_tasks, not overdue_tasks", nicole.overdue, nicoleWeek?.late_tasks);

  eq("Nicole's slug is her first name, because it is unique on the board", nicole.slug, "nicole");
  eq("Anna's display name drives her slug, not our records' name for her", anna.slug, "ananya");
  eq("Nicole's title comes from the registry", nicole.title, "Account Manager");

  // PLAN 8c: the client COUNT follows the sheet, the LOAD counts everything.
  eq("Nicole's client count follows the sheet", nicole.clients, 1);
  eq("and the unmapped board shows as off-sheet rather than vanishing", nicole.clientsOffSheet, 1);
  // LOAD IS ASSIGNED OPEN TASKS since 25 Aug 2026 (Leshan: "only focus on work
  // actually assigned to the AM in Asana"). The weights survive in the BOOK below,
  // where they rank clients; they no longer set the headline load, and the
  // self-report's unquantified term no longer sums into it (weight points added
  // to task counts is a number in no unit).
  eq("Nicole's load is her assigned open tasks", nicole.load, EXPECT.nicole.open);
  eq("Anna's load is her assigned open tasks", anna.load, EXPECT.anna.open);
  eq("weightMode is fixed at proxy - the field describes the book's ranking, not the load unit", nicole.weightMode, "proxy");
  // THE CEILING IS CALIBRATED NOW (PLAN 4f's wait overridden 25 Aug 2026). This
  // fixture gives Nicole one recorded week at load 5 with 2 of 3 dated tasks
  // late (67% - strained), so band.ts prices the ceiling BELOW that strained
  // load: 5 x (1 - 0.35 x 0.667) = 3.83 -> 4, provenance "own". A strained-week
  // ceiling under the load is the calibration doing its one job.
  eq("the ceiling is calibrated from her one strained recorded week", nicole.ceiling, 4);
  eq("and its provenance says it came from her own record", nicole.ceilingProvenance, "own");
  check("and the calibration graded its own confidence low on one week", nicole.ceilingConfidence === "low", String(nicole.ceilingConfidence));
  eq("her self-report round-tripped", nicole.selfReport, "underwater");
  eq("Anna answered nothing and that is null, not a default", anna.selfReport, null);

  const book = snapshot.books[nicole.slug] ?? [];
  eq("Nicole's book has both the client and the unmapped board", book.length, 2);
  eq("the book's weights sum to her client load", Number(book.reduce((a, c) => a + c.weight, 0).toFixed(2)), Number((W_PARADISE + W_INTERNAL).toFixed(2)));
  const paradiseRow = book.find((c) => c.name === "Paradise Pointe");
  eq("the client book names the services rather than just counting them", paradiseRow?.services, ["pms", "ghl"]);
  eq("Paradise Pointe's own weight", paradiseRow?.weight, W_PARADISE);
  eq("Paradise Pointe carries its two overdue tasks", paradiseRow?.overdue, EXPECT.nicole.overdue);
  const offSheet = book.find((c) => !c.onSheet);
  check("the unmapped board is flagged as not on the sheet", offSheet !== undefined, offSheet?.name ?? "(none)");

  // The band is the verdict (PLAN 4e), derived rather than stored.
  eq(
    "Nicole reads as over capacity on overdue share, under a ceiling she has not reached",
    model.bandOf(nicole),
    "over"
  );
  // Under the seed she read "nowhere near" a 38 nobody measured. Calibrated, her
  // one strained week puts the ceiling UNDER her load, so the same card now says
  // she is past it - which is what a 67% late share always meant.
  check("and her strained record puts the ceiling at or under her load", nicole.load >= nicole.ceiling, `${nicole.load} of ${nicole.ceiling}`);

  // ── one person, through the real access-aware path ─────────────────────────
  const own = await read.loadPerson("me", NICOLE, false);
  if (own.status !== "ok") fatal(`loadPerson("me") returned "${own.status}" for a person who has a row`);
  eq("her own week resolves by email, not by slug", own.bundle.person.email, NICOLE);
  eq("and a non-management viewer sees no colleagues at all", own.bundle.others.length, 0);
  eq("her numbers match the fleet's numbers exactly", own.bundle.person.load, nicole.load);

  const byMgmt = await read.loadPerson("nicole", "dustin@hiddengem.media", true);
  if (byMgmt.status !== "ok") fatal(`management could not load /capacity/nicole: "${byMgmt.status}"`);
  eq("management sees the same figures", byMgmt.bundle.person.load, nicole.load);
  eq("and sees the rest of the board for rebalancing", byMgmt.bundle.others.length, 1);

  const alias = await read.loadPerson("nicole-brown", "dustin@hiddengem.media", true);
  eq("the full-name form is an alias, so a bookmark survives a second Nicole", alias.status, "ok");

  const stranger = await read.loadPerson("nicole", ANNA, false);
  eq("an account manager asking for a colleague gets nothing, indistinguishably from a stranger", stranger.status, "none");
  const ghost = await read.loadPerson("nobody", "dustin@hiddengem.media", true);
  eq("a person who does not exist gets the same answer", ghost.status, "none");

  const series = await read.loadLateShareSeries(8, "nicole");
  eq("one stored week is one point, and the caller draws nothing below two", series.points.length, 1);
  eq(
    "and the read is reported as having WORKED, which is what stops the panel inventing a reason",
    series.fault,
    null
  );
  eq(
    "and it is HER late share, not the team's",
    series.points[0]?.share,
    EXPECT.nicole.overdue / EXPECT.nicole.dated
  );
  const noSuchSlug = await read.loadLateShareSeries(8, "nobody");
  eq("a slug that resolves to nobody draws nothing, never the team line", noSuchSlug.points.length, 0);

  // The real ledger back, cron row and all, so section 8 below runs against the
  // state the cron actually left rather than against the pin.
  store.set("capacity_sweeps", ledgerBeforeRoundTrip);

  // ══════════════════════════════════════════════════════════════════════════
  // 8. AN INCOMPLETE RUN MUST NOT CLOBBER A COMPLETE WEEK (PLAN 8a).
  //
  // The same handler, invoked a second time, now that a COMPLETE reading of this week
  // is stored. On the page a partial sweep costs thirty minutes; in the history it
  // costs the week permanently, and that week is what a ceiling gets calibrated
  // against.
  // ══════════════════════════════════════════════════════════════════════════
  const clientRowsBefore = (store.get("capacity_client_weeks") ?? []).length;
  const nicoleRowBefore = (store.get("capacity_person_weeks") ?? []).find((r) => r.person_email === NICOLE);

  const secondRun = await invokeCron();
  eq("the second run also completes", secondRun.status, 200);
  eq("an incomplete run does not delete the complete week's client rows", (store.get("capacity_client_weeks") ?? []).length, clientRowsBefore);
  const nicoleRowAfter = (store.get("capacity_person_weeks") ?? []).find((r) => r.person_email === NICOLE);
  eq(
    "and does not overwrite a complete person row with an empty one",
    nicoleRowAfter?.open_tasks,
    nicoleRowBefore?.open_tasks
  );
  check(
    "the ledger records the incomplete run rather than staying silent",
    (store.get("capacity_sweeps") ?? []).some((r) => r.truncated === true),
    JSON.stringify((store.get("capacity_sweeps") ?? []).map((r) => ({ status: r.status, truncated: r.truncated })))
  );

  // ══════════════════════════════════════════════════════════════════════════
  // 9. THE FAILURE PATHS. Every one of these used to render as an empty page.
  // ══════════════════════════════════════════════════════════════════════════

  // 8a. A writer emitting a column the migration does not define.
  const bad = await db.from("capacity_person_weeks").upsert([
    { week_start: WEEK_START, person_email: NICOLE, load_points: 32 },
  ]);
  check(
    "writing a derived column the migration does not define is REJECTED, not accepted",
    bad.error?.code === "PGRST204",
    `${bad.error?.code ?? "no error"}: ${bad.error?.message ?? "the write succeeded"}`
  );

  // 8b. The reader selecting a column that does not exist.
  const badRead = await db.from("capacity_person_weeks").select("person_slug");
  check(
    "selecting a column that does not exist fails with 42703, which is what read.ts used to swallow",
    badRead.error?.code === "42703",
    `${badRead.error?.code ?? "no error"}: ${badRead.error?.message ?? "the select succeeded"}`
  );

  // 8b2. THE 00087 CHECK CONSTRAINTS BITE. Four probes, one per constraint that
  //      encodes a rule the writers are supposed to keep. Every one of these was
  //      unexercised until now, which is why they are probed rather than trusted:
  //      none of 00085-00088 has been applied to production, so no constraint in
  //      them has ever rejected anything anywhere.
  const badLedger = await db
    .from("capacity_sweeps")
    .upsert({ sweep_id: "probe-1", started_at: `${TODAY}T20:00:00.000Z`, status: "succeeded", truncated: true }, { onConflict: "sweep_id" });
  check(
    "a ledger row that is both 'succeeded' and truncated is REJECTED - PLAN 8a's forbidden state",
    badLedger.error?.code === "23514",
    `${badLedger.error?.code ?? "no error"}: ${badLedger.error?.message ?? "the write succeeded"}`
  );
  const badBuckets = await db
    .from("capacity_person_load")
    .upsert({ assignee_email: "probe2@hiddengem.media", open_tasks: 3, overdue: 1, swept_at: `${TODAY}T20:00:00.000Z` });
  check(
    "a person row whose due buckets do not partition its open tasks is REJECTED",
    badBuckets.error?.code === "23514",
    `${badBuckets.error?.code ?? "no error"}: ${badBuckets.error?.message ?? "the write succeeded"}`
  );
  const badEmail = await db
    .from("capacity_tasks")
    .upsert({ task_gid: "probe-3", assignee_email: "Nicole@HiddenGem.media", swept_at: `${TODAY}T20:00:00.000Z` });
  check(
    "a mixed-case assignee email is REJECTED, so one person cannot become two with half a book each",
    badEmail.error?.code === "23514",
    `${badEmail.error?.code ?? "no error"}: ${badEmail.error?.message ?? "the write succeeded"}`
  );
  const badEstimate = await db
    .from("capacity_tasks")
    .upsert({ task_gid: "probe-4", estimated_minutes: 30, swept_at: `${TODAY}T20:00:00.000Z` });
  check(
    "an estimate with no read time is REJECTED, because an unstamped estimate silently misprices a week",
    badEstimate.error?.code === "23514",
    `${badEstimate.error?.code ?? "no error"}: ${badEstimate.error?.message ?? "the write succeeded"}`
  );
  eq(
    "and none of those four probe rows reached the table",
    (store.get("capacity_tasks") ?? []).filter((r) => String(r.task_gid).startsWith("probe")).length +
      (store.get("capacity_person_load") ?? []).filter((r) => String(r.assignee_email).startsWith("probe")).length +
      (store.get("capacity_sweeps") ?? []).filter((r) => String(r.sweep_id).startsWith("probe")).length,
    0
  );

  // 8c. A missing table must not render as "awaiting the first sweep".
  const savedSchema = schema.get("capacity_client_weeks")!;
  schema.delete("capacity_client_weeks");
  const broken = await read.loadFleet();
  eq(
    "a missing weight-input table degrades VISIBLY in production, never to the awaiting state",
    broken.status,
    "degraded"
  );
  if (broken.status === "degraded") {
    eq("and the fault names the table", broken.fault.table, "capacity_client_weeks");
    eq("and knows it is structural", broken.fault.structural, true);
    check("and says what to do about it", broken.fault.fix.includes("CAPACITY_SCHEMA.md"), broken.fault.fix);
  }

  // 8d. The same fault in development is a crash, not a page.
  setNodeEnv("development");
  let threw: unknown = null;
  try {
    await read.loadFleet();
  } catch (e) {
    threw = e;
  }
  check(
    "in development the same fault THROWS, so error.tsx and the terminal both show it",
    threw instanceof Error && /capacity_client_weeks/.test((threw as Error).message),
    threw instanceof Error ? (threw as Error).message : "nothing was thrown"
  );
  setNodeEnv("production");
  schema.set("capacity_client_weeks", savedSchema);

  // 8e. A genuinely empty database is the ONLY thing that still reads as awaiting.
  const savedWeeks = store.get("capacity_person_weeks") ?? [];
  store.set("capacity_person_weeks", []);
  const empty = await read.loadFleet();
  eq("an empty, readable table is the only thing that renders the awaiting state", empty.status, "awaiting");
  store.set("capacity_person_weeks", savedWeeks);

  // 8f. A truncated sweep must never render as a healthy team (PLAN 8a).
  //
  // AS A PAIR, and the ledger is replaced rather than edited in place. The old
  // version mutated row [0] of a table that by then held three rows, while the
  // reader takes the newest by started_at - so it was asserting about a row the
  // reader was not looking at, and passed only because a later row was already
  // partial. Both halves now name the row the reader reads, and the healthy half
  // is what proves the truncated half is measuring the ledger at all.
  const savedLedger = store.get("capacity_sweeps") ?? [];
  const cleanRow = priorSweep({
    sweep_id: "ledger-probe",
    started_at: `${TODAY}T23:00:00.000Z`,
    finished_at: `${TODAY}T23:00:14.000Z`,
  });
  store.set("capacity_sweeps", [cleanRow]);
  const healthy = await read.loadFleet();
  check(
    "a clean, complete ledger row leaves the view untruncated",
    healthy.status === "ok" && healthy.snapshot.truncated === false,
    healthy.status === "ok" ? `truncated=${healthy.snapshot.truncated}` : healthy.status
  );
  store.set("capacity_sweeps", [
    { ...cleanRow, status: "partial", truncated: true, truncation_reasons: ["3 of 222 projects could not be read"] },
  ]);
  const partial = await read.loadFleet();
  check(
    "a partial run in the ledger truncates the whole view, even though the rows are clean",
    partial.status === "ok" && partial.snapshot.truncated === true,
    partial.status === "ok" ? `truncated=${partial.snapshot.truncated}` : partial.status
  );
  store.set("capacity_sweeps", savedLedger);

  // ══════════════════════════════════════════════════════════════════════════
  // 9e. THE TWO WRITES THAT RUN AFTER EVERYTHING ELSE HAS ALREADY FAILED.
  //
  // recordSweepFailure and recordSnapshotFailure were the only two writes in
  // asana-sweep.ts that did not check the `error` field of the supabase-js
  // result, and nothing anywhere called them: their only callers are
  // capacity-sweep-bg-background.mts:127 and :142, and no script or harness
  // reached either. supabase-js does not reject on a PostgREST fault, it resolves
  // with { error }, so an unchecked write is a SILENT one.
  //
  // The consequence is not cosmetic and it is the exact failure the first of
  // those two functions exists to prevent: the sweep throws, the handler calls
  // recordSweepFailure to stamp the ledger, that write also fails, the handler's
  // `catch (ledgerErr)` at :143 cannot fire because nothing was thrown, nothing
  // is logged, no row is written, the previous 'succeeded' row stays newest, and
  // latestSweepIncomplete reports a healthy team indefinitely.
  //
  // Provoked with the real production fault: capacity_sweeps removed from the
  // schema, which this fake PostgREST answers with 404 PGRST205 - what the live
  // database returns today for an unapplied migration. Both arms are asserted:
  // the write lands when the table is there, and it THROWS when it is not.
  const savedSweepSchema = schema.get("capacity_sweeps")!;
  const beforeLedger = store.get("capacity_sweeps") ?? [];
  store.set("capacity_sweeps", []);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await sweepMod.recordSweepFailure(db as any, "fail-probe", `${TODAY}T21:00:00.000Z`, "asana token revoked");
  const failRow = (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === "fail-probe");
  eq("a dead sweep is recorded as failed, so the header reads stale rather than healthy", failRow?.status, "failed");
  eq("and as truncated, so no reader can take it for a complete picture", failRow?.truncated, true);

  schema.delete("capacity_sweeps");
  let sweepFailThrew: unknown = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await sweepMod.recordSweepFailure(db as any, "fail-probe-2", `${TODAY}T21:30:00.000Z`, "asana token revoked");
  } catch (e) {
    sweepFailThrew = e;
  }
  check(
    "recordSweepFailure THROWS when the ledger write itself fails, so the handler can log that it could not record the failure either",
    sweepFailThrew instanceof Error && /PGRST205|schema cache|capacity_sweeps/.test(sweepFailThrew.message),
    sweepFailThrew instanceof Error ? sweepFailThrew.message : `threw=${JSON.stringify(sweepFailThrew)}`
  );

  let snapFailThrew: unknown = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await sweepMod.recordSnapshotFailure(db as any, result as any, "capacity_person_weeks is missing");
  } catch (e) {
    snapFailThrew = e;
  }
  check(
    "and so does recordSnapshotFailure, rather than losing a 'partial' that says a week of history was never written",
    snapFailThrew instanceof Error && /PGRST205|schema cache|capacity_sweeps/.test(snapFailThrew.message),
    snapFailThrew instanceof Error ? snapFailThrew.message : `threw=${JSON.stringify(snapFailThrew)}`
  );
  schema.set("capacity_sweeps", savedSweepSchema);
  store.set("capacity_sweeps", beforeLedger);

  // ══════════════════════════════════════════════════════════════════════════
  // 10. THE TWO WAYS A SWEEP LIES BY SUCCEEDING.
  //
  // Neither of these is an error anywhere: no exception, no failed project, no
  // truncation reason from the sweep itself. `result.truncated` is false in both.
  // They are the two shapes of "the workspace got smaller underneath us", and the
  // consequence of missing either is not a wrong banner, it is a PRUNE: the run
  // is recorded as complete, so every stored row on the vanished boards is
  // deleted as finished and the whole team reads lighter than it is.
  //
  // Each scenario asserts the CONSEQUENCE (the rows survive) as well as the
  // verdict, because a reason string nobody acts on is not a fix.
  // ══════════════════════════════════════════════════════════════════════════

  // 10a. The workspace shrank: 222 boards last run, 3 this run, no failures.
  store.set("capacity_sweeps", [priorSweep({ sweep_id: "shrink-prev", started_at: `${TODAY}T15:00:00.000Z`, projects_total: 222 })]);
  store.set("capacity_tasks", [priorTask("9101", NICOLE, [PROJ_PARADISE.gid], `${TODAY}T15:00:00.000Z`)]);
  store.set("capacity_person_load", [priorLoad(NICOLE, `${TODAY}T15:00:00.000Z`, [PROJ_PARADISE.gid])]);
  const shrunk = {
    ...result,
    sweepId: `${TODAY}T15:30:00.000Z`,
    startedAt: `${TODAY}T15:30:00.000Z`,
    truncationReasons: [] as string[],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shrinkOut = await sweepMod.persistSweep(db as any, shrunk as any, { now: RUN_NOW });
  eq("a workspace that shrank 222 -> 3 with no errors is NOT a complete sweep", shrinkOut.truncated, true);
  check(
    "and the ledger says in words which way it shrank",
    shrinkOut.reasons.some((r) => /stopped being listed for this token/.test(r)),
    JSON.stringify(shrinkOut.reasons)
  );
  eq(
    "the ledger row is partial, so the page shows the banner",
    (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === shrunk.sweepId)?.status,
    "partial"
  );
  // THE PERSON ROWS CARRY THE WRITER'S VERDICT, NOT THE SWEEP'S SELF-REPORT.
  // This is the ONLY scenario where the two differ - `shrunk.truncated` is false
  // and the effective truncation is true - so it is the only place the stamp can
  // be tested at all. The main scenario has both values false and passes either
  // way. Without this, `truncated: result.truncated` in personRows is a
  // byte-identical mutant (measured: 127 passed, 0 failed), and the flag exists
  // precisely so a per-person reader does not have to join the ledger to find out
  // the run was suspect. Asserted over EVERY row rather than one name, because a
  // stamp that is right for one person and wrong for the rest is still wrong.
  const shrinkLoad = store.get("capacity_person_load") ?? [];
  check(
    "and EVERY person row is stamped from the writer's verdict, not the sweep's clean self-report",
    shrinkLoad.length > 0 && shrinkLoad.every((r) => r.truncated === true),
    JSON.stringify(shrinkLoad.map((r) => [r.assignee_email, r.truncated]))
  );
  check(
    "AND NOTHING WAS PRUNED - the row on the board that vanished is still there",
    (store.get("capacity_tasks") ?? []).some((r) => r.task_gid === "9101"),
    `${(store.get("capacity_tasks") ?? []).length} task rows`
  );
  eq("the writer pruned nothing at all", shrinkOut.deletedStale, 0);

  // 10b. The complete-but-empty read: every board listed, every board read, zero
  //      tasks came back, and the stored board is not empty.
  store.set("capacity_sweeps", [priorSweep({ sweep_id: "empty-prev", started_at: `${TODAY}T16:00:00.000Z` })]);
  store.set("capacity_tasks", [
    priorTask("9201", NICOLE, [PROJ_PARADISE.gid], `${TODAY}T16:00:00.000Z`),
    priorTask("9202", NICOLE, [PROJ_PARADISE.gid], `${TODAY}T16:00:00.000Z`),
    priorTask("9203", ANNA, [PROJ_RIDGE.gid], `${TODAY}T16:00:00.000Z`),
  ]);
  store.set("capacity_person_load", [priorLoad(NICOLE, `${TODAY}T16:00:00.000Z`, [PROJ_PARADISE.gid])]);
  const emptied = {
    ...result,
    sweepId: `${TODAY}T16:30:00.000Z`,
    startedAt: `${TODAY}T16:30:00.000Z`,
    truncationReasons: [] as string[],
    tasks: [] as typeof swept,
    people: [] as typeof people,
    openTasks: 0,
    unassignedTasks: 0,
    assignedOpenTasks: 0,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const emptyOut = await sweepMod.persistSweep(db as any, emptied as any, { now: RUN_NOW });
  eq("a complete sweep that found nothing at all is NOT trusted", emptyOut.truncated, true);
  check(
    "and says so against the stored board rather than silently",
    emptyOut.reasons.some((r) => /no open tasks at all/.test(r)),
    JSON.stringify(emptyOut.reasons)
  );
  // WHAT THESE ROWS ARE, corrected. A previous version of this comment said
  // capacity_tasks was READ BY NOTHING and that the retention rule therefore
  // protected no rendered figure. That was wrong when it was written and it was
  // wrong in the dangerous direction, because it was the stated premise of a
  // recommendation to delete the table: re-grepped 13 Aug, loadBoards at
  // src/lib/capacity/client-map.ts:321 selects project_gids and project_names off
  // capacity_tasks, buildReview calls it at :681, and
  // src/app/api/v1/admin/capacity-client-map/route.ts:37 and :82 call buildReview
  // for /admin/capacity-client-map. Three figures on that screen are these rows:
  // boardsSeen, unresolvedOpenTasks, and the order of the boards that need a
  // person, which is by open work riding on each.
  //
  // So emptying this table on one bad read is not a mirror going stale. It is the
  // mapping screen reporting zero boards and zero unresolved work, on the screen
  // that decides whose book a board's tasks are counted in - which understates
  // load on /capacity too, one step later. It is also still the input the PLAN 8d
  // drill-down will read. capacity_person_load below has exactly one reader,
  // listUnregisteredAssignees at people.ts:556, and that one does not select
  // `truncated`.
  eq(
    "ALL THREE STORED TASKS SURVIVE - the mirror does not empty itself on one bad read",
    (store.get("capacity_tasks") ?? []).length,
    3
  );
  check(
    "and the person row survives with it",
    (store.get("capacity_person_load") ?? []).some((r) => r.assignee_email === NICOLE),
    JSON.stringify((store.get("capacity_person_load") ?? []).map((r) => r.assignee_email))
  );
  // This run wrote NO person rows at all - `people` is empty - so the only thing
  // that can stamp Nicole's carried row is markCarriedRowsUnconfirmed, and it has
  // to run on the suspect path too. Gate that call on the run being clean and the
  // main scenario still passes while this goes red.
  check(
    "and says UNCONFIRMED on it, because a bad read leaves counts nobody re-confirmed",
    (store.get("capacity_person_load") ?? []).find((r) => r.assignee_email === NICOLE)?.truncated === true,
    JSON.stringify((store.get("capacity_person_load") ?? []).find((r) => r.assignee_email === NICOLE) ?? null)
  );

  // ══════════════════════════════════════════════════════════════════════════
  // 10c. A BLIND RUN, AGAINST A MIRROR THAT IS ALREADY PAST THE AGE BOUND.
  //
  // dropRowsPastMaxAge is the one place in this file that deletes rows nobody has
  // re-confirmed, whatever the reason. It is bounded by a single line -
  // `if (result.projectsSwept <= 0) return { deletedTasks: 0 }` - and NOTHING
  // pinned it: measured 13 Aug, replacing that line with `if (false)` ran 135
  // passed, 0 failed, byte-identical output.
  //
  // Two ordinary events reach projectsSwept === 0 with no exception anywhere:
  // ASANA_ACCESS_TOKEN unset (sweepAsanaCapacity returns early with a truncation
  // reason and zero projects) and listActiveProjects throwing on a revoked token
  // or an Asana outage (same early return, different reason). Neither is rare and
  // neither is loud. Once either has been true for TASK_MAX_AGE_MS - seven days,
  // 336 silent sweeps - every stored row is past the cutoff at once, so ONE blind
  // run with the guard gone empties capacity_tasks and capacity_person_load
  // completely: measured with `if (false)` against this fixture, deletedStale 3,
  // both tables left [].
  //
  // The rows here are stamped ANCIENT, eight days before RUN_NOW, so the age bound
  // WOULD fire if it were allowed to. The gate is the only thing standing between
  // a revoked token and the total loss of the mapping screen's board list and the
  // registry screen's unattributed load.
  store.set("capacity_sweeps", [priorSweep({ sweep_id: "blind-prev", started_at: `${TODAY}T17:00:00.000Z` })]);
  store.set("capacity_tasks", [
    priorTask("9301", NICOLE, [PROJ_PARADISE.gid], ANCIENT),
    priorTask("9302", MORGAN, [GONE_BOARD], ANCIENT),
  ]);
  store.set("capacity_person_load", [
    priorLoad(NICOLE, ANCIENT, [PROJ_PARADISE.gid]),
    priorLoad(MORGAN, ANCIENT, [GONE_BOARD]),
  ]);
  const blind = {
    ...result,
    sweepId: `${TODAY}T17:30:00.000Z`,
    startedAt: `${TODAY}T17:30:00.000Z`,
    truncated: true,
    truncationReasons: ["ASANA_ACCESS_TOKEN is not configured - no Asana data was read"],
    projectsTotal: 0,
    projectsSwept: 0,
    sweptProjectGids: [] as string[],
    tasks: [] as typeof swept,
    people: [] as typeof people,
    openTasks: 0,
    unassignedTasks: 0,
    assignedOpenTasks: 0,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blindOut = await sweepMod.persistSweep(db as any, blind as any, { now: RUN_NOW });
  eq("a blind run deletes NOTHING, even against a mirror older than the age bound", blindOut.deletedStale, 0);
  eq(
    "both stored task rows survive a run that read no board at all",
    (store.get("capacity_tasks") ?? []).map((r) => String(r.task_gid)).sort(),
    ["9301", "9302"]
  );
  eq(
    "and so do both person rows, so the registry screen does not go blank with the sweep",
    (store.get("capacity_person_load") ?? []).map((r) => String(r.assignee_email)).sort(),
    [MORGAN, NICOLE].sort()
  );
  // The rows survive AND they say they are unconfirmed. Retention that reads as
  // fresh is the failure this file exists for.
  check(
    "and every surviving row says UNCONFIRMED, because nothing re-read them",
    (store.get("capacity_person_load") ?? []).every((r) => r.truncated === true),
    JSON.stringify((store.get("capacity_person_load") ?? []).map((r) => [r.assignee_email, r.truncated]))
  );
  eq(
    "the blind run is recorded as partial, not as a clean run that found nothing",
    (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === blind.sweepId)?.status,
    "partial"
  );
  // THE CONVERSE, so the assertions above cannot be satisfied by an age bound that
  // never fires at all. The same fixture, the same ancient rows, one board read in
  // full: now the bound IS allowed to work and the rows go. Without this, deleting
  // the body of dropRowsPastMaxAge passes 10c outright.
  store.set("capacity_tasks", [
    priorTask("9401", NICOLE, [PROJ_PARADISE.gid], ANCIENT),
    priorTask("9402", MORGAN, [GONE_BOARD], ANCIENT),
  ]);
  store.set("capacity_person_load", [
    priorLoad(NICOLE, ANCIENT, [PROJ_PARADISE.gid]),
    priorLoad(MORGAN, ANCIENT, [GONE_BOARD]),
  ]);
  const sighted = {
    ...blind,
    sweepId: `${TODAY}T17:45:00.000Z`,
    startedAt: `${TODAY}T17:45:00.000Z`,
    projectsTotal: 1,
    projectsSwept: 1,
    sweptProjectGids: [PROJ_PARADISE.gid],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sightedOut = await sweepMod.persistSweep(db as any, sighted as any, { now: RUN_NOW });
  eq("a run that DID read a board ages the same ancient rows out", sightedOut.deletedStale, 2);
  eq("leaving the mirror empty, which is the bound doing its job", (store.get("capacity_tasks") ?? []).length, 0);

  // ══════════════════════════════════════════════════════════════════════════
  // 10d. THE ROW A HARD KILL STRANDS.
  //
  // persistSweep writes its ledger row as `running` BEFORE the task rows, and the
  // docstring calls the crash window safe because the stranded row renders as
  // stale. That was not true. read.ts's latestSweepIncomplete tests
  // `truncated || status === "failed" || status === "partial"`, and `running` is
  // in neither list, so a row left at running with truncated = false rendered the
  // whole page as a healthy, untruncated team until the next cron 30 minutes
  // later. The bg handler's catch repairs the EXCEPTION path through
  // recordSweepFailure; a hard kill - OOM, redeploy, instance recycle - runs no
  // catch at all, and that is the window this covers.
  //
  // Provoked by removing capacity_tasks from the schema, so the task upsert gets
  // the same PGRST205 an unapplied migration returns and persistSweep throws
  // between the two ledger writes. Asserted through the REAL reader, not through a
  // transcription of its predicate, because a transcription would agree with
  // whatever it was copied from.
  const savedTasksSchema = schema.get("capacity_tasks")!;
  store.set("capacity_sweeps", []);
  schema.delete("capacity_tasks");
  const killed = {
    ...result,
    sweepId: `${TODAY}T18:00:00.000Z`,
    startedAt: `${TODAY}T18:00:00.000Z`,
    truncationReasons: [] as string[],
  };
  let killedThrew: unknown = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await sweepMod.persistSweep(db as any, killed as any, { now: RUN_NOW });
  } catch (e) {
    killedThrew = e;
  }
  schema.set("capacity_tasks", savedTasksSchema);
  check(
    "a write that fails mid-persist throws rather than finishing the ledger row",
    killedThrew instanceof Error && /capacity_tasks/.test((killedThrew as Error).message),
    killedThrew instanceof Error ? (killedThrew as Error).message : `threw=${JSON.stringify(killedThrew)}`
  );
  const stranded = (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === killed.sweepId);
  eq("the stranded row is still 'running', which is the state a hard kill leaves", stranded?.status, "running");
  eq(
    "and it was written TRUNCATED up front, because 'running' is not one of the reader's incomplete states",
    stranded?.truncated,
    true
  );
  const strandedFleet = await read.loadFleet();
  check(
    "so the page reads INCOMPLETE off a stranded row rather than rendering a healthy team",
    strandedFleet.status === "ok" && strandedFleet.snapshot.truncated === true,
    strandedFleet.status === "ok" ? `truncated=${strandedFleet.snapshot.truncated}` : strandedFleet.status
  );
  // And the flag is not simply hardcoded on for ever: the finalize write is what
  // clears it, and 10a/10b above both assert the partial direction. A complete run
  // over the same tables has to come back out as untruncated.
  store.set("capacity_sweeps", []);
  store.set("capacity_tasks", []);
  store.set("capacity_person_load", []);
  const clean = {
    ...result,
    sweepId: `${TODAY}T18:30:00.000Z`,
    startedAt: `${TODAY}T18:30:00.000Z`,
    truncationReasons: [] as string[],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cleanOut = await sweepMod.persistSweep(db as any, clean as any, { now: RUN_NOW });
  eq("a run that finishes clears the up-front flag rather than leaving it set", cleanOut.truncated, false);
  const finalized = (store.get("capacity_sweeps") ?? []).find((r) => r.sweep_id === clean.sweepId);
  eq("the finalized row says succeeded", finalized?.status, "succeeded");
  eq("and untruncated, so an honest run is never left reading as partial", finalized?.truncated, false);

  await server.close();
}

main()
  .then(() => {
    if (passed === 0) {
      console.error("\nNO ASSERTIONS RAN. That is a failure, not a pass.");
      process.exit(1);
    }
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      for (const f of failures) console.error(`  FAILED: ${f}`);
      process.exit(1);
    }
    console.log("capacity end-to-end: OK");
    process.exit(0);
  })
  .catch((err) => {
    // NO SKIP. Any throw at all is a failure, including a connection refused, a
    // missing migration and a parse error. The previous live round trip caught these
    // and logged SKIP, which is how a broken chain reported green.
    console.error(`\nUNCAUGHT: ${err instanceof Error ? err.stack : String(err)}`);
    console.error(`\n${passed} passed, ${failures.length + 1} failed`);
    process.exit(1);
  });
