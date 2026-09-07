// Behavioural proof of the capacity FLEET and PERSON views: the real model.ts
// derivations, and the real read.ts driven by the real @supabase/supabase-js
// against a PostgREST stand-in whose column sets are parsed out of the real
// migrations.
//
//   npx tsx scripts/capacity-views-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP anywhere in it. Every
// assertion runs on every invocation or the run is a failure; a proof that
// reports success when it proved nothing is worse than no proof, and this repo
// has already paid for that once with a live round trip that logged SKIP on
// every failure path and exited 0.
//
// -- WHAT THIS FILE IS FOR, AND WHY IT IS NOT capacity-e2e.ts -----------------
// capacity-e2e.ts proves the SEAM: fixture Asana JSON through the parser, the
// writers, the migrations and back out through the reader. It proves the chain
// connects. Every defect this file exists for was live while that chain connected
// perfectly, because they are all defects of what the connected chain SAYS: a
// room figure of 0 that meant "we could not compute it", an average whose
// numerator and denominator counted different clients, a disagreement callout
// manufactured against a band that agreed, a trend panel explaining a failed read
// as an empty history, and a self-report reporting success while filing itself
// into a week nothing queries.
//
// So the assertions here are about SENTENCES AND FIGURES ON SCREEN, and every one
// of them is mutation tested: scripts/capacity-views-mutants.ts reintroduces the
// defect each assertion is meant to catch, one at a time, and requires this file
// to exit non-zero for each. An assertion that cannot be made to fail is a defect
// in the proof, and that driver is what stops this file becoming one.
//
// -- THE JSX IS RENDERED HERE, AND IT USED NOT TO BE ------------------------
// This block used to say "the React components are not rendered", because they
// import a CSS module through the "@/" alias that `npx tsx` cannot resolve. The
// consequence was measured by a reviewer: ten separate reverts of the JSX half
// of four shipped fixes ALL survived this file, at 97 passed, 0 failed, exit 0.
// Every sentence had been moved into model.ts and proved there, and then the
// components were free to print something else - which is what "Not measured",
// the caveat captions, the green check mark, the trend's reason, "room for
// null" and the weight-per-client denominator each did, unwatched.
//
// So the alias is resolved rather than avoided. `installComponentHooks` below
// registers three things on Node's CJS loader - the "@/" prefix, a CSS-module
// stand-in whose class names are their own keys, and a plain <a> for next/link -
// and the REAL FleetView, PersonView, Skyline, RankedActions and TrendPanel are
// rendered with the real react-dom/server. Only the framework link and the
// stylesheet are stubs; every line of our own JSX runs.
//
// -- WHAT IS STILL NOT COVERED, STATED RATHER THAN IMPLIED ------------------
// The CSS itself. Class names render as their own keys, so this file proves
// which class was asked for and never what that class looks like. Layout,
// colour and contrast are not testable here and are not claimed.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import Module from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AddressInfo } from "node:net";
// TYPE ONLY, so it is erased before installComponentHooks() runs and no CSS module
// is resolved by it. The fixture below is built from the REAL FleetSnapshot rather
// than from a hand-copied shape, so a field added to the snapshot cannot be left out
// of every render this file makes without tsc saying so - which is how the
// unassigned-clients tile stayed unreachable and unasserted for four rounds.
import type { ClientRow, FleetSnapshot } from "../src/components/capacity/model";
// TYPE ONLY, same reason as the line above: erased before the loader hooks run.
import type { PersonTasksRead } from "../src/components/capacity/read";

const REPO = join(__dirname, "..");
const MIGRATIONS = join(REPO, "supabase", "migrations");

// ============================================================================
// 1. Assertions. Loud, counted, fatal.
// ============================================================================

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
  check(name, a === b, a === b ? String(a) : `got ${a}, expected ${b}`);
}

/** The string on screen must CONTAIN this. */
function says(name: string, actual: string, needle: string): void {
  const ok = actual.includes(needle);
  check(name, ok, ok ? `"${actual}"` : `got "${actual}", expected it to contain "${needle}"`);
}

/** The string on screen must NOT contain this. Every defect in this round was a
 *  sentence that was present and false, so this is the shape most of them take. */
function neverSays(name: string, actual: string, needle: string): void {
  const bad = actual.includes(needle);
  check(name, !bad, bad ? `got "${actual}", which must NOT contain "${needle}"` : `"${actual}"`);
}

/** NODE_ENV is readonly on Node's own typings, and this file has to flip it: the
 *  production branch of degradeOrThrow is what every page-level assertion is
 *  about, and the development branch is its own assertion. Same helper, and the
 *  same reason, as scripts/capacity-e2e.ts. */
function setNodeEnv(value: "development" | "production"): void {
  (process.env as Record<string, string>)["NODE_ENV"] = value;
}

function fatal(message: string): never {
  console.error(`\nFATAL: ${message}`);
  process.exit(1);
}

// ============================================================================
// 1b. Rendering the real components.
//
//     Three hooks on the CJS loader, and no bundler:
//       - "@/x"          -> <repo>/src/x, which is tsconfig's own paths entry.
//       - "*.module.css" -> a Proxy returning each key as its own class name, so
//                           `s.panel` renders class="panel" and an assertion can
//                           see WHICH class a branch asked for.
//       - next/link      -> a plain <a>. Next's own Link needs a router context
//                           and proves nothing about our JSX; the href it is
//                           given is ours and survives.
//     globalThis.React is set because esbuild picks its JSX transform from
//     tsconfig, and under the classic transform a component that imports no
//     React resolves the global one. Setting it makes this file work under
//     either transform rather than only under the one the repo happens to
//     configure today.
// ============================================================================

type LoaderInternals = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (mod: { exports: unknown }, filename: string) => void>;
};

function installComponentHooks(): void {
  const M = Module as unknown as LoaderInternals;
  (globalThis as unknown as { React: typeof React }).React = React;

  const classNames = new Proxy(
    {},
    {
      // "__esModule" and "default" must answer undefined: esbuild's interop
      // reads __esModule first, and a truthy answer would make `s` the string
      // "default" instead of this proxy, silently blanking every className.
      get: (_t, key) =>
        typeof key === "string" && key !== "__esModule" && key !== "default" ? key : undefined,
    }
  );
  M._extensions[".css"] = (mod) => {
    mod.exports = classNames;
  };

  const LinkStub = (props: Record<string, unknown>) => {
    const { href, children, ...rest } = props as { href: string; children?: React.ReactNode };
    return React.createElement("a", { href, ...rest }, children);
  };

  const origLoad = M._load;
  M._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "next/link") return { __esModule: true, default: LinkStub };
    // revalidatePath needs a Next request store. The action's call to it is
    // after every decision this file asserts, so a no-op is honest here: what is
    // proved is what the action decides and writes, not that Next revalidated.
    if (request === "next/cache") return { __esModule: true, revalidatePath: () => {} };
    const rewritten = request.startsWith("@/") ? join(REPO, "src", request.slice(2)) : request;
    return origLoad.call(this, rewritten, parent, isMain);
  };
}

/** React escapes apostrophes and slashes in text. Assertions are written in the
 *  words a person reads, so the markup is turned back into those words first. */
function readable(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The rendered page, as the words on it. Tags are kept: several assertions are
 *  about a tile being absent rather than a sentence being wrong. */
function render(el: React.ReactElement): string {
  return readable(renderToStaticMarkup(el));
}

/**
 * The markup from `from` up to the next `to`, so an assertion can be made about
 * ONE tile rather than about the page.
 *
 * This is not fussiness. roomLabel's "room not measured" appears twice in the
 * skyline - the mobile roster line and the hover card - and an assertion against
 * the whole page would have stayed green with the hover card reverted to
 * printing "room for" over a null. Returns "" when the anchor is missing, which
 * fails the assertion that uses it rather than passing it vacuously.
 */
function between(html: string, from: string, to: string): string {
  const i = html.indexOf(from);
  if (i < 0) return "";
  const j = html.indexOf(to, i + from.length);
  return html.slice(i, j < 0 ? html.length : j);
}

/** The all-clear glyph RankedActions renders as &#10003;. Written as an escape
 *  so this file stays plain ASCII. */
const TICK = "\u2713";

// ============================================================================
// 2. The migrations decide the column sets, so this file cannot drift from them.
//    Selecting a column no migration defines returns the same 42703 production
//    returns, which is what makes the two new client-week columns a real test.
// ============================================================================

const NOT_A_COLUMN = new Set([
  "constraint",
  "primary",
  "unique",
  "check",
  "foreign",
  "exclude",
  "like",
]);

type Store = Map<string, Array<Record<string, unknown>>>;

function parseMigrationColumns(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), "utf8");

    const createRe = /create table if not exists\s+(?:public\.)?(\w+)\s*\(/gi;
    let m: RegExpExecArray | null;
    while ((m = createRe.exec(sql)) !== null) {
      const table = m[1];
      // Balance the parens from the opening one so a column with its own
      // parenthesised type or check does not end the block early.
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < sql.length && depth > 0; i += 1) {
        if (sql[i] === "(") depth += 1;
        else if (sql[i] === ")") depth -= 1;
      }
      const body = sql.slice(m.index + m[0].length, i - 1);
      const cols = out.get(table) ?? new Set<string>();
      for (const rawLine of body.split("\n")) {
        const line = rawLine.trim().replace(/--.*$/, "").trim();
        const first = line.split(/[\s(,]/)[0]?.toLowerCase() ?? "";
        if (!/^[a-z][a-z0-9_]*$/.test(first)) continue;
        if (NOT_A_COLUMN.has(first)) continue;
        cols.add(first);
      }
      out.set(table, cols);
    }

    const alterRe = /alter table\s+(?:public\.)?(\w+)\s+add column if not exists\s+(\w+)/gi;
    while ((m = alterRe.exec(sql)) !== null) {
      const cols = out.get(m[1]) ?? new Set<string>();
      cols.add(m[2].toLowerCase());
      out.set(m[1], cols);
    }
  }
  return out;
}

// ============================================================================
// 3. A PostgREST stand-in, with fault injection.
//
//    A fake supabase client would let read.ts agree with a schema neither side
//    checks. This runs the REAL @supabase/supabase-js over real HTTP, so the URL
//    building, the filter encoding and the PostgREST error shapes are exercised
//    rather than imagined. `inject` is what lets the transient-failure paths -
//    the ones PLAN 8e keeps the page alive for, and the ones three of these
//    defects live on - be reached at all.
// ============================================================================

const OPERATORS = new Set(["eq", "neq", "lt", "lte", "gt", "gte", "is"]);

/** table -> the error to answer with instead of data. Mutated between phases. */
const inject = new Map<string, { status: number; code: string; message: string }>();

function coerce(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  return raw;
}

function compare(op: string, a: unknown, b: unknown): boolean {
  const l = a === null || a === undefined ? null : a;
  switch (op) {
    case "eq":
      return String(l) === String(b);
    case "neq":
      return String(l) !== String(b);
    case "is":
      return l === b;
    case "lt":
      return String(l) < String(b);
    case "lte":
      return String(l) <= String(b);
    case "gt":
      return String(l) > String(b);
    case "gte":
      return String(l) >= String(b);
    default:
      return false;
  }
}

function pgError(res: ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ code, message, details: null, hint: null }));
}

function startPostgrest(schema: Map<string, Set<string>>, store: Store) {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const table = url.pathname.replace(/^\/rest\/v1\//, "");

    const bad = inject.get(table);
    if (bad) return pgError(res, bad.status, bad.code, bad.message);

    const columns = schema.get(table);
    if (!columns) {
      return pgError(res, 404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
    }
    const rows = store.get(table) ?? [];

    const filters: Array<{ column: string; op: string; value: unknown }> = [];
    let selectCols: string[] | null = null;
    let orderBy: { column: string; desc: boolean } | null = null;
    let limit: number | null = null;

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
      if (key === "offset" || key === "columns" || key === "on_conflict" || key === "and" || key === "or") continue;
      const dot = value.indexOf(".");
      const op = dot === -1 ? "eq" : value.slice(0, dot);
      if (!OPERATORS.has(op)) continue;
      filters.push({ column: key, op, value: coerce(dot === -1 ? value : value.slice(dot + 1)) });
    }

    for (const col of [...(selectCols ?? []), ...filters.map((f) => f.column), ...(orderBy ? [orderBy.column] : [])]) {
      if (col === "*" || col === "count") continue;
      if (!columns.has(col)) return pgError(res, 400, "42703", `column ${table}.${col} does not exist`);
    }

    const match = (r: Record<string, unknown>) => filters.every((f) => compare(f.op, r[f.column], f.value));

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
      const body = selectCols
        ? found.map((r) => Object.fromEntries(selectCols.map((c) => [c, r[c] ?? null])))
        : found;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(req.method === "HEAD" ? "" : JSON.stringify(body));
    }

    // ── THE WRITE PATH. saveSelfReport is the only thing in this route that
    //    writes, and it is driven at the end of this file, so the POST that
    //    supabase-js actually sends has to land somewhere that checks it against
    //    the same migration column set every read is checked against. An upsert
    //    naming a column no migration defines fails here exactly as it fails in
    //    production, rather than being accepted by a fake.
    if (req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        let payload: unknown;
        try {
          payload = JSON.parse(raw || "null");
        } catch {
          return pgError(res, 400, "PGRST102", "the request body could not be parsed as json");
        }
        const items = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
        for (const item of items) {
          for (const col of Object.keys(item)) {
            if (!columns.has(col)) return pgError(res, 400, "42703", `column ${table}.${col} does not exist`);
          }
        }
        // PostgREST only merges when BOTH the on_conflict key and the
        // resolution=merge-duplicates preference are present, so neither is
        // assumed here.
        const conflict = (url.searchParams.get("on_conflict") ?? "")
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
        const merge = /merge-duplicates/.test(String(req.headers["prefer"] ?? ""));
        const current = [...(store.get(table) ?? [])];
        for (const item of items) {
          const at =
            merge && conflict.length > 0
              ? current.findIndex((r) => conflict.every((c) => String(r[c]) === String(item[c])))
              : -1;
          if (at >= 0) current[at] = { ...current[at], ...item };
          else current.push({ ...item });
        }
        store.set(table, current);
        res.writeHead(201, { "content-type": "application/json" });
        res.end("");
      });
      return;
    }

    return pgError(res, 405, "PGRST105", `this stand-in serves reads and upserts, got ${req.method}`);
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

// ============================================================================
// 4. The boards. Every figure below is stated so the arithmetic can be checked
//    by hand against the assertion that reads it.
// ============================================================================

const CEILING = 38; // CAPACITY_THRESHOLDS.seedCeiling, asserted below rather than assumed.

type Person = {
  slug: string;
  email: string;
  name: string;
  title: string | null;
  clients: number;
  clientsOffSheet: number;
  load: number;
  ceiling: number;
  ceilingProvenance: "seed" | "own" | "blend" | "borrowed" | "clamped" | "uncalibrated";
  ceilingConfidence: "high" | "medium" | "low" | null;
  ceilingWeeks: number | null;
  open: number;
  dated: number;
  overdue: number;
  weightMode: "proxy";
  selfReport: "room" | "about_right" | "underwater" | null;
};

/** The real snapshot, with this file's own structural Person in it. `books` is
 *  empty in every render below; the skyline's hover card is driven from the reads
 *  further down, which build their books through the real deriveClients. */
type FleetSnapshotShape = Omit<FleetSnapshot, "people" | "books"> & {
  people: Person[];
  books: Record<string, never>;
};

function person(over: Partial<Person> & { name: string; load: number }): Person {
  const slug = over.slug ?? over.name.toLowerCase();
  return {
    slug,
    email: over.email ?? `${slug}@hiddengem.media`,
    title: null,
    clients: 0,
    clientsOffSheet: 0,
    ceiling: CEILING,
    ceilingProvenance: "seed",
    ceilingConfidence: null,
    ceilingWeeks: null,
    open: 30,
    dated: 20,
    overdue: 1, // 5% late, comfortably inside the 15% healthy boundary
    weightMode: "proxy",
    selfReport: null,
    ...over,
    load: over.load,
  };
}

/**
 * BOARD A - the six-person board from the defect report, reproduced exactly.
 *
 * loads 44, 40, 32, 28, 16, 8 -> 168 total. Two sheet clients each -> 12.
 * Five off-sheet clients each -> 30. So the matched denominator is 42.
 *
 *   average over SHEET clients only : 168 / 12 = 14.0   (the defect)
 *   average over the whole book     : 168 / 42 =  4.0   (the fix)
 *
 * and the headroom that falls out of each, with a ceiling of 38:
 *
 *   at 14.0 : floor(6/14)=0  floor(10/14)=0  floor(22/14)=1  floor(30/14)=2  -> 3
 *   at  4.0 : floor(6/4) =1  floor(10/4) =2  floor(22/4) =5  floor(30/4) =7  -> 15
 *
 * Nicole at 44 and Makenna at 40 are both past 38, so both band "over" and
 * neither has room. Those two figures, 3 and 15, are the Headroom KPI: the top
 * left tile of the fleet view and the single number the page exists to produce.
 */
const BOARD_A: Person[] = [
  person({ name: "Nicole", load: 44, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 8 }),
  person({ name: "Makenna", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 5 }),
  person({ name: "Alicia", load: 32, clients: 2, clientsOffSheet: 5 }),
  person({ name: "Anna", load: 28, clients: 2, clientsOffSheet: 5 }),
  person({ name: "Chiara", load: 16, clients: 2, clientsOffSheet: 5 }),
  person({ name: "Charlie", load: 8, clients: 2, clientsOffSheet: 5 }),
];

/**
 * BOARD B - room 0 with real headroom underneath it, which is defect 1 proper.
 *
 * Total load 72 over a book of 9 -> average 8.0. Alicia has 38 - 32 = 6 spare,
 * and floor(6 / 8) is 0. So room is a MEASURED zero and she still has six points
 * of headroom, and the sentence for that is not "at her ceiling": PersonView
 * prints "6 to spare" from the same two numbers four lines further down the same
 * screen. This case survives the defect 2 fix, which is why it is its own board.
 */
const BOARD_B: Person[] = [
  person({ name: "Heavy", load: 40, clients: 3, clientsOffSheet: 2 }),
  person({ name: "Alicia", load: 32, clients: 2, clientsOffSheet: 2, selfReport: "room" }),
];

/**
 * BOARD C - nothing on the board has a client at all, so no average exists.
 *
 * Both loads come from self-reported unquantified weight, which is real work with
 * no client row: PLAN section 5's "log unquantified work ... it feeds the load
 * number". clients and clientsOffSheet are both zero, so the denominator is zero
 * and there is no observed weight per client to divide by. This is the board that
 * produced four separate all-clear claims out of a quantity nothing measured.
 */
const BOARD_C: Person[] = [
  person({ name: "Nicole", load: 5.7, dated: 10, overdue: 1, selfReport: "room" }),
  person({ name: "Anna", load: 9.2, dated: 10, overdue: 1 }),
];

/**
 * BOARD D - PART of the board is measured and part of it is not, which is where
 * a partial figure gets quietly presented as a whole one.
 *
 * roomFor answers a MEASURED zero for anybody who is not banded healthy, because
 * "she is over, so nothing goes to her" needs no average, and it answers null for
 * a healthy person when there is no average. So a board with no clients on it at
 * all still splits: the person past her ceiling has a room figure and the person
 * inside hers does not. Every "of N" and every "the other N" sentence on the page
 * is reachable only through this shape, which is why it is its own board rather
 * than a variant of C.
 *
 *   Over    load 44 of 38 -> band over      -> room 0     (measured)
 *   Nicole  load 5.7 of 38 -> band healthy  -> room null  (not measured)
 */
const BOARD_D: Person[] = [
  person({ name: "Over", load: 44, dated: 20, overdue: 9 }),
  person({ name: "Nicole", load: 5.7, dated: 10, overdue: 1 }),
];

/**
 * BOARD E - the same split, with NOTHING for the action list to rank.
 *
 * Stretched rather than over, so rankedActions emits no "do not add" card; no
 * room anywhere, so it emits no placement card; and no client on any book, so it
 * emits no density card. An empty list over a half-measured board is the exact
 * state the green check mark used to appear in.
 *
 *   Stretched  load 36 of 38 = 0.947 utilisation -> stretched -> room 0
 *   Nicole     load 5.7 of 38                    -> healthy   -> room null
 */
const BOARD_E: Person[] = [
  person({ name: "Stretched", load: 36, dated: 20, overdue: 1 }),
  person({ name: "Nicole", load: 5.7, dated: 10, overdue: 1 }),
];

/**
 * BOARD F - two people in the SAME band for two different reasons, which is the
 * distinction the rebalance card used to flatten.
 *
 * bandOf is the worse of two readings, so "over" arrives by two independent
 * routes and the action that fixes one does nothing for the other:
 *
 *   Nicole  44 of 38, 45% late  -> utilisation 1.16, over on BOTH readings
 *   Dates   20 of 38, 45% late  -> utilisation 0.53, over on the DUE DATES only
 *   Calm    10 of 38,  5% late  -> healthy, and the placement card's target
 *
 * Dates carries eighteen unused points of ceiling. Rebalancing her book is the
 * wrong action and "that is a heavy book rather than a due-date problem" is the
 * one sentence about her that is false. Her densities are what put her on the
 * card: 2.9 per client against Calm's 0.5.
 */
const BOARD_F: Person[] = [
  person({ name: "Nicole", load: 44, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 9 }),
  person({ name: "Dates", load: 20, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 9 }),
  person({ name: "Calm", load: 10, clients: 20, clientsOffSheet: 0, dated: 20, overdue: 1 }),
];

// ============================================================================
// 5. The run.
// ============================================================================

async function main(): Promise<void> {
  // Before ANY component or "@/"-importing module is loaded, and this file loads
  // both further down.
  installComponentHooks();

  const schema = parseMigrationColumns();
  for (const t of [
    "capacity_person_weeks",
    "capacity_client_weeks",
    "capacity_people",
    "capacity_self_reports",
    "capacity_sweeps",
  ]) {
    if (!schema.has(t)) fatal(`no create table for ${t} was found in supabase/migrations`);
  }

  const store: Store = new Map();
  const server = await startPostgrest(schema, store);
  process.env.NEXT_PUBLIC_SUPABASE_URL = server.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key-for-the-stand-in";
  // Production, so degradeOrThrow degrades rather than throwing, which is the
  // branch every page-level assertion below is about. The development branch is
  // asserted separately at the end, by flipping this.
  setNodeEnv("production");

  // Imported AFTER the env is set: getOpsDb() caches its client on first call.
  const model = await import("../src/components/capacity/model");
  const read = await import("../src/components/capacity/read");
  const { CAPACITY_THRESHOLDS } = await import("../src/lib/capacity/config");

  eq("the seeded ceiling this file assumes is the one config.ts declares", CAPACITY_THRESHOLDS.seedCeiling, CEILING);

  // ==========================================================================
  // DEFECT 2. The average counts the same clients in the numerator and the
  // denominator, and the Headroom KPI moves 5x on it.
  // ==========================================================================
  console.log("\n-- defect 2: avgWeightPerClient, matched populations --");

  eq("board A average is the load over the WHOLE book, 168 / 42", model.avgWeightPerClient(BOARD_A), 4);
  check(
    "and it is NOT the load over the sheet's clients alone, 168 / 12",
    model.avgWeightPerClient(BOARD_A) !== 14,
    `got ${model.avgWeightPerClient(BOARD_A)}`
  );

  const rowsA = model.rankPeople(BOARD_A);
  const headA = model.totalHeadroom(rowsA);
  eq("the Headroom KPI on board A is 15", headA.total, 15);
  eq("measured over all six rows", [headA.measured, headA.unmeasured], [6, 0]);
  eq(
    "per person, room is 0, 0, 1, 2, 5, 7 heaviest first",
    rowsA.map((r) => r.room),
    [0, 0, 1, 2, 5, 7]
  );

  const actionsA = model.rankedActions(rowsA);
  says("the placement card names Charlie, who has the most room", actionsA[0]?.act ?? "", "Give the next client to Charlie");
  // Re-pinned 7 Sep 2026: the card leads with spare tasks and says "about 7
  // clients at the team's average", so the figure it must and must not quote is
  // the client count after "about".
  says("and quotes 7 rather than 2", actionsA[0]?.why ?? "", "about 7 clients");
  neverSays("the placement card does not quote the inflated figure", actionsA[0]?.why ?? "", "about 2 clients");
  says("and it leads with the measured unit, spare tasks", actionsA[0]?.why ?? "", "more tasks, about 7 clients at the team's average of");
  says("the do-not-add card names the person furthest past the ceiling", actionsA[1]?.act ?? "", "Do not add to Nicole");
  says("the rebalance card names the densest unclaimed book", actionsA[2]?.act ?? "", "Rebalance Makenna");
  says(
    "and its client count is the whole book, not the sheet's two",
    actionsA[2]?.why ?? "",
    "7 clients at 5.7 open tasks each"
  );

  // ==========================================================================
  // DEFECT 1. "At her ceiling" has to look at the ceiling.
  // ==========================================================================
  console.log("\n-- defect 1: room 0 with headroom underneath it --");

  eq("board B average is 72 / 9", model.avgWeightPerClient(BOARD_B), 8);
  const rowsB = model.rankPeople(BOARD_B);
  const alicia = rowsB.find((r) => r.person.name === "Alicia");
  if (!alicia) fatal("Alicia is missing from board B");
  eq("Alicia's band is healthy", alicia.band, "healthy");
  eq("her room is a measured zero: floor(6 / 8)", alicia.room, 0);
  eq("and she has six points of headroom", model.spare(alicia.person), 6);

  neverSays("roomLabel does not call her at their ceiling", model.roomLabel(alicia), "at their ceiling");
  says("roomLabel states the headroom it can see", model.roomLabel(alicia), "6 to spare");

  const ledeMgt = model.personLede(alicia, false);
  neverSays("personLede does not say she is right at the seeded estimate", ledeMgt, "right at the seeded estimate");
  says("personLede states the six points", ledeMgt, "6 to spare");
  const ledeOwn = model.personLede(alicia, true);
  neverSays("her own lede does not say her week is right at the estimate", ledeOwn, "right at the estimate");
  says("her own lede states the six points", ledeOwn, "6 to spare");

  const verdict = model.personVerdict(alicia);
  neverSays("personVerdict does not say it stops working if we add to it", verdict, "it stops working if we add to it");
  says("personVerdict states the headroom and why it is not a client", verdict, "6 to spare");

  // The bar caption PersonView prints from the same two numbers, which is the
  // sentence every one of the above used to contradict on the same screen.
  eq("and the bar caption PersonView prints agrees with all of them", `${model.fmt(model.spare(alicia.person))} to spare`, "6 to spare");

  // Genuinely at the line is still the sentence it always was.
  const atLine = model.rankPeople([person({ name: "Exact", load: 38, clients: 4, clientsOffSheet: 0 })]);
  eq("a person exactly at their ceiling still reads at their ceiling", model.roomLabel(atLine[0]), "at their ceiling");

  // ==========================================================================
  // DEFECT 3. No average is not "no room". Null is the third answer.
  // ==========================================================================
  console.log("\n-- defect 3: the unmeasurable board --");

  eq("board C has no average at all", model.avgWeightPerClient(BOARD_C), null);
  const rowsC = model.rankPeople(BOARD_C);
  eq("so every room is null, not zero", rowsC.map((r) => r.room), [null, null]);
  eq("Nicole is still banded healthy, which IS measured", rowsC[0].band, "healthy");

  const headC = model.totalHeadroom(rowsC);
  eq("the Headroom KPI is not a number", headC.total, null);
  eq("and it says how much of the board it failed on", [headC.measured, headC.unmeasured], [0, 2]);

  neverSays("roomLabel does not say at their ceiling for a person at 5.7 of 38", model.roomLabel(rowsC[0]), "at their ceiling");
  says("roomLabel says the figure was not measured", model.roomLabel(rowsC[0]), "not measured");

  const subC = model.fleetSublede(rowsC);
  neverSays("the fleet sublede does not claim nobody has room", subC, "Nobody on the board has room");
  says("it says the figure could not be computed", subC, "could not be computed");

  eq("no action can be ranked", model.rankedActions(rowsC).length, 0);
  const reasonC = model.noActionsReason(headC);
  eq("and the empty panel is NOT an all clear", reasonC.clear, false);
  neverSays("it does not print the all-clear headline", reasonC.headline, "Nothing to act on this week");
  says("it says so in as many words", reasonC.body, "This is not an all clear");

  // The board that really is clear still reads as clear, or this assertion would
  // be catching nothing.
  const clearRows = model.rankPeople([person({ name: "Clear", load: 4, clients: 6, clientsOffSheet: 0 })]);
  const clearHead = model.totalHeadroom(clearRows);
  const clearActions = model.rankedActions(clearRows);
  check(
    "a board with a real room figure produces a real placement card",
    clearActions.length > 0 && clearHead.total !== null && clearHead.unmeasured === 0,
    `${clearActions.length} cards, headroom ${clearHead.total}`
  );
  eq(
    "and a board with nobody needing anything still reads as clear",
    model.noActionsReason({ total: 0, measured: 3, unmeasured: 0, spareTasks: 0, avgWeight: null, upTo: 0, near: [], cause: null }).clear,
    true
  );

  // -- the half-measured board, which is where a partial figure gets presented
  //    as a whole one. Reachable because roomFor answers a measured 0 for anyone
  //    who is not healthy without needing an average at all.
  const rowsD = model.rankPeople(BOARD_D);
  eq("board D splits: one measured zero and one unmeasured", rowsD.map((r) => r.room), [0, null]);
  const headD = model.totalHeadroom(rowsD);
  eq("the Headroom KPI is a real 0 over half the board", [headD.total, headD.measured, headD.unmeasured], [0, 1, 1]);
  const subD = model.fleetSublede(rowsD);
  neverSays("the sublede does not claim the whole board has no room", subD, "Nobody on the board has room");
  says("it says how much of the board it could not compute", subD, "could not be computed at all for one");

  const rowsE = model.rankPeople(BOARD_E);
  const headE = model.totalHeadroom(rowsE);
  eq("board E has nothing to rank", model.rankedActions(rowsE).length, 0);
  eq("over a half-measured board", [headE.total, headE.measured, headE.unmeasured], [0, 1, 1]);
  const reasonE = model.noActionsReason(headE);
  eq("and the empty panel is still not an all clear", reasonE.clear, false);
  neverSays("it does not print the all-clear headline either", reasonE.headline, "Nothing to act on this week");
  says("it names the person it could not measure", reasonE.body, "the other one");

  // A board with a room figure for everybody and no action needed is the only
  // thing that may show the check mark.
  const twoClear = model.totalHeadroom(model.rankPeople([person({ name: "A", load: 37.5, clients: 4 }), person({ name: "B", load: 37.5, clients: 4 })]));
  eq("a fully measured board with no room left is a genuine all clear", model.noActionsReason(twoClear).clear, true);

  // -- THE TWO BRANCHES rankPeople CANNOT REACH TODAY, ASSERTED ANYWAY --------
  //
  // personLede and personVerdict both guard "no room figure" and both are behind
  // an earlier guard on an empty book, and the two co-occur: roomFor returns null
  // only when avgWeightPerClient returned null, which happens only when the WHOLE
  // board's book is zero, which means this person's book is zero too, so the
  // empty-book branch returns first. That is a property of avgWeightPerClient
  // rather than of these two functions, and the day a load stops implying a book
  // it is the difference between a true sentence and a false one. So the branch
  // is driven directly here rather than left unproved: the mutant driver deletes
  // it and this goes red, which is the only thing that stops it rotting.
  const unmeasuredWithABook = {
    person: person({ name: "Hypothetical", load: 30, clients: 4, clientsOffSheet: 0 }),
    room: null,
    band: "healthy" as const,
    roomIfHealthy: null,
  };
  says(
    "with a book and no room figure, the lede says the average is what is missing",
    model.personLede(unmeasuredWithABook, false),
    "no observed tasks-per-client figure"
  );
  neverSays(
    "and it does not claim she is a client short of her ceiling",
    model.personLede(unmeasuredWithABook, false),
    "less than one more client"
  );
  says(
    "and the verdict refuses to give one",
    model.personVerdict(unmeasuredWithABook),
    "No room verdict"
  );

  // ==========================================================================
  // DEFECT 4. A manufactured disagreement is worse than none.
  // ==========================================================================
  console.log("\n-- defect 4: the self-report callout --");

  const nicoleC = rowsC[0];
  eq("Nicole answered that she has room", nicoleC.person.selfReport, "room");
  eq("there is no expectation to disagree with", model.expectedSelfReport(nicoleC), null);
  eq("so the numbers do not disagree with her", model.selfReportDisagrees(nicoleC), false);

  // A REAL disagreement still fires, which is the half that must not be lost.
  const underwaterOnAHealthyRow = model.rankPeople([
    person({ name: "Real", load: 8, clients: 6, clientsOffSheet: 0, selfReport: "underwater" }),
  ])[0];
  eq("a real disagreement is still surfaced", model.selfReportDisagrees(underwaterOnAHealthyRow), true);
  eq("and the band's own answer is still computed", model.expectedSelfReport(underwaterOnAHealthyRow), "room");

  // ==========================================================================
  // PLAN 8c. The sheet's client count is not the whole book, anywhere.
  // ==========================================================================
  console.log("\n-- PLAN 8c: both counts, everywhere a ratio is taken --");

  const offSheetOnly = model.rankPeople([
    person({ name: "Offsheet", load: 5.7, clients: 0, clientsOffSheet: 7, dated: 10, overdue: 1 }),
  ])[0];
  neverSays(
    "a manager whose clients are all off the management tab is not called clientless",
    model.personLede(offSheetOnly, false),
    "has no clients on the board yet"
  );
  neverSays(
    "and her verdict is not nothing to measure yet",
    model.personVerdict(offSheetOnly),
    "Nothing to measure yet"
  );
  // ONE DENOMINATOR FOR ONE RATIO. PersonView's tile, the skyline's hover card,
  // the mobile roster line and the rebalance card each divide her load by a
  // client count, and three of the four used to divide by the sheet's count
  // alone. weightPerClient is the one implementation all four now call, so the
  // figure cannot differ between two panels on the same screen.
  const sevenClients = person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5 });
  eq("weight per client divides by the whole book, 40 / 7", model.weightPerClient(sevenClients)?.toFixed(1), "5.7");
  check(
    "and not by the sheet's two, which would read 20.0",
    model.weightPerClient(sevenClients)?.toFixed(1) !== "20.0",
    String(model.weightPerClient(sevenClients))
  );
  eq("the book size the same panels print beside it agrees", model.bookSize(sevenClients), 7);
  eq(
    "and it is null rather than 0.0 for a person with no clients at all",
    model.weightPerClient(person({ name: "None", load: 5.7 })),
    null
  );

  // A genuinely empty book still reads as one.
  const trulyEmpty = model.rankPeople([person({ name: "Empty", load: 0, clients: 0, clientsOffSheet: 0, open: 0, dated: 0, overdue: 0 })])[0];
  says("a genuinely empty book still says so", model.personLede(trulyEmpty, false), "has no clients on the board yet");
  says("and its verdict still says so", model.personVerdict(trulyEmpty), "Nothing to measure yet");

  // ==========================================================================
  // THE REBALANCE CARD HAS TO ASK WHY SHE IS NOT HEALTHY.
  //
  // Two people in the same band for two different reasons. The card asserted
  // "that is a heavy book rather than a due-date problem" of whoever it landed
  // on, and named an action that does not touch a due-date problem.
  // ==========================================================================
  console.log("\n-- the rebalance card's driver --");

  const rowsF = model.rankPeople(BOARD_F);
  const dates = rowsF.find((r) => r.person.name === "Dates");
  const nicoleF = rowsF.find((r) => r.person.name === "Nicole");
  if (!dates || !nicoleF) fatal("board F is missing a row");
  eq("Dates is banded over", dates.band, "over");
  eq("Nicole is banded over too", nicoleF.band, "over");
  check(
    "but Dates is nowhere near her ceiling: 0.53 utilisation against a 0.92 boundary",
    (model.utilisation(dates.person) ?? 1) < CAPACITY_THRESHOLDS.stretchedUtilisation,
    String(model.utilisation(dates.person))
  );
  check(
    "while Nicole is past hers",
    (model.utilisation(nicoleF.person) ?? 0) > CAPACITY_THRESHOLDS.overUtilisation,
    String(model.utilisation(nicoleF.person))
  );
  eq("so the ONLY thing banding Dates is her due dates", model.pct(model.overdueShare(dates.person)), "45%");

  const actionsF = model.rankedActions(rowsF);
  eq("three cards, one per person", actionsF.length, 3);
  says("the third card is still about Dates", actionsF[2]?.act ?? "", "Dates");
  neverSays(
    "and it does not tell anyone to rebalance a book that is not the problem",
    actionsF[2]?.act ?? "",
    "Rebalance"
  );
  says("it names the action her state actually takes", actionsF[2]?.act ?? "", "Clear Dates's late work before adding");
  neverSays(
    "the reason does not claim her book is the problem rather than her dates",
    actionsF[2]?.why ?? "",
    "heavy book rather than a due-date problem"
  );
  says("it quotes the load and the ceiling that rule the book out", actionsF[2]?.why ?? "", "load is 20 against a ceiling of 38");
  // Re-pinned 6 Sep 2026: "late" is the board's word since lateness.ts, and "past
  // its due date" is no longer what the number means.
  says("and the share that rules the dates in", actionsF[2]?.why ?? "", "45% of their dated work that is late");
  // The property the function's own docblock claims: a card cannot contradict
  // the row beside it. This is that comparison, made rather than asserted.
  eq("the bar caption beside it says she is behind", model.roomLabel(dates), "no room while they are behind");
  check(
    "and the card agrees with it instead of denying it",
    (actionsF[2]?.why ?? "").includes("that is late"),
    actionsF[2]?.why ?? ""
  );

  // The heavy book is still called a heavy book. Stretched by LOAD at 0.95
  // utilisation, 5% late, so the original sentence is the true one here.
  const heavyOnly = model.rankPeople([
    person({ name: "Heavy", load: 36, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }),
  ]);
  const heavyCards = model.rankedActions(heavyOnly);
  says("a load-driven book still gets the rebalance card", heavyCards[0]?.act ?? "", "Rebalance Heavy before adding");
  says(
    "with the sentence that is true of her",
    heavyCards[0]?.why ?? "",
    "That is a heavy book rather than a due-date problem."
  );

  // Both at once is neither of the above: Makenna is 40 of 38 AND 25% late, so
  // the card recommends the rebalance and says it is not the whole fix.
  const makenna = model.rankedActions(model.rankPeople(BOARD_A))[2];
  says("a book that is heavy AND late is still rebalanced", makenna?.act ?? "", "Rebalance Makenna before adding");
  says("and the card says so rather than denying the dates", makenna?.why ?? "", "They are also behind on 25% of their dated work");
  neverSays(
    "so it never claims the dates are not a problem for her either",
    makenna?.why ?? "",
    "rather than a due-date problem"
  );

  // No ceiling on record is not a finding about her book. Band "unknown" used to
  // qualify for this card, which would have called an uncompared load dense.
  const noCeiling = model.rankPeople([
    person({ name: "Unknown", load: 40, ceiling: 0, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }),
  ]);
  eq("an unbanded person is not told to rebalance anything", model.rankedActions(noCeiling).length, 0);

  // ==========================================================================
  // THE STATED REASON FOR AN UNMEASURABLE BOARD HAS TO BE THE REASON.
  //
  // "because no client on it resolves onto the sheet's management tab" was
  // correct while the average divided by the sheet's client count alone. The
  // denominator is now the whole book, so that sentence can no longer describe
  // any state this page can be in - and it sent the operator to the client map.
  // ==========================================================================
  console.log("\n-- the reason an unmeasurable board gives --");

  const TAB = "resolves onto the sheet's management tab";
  eq("board C has no client row at all, on the tab or off it", BOARD_C.reduce((a, p) => a + model.bookSize(p), 0), 0);
  check("and the cause rides on the Headroom the tile is derived from", headC.cause !== null, String(headC.cause));
  says("it names the missing read", headC.cause ?? "", "No client row came back for this week");
  says("and says which fix it is not", headC.cause ?? "", "missing read rather than a missing client map");
  neverSays("the cause does not send anybody to the client map", headC.cause ?? "", TAB);
  neverSays("nor does the sublede", model.fleetSublede(rowsC), TAB);
  neverSays("nor does the ranked-actions panel", model.noActionsReason(headC).body, TAB);
  says("and all three carry the same sentence", model.noActionsReason(headC).body, headC.cause ?? "<no cause>");
  says("including the sublede", model.fleetSublede(rowsC), headC.cause ?? "<no cause>");

  // The OTHER state that produces no average: clients that weigh nothing. It
  // reads differently because it is a different fix.
  const weightless = model.rankPeople([person({ name: "Zero", load: 0, clients: 3, open: 0, dated: 0, overdue: 0 })]);
  const headWeightless = model.totalHeadroom(weightless);
  eq("a board of weightless clients is unmeasured too", [headWeightless.total, headWeightless.measured], [null, 0]);
  says("and it says the clients came back weighing nothing", headWeightless.cause ?? "", "carry no open work at all");
  neverSays("rather than claiming no client row came back", headWeightless.cause ?? "", "No client row came back");

  // A measured board explains nothing, because there is nothing to explain.
  eq("a measured board carries no cause at all", model.totalHeadroom(rowsA).cause, null);

  // An EMPTY board is not an unmeasured one. The old branch counted zero people
  // and told the operator room could not be computed for zero account managers.
  const headEmpty = model.totalHeadroom([]);
  eq("an empty board has nothing to explain either", headEmpty.cause, null);
  const reasonEmpty = model.noActionsReason(headEmpty);
  eq("and it is not an all clear", reasonEmpty.clear, false);
  says("it says the board is empty", reasonEmpty.headline, "There is nobody on this board");
  neverSays("rather than counting nobody", reasonEmpty.body, "Room could not be computed for zero");

  // ==========================================================================
  // DEFECT 7, the pure half. A failed read must not be filed as a week.
  // ==========================================================================
  console.log("\n-- defect 7: the self-report's week --");

  const CURRENT = "2026-08-10";
  const SWEPT = "2026-08-03";
  eq(
    "a swept week the page is showing is the week her answer is filed against",
    model.weekForSelfReport(CURRENT, { ok: true, week: SWEPT }),
    { ok: true, week: SWEPT }
  );
  eq(
    "an EMPTY board still accepts her answer, against the current week",
    model.weekForSelfReport(CURRENT, { ok: true, week: null }),
    { ok: true, week: CURRENT }
  );
  eq(
    "a swept week ahead of the current one is not honoured",
    model.weekForSelfReport(CURRENT, { ok: true, week: "2026-08-17" }),
    { ok: true, week: CURRENT }
  );
  const refused = model.weekForSelfReport(CURRENT, { ok: false });
  eq("a FAILED read refuses the write rather than guessing a week", refused.ok, false);
  check(
    "and the refusal says why, in words she can act on",
    refused.ok === false && refused.message.includes("could not confirm which week"),
    refused.ok === false ? refused.message : "it returned ok"
  );

  // ==========================================================================
  // Now the reader, over real HTTP.
  // ==========================================================================
  console.log("\n-- read.ts, over the real supabase client --");

  const WEEK = "2026-08-10";
  const FRESH = "2026-08-13T09:00:00Z";
  const STALE = "2026-08-08T09:00:00Z";

  // `name` is nullable because 00085 declares person_name nullable, and a row the
  // board cannot name is one of the two rows it silently withheld.
  const personWeek = (email: string, name: string | null, over: Record<string, unknown> = {}) => ({
    week_start: WEEK,
    person_email: email,
    person_name: name,
    open_tasks: 30,
    dated_tasks: 20,
    overdue_tasks: 1,
    unattributed_open_tasks: 0,
    estimated_minutes: 0,
    estimated_minutes_tasks: 0,
    clients_swept: 2,
    clients_on_management_tab: 1,
    clients_off_management_tab: 1,
    sweep_complete: true,
    captured_at: FRESH,
    ...over,
  });

  const clientWeek = (email: string, key: string, over: Record<string, unknown> = {}) => ({
    week_start: WEEK,
    person_email: email,
    client_key: key,
    client_name: key,
    active_services: 2,
    service_names: ["ads", "email"],
    properties: 3,
    business_tier: 2,
    business_tier_raw: "2",
    business_type: "Micro-Resort",
    on_management_tab: true,
    has_live_asana_work: true,
    open_tasks: 10,
    dated_tasks: 8,
    overdue_tasks: 1,
    estimated_minutes: null,
    sweep_complete: true,
    captured_at: FRESH,
    ...over,
  });

  const registryRow = (email: string, name: string, on = true) => ({
    email,
    display_name: name,
    role_title: "Account manager",
    active: true,
    on_capacity_board: on,
  });

  const NICOLE = "nicole@hiddengem.media";
  const ANNA = "anna@hiddengem.media";
  const DEPARTED = "departed@hiddengem.media";
  /** Swept, carrying work, and in no capacity_people row at all. */
  const UNKNOWN = "never.registered@hiddengem.media";

  function reset(): void {
    inject.clear();
    store.set("capacity_person_weeks", [
      personWeek(NICOLE, "Nicole"),
      personWeek(ANNA, "Anna"),
      personWeek(DEPARTED, "Departed Person"),
    ]);
    store.set("capacity_client_weeks", [
      clientWeek(NICOLE, "tenant-1"),
      clientWeek(ANNA, "tenant-2"),
      clientWeek(DEPARTED, "tenant-3"),
    ]);
    // DEPARTED IS REGISTERED AND TOGGLED OFF, not absent. She was absent, and that
    // made this fixture stand for two different events at once: an operator's
    // deliberate decision on the admin screen, and an address the registry has never
    // heard of. The board must honour the first in silence and must NOT honour the
    // second in silence, so the two need separate fixtures. UNKNOWN below is the
    // other one.
    store.set("capacity_people", [
      registryRow(NICOLE, "Nicole"),
      registryRow(ANNA, "Anna"),
      registryRow(DEPARTED, "Departed Person", false),
    ]);
    store.set("capacity_self_reports", []);
    store.set("capacity_sweeps", [{ sweep_id: "s1", status: "succeeded", truncated: false, started_at: FRESH }]);
  }

  // ==========================================================================
  // DEFECT 5. The registry gate is not bypassable by a stamped name.
  // ==========================================================================
  console.log("\n-- defect 5: the registry decides who is on the board --");

  reset();
  const fleet = await read.loadFleet();
  if (fleet.status !== "ok") fatal(`loadFleet returned ${fleet.status} on a healthy board`);
  const names = fleet.snapshot.people.map((p) => p.name).sort();
  eq("the board renders exactly the two people the registry lists", names, ["Anna", "Nicole"]);
  check(
    "the person taken off the board is not a tile",
    !names.includes("Departed Person"),
    names.join(", ")
  );
  eq("and her clients are not in the footer's totals", fleet.snapshot.people.reduce((a, p) => a + p.clients, 0), 2);
  eq("nor in the books", Object.keys(fleet.snapshot.books).sort(), ["anna", "nicole"]);

  // The same module must not open a page it refuses to draw a tile for, and must
  // not offer her as somewhere to move work to.
  const departedPage = await read.loadPerson("departed-person", "dustin@hiddengem.media", true);
  eq("her own page is not found either, so the two agree", departedPage.status, "none");
  const nicolePage = await read.loadPerson("nicole", "dustin@hiddengem.media", true);
  if (nicolePage.status !== "ok") fatal(`loadPerson(nicole) returned ${nicolePage.status}`);
  eq(
    "and she is not offered as a rebalancing target on a colleague's page",
    nicolePage.bundle.others.map((o) => o.name).sort(),
    ["Anna"]
  );

  // The degradation this gate must NOT break: an unreadable registry knows
  // nothing, so it may not empty the board.
  reset();
  inject.set("capacity_people", { status: 500, code: "57014", message: "canceling statement due to statement timeout" });
  const degradedRegistry = await read.loadFleet();
  inject.clear();
  if (degradedRegistry.status !== "ok") fatal(`an unreadable registry took the page down: ${degradedRegistry.status}`);
  eq(
    "an unreadable registry falls back to the stamped names for everybody",
    degradedRegistry.snapshot.people.length,
    3
  );
  check(
    "and says so on its own channel rather than through the sweep banner",
    degradedRegistry.snapshot.registryFault !== null && degradedRegistry.snapshot.registryFault.includes("capacity_people"),
    String(degradedRegistry.snapshot.registryFault)
  );

  // ==========================================================================
  // A PERSON THE BOARD CANNOT DRAW IS STILL A PERSON THE BOARD MUST MENTION.
  //
  // The registry gate above is right and it was silent, and a silent gate on this
  // page is PLAN 8c's forbidden direction with no trace: her whole client book, her
  // open work and her overdue count leave every figure at once, the footer prints a
  // smaller team, `truncated` stays false and nothing on screen says a row was
  // withheld. Understating load is what lands a new client on somebody already
  // drowning.
  //
  // The gate could not tell the two events apart until loadRegistry started reading
  // the rows its own WHERE clause used to exclude. A manager deliberately toggled
  // off is a decision the admin screen exists to take, and it stays silent. An
  // address the registry has never heard of is an accident every time.
  // ==========================================================================
  console.log("\n-- the rows this board did not draw --");

  reset();
  const clean0 = await read.loadFleet();
  if (clean0.status !== "ok") fatal("the clean board did not load");
  eq("a board that drew every row it could reports nothing withheld", clean0.snapshot.withheld, null);
  eq("and the person taken off the board on purpose is not in that count", clean0.snapshot.people.length, 2);

  reset();
  store.set("capacity_person_weeks", [
    personWeek(NICOLE, "Nicole"),
    personWeek(ANNA, "Anna"),
    personWeek(DEPARTED, "Departed Person"),
    personWeek(UNKNOWN, "Never Registered", { open_tasks: 30, dated_tasks: 20, overdue_tasks: 9 }),
  ]);
  store.set("capacity_client_weeks", [
    clientWeek(NICOLE, "tenant-1"),
    clientWeek(ANNA, "tenant-2"),
    clientWeek(UNKNOWN, "tenant-4"),
    clientWeek(UNKNOWN, "tenant-5"),
  ]);
  const withUnknown = await read.loadFleet();
  if (withUnknown.status !== "ok") fatal(`loadFleet returned ${withUnknown.status} with an unregistered row`);
  eq("an unregistered row is still not drawn", withUnknown.snapshot.people.length, 2);
  check("but the board says it withheld one", withUnknown.snapshot.withheld !== null, JSON.stringify(withUnknown.snapshot.withheld));
  eq("counted as unknown to the registry, not as unnamed", withUnknown.snapshot.withheld?.unknownToRegistry, 1);
  eq("with the client rows that left the figures with her", withUnknown.snapshot.withheld?.clients, 2);
  eq("and her open work", withUnknown.snapshot.withheld?.open, 30);
  eq("and her late work", withUnknown.snapshot.withheld?.overdue, 9);
  // Its own channel. Folding it into `truncated` would print "Asana did not return
  // every board on the last read" and tell the operator to wait for a complete
  // sweep, which no sweep will ever fix - the exact failure registryFault got its
  // own field to escape.
  eq("and it does not pretend to be a truncated sweep", withUnknown.snapshot.truncated, false);
  eq("nor a registry fault", withUnknown.snapshot.registryFault, null);
  // The deliberate case, in the same read: DEPARTED is in that store too and is
  // NOT in the count, so the assertion above is about the accident rather than
  // about any dropped row.
  eq("a manager toggled off on purpose is dropped in silence", withUnknown.snapshot.withheld?.unnamed, 0);

  // Both of these snapshots are rendered further down, in the section that has the
  // components in scope, so the sentence is proved on the PAGE and not only in the
  // read that produced it.
  const withheldSnapshot = withUnknown.snapshot;

  // -- the unnamed row, which is the other half of the same silence -----------
  //
  // 00085 declares person_name nullable and an empty capacity_people is a state
  // read.ts explicitly supports (the 00086-unapplied case), so this needs nothing
  // to be broken. derivePerson is right that an unnamed bar must not be drawn; it
  // was wrong to say nothing about the row.
  reset();
  store.set("capacity_people", []);
  store.set("capacity_person_weeks", [
    personWeek(NICOLE, "Nicole"),
    personWeek(ANNA, null, { open_tasks: 30, dated_tasks: 20, overdue_tasks: 9 }),
  ]);
  store.set("capacity_client_weeks", [clientWeek(NICOLE, "tenant-1"), clientWeek(ANNA, "tenant-2")]);
  const unnamed = await read.loadFleet();
  if (unnamed.status !== "ok") fatal(`loadFleet returned ${unnamed.status} with an unnamed row`);
  eq("an unnamed row draws no bar", unnamed.snapshot.people.length, 1);
  eq("and the board says one row had no name", unnamed.snapshot.withheld?.unnamed, 1);
  eq("with her client row", unnamed.snapshot.withheld?.clients, 1);
  eq("and her late work", unnamed.snapshot.withheld?.overdue, 9);
  eq("an empty registry is not a registry fault", unnamed.snapshot.registryFault, null);
  const unnamedSnapshot = unnamed.snapshot;

  // ==========================================================================
  // THE CLIENTS OUTSIDE EVERY FIGURE, READ BACK FROM THE LEDGER.
  // ==========================================================================
  console.log("\n-- unassigned clients, from the run that counted them --");

  const ledger = (over: Record<string, unknown>) => ({
    sweep_id: "s1",
    status: "succeeded",
    truncated: false,
    started_at: FRESH,
    week_start: WEEK,
    ...over,
  });

  reset();
  const noCount = await read.loadFleet();
  if (noCount.status !== "ok") fatal("the clean board did not load");
  eq("a ledger row that recorded no count omits the tile", noCount.snapshot.unassignedClients, null);

  reset();
  store.set("capacity_sweeps", [
    ledger({ clients_owner_blank: 4, clients_owner_unresolved: 2, clients_owner_off_board: 3 }),
  ]);
  const counted = await read.loadFleet();
  if (counted.status !== "ok") fatal("the counted board did not load");
  eq("the tile totals the three reasons", counted.snapshot.unassignedClients?.total, 9);
  eq("and keeps them apart, because the fix differs for each", [
    counted.snapshot.unassignedClients?.blankOwner,
    counted.snapshot.unassignedClients?.unresolvedOwner,
    counted.snapshot.unassignedClients?.ownerOffBoard,
  ], [4, 2, 3]);
  eq("and it dates itself to the run that counted them", counted.snapshot.unassignedClients?.countedAt, FRESH);

  // A run-level count on a weekly page, scoped to the week or it is a figure that
  // disagrees with the chart beside it. On Monday at 00:05 the newest run belongs
  // to the new week while this board still renders the old one.
  reset();
  store.set("capacity_sweeps", [
    ledger({ sweep_id: "s-next", started_at: FRESH, week_start: "2026-08-17", clients_owner_blank: 40, clients_owner_unresolved: 0, clients_owner_off_board: 0 }),
  ]);
  const otherWeek = await read.loadFleet();
  if (otherWeek.status !== "ok") fatal("the other-week board did not load");
  eq("another week's count is not printed over this week's figures", otherWeek.snapshot.unassignedClients, null);

  // Null is not zero. A run that died before it read the client list counted
  // nothing, and the tile takes the most recent run that actually recorded a
  // figure rather than blinking out for thirty minutes.
  reset();
  store.set("capacity_sweeps", [
    ledger({ sweep_id: "s-old", started_at: STALE, clients_owner_blank: 1, clients_owner_unresolved: 1, clients_owner_off_board: 1 }),
    ledger({ sweep_id: "s-dead", started_at: FRESH }),
  ]);
  const survived = await read.loadFleet();
  if (survived.status !== "ok") fatal("the half-recorded board did not load");
  eq("a run that recorded nothing does not blank the tile", survived.snapshot.unassignedClients?.total, 3);
  eq("and the figure states the run it came from", survived.snapshot.unassignedClients?.countedAt, STALE);

  // The migration is pasted by hand like every other one in this project. A
  // database without it must cost the tile and nothing else: pushing that fault
  // into the shared sink would OR it into `truncated` and raise a banner blaming
  // Asana for a missing column.
  //
  // Simulated by taking the four columns out of the stand-in's schema rather than by
  // making the table unreadable, because those are different databases: 00091
  // unapplied leaves capacity_sweeps perfectly readable for the freshness line and
  // answers 42703 only for the new columns. Faking it with a whole-table fault would
  // let a reader that takes the page down on this pass.
  reset();
  store.set("capacity_sweeps", [
    ledger({ clients_owner_blank: 4, clients_owner_unresolved: 2, clients_owner_off_board: 3 }),
  ]);
  const sweepCols = schema.get("capacity_sweeps");
  if (!sweepCols) fatal("capacity_sweeps has no parsed column set");
  const dropped = ["week_start", "clients_owner_blank", "clients_owner_unresolved", "clients_owner_off_board"];
  for (const c of dropped) {
    if (!sweepCols.delete(c)) fatal(`migration 00091 does not define capacity_sweeps.${c}, so this test proves nothing`);
  }
  const noMigration = await read.loadFleet();
  for (const c of dropped) sweepCols.add(c);
  if (noMigration.status !== "ok") fatal(`an unapplied 00091 took the page down: ${noMigration.status}`);
  eq("without migration 00091 the tile is simply absent", noMigration.snapshot.unassignedClients, null);
  eq("and the rest of the board still renders", noMigration.snapshot.people.length, 2);
  // The whole point of the local fault sink. `truncated` has one banner and it
  // blames Asana for not returning every board; a missing column is not that, and
  // no sweep will ever clear it.
  eq("and a missing column does not raise the truncation banner", noMigration.snapshot.truncated, false);

  // ==========================================================================
  // A stale or partial CLIENT row is surfaced, not swallowed. Every weight on
  // the page comes from these rows and neither their age nor their completeness
  // was being read.
  // ==========================================================================
  console.log("\n-- client-week provenance --");

  reset();
  const clean = await read.loadFleet();
  if (clean.status !== "ok") fatal("the clean board did not load");
  eq("a clean board is not truncated", clean.snapshot.truncated, false);
  eq("and it is dated by the capture time", clean.snapshot.readAt, FRESH);

  reset();
  store.set("capacity_client_weeks", [
    clientWeek(NICOLE, "tenant-1", { captured_at: STALE }),
    clientWeek(ANNA, "tenant-2"),
  ]);
  const stale = await read.loadFleet();
  if (stale.status !== "ok") fatal("the stale-client board did not load");
  eq("a client row standing since Friday dates the whole board", stale.snapshot.readAt, STALE);

  reset();
  store.set("capacity_client_weeks", [
    clientWeek(NICOLE, "tenant-1", { sweep_complete: false }),
    clientWeek(ANNA, "tenant-2"),
  ]);
  const partial = await read.loadFleet();
  if (partial.status !== "ok") fatal("the partial-client board did not load");
  eq("a client row written by a partial run truncates the view", partial.snapshot.truncated, true);

  reset();
  store.set("capacity_client_weeks", [clientWeek(NICOLE, "tenant-1", { sweep_complete: false }), clientWeek(ANNA, "tenant-2")]);
  const partialPerson = await read.loadPerson("nicole", "dustin@hiddengem.media", true);
  if (partialPerson.status !== "ok") fatal("the partial-client person page did not load");
  eq("and it truncates her own page too", partialPerson.bundle.truncated, true);

  // ==========================================================================
  // DEFECT 6. A failed trend read is not an empty history.
  // ==========================================================================
  console.log("\n-- defect 6: the trend panel's reason --");

  reset();
  const trend = await read.loadLateShareSeries();
  eq("a healthy read carries no fault", trend.fault, null);

  reset();
  inject.set("capacity_person_weeks", { status: 500, code: "57014", message: "canceling statement due to statement timeout" });
  const brokenTrend = await read.loadLateShareSeries();
  inject.clear();
  eq("a failed read draws nothing", brokenTrend.points.length, 0);
  check(
    "and it carries the reason, so the panel does not blame an empty history",
    brokenTrend.fault !== null && brokenTrend.fault.includes("capacity_person_weeks"),
    String(brokenTrend.fault)
  );

  reset();
  inject.set("capacity_people", { status: 500, code: "57014", message: "canceling statement due to statement timeout" });
  const brokenScoped = await read.loadLateShareSeries(8, "nicole");
  inject.clear();
  eq("a scoped trend whose registry failed also draws nothing", brokenScoped.points.length, 0);
  check(
    "and it says the registry was the reason rather than staying silent",
    brokenScoped.fault !== null && brokenScoped.fault.includes("capacity_people"),
    String(brokenScoped.fault)
  );

  // ==========================================================================
  // DEFECT 7, the reader half. displayedWeekStart classifies like everything
  // else in the file.
  // ==========================================================================
  console.log("\n-- defect 7: displayedWeekStart --");

  reset();
  const weekOk = await read.displayedWeekStart();
  eq("a healthy read returns the swept week", weekOk, { ok: true, week: WEEK });

  reset();
  store.set("capacity_person_weeks", []);
  const weekEmpty = await read.displayedWeekStart();
  eq("an EMPTY board is a successful read of nothing, not a failure", weekEmpty, { ok: true, week: null });

  reset();
  inject.set("capacity_person_weeks", { status: 500, code: "57014", message: "canceling statement due to statement timeout" });
  const weekFailed = await read.displayedWeekStart();
  inject.clear();
  eq("a transient failure is reported as a failure", weekFailed.ok, false);
  eq(
    "and the action refuses the write rather than filing against the wrong week",
    model.weekForSelfReport("2026-08-17", weekFailed).ok,
    false
  );
  // The end-to-end shape of the bug: the page shows an older swept week, the
  // read fails, and the old code filed her answer against the CURRENT week.
  check(
    "which is the week loadSelfReports would never query",
    (() => {
      const decided = model.weekForSelfReport("2026-08-17", weekFailed);
      return decided.ok === false;
    })(),
    "refused"
  );

  // A STRUCTURAL fault in DEVELOPMENT is rethrown, which is the classification
  // this one query path opted out of.
  reset();
  inject.set("capacity_person_weeks", {
    status: 404,
    code: "PGRST205",
    message: "Could not find the table 'public.capacity_person_weeks' in the schema cache",
  });
  setNodeEnv("development");
  let threw = false;
  try {
    await read.displayedWeekStart();
  } catch {
    threw = true;
  }
  setNodeEnv("production");
  const stillDegrades = await read.displayedWeekStart();
  inject.clear();
  check("a structural fault THROWS in development, so the terminal names the table", threw, threw ? "threw" : "returned quietly");
  eq("and degrades in production rather than taking the page down", stillDegrades.ok, false);

  // ==========================================================================
  // THE JSX. Everything above proves what a function RETURNS. These prove what
  // the page PRINTS, which is a different claim: ten reverts of the component
  // half of four shipped fixes survived this file when it stopped here.
  // ==========================================================================
  console.log("\n-- the rendered views --");

  const FleetView = (await import("../src/components/capacity/FleetView")).default;
  const PersonView = (await import("../src/components/capacity/PersonView")).default;

  const NO_TREND = { points: [], fault: null };
  /** An empty, fault-free week of tasks. The work panel's second view is not what
   *  any assertion in this block is about, so every PersonView render below gets
   *  the same empty read; the task list has its own assertions further down. */
  const NO_TASKS = { tasks: [], fault: null };
  const FAILED_TREND = {
    points: [],
    fault: "capacity_person_weeks: 57014 canceling statement due to statement timeout.",
  };
  const PARTIAL_TREND = {
    points: [
      { weekStart: "2026-08-03", share: 0.2 },
      { weekStart: "2026-08-10", share: 0.45 },
    ],
    fault: "capacity_person_weeks: 57014 canceling statement due to statement timeout.",
  };

  // `over` exists so the banner and tile branches can be reached from a render
  // rather than only from a read. Three of them - the truncation banner on both
  // views and the unassigned-clients tile - had no assertion at all, and the
  // truncation banner is the single control PLAN 8a exists for.
  const snapshotOf = (people: Person[], over: Partial<FleetSnapshotShape> = {}): FleetSnapshotShape => ({
    weekStart: WEEK,
    readAt: FRESH,
    truncated: false,
    sweepStale: null,
    registryFault: null,
    unassignedClients: null,
    withheld: null,
    people,
    books: {},
    ...over,
  });

  const fleetC = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_C), series: FAILED_TREND })
  );

  // -- the Headroom tile ------------------------------------------------------
  const tileC = between(fleetC, '<div class="l">Headroom</div>', '<div class="panel kpi">');
  check("the fleet view rendered at all", fleetC.length > 1000 && tileC.length > 0, `${fleetC.length} chars`);
  says("an unmeasured board prints Not measured, not an empty tile", tileC, ">Not measured<");
  neverSays("and never a bare figure beside that label", tileC, ">0<");
  says("the caption under it carries the measured cause", tileC, headC.cause ?? "<no cause>");
  neverSays("and not the sentence about the management tab", tileC, TAB);

  const fleetD = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_D), series: NO_TREND })
  );
  const tileD = between(fleetD, '<div class="l">Headroom</div>', '<div class="panel kpi">');
  says("a half-measured board prints its figure", tileD, ">0<");
  // Re-pinned 5 Sep 2026: the caption is the mockup's "clients we could take,
  // across N people" and the half-measured clause after it is shorter. Pinned as
  // one run from the mockup's words through the coverage clause, so the caption
  // can neither lose its shape nor stop saying how much of the board it covers.
  says(
    "and the caption says how much of the board it is",
    tileD,
    "clients we could take, across 0 people, over the 1 of 2 whose room could be computed"
  );

  // -- the ranked-actions panel ----------------------------------------------
  const panelC = between(fleetC, "What I would do", "Where these numbers come from");
  says("the empty panel prints the derived headline", panelC, "No action can be ranked this week");
  says("and the derived body under it", panelC, headC.cause ?? "<no cause>");
  neverSays(
    "with no green check mark over a board nothing measured",
    panelC,
    TICK
  );
  says("the marker slot is neutralised, not just re-glyphed", panelC, "background:var(--track)");

  const panelD = between(fleetD, "What I would do", "Where these numbers come from");
  says("a list that ranks half a board says which half", panelD, "Room could not be computed for 1 of 2 account managers");
  says("and still prints its one card", panelD, "Do not add to Over");

  // A board that really is clear still gets the tick, or the assertion above is
  // catching nothing. Two people at 34 of 38 with one client each: healthy at
  // 0.89 utilisation so no rebalance card, and spare 4 against an average of 34
  // so no placement card either. An empty list AND a fully measured board.
  const fleetClear = render(
    React.createElement(FleetView, {
      snapshot: snapshotOf([person({ name: "A", load: 34, clients: 1 }), person({ name: "B", load: 34, clients: 1 })]),
      series: NO_TREND,
    })
  );
  says(
    "a genuinely clear board still shows the check mark",
    between(fleetClear, "What I would do", "Where these numbers come from"),
    TICK
  );

  // -- the trend panel --------------------------------------------------------
  const trendC = between(fleetC, "Share of work running late", "</div></div>");
  says("a failed trend read says the read failed", trendC, "This trend could not be read.");
  neverSays("and never blames an empty history for it", trendC, "There is no trend yet");
  const fleetPartial = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_D), series: PARTIAL_TREND })
  );
  // Re-pinned 5 Sep 2026: the fleet heading is read from the series by
  // trendHeadline, and PARTIAL_TREND rises from 20% to 45%, so the panel opens
  // "Slipping is getting worse". The anchor follows the heading; the sentence
  // under test is unchanged.
  says(
    "a line drawn from a partial read says so above the picture",
    between(fleetPartial, "Slipping is getting worse", "<svg"),
    "Some weeks could not be read"
  );
  // The foot is drawn two ways, as the mockup draws it: the fleet's reads the
  // first share against the latest ("14%" ... "21% now"), a person's reads how
  // far back the record goes ("8 weeks ago"), counted in recorded points with
  // the week on screen included. PARTIAL_TREND is two points, 20% then 45%.
  const fleetFoot = between(fleetPartial, 'class="trendfoot"', "</div>");
  says("the fleet trend's left foot is the first share", fleetFoot, "<span>20%</span>");
  says("and its right foot is the latest share, now", fleetFoot, "45% now");
  neverSays("the fleet does not count weeks in its foot", fleetFoot, "weeks ago");
  says(
    "and the chart's name speaks the weeks in words",
    fleetPartial,
    "moved from 20% in the week of 3 August to 45% in the week of 10 August"
  );
  neverSays("never as a raw date", fleetPartial, "week of 2026-08-03");
  const personTrend = render(
    React.createElement(PersonView, {
      person: person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }),
      clients: [],
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: PARTIAL_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      jarvis: false,
    })
  );
  const personFoot = between(personTrend, 'class="trendfoot"', "</div>");
  says("a person's trend counts its recorded weeks on the left, this one included", personFoot, "<span>2 weeks ago</span>");
  neverSays("not the span between the first and last date", personFoot, "1 week");
  says("with the latest share on the right", personFoot, "45% now");
  const fleetNoTrend = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_C), series: NO_TREND })
  );
  says(
    "and a genuinely empty history still reads as one",
    between(fleetNoTrend, "Share of work running late", "</div></div>"),
    "There is no trend yet"
  );

  // ==========================================================================
  // PLAN 8a's BANNER, ON THE PAGE. RENDERING IS NOT ASSERTION.
  //
  // Every component in this file has been really rendered since the loader hooks
  // landed, and the truncation banner was still unguarded on both views: replacing
  // `{snapshot.truncated ? (` with `{false ? (` deleted the whole "This sweep did
  // not finish" section and this file reported 177 passed, 0 failed, as did
  // capacity-registry-proof.ts at 220. Being rendered and being asserted are
  // different properties, and only the second one survives the next edit.
  //
  // This is the single control PLAN 8a exists for. With the branch gone, a board
  // whose sweep did not finish renders as a healthy team - every late count a
  // floor, nothing on screen saying so - and a placement decision gets made on it.
  // read.ts goes to real trouble to OR that flag across the person rows, the client
  // rows, the sweep ledger and every panel fault; this is the last hop of the chain.
  // ==========================================================================
  console.log("\n-- PLAN 8a: the partial-sweep banner, on both views --");

  const fleetTruncated = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_D, { truncated: true }), series: NO_TREND })
  );
  says("a truncated sweep raises the banner on the fleet view", fleetTruncated, "This sweep did not finish");
  says("and the banner says the counts under it are a floor", fleetTruncated, "floor rather than a total");
  says("and says not to make a placement decision on it", fleetTruncated, "Do not make a placement decision on this screen");
  // The same board, complete. Without this the assertion above would pass over a
  // page that shows the banner unconditionally, which is a different defect with
  // the same red output.
  neverSays("a board whose sweep finished does not raise it", fleetD, "This sweep did not finish");

  // THE STOPPED CRON, which is a different failure from a partial read and used to
  // have no banner at all: latestSweepIncomplete selected started_at and never
  // looked at it, so a cron that died left every figure on this page ageing behind
  // a header that still read healthy. The two banners must not be confused for one
  // another - the truncation copy tells the operator to wait for a complete sweep,
  // and waiting is the one thing that never fixes a function that stopped firing.
  const fleetStale = render(
    React.createElement(FleetView, {
      snapshot: snapshotOf(BOARD_D, { sweepStale: "No sweep has run for 9 hours." }),
      series: NO_TREND,
    })
  );
  says("a stopped sweep raises its own banner", fleetStale, "The sweep has stopped running");
  says("and the banner carries the age it was given", fleetStale, "No sweep has run for 9 hours.");
  neverSays("and it is NOT the partial-sweep banner", fleetStale, "This sweep did not finish");
  neverSays("a board with a live cron does not raise it", fleetD, "The sweep has stopped running");

  // Her own page, the two ways round, off one prop bag so the only difference
  // between the two renders is the flag under test.
  const herPage = (truncated: boolean): string =>
    render(
      React.createElement(PersonView, {
        person: person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }),
        clients: [],
        others: [],
        weekStart: WEEK,
        readAt: FRESH,
        truncated,
        registryFault: null,
        series: NO_TREND,
        tasks: NO_TASKS,
        isManagement: false,
        viewerEmail: "seven@hiddengem.media",
        jarvis: false,
      })
    );
  const personTruncated = herPage(true);
  says("and on the page an account manager actually opens", personTruncated, "This sweep did not finish");
  says("where it says her late count is a floor too", personTruncated, "floor rather than a total");
  neverSays("her page does not raise it on a complete sweep", herPage(false), "This sweep did not finish");

  // -- THE WORK PANEL'S TWO VIEWS -------------------------------------------
  // The approved design puts a segmented control over the work panel and shows
  // either the client book or the person's own task list beneath it. The port
  // built the book and not the list, so the control had nothing to switch to
  // and was dropped; .seg and .seg.tiny sat in the stylesheet unrendered.
  console.log("\n-- the work panel's two views --");

  const withTasks = (read: PersonTasksRead): string =>
    render(
      React.createElement(PersonView, {
        person: person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }),
        clients: [],
        others: [],
        weekStart: WEEK,
        readAt: FRESH,
        truncated: false,
        registryFault: null,
        series: NO_TREND,
        tasks: read,
        isManagement: true,
        viewerEmail: "lead@hiddengem.media",
        jarvis: false,
      })
    );

  const bothViews = withTasks({
    tasks: [
      {
        gid: "p1",
        name: "Chase the missing owner photos",
        due: "2026-08-01",
        kind: "overdue" as const,
        late: true,
        firstDue: null,
        bucket: "late" as const,
        estimatedMinutes: 30,
        url: "https://app.asana.com/0/1/1",
        modifiedAt: null,
        sub: "Cohost",
      },
    ],
    fault: null,
  });
  says("the work panel offers both views", bothViews, 'aria-label="How to read this workload"');
  // Asserted as STATE + LABEL rather than as a whole tag string. The first form
  // pinned every attribute in render order, so adding aria-controls - which is
  // the wiring that tells a screen reader WHICH region the pill reveals - broke
  // two assertions that were not about attributes at all.
  says("the book is the one that opens", between(bothViews, 'aria-pressed="true" aria-controls=', "</button>"), "By client");
  says("and the task list is the other", between(bothViews, 'aria-pressed="false" aria-controls=', "</button>"), "Tasks");
  check(
    "each pill names the pane it reveals",
    (bothViews.match(/aria-controls="[^"]+"/g) ?? []).length >= 2,
    `${(bothViews.match(/aria-controls="[^"]+"/g) ?? []).length} aria-controls`
  );
  says("the caption describes the book while the book is showing", bothViews, "Where the load number comes from");
  // RE-PINNED 5 Sep 2026: the client was rendered as `<span class="who">`, and
  // .who is the identity panel's header in the module (flex, padding, a
  // hairline underneath), so every row grew a rule under the client name. It
  // is now the plain span the mockup's taskRow prints, and the pin is the
  // whole start of the meta line so the name has to come first and bare.
  says(
    "a person's task row names the client it is filed under, first and plain",
    bothViews,
    '<span class="tmeta"><span>Cohost</span><span class="due late">'
  );
  says("and the task itself", bothViews, "Chase the missing owner photos");
  // BOTH PANES ARE IN THE DOM, one of them hidden. That is what makes the
  // toggle instant, and it is also why the hidden one must carry [hidden] and
  // not merely be styled away - the sheet's own rescoped `[hidden]` rule is
  // what takes it out of the layout.
  check(
    "the pane that is not showing is hidden rather than unmounted",
    bothViews.includes("hidden=") || bothViews.includes('hidden"'),
    "no hidden attribute on either pane"
  );

  // A person with nothing open and a person whose read FAILED must not read the
  // same, which is the rule the client page already follows.
  const noTasks = withTasks({ tasks: [], fault: null });
  says("a person with nothing open is told so", noTasks, "nothing open in Asana");
  neverSays("and is not told her read failed", noTasks, "could not be read");
  const taskFault = withTasks({
    tasks: [],
    fault: {
      table: "capacity_tasks",
      code: "42703",
      message: "column does not exist",
      structural: true,
      fix: "Apply the migration.",
    },
  });
  // The apostrophe is &rsquo; in the JSX and survives readable() as U+2019, so
  // the assertion is written without the possessive rather than with the wrong
  // one - the same trap the client page's own assertions avoid.
  says("a failed task read says so", taskFault, "work could not be read");
  says("and names the table", taskFault, "<b>capacity_tasks</b>");
  neverSays("and never claims she has nothing open", taskFault, "nothing open in Asana");

  // ==========================================================================
  // THE ROWS THE BOARD LEFT OUT. PLAN 8c, in the expensive direction.
  // ==========================================================================
  console.log("\n-- withheld rows: the banner that says a person is missing --");

  const fleetWithheld = render(
    React.createElement(FleetView, {
      snapshot: snapshotOf(BOARD_D, {
        withheld: { unknownToRegistry: 1, unnamed: 1, clients: 6, open: 60, overdue: 18 },
      }),
      series: NO_TREND,
    })
  );
  const withheldBlock = between(fleetWithheld, 'id="rows-withheld"', "</section>");
  says("the page says how many account managers it could not draw", withheldBlock, "2 account managers could not be drawn");
  says("and that no figure on it counts them", withheldBlock, "no figure here counts them");
  says("it names the registry half", withheldBlock, "1 whose email address is in no staff registry row at all");
  says("and the unnamed half", withheldBlock, "1 with no name to draw the bar under");
  says("it states the clients that left with them", withheldBlock, "6 clients");
  says("and the open work", withheldBlock, "60 open tasks");
  says("and how much of it is late", withheldBlock, "18 of them late");
  says("and it says the direction of the error in words", withheldBlock, "lower than the team");
  says("and that a deliberate removal is not what this is", withheldBlock, "taken off the board on purpose is not counted here");
  neverSays("a complete board raises no such banner", fleetD, "could not be drawn");

  // The same banner over the snapshots the REAL loadFleet produced further up,
  // rather than over a fixture. This is the whole chain: a row in the database, the
  // filter that drops it, the counter at the filter, the field on the snapshot and
  // the sentence on the page.
  const withheldPage = render(React.createElement(FleetView, { snapshot: withheldSnapshot, series: NO_TREND }));
  says("the read's own snapshot says so above the numbers", withheldPage, "1 account manager could not be drawn");
  says("with the work that is missing from every figure", withheldPage, "30 open tasks");
  says("and where to fix it", withheldPage, "/admin/capacity-people");

  const unnamedPage = render(React.createElement(FleetView, { snapshot: unnamedSnapshot, series: NO_TREND }));
  says("and the unnamed row gets its own reason", unnamedPage, "1 with no name to draw the bar under");
  says("and is sent to the sweep rather than to the registry", unnamedPage, "the fix is in the sweep");

  // ==========================================================================
  // THE TILE THAT COULD NEVER RENDER. `unassignedClients` was the literal null
  // in read.ts with no producer anywhere in src/ or scripts/, so this branch was
  // unreachable in every state the route can reach and the board had no way to
  // say how many clients fall outside every number on it.
  // ==========================================================================
  console.log("\n-- the clients outside every figure --");

  const fleetUnassigned = render(
    React.createElement(FleetView, {
      snapshot: snapshotOf(BOARD_D, {
        unassignedClients: {
          total: 9,
          blankOwner: 4,
          unresolvedOwner: 2,
          ownerOffBoard: 3,
          countedAt: FRESH,
        },
      }),
      series: NO_TREND,
    })
  );
  const outsideTile = between(fleetUnassigned, '<div class="l">Clients not counted</div>', "</div></div>");
  check("the tile renders at all", outsideTile.length > 0, `${outsideTile.length} chars`);
  says("it prints the total", outsideTile, '<div class="v">9</div>');
  says("and says the figures here do not include them", outsideTile, "outside every figure here");
  // Re-pinned 5 Sep 2026: the tile's caption is the mockup's "outside every
  // figure here" and nothing more. The three reasons and the run that counted
  // them moved into the "Where these numbers come from" notes, under a heading
  // that is the tile's own label, so they are asserted there and asserted absent
  // from the tile, so the caption cannot quietly grow them back.
  neverSays("the tile carries the caption alone", outsideTile, "with no account manager");
  const outsideNote = between(fleetUnassigned, "<h3>Clients not counted</h3>", "</p>");
  check("the notes carry a block under the tile's own label", outsideNote.length > 0, `${outsideNote.length} chars`);
  says("it names the clients nobody owns", outsideNote, "4 with no account manager on the client record");
  says("the ones whose manager is off this board", outsideNote, "3 whose manager is not on this board");
  says("and the ones whose manager could not be resolved", outsideNote, "2 whose manager could not be resolved");
  // A run-level count on a weekly page has to say which run produced it, or it is
  // a number with no provenance sitting beside figures that all carry one. The
  // stamp is now readStamp's, the same shape as the footer's, so it is pinned whole.
  says("and it dates itself to the run that counted them", outsideNote, "Counted by the sweep of 13 Aug 2026, 09:00 UTC.");
  neverSays("and a board with no count omits the tile rather than printing zero", fleetD, "Clients not counted");

  // -- the skyline's hover card ----------------------------------------------
  const cpCapC = between(fleetC, '<span class="cpCap">', '<span class="cpHow">');
  says("an unmeasured room prints words in the hover card", cpCapC, "room not measured");
  neverSays("rather than a room figure with nothing in it", cpCapC, "room for");

  // -- the rebalance card, on screen -----------------------------------------
  const fleetF = render(
    React.createElement(FleetView, { snapshot: snapshotOf(BOARD_F), series: NO_TREND })
  );
  const panelF = between(fleetF, "What I would do", "Where these numbers come from");
  says("the card the page prints for Dates names the right action", panelF, "Clear Dates's late work before adding");
  neverSays("and does not deny her due dates on screen", panelF, "heavy book rather than a due-date problem");
  says("while the bar caption beside it says the same thing", fleetF, "no room while they are behind");

  // -- the person view --------------------------------------------------------
  const sevenClient = person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 });
  const personSeven = render(
    React.createElement(PersonView, {
      person: sevenClient,
      clients: [],
      others: [person({ name: "Anna", load: 9.2, clients: 4 })],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      jarvis: false,
    })
  );
  // Scoped to the one block, so a red run prints the paragraph that is wrong
  // rather than the whole page.
  const meansBlock = between(personSeven, ">What this means<", "What this does not cover");
  says("her page counts her whole book in the open-task sentence", meansBlock, "30 open tasks across 7 clients");
  neverSays("not the sheet's two", meansBlock, "30 open tasks across 2 clients");
  const perClientTile = between(personSeven, ">tasks per client<", "</div></div>");
  says("and the weight-per-client tile divides by the same seven", perClientTile, '<div class="v">5.7');
  neverSays("rather than by the sheet's two, which would read 20.0", perClientTile, "20.0");

  // Her own week. The build contract's line is that the self-report is a control
  // for her and READ-ONLY for management, and the two pages are the same
  // component, so the branch that decides it is worth rendering both ways.
  const ownWeek = render(
    React.createElement(PersonView, {
      person: sevenClient,
      clients: [],
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: false,
      viewerEmail: sevenClient.email,
      jarvis: false,
    })
  );
  // Both scoped to the panel that holds it, so a red run prints that panel
  // rather than the whole page.
  const ownSay = between(ownWeek, 'class="minirow"', "<section");
  const leadSay = between(personSeven, 'class="minirow"', "<section");
  says("her own page carries the self-report as a control", ownSay, "Does this match how your week feels?");
  says("and the calm treatment the module keys off", ownWeek.slice(0, 120), 'data-role="am"');
  neverSays(
    "management sees her answer without being able to give one",
    leadSay,
    "Does this match how your week feels?"
  );
  // RE-PINNED 5 Sep 2026: the label read "Own read" and now reads "Their own
  // read", which is the mockup's label with the pronoun the live board uses.
  says("and reads it back instead", leadSay, "Their own read");

  // ── THE MOCKUP'S COPY, IN THE LIVE VOCABULARY ────────────────────────────
  // The person page was brought in line with the approved mockup on 5 Sep 2026.
  // Every sentence that changed is pinned here, in the words a reader sees.
  says("her rail's first card is an account of the number, not a verdict", ownWeek, ">Where this comes from<");
  neverSays(
    "and carries no band word",
    between(ownWeek, ">Your week<", "What this does not cover"),
    "the estimate"
  );
  says("management's first card keeps the band and where it sits", meansBlock, ">Over, past the estimate<");
  says("the trend is titled in the person's name for management", personSeven, "Seven's late share by week");
  says("and in the second person on her own page", ownWeek, "Your late share by week");
  says("the footer stamps the read in the mockup's shape", personSeven, `Read ${model.readStamp(FRESH)}`);
  neverSays("and not as a toUTCString", personSeven, "GMT");
  // The subtitle is the week alone. The identity panel prints the job title in
  // its own slot, so a titled person is rendered to prove the title appears
  // there and not after the week.
  const titled = render(
    React.createElement(PersonView, {
      person: person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1, title: "Account manager" }),
      clients: [],
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      jarvis: false,
    })
  );
  const subtitle = between(titled, 'class="sub"', "</div>");
  says("the subtitle is the week", subtitle, model.weekOf(WEEK));
  neverSays("and nothing after it", subtitle, "Account manager");
  says("the title is still on the page, in the identity panel", between(titled, 'class="rl"', "</div>"), "Account manager");

  // The move-work card, with both figures. Anna at 9.2 of 38 on a board whose
  // average is 49.2 / 11 = 4.47 per client: 28.8 points under, room for 6.
  const moveCard = between(personSeven, ">If you need to move work<", "</div>");
  says("the move-work card names the colleague", moveCard, "<b>Anna</b> has the most room right now");
  says("says how many points under their ceiling", moveCard, "28.8 points under their ceiling");
  says("and what that is worth in clients", moveCard, "about 6 more clients");
  says("and links to their week in the plural", moveCard, "Open their week");
  neverSays("never hers", moveCard, "her week");
  // One point under, one client's worth: the nouns agree with the figures. Anna
  // at 9 of a ceiling of 10 is healthy (0.90 utilisation, 5% late) with 1 to
  // spare, and 42 clients put the board's average at exactly (40 + 9) / (7 + 42)
  // = 1.0 a client, so floor(1 / 1.0) is room for 1. This card printed "1 points
  // under their ceiling" before plural() existed.
  const moveOne = between(
    render(
      React.createElement(PersonView, {
        person: sevenClient,
        clients: [],
        others: [person({ name: "Anna", load: 9, ceiling: 10, clients: 42 })],
        weekStart: WEEK,
        readAt: FRESH,
        truncated: false,
        registryFault: null,
        series: NO_TREND,
        tasks: NO_TASKS,
        isManagement: true,
        viewerEmail: "dustin@hiddengem.media",
        jarvis: false,
      })
    ),
    ">If you need to move work<",
    "</div>"
  );
  says("a colleague one point under is one point, singular", moveOne, "1 point under their ceiling");
  neverSays("never the plural", moveOne, "1 points");
  says("and one client's worth is one client", moveOne, "about 1 more client.");

  // The read-only self-report with an answer on it, disagreeing: Seven at 40 of
  // 38 is over, and says they have room.
  const saidRoom = render(
    React.createElement(PersonView, {
      person: person({ name: "Seven", load: 40, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1, selfReport: "room" }),
      clients: [],
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      jarvis: false,
    })
  );
  const saidBlock = between(saidRoom, 'class="minirow"', "<section");
  says("management reads the answer under the mockup's label", saidBlock, ">Their own read<");
  says("in the name and the plural", saidBlock, "Seven says <b>they have room</b>.");
  says("with the band against a plain ceiling", saidBlock, "The data has them <b>over</b>, at 40 against a ceiling of 38.");
  says(
    "and the disagreement in the name, never a pronoun",
    saidBlock,
    "Seven and the numbers disagree, and that gap is worth more than either on its own. Ask them before acting on the band."
  );
  neverSays("no she on this board", saidBlock, "She and the numbers");

  // Her own control prints nothing under the buttons: the mockup answers a press
  // with a toast, and the toast element is in place for it to light.
  neverSays("nothing is printed under the control before a press", ownSay, "Nothing recorded for this week yet");
  neverSays("nor a saved line after one", ownSay, "Saved against the week");
  says("the mockup's toast element is in place", ownSay, 'class="toast"');

  // ── THE CLIENT DRILL-DOWN IS THIS PAGE WITH ONE PANE SWAPPED ──────────────
  // The client route renders PersonView with `drill`, which WorkTabs shows in
  // the book pane in place of ClientBook. The probe is a bare element so this
  // asserts the seam and nothing about ClientTasks, which has its own block.
  const drilled = render(
    React.createElement(PersonView, {
      person: sevenClient,
      clients: [],
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      drill: { clientName: "Stay Saluda", node: React.createElement("p", null, "DRILL NODE") },
      jarvis: false,
    })
  );
  says("a drill replaces the book in the work panel's first pane", drilled, "DRILL NODE");
  neverSays("and the book itself is not drawn beneath it", drilled, "No clients assigned yet");
  says("the caption over it is unchanged", drilled, "Where the load number comes from");
  says("and the Tasks pane is still the person's whole week", drilled, "nothing open in Asana");
  says("the page is still the person's", between(drilled, "<h1>", "</h1>"), "Seven");
  says("under the person's work panel", drilled, "<h2>Seven's work</h2>");

  // ── THE BOOK WITH ROWS IN IT: ITS FOOTER AND ITS LABEL INKS ────────────────
  // Every PersonView above renders an empty book, so nothing in this file had
  // seen the book with rows: the footer's right half, the mockup's "N against
  // a ceiling of M" (renderClients' .clitot), went missing when ClientBook grew
  // load and ceiling props that PersonView never passed, and the composition
  // strip's label colour was decided by the mockup's fixed 65% flip, which the
  // module's own CONTRAST note records as failing 4.5:1 on the middle steps.
  // Seven clients of equal weight, so every segment clears the 12% label
  // threshold and the steps round to 88 / 78 / 67 / 57 / 47 / 36 / 26.
  const bookRow = (name: string): ClientRow => ({
    id: name.toLowerCase(),
    name,
    weight: 5,
    open: 5,
    overdue: 1,
    services: ["pms"],
    onSheet: true,
    stale: false,
    superseded: false,
    remapped: false,
    confirmedAt: FRESH,
  });
  const bookPage = render(
    React.createElement(PersonView, {
      person: sevenClient,
      clients: ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Gum"].map(bookRow),
      others: [],
      weekStart: WEEK,
      readAt: FRESH,
      truncated: false,
      registryFault: null,
      series: NO_TREND,
      tasks: NO_TASKS,
      isManagement: true,
      viewerEmail: "dustin@hiddengem.media",
      jarvis: false,
    })
  );
  const bookFoot = between(bookPage, 'class="clitot"', "</div>");
  says("the book's footer says what orders it", bookFoot, "Weight orders the book; load is open tasks assigned in Asana");
  says(
    "and reconciles the load against the ceiling, in the mockup's shape",
    bookFoot,
    "<b>40</b> open tasks against a ceiling of <b>38</b>"
  );
  // The strip. Each segment is asserted on its own, by the data-i the hover
  // wiring already gives it, so a red run names the step that is wrong.
  const segment = (i: number): string => between(bookPage, `<i data-i="${i}"`, "</i>");
  says("the darkest step keeps the mockup's panel label in both themes", segment(0), 'data-ink-light="panel" data-ink-dark="panel"');
  says("the 57% step, where neither ink clears 4.5:1 in light, carries no light label", segment(3), 'data-ink-light="none"');
  says("and in dark takes the panel ink the flip would not have given it", segment(3), 'data-ink-dark="panel"');
  says("the 47% step keeps the mockup's ink label in light", segment(4), 'data-ink-light="ink"');
  says("and carries no label in dark, where neither ink clears 4.5:1", segment(4), 'data-ink-dark="none"');
  says("the palest step keeps the mockup's ink label in both themes", segment(6), 'data-ink-light="ink" data-ink-dark="ink"');
  neverSays("and no label carries the old inline colour", between(bookPage, 'class="compo"', 'class="compolab"'), 'style="color:');

  // The tokens the strip is measured against are the sheet's, or the measurement
  // is of a colour nobody paints. --ink and --panel each appear three times in
  // the module: the light block, then the dark block twice (the media query and
  // the forced data-theme).
  const contrast = await import("../src/components/capacity/compo-contrast");
  const sheet = readFileSync(join(REPO, "src", "app", "capacity", "capacity.module.css"), "utf8");
  const sheetToken = (name: string): string[] =>
    [...sheet.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,6})`, "g"))].map((m) => contrast.hexToRgb(m[1]).join(","));
  const rgb = (hex: string): string => contrast.hexToRgb(hex).join(",");
  eq(
    "the strip is measured against the sheet's own --ink, light once and dark twice",
    sheetToken("--ink"),
    [rgb(contrast.COMPO_TOKENS.light.ink), rgb(contrast.COMPO_TOKENS.dark.ink), rgb(contrast.COMPO_TOKENS.dark.ink)]
  );
  eq(
    "and the sheet's own --panel",
    sheetToken("--panel"),
    [rgb(contrast.COMPO_TOKENS.light.panel), rgb(contrast.COMPO_TOKENS.dark.panel), rgb(contrast.COMPO_TOKENS.dark.panel)]
  );
  eq("black on white measures 21:1, so the ratio is WCAG's", Math.round(contrast.contrastRatio([0, 0, 0], [255, 255, 255]) * 100) / 100, 21);
  eq("a step the flip gets right is left alone", contrast.labelInk(88, "light", "panel"), "panel");
  eq("a step only the other ink can carry takes that ink", contrast.labelInk(57, "dark", "ink"), "panel");
  eq("a step neither ink can carry gets no label", contrast.labelInk(57, "light", "ink"), "none");

  // ── JARVIS, DOCKED LAST IN THE RIGHT COLUMN WHEN THE ROUTE CLEARS IT ──────
  // The opening is computed from the page's own row and task read, in the
  // mockup's shape, so it can never contradict the figures beside it.
  neverSays("Jarvis is not drawn for a viewer the route did not clear", personSeven, 'class="jarvis"');
  const jarvisPage = (p: Person, own: boolean, tasks: PersonTasksRead = NO_TASKS): string =>
    render(
      React.createElement(PersonView, {
        person: p,
        clients: [],
        others: [],
        weekStart: WEEK,
        readAt: FRESH,
        truncated: false,
        registryFault: null,
        series: NO_TREND,
        tasks,
        isManagement: !own,
        viewerEmail: own ? p.email : "dustin@hiddengem.media",
        jarvis: true,
      })
    );
  const jOver = jarvisPage(sevenClient, false);
  says("Jarvis mounts when the route clears the viewer", jOver, 'class="jarvis"');
  check(
    "and it is the last thing in the right-hand column",
    jOver.lastIndexOf('class="jarvis"') > jOver.lastIndexOf('class="panel trendbox"'),
    "aside after the trend"
  );
  says("its opening on a colleague past their ceiling says by how much", jOver, "<b>Seven is 2 points past their ceiling.</b>");
  neverSays("and invents no overdue item when the live list has none", jOver, "has been sitting for");
  says("with the reassignment chip", jOver, "Draft a reassignment");
  says("and the slip chip", jOver, "What slipped first?");
  const DAY = 86_400_000;
  // Counted in New York days, as the page counts them (model.ts daysOverdue). The
  // UTC form of this line was one day ahead of the page between midnight and 04:00
  // UTC every night, which is when this suite went red on 7 Sep 2026 for no reason
  // in the code under test.
  const nyToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const sittingDays = Math.floor(Date.parse(`${nyToday}T00:00:00Z`) / DAY) - Math.floor(Date.parse("2026-08-01T00:00:00Z") / DAY);
  says(
    "with an overdue item on the list it says how long the oldest has sat",
    jarvisPage(sevenClient, false, {
      tasks: [
        { gid: "j1", name: "Old", due: "2026-08-01", kind: "overdue", late: true, firstDue: null, bucket: "late", estimatedMinutes: null, url: null, modifiedAt: null, sub: "Cohost" },
        { gid: "j2", name: "Newer", due: "2026-08-20", kind: "overdue", late: true, firstDue: null, bucket: "late", estimatedMinutes: null, url: null, modifiedAt: null, sub: "Cohost" },
      ],
      fault: null,
    }),
    `The oldest late item has been sitting for ${sittingDays} days.`
  );
  const jIn = jarvisPage(person({ name: "Seven", load: 30, clients: 2, clientsOffSheet: 5, dated: 20, overdue: 1 }), false);
  // The first clause is bold, as the mockup's finishPerson() makes it, so the pin
  // carries the tag: the sentence on screen is the two halves either side of it.
  says("inside the ceiling it says the spare and the late count", jIn, "<b>Seven is inside their ceiling</b> with 8 points to spare, and 1 item late.");
  says("with the placement chip", jIn, "Could they take one more?");
  neverSays("and not the reassignment one", jIn, "Draft a reassignment");
  const jOwn = jarvisPage(sevenClient, true);
  says("on her own week it speaks in the second person", jOwn, "<b>You are 2 points past your ceiling.</b>");
  says("and offers the clearing chip", jOwn, "What should I clear first?");
  neverSays("never the reassignment one", jOwn, "Draft a reassignment");
  neverSays("and never a colleague's name in the scope", between(jOwn, 'class="jarvis"', "</aside>"), "Anna");

  // ── ONE THING HERE HAS NO ASSERTION, AND THAT IS THE FINDING ──────────────
  // PersonView filters a colleague whose room is null out of the "if you need to
  // move work" card. It was reported as an untested fix and it has no assertion
  // because NO assertion can fail on it: deleting the filter changes nothing
  // that renders, in any state this route can reach.
  //
  // MEASURED, this session, by rendering PersonView in a child process with the
  // filter and without it and hashing the pages, over all three boards that
  // produce a null room - no client anywhere, no client with a measured-zero
  // colleague beside her, and clients that weigh nothing. All three pages were
  // byte identical (sha256 04e50c74, 04e50c74, 8d415cc7 both times), and a
  // control mutant on the same driver - changing the <h1> - moved every hash, so
  // the driver detects a change when there is one.
  //
  // The reason is structural rather than lucky. roomFor returns null only when
  // avgWeightPerClient returned null, which is a property of the WHOLE board, so
  // "one colleague unmeasured while another has room" cannot be arranged: when
  // any room is null, every room is null or a measured zero, and the card's own
  // `mostRoom.room > 0` guard rejects both. The filter stays because it states
  // the intent and survives a change to roomFor; what it must NOT get is an
  // assertion that passes whatever the code does, which is the decoration this
  // file exists to keep out.

  // ==========================================================================
  // THE SELF-REPORT ACTION ITSELF, not the decision it delegates.
  //
  // weekForSelfReport is proved above and is pure. saveSelfReport is what has to
  // OBEY it, and it was imported by nothing in this repo: moving the two lines
  // that call it back inside the try block left every assertion in this file
  // green while a structural fault was swallowed into "Could not reach the
  // database" - the exact swallowing the change was written to stop.
  //
  // The identity path takes middleware.ts's own development bypass, which is a
  // real branch of the real resolveCapacityViewer rather than a stub of it.
  // ==========================================================================
  console.log("\n-- the self-report action, driven --");

  reset();
  process.env.NEXT_PUBLIC_DEV_BYPASS_EMAIL = NICOLE;
  setNodeEnv("development");
  const action = await import("../src/components/capacity/self-report-action");

  eq("a value that is not one of the three is refused before anything else", await action.saveSelfReport("banana"), {
    ok: false,
    message: "That is not one of the three answers.",
  });

  const saved = await action.saveSelfReport("room");
  eq("a healthy board accepts her answer", saved, { ok: true });
  const filed = (store.get("capacity_self_reports") ?? []) as Array<Record<string, unknown>>;
  eq("exactly one row was written", filed.length, 1);
  eq("against the week the page is showing", filed[0]?.week_start, WEEK);
  eq("under the email the session proved rather than one she could send", filed[0]?.person_email, NICOLE);
  // THE ROUND TRIP, which is what "filed against a week nothing queries" means.
  const afterSave = await read.loadFleet();
  if (afterSave.status !== "ok") fatal(`loadFleet returned ${afterSave.status} after the write`);
  eq(
    "and the page reads that row back on the row it belongs to",
    afterSave.snapshot.people.find((p) => p.email === NICOLE)?.selfReport,
    "room"
  );

  reset();
  inject.set("capacity_person_weeks", { status: 500, code: "57014", message: "canceling statement due to statement timeout" });
  const refusedSave = await action.saveSelfReport("underwater");
  inject.clear();
  eq("a failed week read refuses the write", refusedSave.ok, false);
  check(
    "and says why, rather than filing against a week nothing queries",
    refusedSave.ok === false && refusedSave.message.includes("could not confirm which week"),
    refusedSave.ok === false ? refusedSave.message : "it returned ok"
  );
  eq("nothing was written", (store.get("capacity_self_reports") ?? []).length, 0);

  // THE ONE THAT ONLY THE ACTION CAN PROVE. displayedWeekStart rethrows a
  // structural fault in development so the terminal names the missing table.
  // That call is outside the try on purpose: inside it, the throw becomes "Not
  // saved. Could not reach the database." and the table is never named.
  reset();
  inject.set("capacity_person_weeks", {
    status: 404,
    code: "PGRST205",
    message: "Could not find the table 'public.capacity_person_weeks' in the schema cache",
  });
  let actionThrew = false;
  let swallowedAs = "";
  try {
    const res = await action.saveSelfReport("room");
    swallowedAs = res.ok ? "ok" : res.message;
  } catch (e) {
    actionThrew = true;
    swallowedAs = e instanceof Error ? e.message : String(e);
  }
  inject.clear();
  check(
    "a structural fault reaches the developer instead of the database excuse",
    actionThrew,
    actionThrew ? swallowedAs : `it returned "${swallowedAs}"`
  );
  neverSays("and it is not reported as an unreachable database", swallowedAs, "Could not reach the database");
  eq("nothing was filed against any week", (store.get("capacity_self_reports") ?? []).length, 0);

  delete process.env.NEXT_PUBLIC_DEV_BYPASS_EMAIL;
  setNodeEnv("production");

  // ==========================================================================
  // THE CLIENT DRILL-DOWN. Rendered, not described.
  //
  // The three things this view can get wrong are all things it SAYS, and each of
  // them is a sentence a reader would act on:
  //   - "nothing open here" when the truth is "no board is mapped to this client".
  //     One means she is up to date, the other means the system cannot see her
  //     work at all, and eleven of Makenna's eighteen clients were in the second
  //     state on the day this shipped.
  //   - a confident list when the read degraded, which is the empty-dashboard
  //     failure PLAN 8a calls the most expensive answer available.
  //   - a tick control. The list is read-only because completing a task means
  //     writing to Asana and the sweep is a one-way read; a control that does
  //     nothing is the thing the chrome header already refuses to draw.
  {
    const ClientTasks = (await import("../src/components/capacity/ClientTasks")).default;
    const READ_AT = "2026-08-13T20:39:10.119Z";
    // The props changed on 5 Sep 2026 when the drill-down became the work
    // panel's content rather than a page: it takes the book ROW the reader
    // pressed (weight, and the open and late counts the footer reconciles
    // against) and none of the chrome props, because PersonView owns the chrome.
    const base = {
      client: {
        id: "stay-saluda",
        name: "Stay Saluda",
        weight: 6,
        open: 3,
        overdue: 1,
        services: ["pms"],
        onSheet: true,
        stale: false,
        superseded: false,
        remapped: false,
        confirmedAt: READ_AT,
      },
      personName: "Makenna Moran",
      personSlug: "makenna",
      readAt: READ_AT,
      ownWeek: false,
    };
    // The late flag and the tab follow the seeded kind the way read.ts's bucketOf
    // derives them for a task whose first-seen date is its current one, unless a
    // case overrides them: the fixtures here are about the list, not the rule.
    const task = (over: Record<string, unknown> = {}) => {
      const kind = (over.kind as string | undefined) ?? "due_soon";
      const late = kind === "overdue";
      const bucket =
        late ? "late" : kind === "due_today" ? "today" : kind === "due_soon" ? "this_week" : kind === "due_later" ? "later" : "undated";
      return {
        gid: "1",
        name: "Check Meta & HighLevel for Messages",
        due: "2026-08-14",
        kind: "due_soon" as const,
        late,
        firstDue: null,
        bucket: bucket as "late" | "today" | "this_week" | "later" | "undated",
        estimatedMinutes: 10,
        url: "https://app.asana.com/0/1/1",
        // Null by default so no fixture row claims staleness by accident: the
        // "untouched for N days" branch is asserted with an explicit timestamp
        // below, and every other assertion in this block is about something else.
        modifiedAt: null,
        ...over,
      };
    };

    const listed = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [
            task({ gid: "a", name: "Overdue thing", due: "2026-08-01", kind: "overdue" as const, late: true, bucket: "late" as const }),
            task({ gid: "b" }),
            task({ gid: "c", name: "Undated thing", due: null, kind: "no_due_date" as const, bucket: "undated" as const, estimatedMinutes: null }),
          ],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    check("the drill-down rendered at all", listed.length > 500, `${listed.length} chars`);
    says("it names the client", listed, "Stay Saluda");
    says("it counts what is open", listed, ">3<");
    says("it counts what is past due", listed, ">1<");
    // Asana's own shape, "10m", per PLAN 8b; this pinned "10 min" until the row
    // was brought in line with the approved design's meta line. Pinned as the
    // whole span so it cannot be satisfied by the panel's summed "20 min".
    says("and one with an estimate prints it", listed, "<span>10m</span>");
    says("the board it came from is named", listed, "Stay Saluda - Management");

    // -- THE BAR IS THE MOCKUP'S openClient() BAR, INSIDE THE PERSON FRAME -----
    // No chrome and no container of its own: PersonView renders those, and the
    // client is an h3 under the work panel's h2.
    neverSays("it renders no chrome of its own", listed, 'class="chrome"');
    neverSays("and no page container", listed, 'class="app"');
    says("the client is an h3, under the work panel's h2", listed, "<h3>Stay Saluda</h3>");
    says("the bar prints the row's weight, which the live list cannot supply", listed, "Weight <b>6</b>");
    says("its late count is in the mockup's word", listed, '<span class="late"><b>1</b> late</span>');
    says("and the summed estimate, last, in Asana's shape", listed, "<b>20m</b> estimated");
    // The live counts here (3 open, 1 late) match the row, so nothing is
    // reconciled; the disagreeing case is asserted on noneLate below.
    neverSays("a live list that agrees with the row prints no reconciliation", listed, "The book counted");

    // -- THE URGENCY TABS ------------------------------------------------------
    // The list is bucketed now, and ONE BUCKET IS IN THE DOM AT A TIME. That is
    // the approved design's whole point ("so one urgency is on screen at a time")
    // and it is the reason the two assertions that used to sit here - that an
    // undated row prints "No due date", that an unestimated one prints "no
    // estimate" - are made below against a list whose OPENING bucket holds the
    // row under test. Asserting them against a three-bucket fixture passed only
    // while the list was flat; it would now pass or fail on which tab happened
    // to open, which is a test of the wrong thing.
    says("the tab bar is a real tablist", listed, 'role="tablist"');
    says("and says what it filters", listed, 'aria-label="Filter work by when it is due"');
    // "Late", not "Overdue", since 6 Sep 2026: the first tab is the board's rule
    // (lateness.ts), and the word changed with the rule.
    for (const [label, n] of [["Late", 1], ["Today", 0], ["This week", 1], ["Later", 0], ["Undated", 1]] as const) {
      says(`the ${label} tab carries its own count`, listed, `${label}<span class="tn">${n}</span>`);
    }
    // Overdue is non-empty here, so it opens, and it wears the red pill. Both
    // are conditional and both have been wrong in the mockup's own lifetime.
    says("it opens on the most urgent bucket that has anything in it", listed,
      '<button type="button" class="tab urgent" role="tab"');
    check(
      "exactly one tab is selected",
      (listed.match(/aria-selected="true"/g) ?? []).length === 1,
      `${(listed.match(/aria-selected="true"/g) ?? []).length} selected`
    );
    // RE-PINNED 5 Sep 2026: this counted every tabindex="0" on the page, and the
    // tabpanel now carries one of its own (the tablist pattern: after the tabs,
    // focus lands on the panel). So the count is of TABS in the tab order, which
    // is what the roving tabindex is about, and the panel is asserted separately.
    check(
      "and exactly one tab is in the tab order",
      (listed.match(/role="tab"[^>]*tabindex="0"/g) ?? []).length === 1,
      `${(listed.match(/role="tab"[^>]*tabindex="0"/g) ?? []).length} in order`
    );
    check(
      "and the panel behind them is a tab stop of its own",
      /role="tabpanel"[^>]*tabindex="0"/.test(listed),
      "tabpanel tabindex"
    );
    says("the open bucket holds only its own rows", listed, "Overdue thing");
    neverSays("and not another bucket's", listed, "Undated thing");

    // An EMPTY Overdue tab must not wear the red count pill: a red zero is the
    // page raising an alarm about good news.
    const noneLate = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "b" })],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    neverSays("an empty Overdue tab wears no red pill", noneLate, 'class="tab urgent"');
    says("none late is said in words, not as a zero", noneLate, "<span>none late</span>");
    // The row said 3 open and 1 late; the live list holds one task and nothing
    // late. The footer says so rather than recounting one from the other.
    says(
      "and a live list that disagrees with the row says what the row counted",
      noneLate,
      "The book counted 3 open and 1 late when this week was written"
    );
    check(
      "the all-clear is drawn once, by the tabs, not a second time by the panel",
      (noneLate.match(/Nothing is late/g) ?? []).length === 1,
      `${(noneLate.match(/Nothing is late/g) ?? []).length} all-clears`
    );
    says("a list with nothing late says so above the tabs", noneLate, "Nothing is late");
    says("and does not leave that unexplained", noneLate,
      "Nothing here was carried past the week it was due");
    // The all-clear is the client book's own glyph and it must never sit over a
    // read that failed, which is the same rule the empty branch already follows.
    const lateFault = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "b" })],
          boards: ["Stay Saluda - Management"],
          fault: {
            table: "capacity_tasks",
            code: "42703",
            message: "column does not exist",
            structural: true,
            fix: "Apply the migration.",
          },
        },
      })
    );
    neverSays("no all-clear over a degraded read", lateFault, "Nothing is late");

    // The two assertions the tabs displaced, made where the row under test is
    // the one on screen.
    const undatedOnly = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "c", name: "Undated thing", due: null, kind: "no_due_date" as const, estimatedMinutes: null })],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    says("an undated task says so rather than printing an empty cell", undatedOnly, "No due date");
    // This pinned the words "no estimate". The approved design's meta line prints
    // an estimate only when there is one, so the pin is now the WHOLE meta line
    // of a row with no estimate and no touch stamp: the due line alone, nothing
    // after it. Tighter than the old pin - a zero-minute figure, a placeholder
    // word or a touch line invented from a null would all break it.
    says(
      "a task with no estimate prints nothing for it rather than reading as zero minutes",
      undatedOnly,
      '<span class="tmeta"><span class="due">No due date</span></span>'
    );
    neverSays("and never a zero-minute figure", undatedOnly, ">0m<");
    says("and undated work gets a bucket of its own rather than being dropped", undatedOnly,
      'Undated<span class="tn">1</span>');

    // STALENESS: late AND untouched. Both halves are load-bearing - an overdue
    // task edited this morning is being worked, and saying so of it would spend
    // the amber on noise.
    // Twenty-one NEW YORK calendar days ago, at midday New York time, rather
    // than 21 x 24 hours before now. The row's words count calendar days in the
    // sweep's zone (model.ts), and a plain 24-hour subtraction lands one day out
    // for an hour either side of midnight in the three weeks after a DST change.
    // 16:00Z is 11:00 or 12:00 in New York in every season, so the date is the
    // same date whichever offset is in force.
    const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
    const nyToday = new Date(`${nyDate.format(new Date())}T12:00:00Z`);
    nyToday.setUTCDate(nyToday.getUTCDate() - 21);
    const old = `${nyToday.toISOString().slice(0, 10)}T16:00:00Z`;
    const stale = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "a", name: "Old late thing", due: "2026-08-01", kind: "overdue" as const, late: true, bucket: "late" as const, modifiedAt: old })],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    says("an overdue task nobody has touched says how long", stale, "untouched for 21 days");
    const touched = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "a", name: "Fresh late thing", due: "2026-08-01", kind: "overdue" as const, late: true, bucket: "late" as const, modifiedAt: new Date().toISOString() })],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    neverSays("an overdue task edited today does not", touched, "untouched for");
    const notLate = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [task({ gid: "b", modifiedAt: old })],
          boards: ["Stay Saluda - Management"],
          fault: null,
        },
      })
    );
    neverSays("and neither does an untouched task that is not late", notLate, "untouched for");

    // The in-panel way back. .back and .sep were styled and never rendered.
    says("the panel carries its own way back to the book", listed,
      '<a href="/capacity/makenna" class="back">');
    says("and names whose book it returns to", listed, "Makenna Moran's book");
    // The external link's guard travels with target=_blank or it is a
    // reverse-tabnabbing hole on every row.
    says("Asana links open in a new tab", listed, 'target="_blank"');
    says("and carry the reverse-tabnabbing guard", listed, 'rel="noopener noreferrer"');
    neverSays("no tick control: this list cannot complete anything", listed, "tickBtn");

    // -- the two empty states, which must not read the same --------------------
    const noWork = render(
      React.createElement(ClientTasks, {
        ...base,
        read: { tasks: [], boards: ["Stay Saluda - Management"], fault: null },
      })
    );
    says("a client with a board and no open work says nothing is open", noWork, "Nothing open for Stay Saluda");
    neverSays("and never blames a missing mapping for it", noWork, "No Asana board is mapped");

    const noBoard = render(
      React.createElement(ClientTasks, {
        ...base,
        read: { tasks: [], boards: [], fault: null },
      })
    );
    says("a client with NO mapped board says exactly that instead", noBoard, "No Asana board is mapped to Stay Saluda");
    neverSays("and never claims she is up to date", noBoard, "Nothing open for");
    says("and it points at the screen that fixes it", noBoard, "Capacity client map");

    // -- a degraded read is not an empty client --------------------------------
    const broken = render(
      React.createElement(ClientTasks, {
        ...base,
        read: {
          tasks: [],
          boards: [],
          fault: { table: "capacity_tasks", code: "42703", message: "boom", structural: true, fix: "x" },
        },
      })
    );
    says("a degraded read says the list may be short", broken, "This list may be short");
    says("and names the table that failed", broken, "capacity_tasks");
    neverSays("and does NOT claim no board is mapped", broken, "No Asana board is mapped");
    // THIS ONE CAUGHT A REAL BUG the day it was written. The branch tested
    // `boards.length === 0 && !fault` and fell through to the all-clear whenever a
    // fault was set, so a failed read rendered as "Nothing open for Stay Saluda"
    // with a tick beside it - PLAN 8a's most expensive answer, in the one
    // component whose job is to tell "no work" from "cannot see the work" apart.
    neverSays("and does NOT claim she is up to date", broken, "Nothing open for");
    says("it says the work could not be read, in as many words", broken, "could not be read");
    neverSays("and does not print the all-clear tick over a failure", broken, "✓");

    // ── clientSlug, which is the drill-down's whole security boundary ────────
    //
    // The route never parses a segment back into a client key. It calls
    // clientSlug on every key in the book loadPerson already authorised and
    // COMPARES. So the only ways this can go wrong are: a slug that the route's
    // own `^[a-z0-9-]+$` gate rejects, which would 404 a client that exists, or
    // two different keys producing the SAME slug, which would open one client's
    // tasks under another client's URL.
    const { clientSlug } = await import("../src/components/capacity/model");
    const GATE = /^[a-z0-9-]+$/;
    const KEYS = [
      "1b8807d6-2047-4453-be7c-c1e836e8df31",
      "0a5d78b6-9772-4777-bf6c-957aba16051b",
      "asana:1211495151079859",
      "asana:1209949000334704",
      "asana:1208877849620945",
    ];
    const slugs = KEYS.map(clientSlug);
    check("every client key produces a segment the route's own gate accepts", slugs.every((s) => GATE.test(s)), slugs.join(" "));
    check(
      "and no two keys collide onto one segment",
      new Set(slugs).size === KEYS.length,
      `${new Set(slugs).size} distinct of ${KEYS.length}`
    );
    eq("a tenant id passes through unchanged", clientSlug(KEYS[0]), KEYS[0]);
    eq("an unmapped board swaps its colon for a hyphen", clientSlug("asana:123"), "asana-123");
    // A colon would fail the gate, which is the whole reason for the swap: the
    // route rejects anything outside [a-z0-9-] before it touches a query, and a
    // segment carrying a dot never reaches one at all.
    check("the raw asana: key would NOT have passed the gate", !GATE.test("asana:123"));
    check("a segment carrying a dot is rejected by the gate", !GATE.test("dustin.svg"));
    // Case: Postgres hands back lowercase uuids, but a key that arrived upper
    // must not produce a second, different segment for the same client.
    eq("case is normalised so one client cannot have two URLs", clientSlug(KEYS[0].toUpperCase()), KEYS[0]);
    // A uuid cannot collide with the asana- form by construction: uuid characters
    // are hex, and "asana" contains s and n, which are not.
    check("no tenant id can imitate the asana- prefix", KEYS.filter((k) => !k.startsWith("asana:")).every((k) => !clientSlug(k).startsWith("asana-")));
  }

  // ==========================================================================
  // JARVIS. The docked panel renders only what it is handed, and the boundary
  // module hands it nothing about anyone the viewer may not see.
  //
  // Two halves, because the property has two halves. The PANEL half: the
  // component emits the mockup's aside anatomy and never turns a string into
  // markup, so nothing a model says can become an element. The BOUNDARY half:
  // jarvis-access.ts, which is what the route reads for, and which for a
  // non-management viewer cannot name a colleague because loadPerson hands it
  // none. Nothing here calls the model. The fact sheet IS what the model would
  // see, so an assertion on the sheet is an assertion on the model's whole world.
  // ==========================================================================
  {
    const JarvisPanel = (await import("../src/components/capacity/JarvisPanel")).default;
    const jarvis = await import("../src/components/capacity/jarvis-access");

    const COLLEAGUES = BOARD_A.filter((p) => p.name !== "Nicole").map((p) => p.name);

    // -- the panel, on a management reader's view of Nicole's week ---------------
    const rawNicole = renderToStaticMarkup(
      React.createElement(JarvisPanel, {
        scope: { kind: "person", slug: "nicole", name: "Nicole", ownWeek: false },
        opening: "<b>Nicole</b> is 6 points past their ceiling. The oldest late item has been sitting for 9 days.",
        chips: ["Draft a reassignment", "What slipped first?"],
      })
    );
    const nicolePanel = readable(rawNicole);
    // Re-pinned 7 Sep 2026: the aside carries its two shapes as data attributes
    // (docked or sheet, short or tall), both false on the server so the markup
    // the browser hydrates is the markup it received.
    says(
      "the panel is the mockup's aside",
      nicolePanel,
      '<aside class="jarvis" aria-label="Jarvis assistant" data-open="false" data-expanded="false">'
    );
    says("the phone's way in is on the page, hidden by the stylesheet when docked", nicolePanel, 'class="jfab"');
    says("and it says what it opens", nicolePanel, "Ask Jarvis</button>");
    says("the thread is a live log", nicolePanel, 'role="log"');
    says("announced politely, never interrupting", nicolePanel, 'aria-live="polite"');
    says("and reachable from the keyboard", nicolePanel, 'tabindex="0"');
    says("the head names Jarvis", nicolePanel, "<b>Jarvis</b>");
    says("the status word names whose week is being read", nicolePanel, "Reading Nicole's week");
    says("and the scope line tells management the whole board is in play", nicolePanel, "Answering across all account managers");
    says("the server-derived opening is on screen", nicolePanel, "is 6 points past their ceiling");
    says("with the mockup's emphasis kept as an element", rawNicole, "<b>Nicole</b>");
    says("the first chip renders as a button", nicolePanel, '<button type="button" class="jchip">Draft a reassignment</button>');
    says("and so does the second", nicolePanel, '<button type="button" class="jchip">What slipped first?</button>');
    says("the input is labelled for a screen reader", nicolePanel, "Ask Jarvis about capacity");
    says("and the send control has a name", nicolePanel, 'aria-label="Send"');
    for (const name of COLLEAGUES) {
      neverSays(`a person-scope panel never names a colleague (${name})`, nicolePanel, name);
    }
    neverSays("nothing sensitive: no email address is rendered", nicolePanel, "@hiddengem.media");
    neverSays("no URL to anybody's week is rendered", nicolePanel, "/capacity/");
    neverSays("and no transcript exists before a question is asked", nicolePanel, 'class="jm ');

    // -- her own week ------------------------------------------------------------
    const ownPanel = readable(
      renderToStaticMarkup(
        React.createElement(JarvisPanel, {
          scope: { kind: "person", slug: "nicole", name: "Nicole", ownWeek: true },
          opening: "Your oldest late item has been sitting for 9 days.",
          chips: ["What should I clear first?", "What is due this week?"],
        })
      )
    );
    says("on her own week the status word is hers", ownPanel, "Reading your week");
    says("and the scope line says her week is the whole of it", ownPanel, "Answering about your week only");
    neverSays("and it does not say anyone else's is", ownPanel, "across all");

    // -- the fleet ---------------------------------------------------------------
    const fleetPanel = readable(
      renderToStaticMarkup(
        React.createElement(JarvisPanel, {
          scope: { kind: "fleet", count: 6 },
          opening: "Two managers sit past their ceiling.",
          chips: ["Who is behind?", "Who takes the new client?"],
        })
      )
    );
    says("on the fleet the status word is the week's", fleetPanel, "Reading this week");
    // RE-PINNED 5 Sep 2026: the fleet scope now carries the count of people on
    // the board and the line spells it, as the mockup's "Answering across all
    // six account managers" does. The management person page keeps the
    // uncounted line, asserted above on nicolePanel.
    says("and the scope is the board, counted", fleetPanel, "Answering across all six account managers");
    says("with the fleet chips", fleetPanel, "Who takes the new client?");

    // -- nothing becomes markup except the one allowed tag -----------------------
    // Raw markup here, not readable(): the assertion is about what React emitted,
    // and readable() would turn the escaped text back into the tag it must not be.
    const hostile = renderToStaticMarkup(
      React.createElement(JarvisPanel, {
        scope: { kind: "fleet", count: 6 },
        opening: '<script>alert(1)</script> <i>italic</i> <b>bold</b> <a href="x">link</a>',
        chips: ["<img src=x onerror=alert(1)>"],
      })
    );
    neverSays("a script tag in the opening is never emitted as markup", hostile, "<script>");
    says("it is shown as text instead", hostile, "&lt;script&gt;");
    neverSays("<i> is outside the allowlist", hostile, "<i>italic</i>");
    neverSays("so is <a>", hostile, '<a href="x">');
    says("<b> is the one tag that survives", hostile, "<b>bold</b>");
    neverSays("a chip label cannot smuggle an element in", hostile, "<img");

    // -- the boundary: what the route reads for, given who is asking -------------
    eq(
      "a non-management viewer asking across the fleet is answered about their own week",
      jarvis.effectiveScope({ kind: "fleet" }, false),
      { kind: "person", slug: "me" }
    );
    eq("management keeps the fleet scope", jarvis.effectiveScope({ kind: "fleet" }, true), { kind: "fleet" });
    eq(
      "a person scope is never widened for anybody",
      jarvis.effectiveScope({ kind: "person", slug: "nicole" }, false),
      { kind: "person", slug: "nicole" }
    );

    // -- the fact sheet, which is the model's whole world ------------------------
    // `others` is what loadPerson returns: empty for a non-management viewer,
    // everyone else for management. The two sheets below are the same person
    // read by each, and the difference between them is exactly PLAN 7a.
    type Bundle = Parameters<typeof jarvis.personFactSheet>[0];
    const bundleOf = (who: Person, others: Person[]): Bundle => ({
      person: who,
      clients: [],
      weekStart: "2026-08-10",
      readAt: "2026-08-10T09:00:00Z",
      truncated: false,
      registryFault: null,
      others,
    });
    const nicole = BOARD_A[0];
    const rest = BOARD_A.slice(1);
    const NOW = new Date("2026-08-12T12:00:00Z");
    const ownSheet = jarvis.personFactSheet(
      bundleOf(nicole, []),
      [
        {
          gid: "1",
          name: "Renew the listing photos",
          due: "2026-08-03",
          kind: "overdue",
          late: true,
          firstDue: null,
          bucket: "late",
          estimatedMinutes: 90,
          url: null,
          modifiedAt: "2026-08-01T00:00:00Z",
          sub: "Paradise Pointe",
        },
      ],
      { isManagement: false, ownWeek: true },
      NOW
    );
    says("her sheet carries her load", ownSheet, "load 44 against a ceiling of 38");
    says("her band", ownSheet, "band Over");
    says("her late count", ownSheet, "8 of 20 dated tasks are late (40%)");
    // Re-pinned 6 Sep 2026: a late task is now flagged in words on its line, so the
    // model cannot read "9 days ago" as a task due this week that is merely past
    // its day (lateness.ts).
    says("and her tasks with the row's own due line", ownSheet, "Renew the listing photos for Paradise Pointe: LATE, Due 3 Aug, 9 days ago");
    says("and says whose it is", ownSheet, "The person asking is Nicole, about their own week");
    for (const name of COLLEAGUES) {
      neverSays(`her sheet names no colleague (${name})`, ownSheet, name);
    }
    neverSays("and carries no team actions", ownSheet, "TEAM ACTIONS");

    const mgmtSheet = jarvis.personFactSheet(bundleOf(nicole, rest), [], { isManagement: true, ownWeek: false }, NOW);
    for (const name of COLLEAGUES) {
      says(`management's sheet on the same person does list ${name}`, mgmtSheet, name);
    }
    says("and carries the team's actions", mgmtSheet, "TEAM ACTIONS");
    says("and says who is asking", mgmtSheet, "The person asking is management");

    const fleetSheet = jarvis.fleetFactSheet(snapshotOf(BOARD_A), NOW);
    for (const p of BOARD_A) says(`the fleet sheet lists ${p.name}`, fleetSheet, `${p.name}:`);
    says("with the headline the page prints", fleetSheet, "Two of six account managers are over capacity.");
    says("and the ranked action the page prints", fleetSheet, "Do not add to Nicole");
    says("and states the headroom as an estimate", fleetSheet, "Headroom rests on the ceilings");
    neverSays("no email address appears in any sheet", fleetSheet + ownSheet + mgmtSheet, "@hiddengem.media");
  }

  // ==========================================================================
  // THE COMMENT COMPOSER, 6 Sep 2026. The first write into Asana from this
  // board, on the shared token, with the author written into the comment. Two
  // halves, because the promise has two halves: the pure text rules the route
  // applies (comment-text.ts), and the composer the row renders, which has to
  // show the reader exactly the attribution the route will stamp. Nothing here
  // calls the route or Asana; the route's decision order is the task-activity
  // route's, and is proved by reading. What can be proved without a network is
  // that the words are right, and every defect PLAN 11 warns of is a wrong word
  // in a client's thread.
  // ==========================================================================
  {
    const ct = await import("../src/components/capacity/comment-text");

    // -- the text ------------------------------------------------------------
    eq(
      "the attribution prefix is present and shaped as decided",
      ct.composeComment("Nicole", "Sent the photos over."),
      "Nicole, via HiddenGem AI: Sent the photos over."
    );
    eq(
      "a viewer the registry cannot name posts under their address, never a guess",
      ct.composeComment("nicole@hiddengem.media", "x"),
      "nicole@hiddengem.media, via HiddenGem AI: x"
    );
    eq("the composer's attribution line and the prefix are one string", ct.attribution("Nicole"), "Nicole, via HiddenGem AI");
    eq("whitespace around a comment is trimmed", ct.normaliseComment("  hello  \n"), "hello");
    eq("runs of CR and LF collapse to one newline", ct.normaliseComment("one\r\n\r\ntwo"), "one\ntwo");
    eq("other control characters are stripped", ct.normaliseComment("a\u0000b\u0007c\u001bd\u007fe"), "abcde");
    eq("an empty comment is refused", ct.normaliseComment(""), null);
    eq("so is one that is only whitespace and control characters", ct.normaliseComment(" \n\t\u0000 "), null);
    eq("so is anything that is not a string", ct.normaliseComment({ text: "x" }), null);
    eq("and a number is not coerced into one", ct.normaliseComment(42), null);
    eq("the cap is 2000 characters", ct.COMMENT_MAX, 2000);
    eq("a comment at the cap is accepted", ct.normaliseComment("x".repeat(ct.COMMENT_MAX))?.length ?? null, ct.COMMENT_MAX);
    eq("one character over is refused, not truncated", ct.normaliseComment("x".repeat(ct.COMMENT_MAX + 1)), null);

    // -- the composer, as the row renders it -----------------------------------
    const { Composer } = await import("../src/components/capacity/TaskActivity");
    const { ViewerProvider } = await import("../src/components/capacity/ViewerContext");
    const composerProps = {
      taskGid: "1211495151079859",
      taskName: "Renew the listing photos",
      busy: false,
      patch: () => {},
    };
    const rawComposer = renderToStaticMarkup(
      React.createElement(ViewerProvider, {
        value: { name: "Nicole" },
        children: React.createElement(Composer, composerProps),
      })
    );
    const composer = readable(rawComposer);
    says("the composer is the mockup's .composer", composer, 'class="composer"');
    says(
      "the attribution line promises exactly what the route will stamp",
      composer,
      "Posts to Asana as <b>Nicole, via HiddenGem AI</b>"
    );
    says("the box is labelled for a screen reader with the task's name", composer, "Comment on Renew the listing photos");
    const forId = /<label class="sr" for="([^"]+)">/.exec(rawComposer)?.[1] ?? "";
    check(
      "and the label points at the textarea",
      forId !== "" && rawComposer.includes(`<textarea id="${forId}"`),
      forId ? `for=${forId}` : "no label found"
    );
    says("the placeholder is the mockup's", composer, 'placeholder="Add a comment"');
    says("the box is one row", composer, 'rows="1"');
    // React 19 emits the attribute as `maxLength`; HTML attribute names are
    // case-insensitive, so the pin is too rather than pinning React's casing.
    check(
      "and it stops at the route's cap",
      new RegExp(`<textarea [^>]*maxlength="${ct.COMMENT_MAX}"`, "i").test(rawComposer),
      `cap ${ct.COMMENT_MAX}`
    );
    says("Post is disabled while the box is empty", composer, '<button type="button" class="post" disabled="">Post</button>');
    says("the refusal line is a live region, present before any refusal", composer, 'role="status" aria-live="polite"');
    says("the mockup's toast element is in place", composer, 'class="toast"');
    neverSays("nothing is toasted before a post", composer, "Comment posted to Asana");
    neverSays("no email is printed for a viewer the registry named", composer, "@hiddengem.media");
    neverSays("and no tick: completing a task is not part of this", composer, TICK);

    // -- with no provider, which is how this file renders components ----------
    const alone = render(React.createElement(Composer, composerProps));
    says("with no provider the composer says You", alone, "Posts to Asana as <b>You, via HiddenGem AI</b>");
    neverSays("rather than undefined", alone, "undefined");
  }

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
    console.log("capacity views: OK");
    process.exit(0);
  })
  .catch((err) => {
    // NO SKIP. Any throw at all is a failure, including a connection refused and
    // a parse error.
    console.error(`\nUNCAUGHT: ${err instanceof Error ? err.stack : String(err)}`);
    console.error(`\n${passed} passed, ${failures.length + 1} failed`);
    process.exit(1);
  });
