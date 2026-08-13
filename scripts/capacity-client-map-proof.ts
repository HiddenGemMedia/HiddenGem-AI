// The client-map track's proof. Run it:
//
//     npx tsx scripts/capacity-client-map-proof.ts
//     npx tsx scripts/capacity-client-map-proof.ts --mutate=<id>     one defect back
//     npx tsx scripts/capacity-client-map-proof.ts --mutate=all      each in turn
//
// ══════════════════════════════════════════════════════════════════════════════
// WHY THE MUTATION MODE IS THE POINT AND NOT A FLOURISH
//
// Eleven rounds of this project have shipped false greens. So every assertion
// here is paired with a MUTATION: a named, exact textual reversal of the rule it
// exists to protect, applied TO THE REAL SOURCE FILE ON DISK, after which this
// same harness is re-run in a child process. If the mutant does not go red, the
// assertion is decoration and must be fixed or deleted. `--mutate=all` prints
// that table, and exits non-zero if any mutant survives.
//
// ── what is proven here, and what is not ─────────────────────────────────────
//   G1. that the normalizer in src/lib/capacity/client-map.ts is CHARACTER FOR
//       CHARACTER the one in the sync-sheet route. It is a deliberate copy, and
//       an unchecked copy of a fact is how two matchers start disagreeing about
//       which client a board belongs to.
//   G2. the matcher itself, pure, over the exact hazard shapes the sync route's
//       own comments name: "Treetop" against two Treetops, name drift in both
//       directions, and a client list that was not read whole.
//   G3/G4. the writer and the review, driven through a real supabase-js client
//       against an in-process PostgREST stand-in. The functions are the real
//       ones; nothing here restates their logic.
//   G5. the seam. That the sweep still reads the columns this writer writes, and
//       that every column the writer sends is defined by a migration - both read
//       out of the real files, so the schema document cannot drift from the code.
//
// NOT proven here: anything about a live Supabase, and anything about Asana. The
// board list comes from capacity_tasks, which is what the sweep writes, and the
// stand-in serves it.
// ══════════════════════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = (rel: string) => path.join(ROOT, rel);

const MAP_FILE = "src/lib/capacity/client-map.ts";
const SECTION_FILE = "src/components/admin/CapacityClientMapSection.tsx";
const SNAPSHOT_FILE = "src/lib/capacity/snapshot.ts";
const SYNC_SHEET_FILE = "src/app/api/v1/admin/sync-sheet/route.ts";
const SWEEP_FILE = "src/lib/capacity/asana-sweep.ts";
const MIGRATION_87 = "supabase/migrations/00087_capacity_sweep_state.sql";
const MIGRATION_89 = "supabase/migrations/00089_capacity_client_map_provenance.sql";

let passed = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail?: string): void {
  if (ok) {
    passed++;
    console.log(`  ok    ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL  ${label}${detail === undefined ? "" : `\n          ${detail}`}`);
  }
}

function eq<T>(label: string, actual: T, expected: T): void {
  check(label, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`);
}

// ═════════════════════════════════════════════════════════════════════════════
// A PostgREST stand-in that can be written to.
//
// Bigger than the registry proof's because this module WRITES: it needs upsert,
// delete, an exact count, Range paging, and a way to answer the way a database
// with 00089 unapplied answers - which is a 42703 on the provenance columns and
// a clean answer on everything else. All four of those are load-bearing for a
// real assertion below.
// ═════════════════════════════════════════════════════════════════════════════

type Row = Record<string, unknown>;
type Store = Map<string, Row[]>;

const PRIMARY_KEY: Record<string, string> = { capacity_client_map: "asana_project_gid" };

let CURRENT: {
  store: Store;
  /** Columns 00089 adds, hidden to simulate an unapplied migration. */
  hideProvenance: boolean;
  /** Tables that answer with an error at all. */
  faults: Map<string, { code: string; message: string; status: number }>;
  /**
   * Table -> the most rows one response will EVER carry, whatever Range asked
   * for, while content-range keeps stating the true total.
   *
   * That is PostgREST's `max-rows`, and it is the only way to reproduce the
   * failure section G4b is about: a client list that comes back short with no
   * error anywhere. Nothing in this file could produce that state before, which
   * is exactly why `complete` could be hardcoded true and stay green.
   */
  capPage?: Map<string, number>;
} = { store: new Map(), hideProvenance: false, faults: new Map() };

const PROVENANCE = ["match_confidence", "manual_override", "matched_at", "asana_project_name"];

function startDb() {
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const table = url.pathname.replace(/^\/rest\/v1\//, "");
      const method = req.method ?? "GET";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
          const json = JSON.stringify(payload);
          res.writeHead(status, {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(json),
            ...headers,
          });
          res.end(json);
        };

        const fault = CURRENT.faults.get(table);
        if (fault) {
          return send(fault.status, { code: fault.code, message: fault.message, details: null, hint: null });
        }

        const select = url.searchParams.get("select") ?? "";
        if (CURRENT.hideProvenance && PROVENANCE.some((c) => select.includes(c))) {
          const missing = PROVENANCE.find((c) => select.includes(c));
          return send(400, {
            code: "42703",
            message: `column ${table}.${missing} does not exist`,
            details: null,
            hint: null,
          });
        }

        const rows = CURRENT.store.get(table) ?? [];

        if (method === "POST") {
          const incoming = JSON.parse(body || "[]") as Row[];
          const pk = PRIMARY_KEY[table];
          const list = CURRENT.store.get(table) ?? [];
          for (const r of Array.isArray(incoming) ? incoming : [incoming]) {
            const i = pk ? list.findIndex((x) => String(x[pk]) === String(r[pk])) : -1;
            if (i >= 0) list[i] = { ...list[i], ...r };
            else list.push({ ...r });
          }
          CURRENT.store.set(table, list);
          return send(201, []);
        }

        if (method === "DELETE") {
          let list = CURRENT.store.get(table) ?? [];
          for (const [key, value] of url.searchParams) {
            const m = value.match(/^eq\.(.*)$/);
            if (!m || key === "select") continue;
            list = list.filter((r) => String(r[key]) !== m[1]);
          }
          CURRENT.store.set(table, list);
          return send(200, []);
        }

        // GET. Range paging and an exact count, because readAll in client-map.ts
        // depends on both and a stand-in that ignored them would let a paging bug
        // through as a clean pass.
        const total = rows.length;
        const range = (req.headers["range"] as string | undefined) ?? "";
        const rm = range.match(/^(\d+)-(\d+)$/);
        const from = rm ? Number(rm[1]) : 0;
        const to = rm ? Number(rm[2]) : total - 1;
        const cap = CURRENT.capPage?.get(table);
        const page = rows.slice(from, to + 1).slice(0, cap ?? Infinity);
        send(200, page, { "content-range": `${from}-${Math.max(from, to)}/${total}` });
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

let SERVER: { url: string; close: () => Promise<void> } | null = null;
let DB: SupabaseClient | null = null;

async function db(): Promise<SupabaseClient> {
  if (DB) return DB;
  SERVER = await startDb();
  DB = createClient(SERVER.url, "proof-service-role-key", {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return DB;
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G1 - the copied normalizer has not drifted
// ═════════════════════════════════════════════════════════════════════════════

function sectionG1(): void {
  console.log("\n── G1. the matcher's normalizer is the sync route's, character for character ──");

  const mine = readFileSync(P(MAP_FILE), "utf8");
  const theirs = readFileSync(P(SYNC_SHEET_FILE), "utf8");

  const bodyOf = (src: string, header: RegExp): string | null => {
    const m = src.match(header);
    if (!m) return null;
    const from = src.indexOf("{", m.index ?? 0);
    const to = src.indexOf("\n}", from);
    if (from < 0 || to < 0) return null;
    return src
      .slice(from + 1, to)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("//"))
      .join(" ");
  };

  const ours = bodyOf(mine, /export function normalizeClientName\(s: string\): string/);
  const sync = bodyOf(theirs, /function normalize\(s: string\)/);

  check("the sync route still has a `normalize` this proof can read", sync !== null);
  check("and client-map.ts still has the normalizeClientName it copied", ours !== null);
  eq(
    "the two bodies are identical, so a change to one goes red rather than silently splitting the matcher in two",
    ours,
    sync
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G2 - the matcher, pure, on the shapes that actually bite
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG2(): Promise<void> {
  console.log("\n── G2. exact, then a UNIQUE prefix, then a refusal ──");

  const cm = await import("../src/lib/capacity/client-map");

  const client = (name: string, id: string) => ({ key: id, name, tenantId: id });
  const board = (name: string, gid: string, openTasks = 1) => ({ gid, name, openTasks });

  // The live hazard, named in the sync route's own comment: "Treetop"
  // prefix-relates to BOTH Treetop Escapes and Treetop Hideaways.
  const clients = [
    client("Treetop Escapes", "t-escapes"),
    client("Treetop Hideaways", "t-hideaways"),
    client("Stay Saluda NC", "t-saluda"),
    client("Brightwater Cottages", "t-bright"),
    client("Acne Rentals", "t-acne"),
    client("Beach House", "t-beach"),
  ];

  const run = cm.matchBoards(
    [
      board("Brightwater Cottages", "b-exact", 3),
      board("Stay Saluda", "b-drift-short", 5),
      board("Brightwater Cottages Marketing", "b-drift-long", 2),
      board("Treetop", "b-treetop", 40),
      board("Acme", "b-acme", 7),
      board("House Beach", "b-tokens", 4),
      board("", "b-blank", 1),
    ],
    clients
  );

  const proposalFor = (gid: string) => run.proposals.find((p) => p.gid === gid);
  const refusalFor = (gid: string) => run.refusals.find((r) => r.gid === gid);

  // What must match. Without these the section could pass by refusing everything.
  eq("an exact name match resolves", proposalFor("b-exact")?.clientName, "Brightwater Cottages");
  eq("  and is labelled exact, which is the confidence the column stores", proposalFor("b-exact")?.confidence, "exact");
  eq(
    'name drift the short way resolves: the board "Stay Saluda" is the client "Stay Saluda NC"',
    proposalFor("b-drift-short")?.clientName,
    "Stay Saluda NC"
  );
  eq("  labelled prefix, not exact, so a human can see which half decided it", proposalFor("b-drift-short")?.confidence, "prefix");
  eq(
    "and drift the long way resolves too: a board named for a client plus a service",
    proposalFor("b-drift-long")?.clientName,
    "Brightwater Cottages"
  );
  eq("  and it carries the client's tenant id, which is the client_key the schema contract wants", proposalFor("b-drift-long")?.tenantId, "t-bright");

  // THE REFUSAL. This is the assertion the whole track exists for.
  eq('"Treetop" resolves to NOBODY, because two clients answer to it', proposalFor("b-treetop"), undefined);
  eq("  it is refused as ambiguous rather than dropped silently", refusalFor("b-treetop")?.reason, "ambiguous");
  eq(
    "  and both candidates are named, so the queue is something a person can act on",
    (refusalFor("b-treetop")?.candidates ?? []).join(", "),
    "Treetop Escapes, Treetop Hideaways"
  );

  // NO FUZZY MATCHING, stated as the three things it is not.
  eq('"Acme" is not "Acne Rentals": this is not edit distance', proposalFor("b-acme"), undefined);
  eq("  it is reported as matching no client at all", refusalFor("b-acme")?.reason, "no_match");
  eq('"House Beach" is not "Beach House": this is not token matching either', proposalFor("b-tokens"), undefined);
  eq("  same answer, no match", refusalFor("b-tokens")?.reason, "no_match");
  eq("a board with no name matches nothing rather than matching everything", refusalFor("b-blank")?.reason, "no_match");

  // The queue's order IS the product: highest load first.
  eq(
    "the queue is ordered by the open work riding on each unresolved board, heaviest first",
    run.refusals.map((r) => r.gid).join(","),
    "b-treetop,b-acme,b-tokens,b-blank"
  );

  // Two clients that normalize to one key. The sync route's map takes the last
  // one; here that is a refusal, because the load of a whole board would go to
  // whichever row the database happened to return second.
  const twins = cm.matchBoards(
    [board("Blue Ridge Cabins", "b-twin", 9)],
    [client("Blue Ridge Cabins", "t-a"), client("Blue-Ridge Cabins!", "t-b")]
  );
  eq("two clients whose names normalize to one key are ambiguous, not last-one-wins", twins.proposals.length, 0);
  eq("  reported with both, by name", twins.refusals[0]?.candidates.join(", "), "Blue Ridge Cabins, Blue-Ridge Cabins!");

  // A client list that was not read whole. Same gate the sync route puts in front
  // of its own prefix half, for the same measured reason: delete the competitor
  // that made a name ambiguous and the survivor matches cleanly and wrongly.
  const partial = cm.matchBoards(
    [board("Brightwater Cottages", "b-exact", 3), board("Stay Saluda", "b-drift-short", 5)],
    clients,
    false
  );
  eq("with the client list incomplete, the EXACT half still runs - losing rows cannot make an exact match wrong", partial.proposals.length, 1);
  eq("  and it is the exact one", partial.proposals[0]?.gid, "b-exact");
  eq("the PREFIX half stands down", partial.refusals.find((r) => r.gid === "b-drift-short")?.reason, "withheld_incomplete");
  eq(
    "  naming the client it would have chosen, so the withholding is legible rather than mysterious",
    partial.refusals.find((r) => r.gid === "b-drift-short")?.candidates.join(", "),
    "Stay Saluda NC"
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G2b - a UNIQUE prefix candidate is not the same thing as a MATCH
//
// The defect these assertions exist for, measured on this module before the gate
// went in and reproducible by reverting it (mutations cm10 and cm11):
//
//     clients [{name:"Stay"}] against boards ["Stay Saluda NC","Staybridge
//     Suites"] -> TWO proposals at confidence "prefix", one of them handing
//     Staybridge's entire open-task load to a client it has nothing to do with.
//     clients [{name:"A"}] against ["Acme Rentals"] -> a proposal.
//
// Nobody sees either one. applyProposals writes them unattended, and buildReview
// filters out every gid that already has a stored row, so a wrong auto row is
// never re-proposed and never re-examined by a later run. The module's own header
// says the matcher must never produce "a plausible wrong answer"; G2 only ever
// asserted the AMBIGUOUS shape, where two clients answer. This is the
// unique-but-wrong shape, and it was unasserted in every round.
//
// The gate only ever turns a proposal into a refusal - it is applied AFTER the
// ambiguity test - so the last two assertions here are the ones that keep it from
// being a fix that quietly costs the prefix half its whole purpose.
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG2b(): Promise<void> {
  console.log("\n── G2b. a prefix that lands in the middle of a word is not a match ──");

  const cm = await import("../src/lib/capacity/client-map");
  const board = (name: string, gid: string, openTasks = 1) => ({ gid, name, openTasks });
  const client = (name: string, id: string) => ({ key: id, name, tenantId: id });

  // The word list and the key are two views of ONE string. If they ever stop
  // agreeing, every boundary below is measured in the wrong place, and it fails
  // in a direction nothing else in this file would notice.
  const sameString = [
    "Stay Saluda, NC",
    "Treetop Escapes LLC",
    "Blue-Ridge Cabins!",
    "  spaced   out  ",
    "Cafe Munchen",
    "123 Main",
    "",
    "-",
  ];
  check(
    "nameWords is the key split into words, never a different key",
    sameString.every((s) => cm.nameWords(s).join("") === cm.normalizeClientName(s)),
    JSON.stringify(
      sameString
        .filter((s) => cm.nameWords(s).join("") !== cm.normalizeClientName(s))
        .map((s) => [s, cm.nameWords(s).join(""), cm.normalizeClientName(s)])
    )
  );

  const stay = cm.matchBoards(
    [board("Stay Saluda NC", "b-real", 5), board("Staybridge Suites", "b-wrong", 40), board("Standard Ops", "b-ops", 3)],
    [client("Stay", "t-stay")]
  );
  const gidsProposed = stay.proposals.map((p) => p.gid).join(",");
  eq('a client called "Stay" does NOT claim "Staybridge Suites"', gidsProposed.includes("b-wrong"), false);
  eq(
    "  it is refused, and the refusal says the relation was too loose rather than pretending no client answered",
    stay.refusals.find((r) => r.gid === "b-wrong")?.reason,
    "loose_prefix"
  );
  eq(
    "  naming the client that nearly took it, because a silent refusal is how this stayed invisible",
    stay.refusals.find((r) => r.gid === "b-wrong")?.candidates.join(", "),
    "Stay"
  );
  eq(
    "  and the 40 open tasks riding on it stay in the queue instead of being attributed to the wrong client",
    stay.refusals.find((r) => r.gid === "b-wrong")?.openTasks,
    40
  );
  eq('but "Stay Saluda NC" still resolves: that IS a word boundary', stay.proposals.find((p) => p.gid === "b-real")?.clientName, "Stay");

  // The other half of the same defect: no minimum length. A one-letter client is
  // word-aligned against half the workspace.
  const single = cm.matchBoards([board("Acme Rentals", "b-acme", 12), board("A Team Board", "b-ateam", 4)], [client("A", "t-a")]);
  eq('a client called "A" claims nothing at all', single.proposals.length, 0);
  eq("  Acme is refused", single.refusals.find((r) => r.gid === "b-acme")?.reason, "loose_prefix");
  eq(
    "  and so is a board it IS word-aligned with, because one character is not evidence of anything",
    single.refusals.find((r) => r.gid === "b-ateam")?.reason,
    "loose_prefix"
  );

  // THE GATE MUST NOT EAT THE PREFIX HALF. Real drift is drift at the END of a
  // name, and every one of these cuts on a word.
  const drift = cm.matchBoards(
    [
      board("Treetop Escapes", "d1", 1),
      board("Brightwater Cottages Marketing", "d2", 1),
      board("Stay Saluda", "d3", 1),
      board("StaySaluda", "d4", 1),
    ],
    [client("Treetop Escapes LLC", "t-tt"), client("Brightwater Cottages", "t-bw"), client("Stay Saluda NC", "t-ss")]
  );
  eq("drift the short way still resolves", drift.proposals.find((p) => p.gid === "d1")?.clientName, "Treetop Escapes LLC");
  eq("drift the long way still resolves", drift.proposals.find((p) => p.gid === "d2")?.clientName, "Brightwater Cottages");
  eq("a dropped trailing word still resolves", drift.proposals.find((p) => p.gid === "d3")?.clientName, "Stay Saluda NC");
  eq(
    "and so does a board that lost its space, because the boundary is measured in the CLIENT's words",
    drift.proposals.find((p) => p.gid === "d4")?.clientName,
    "Stay Saluda NC"
  );

  // The gate is applied after the ambiguity test, and this is what that buys: two
  // candidates stay two candidates. If it ran first it could drop one of them and
  // turn a refusal into a confident answer, which is the direction this file
  // exists to refuse.
  //
  // "Staybridge Suites" against clients "Stay" and "Staybridge" is the shape that
  // tells the two orderings apart: alignment discriminates between the two
  // candidates, so a gate that ran first would drop "Stay", find "Staybridge"
  // unique and WRITE it. Plausible, probably even right - and produced by a rule
  // whose entire job is to decide that a prefix relation is not evidence. A
  // refusal here costs one hand-mapping; the other direction spends a load
  // nobody reviews.
  const both = cm.matchBoards(
    [board("Staybridge Suites", "b-two", 9)],
    [client("Stay", "t-stay"), client("Staybridge", "t-sb")]
  );
  eq("a board two clients answer to is still ambiguous, not narrowed to one by this gate", both.proposals.length, 0);
  eq(
    "  with both named, including the one this gate would have refused on its own",
    both.refusals[0]?.candidates.join(", "),
    "Stay, Staybridge"
  );

  // The screen has to be able to say what happened. A reason the UI does not
  // render is a refusal the operator reads as "no client answered".
  const sectionSrc = readFileSync(P(SECTION_FILE), "utf8");
  check(
    "the admin screen renders the new refusal in words rather than falling through to \"no client answers to this name\"",
    /r\.reason === "loose_prefix"/.test(sectionSrc),
    "CapacityClientMapSection.tsx has no branch for it"
  );
  check(
    "  and its type admits the value, so a build catches the next reason somebody adds",
    /"ambiguous" \| "no_match" \| "withheld_incomplete" \| "loose_prefix"/.test(sectionSrc)
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G3 - the writer never writes over a person, and never guesses
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG3(): Promise<void> {
  console.log("\n── G3. machine proposes, human disposes, and the machine knows the difference ──");

  const cm = await import("../src/lib/capacity/client-map");
  const client = await db();

  const proposals = [
    { gid: "p-auto", boardName: "Brightwater Cottages", openTasks: 3, clientKey: "t-bright", clientName: "Brightwater Cottages", tenantId: "t-bright", confidence: "exact" as const },
    { gid: "p-manual", boardName: "Treetop", openTasks: 40, clientKey: "t-escapes", clientName: "Treetop Escapes", tenantId: "t-escapes", confidence: "prefix" as const },
  ];

  // ── 00089 unapplied. The writer must refuse, not guess. ────────────────────
  CURRENT = { store: new Map([["capacity_client_map", []]]), hideProvenance: true, faults: new Map() };
  const blind = await cm.applyProposals(client, proposals);
  eq("with manual_override missing, NOTHING is written", blind.written, 0);
  check(
    "  and the reason names the migration to paste rather than reporting a quiet success",
    blind.errors.length === 1 && blind.errors[0].includes("00089"),
    JSON.stringify(blind.errors)
  );
  eq("  the table is untouched", (CURRENT.store.get("capacity_client_map") ?? []).length, 0);

  // ── 00089 applied, one row already decided by a person. ────────────────────
  CURRENT = {
    store: new Map([
      [
        "capacity_client_map",
        [
          {
            asana_project_gid: "p-manual",
            tenant_id: "t-hideaways",
            client_key: "t-hideaways",
            client_name: "Treetop Hideaways",
            asana_project_name: "Treetop",
            match_confidence: "manual",
            manual_override: true,
            note: "Gillian confirmed this is Hideaways, 13 Aug",
          },
        ],
      ],
    ]),
    hideProvenance: false,
    faults: new Map(),
  };

  const applied = await cm.applyProposals(client, proposals);
  eq("the auto row is written", applied.written, 1);
  eq("the human's row is NOT: a re-run that reverted last week's decision would make this screen pointless", applied.preservedManual.join(","), "p-manual");
  check("and nothing errored", applied.errors.length === 0, JSON.stringify(applied.errors));

  const stored = CURRENT.store.get("capacity_client_map") ?? [];
  const manual = stored.find((r) => r.asana_project_gid === "p-manual");
  eq("the human's client survives the run untouched", manual?.client_name, "Treetop Hideaways");
  eq("  including the note explaining why they chose it", manual?.note, "Gillian confirmed this is Hideaways, 13 Aug");
  const auto = stored.find((r) => r.asana_project_gid === "p-auto");
  eq("the auto row carries its confidence", auto?.match_confidence, "exact");
  eq("  and is flagged as NOT hand-made, so the next run may revisit it", auto?.manual_override, false);
  eq("  and records the board's name at the time it matched, so an Asana rename is visible later", auto?.asana_project_name, "Brightwater Cottages");
  check("  and is stamped with when it was decided", typeof auto?.matched_at === "string" && String(auto?.matched_at).length > 0);
  eq("  and carries a client_key beside the tenant, so deleting the tenant does not un-map the board", auto?.client_key, "t-bright");

  // ── a second run changes nothing. ──────────────────────────────────────────
  const again = await cm.applyProposals(client, proposals);
  eq("re-running writes nothing, because the stored row already says exactly this", again.written, 0);
  eq("  it is counted as unchanged rather than reported as a write", again.unchanged, 1);
  eq("  and the human's row is still left alone", again.preservedManual.join(","), "p-manual");

  // ── a person deciding a board. ─────────────────────────────────────────────
  await cm.setManualMapping(client, {
    gid: "p-new",
    boardName: "Some Internal Board",
    clientKey: "name:acme",
    clientName: "Acme",
    tenantId: null,
    note: "no tenants row, PLAN 8c client",
  });
  const made = (CURRENT.store.get("capacity_client_map") ?? []).find((r) => r.asana_project_gid === "p-new");
  eq("a person's decision is stored as manual", made?.match_confidence, "manual");
  eq("  with the flag that keeps every future run off it", made?.manual_override, true);
  eq("  and it may name a client that has no tenants row at all, which PLAN 8c says exists", made?.tenant_id, null);
  eq("  carrying the bare client key instead", made?.client_key, "name:acme");

  const refused = await cm
    .setManualMapping(client, { gid: "p-empty", boardName: "x", clientKey: "  ", clientName: null, tenantId: null, note: null })
    .then(() => "accepted", (e) => (e instanceof Error ? e.message : String(e)));
  check(
    "a mapping that names no client is refused rather than stored as a row that maps nothing",
    refused !== "accepted" && String(refused).includes("client key"),
    String(refused)
  );

  // ── unmapping puts a board straight back in the queue. ─────────────────────
  await cm.clearMapping(client, "p-auto");
  eq(
    "unmapping removes the row, so the board reports under its own project key again",
    (CURRENT.store.get("capacity_client_map") ?? []).some((r) => r.asana_project_gid === "p-auto"),
    false
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G4 - the review is the queue, and it is recomputed every time
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG4(): Promise<void> {
  console.log("\n── G4. the review screen's queue, end to end over the real reader ──");

  const cm = await import("../src/lib/capacity/client-map");
  const client = await db();

  /** One open task on one board. This is exactly what persistSweep writes. */
  const task = (gid: string, board: string, name: string) => ({
    task_gid: gid,
    project_gids: [board],
    project_names: [name],
  });

  CURRENT = {
    store: new Map([
      [
        "capacity_tasks",
        [
          ...Array.from({ length: 40 }, (_, i) => task(`t${i}`, "b-treetop", "Treetop")),
          ...Array.from({ length: 6 }, (_, i) => task(`u${i}`, "b-internal", "Ops Internal")),
          task("v0", "b-bright", "Brightwater Cottages"),
          task("v1", "b-decided", "Stay Saluda"),
        ],
      ],
      [
        "tenants",
        [
          { id: "t-escapes", name: "Treetop Escapes" },
          { id: "t-hideaways", name: "Treetop Hideaways" },
          { id: "t-bright", name: "Brightwater Cottages" },
          { id: "t-saluda", name: "Stay Saluda NC" },
        ],
      ],
      [
        "capacity_client_map",
        [
          {
            asana_project_gid: "b-decided",
            tenant_id: "t-saluda",
            client_key: "t-saluda",
            client_name: "Stay Saluda NC",
            asana_project_name: "Stay Saluda",
            match_confidence: "manual",
            manual_override: true,
            note: null,
          },
        ],
      ],
    ]),
    hideProvenance: false,
    faults: new Map(),
  };

  const review = await cm.buildReview(client);

  eq("every board the sweep has seen open work on is counted", review.boardsSeen, 4);
  check("and the read is clean, so there is nothing to warn about", review.warnings.length === 0, JSON.stringify(review.warnings));

  eq("a board a person already decided is NOT re-proposed", review.matchable.some((p) => p.gid === "b-decided"), false);
  eq("  it appears as mapped instead", review.mapped.some((m) => m.gid === "b-decided"), true);
  eq("  labelled as a person's decision", review.mapped.find((m) => m.gid === "b-decided")?.manualOverride, true);

  eq("the board the matcher is sure of is offered", review.matchable.map((p) => p.gid).join(","), "b-bright");
  eq(
    "and the two it is not sure of are the queue, heaviest first",
    review.needsAHuman.map((r) => `${r.gid}:${r.openTasks}`).join(","),
    "b-treetop:40,b-internal:6"
  );
  eq("Treetop is ambiguous, with both clients named", review.needsAHuman[0]?.candidates.join(", "), "Treetop Escapes, Treetop Hideaways");
  eq("the internal board matches nothing, which is the right answer for it", review.needsAHuman[1]?.reason, "no_match");
  eq(
    "the size of the gap is stated in open tasks, not in boards - 46 tasks are counted against a project rather than a client",
    review.unresolvedOpenTasks,
    46
  );
  eq("and the picker is given every client, sorted", review.clients.map((c) => c.name).join(", "), "Brightwater Cottages, Stay Saluda NC, Treetop Escapes, Treetop Hideaways");

  // The screen's warning path. An unapplied 00089 must SAY so rather than
  // rendering a queue somebody will press Run on for nothing.
  CURRENT = { ...CURRENT, hideProvenance: true };
  const unmigrated = await cm.buildReview(client);
  eq("with 00089 unapplied the review still renders", unmigrated.boardsSeen, 4);
  eq("  and reports that the provenance columns are missing", unmigrated.provenanceColumnsLive, false);
  check(
    "  in a warning that names the migration",
    unmigrated.warnings.some((w) => w.includes("00089")),
    JSON.stringify(unmigrated.warnings)
  );

  // A board list that could not be read at all is a fault, not an empty queue.
  CURRENT = {
    ...CURRENT,
    hideProvenance: false,
    faults: new Map([["capacity_tasks", { code: "PGRST205", message: "Could not find the table 'public.capacity_tasks' in the schema cache", status: 404 }]]),
  };
  const noBoards = await cm.buildReview(client);
  eq("an unreadable task mirror renders zero boards", noBoards.boardsSeen, 0);
  check(
    "  and says why, naming the migration and the sweep - it does not read as 'everything is mapped'",
    noBoards.warnings.some((w) => w.includes("capacity_tasks") && w.includes("00087")),
    JSON.stringify(noBoards.warnings)
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G4b - the PRODUCTION path that decides `clientListComplete`
//
// G2 asserts what matchBoards does when it is TOLD the client list is partial.
// Nothing asserted the thing that tells it. `readAll`'s
//
//     complete: expected === null ? false : rows.length >= expected
//
// could be replaced with `complete: true` and this harness stayed GREEN 72/0
// (measured, 13 Aug 2026), because the only completeness assertion called the
// pure matchBoards with the flag hardcoded false and never went near loadClients.
//
// With that line dead, a PostgREST page cap makes loadClients return part of the
// client list flagged whole, buildReview hands matchBoards `true`, and the
// withheld_incomplete branch becomes UNREACHABLE in production along with the
// warning that names it. The failure is measured, not hypothetical: sync-sheet
// counts 26,729 of 32,091 cut offsets (83.3%) where a truncated body is
// byte-identical in shape to a whole one. Deleting the competitor that made a
// name ambiguous is what turns a refusal into a confident wrong answer.
//
// So this section drives loadClients and buildReview against a stand-in serving
// PostgREST's max-rows: fewer rows than asked for, and content-range still
// stating the true total. No error anywhere. That is the whole difficulty of it.
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG4b(): Promise<void> {
  console.log("\n── G4b. a client list that came back short is not a client list ──");

  const cm = await import("../src/lib/capacity/client-map");
  const client = await db();

  // Five clients, and the competitor that makes "Stay Saluda" ambiguous is the
  // LAST one, so a page cap of three cuts exactly it.
  const tenants = [
    { id: "t-saluda", name: "Stay Saluda NC" },
    { id: "t-bright", name: "Brightwater Cottages" },
    { id: "t-tt", name: "Treetop Escapes" },
    { id: "t-ops", name: "Harbour Row" },
    { id: "t-saluda2", name: "Stay Saluda Cabins" },
  ];
  const tasks = [
    { task_gid: "x1", project_gids: ["b-drift"], project_names: ["Stay Saluda"] },
    { task_gid: "x2", project_gids: ["b-drift"], project_names: ["Stay Saluda"] },
    { task_gid: "x3", project_gids: ["b-exact"], project_names: ["Brightwater Cottages"] },
  ];
  const base = () => ({
    store: new Map([
      ["tenants", tenants.map((t) => ({ ...t }))],
      ["capacity_tasks", tasks.map((t) => ({ ...t }))],
      ["capacity_client_map", [] as Row[]],
    ]) as Store,
    hideProvenance: false,
    faults: new Map(),
  });

  // ── the control. Nothing is capped, so nothing is withheld. ────────────────
  CURRENT = base();
  const whole = await cm.loadClients(client);
  eq("a whole read reports every client", whole.clients.length, 5);
  eq("  and says so", whole.complete, true);
  const wholeReview = await cm.buildReview(client);
  eq(
    "with both Saludas visible, the drifted board is AMBIGUOUS - this is the answer the truncation destroys",
    wholeReview.needsAHuman.find((r) => r.gid === "b-drift")?.reason,
    "ambiguous"
  );

  // ── the same database, answering PostgREST's max-rows. ─────────────────────
  CURRENT = { ...base(), capPage: new Map([["tenants", 3]]) };
  const short = await cm.loadClients(client);
  eq("a capped read returns fewer clients", short.clients.length, 3);
  check(
    "  and there is NO error to notice it by: the rows just stop",
    short.fault === null,
    String(short.fault)
  );
  eq(
    "  so the only thing standing between a partial list and a confident wrong answer is this flag",
    short.complete,
    false
  );

  const capped = await cm.buildReview(client);
  eq(
    "the board that now looks unique is REFUSED rather than mapped to the survivor",
    capped.matchable.some((p) => p.gid === "b-drift"),
    false
  );
  eq(
    "  and the refusal names the cause, so a re-run against a whole list is the obvious next step",
    capped.needsAHuman.find((r) => r.gid === "b-drift")?.reason,
    "withheld_incomplete"
  );
  check(
    "  with a warning on the screen saying the client list was read only in part",
    capped.warnings.some((w) => w.includes("read only in part")),
    JSON.stringify(capped.warnings)
  );
  eq(
    "and the EXACT half still runs on the short list, because losing rows cannot make an exact match wrong",
    capped.matchable.find((p) => p.gid === "b-exact")?.clientName,
    "Brightwater Cottages"
  );

  CURRENT = base();
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G6 - what this table does to the KEY SPACE, and who has to survive it
//
// This module's rows are the reason `client_key` on capacity_client_weeks stopped
// being two disjoint alphabets. Before them, every key that came off a TASK was
// `asana:<gid>` and could never equal a key that came off the SHEET. Map one
// board and a task's key becomes a tenant uuid - the same string the sheet side
// produces for that client - and any writer that reasoned "this key is still
// being emitted, so that client is still hers" starts reading one colleague's
// open task as an explanation for another colleague's missing sheet row.
//
// That writer existed. It deleted rows from capacity_client_weeks, and the review
// that found it proved the deletion with a fixture built out of this table's
// rows. The deletion is gone (CAPACITY_SCHEMA.md, "NOTHING IS EVER DELETED"), and
// the runtime proof that a stripped row cannot overwrite a good one lives in
// scripts/capacity-snapshot-proof.ts, which drives the real persistSnapshot.
//
// What is asserted HERE is the half that belongs to this track and was asserted
// nowhere: that the collision is REAL - a mapped board's key is a sheet key, out
// of the real loadCapacityInputs - and that the writer downstream of it still has
// no way to delete. Plus the third defect from the same review: this round ships
// a one-click Board toggle, and turning it off dropped every one of that person's
// sheet clients with nothing written down anywhere.
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG6(): Promise<void> {
  console.log("\n── G6. a mapped board's key is a SHEET key, and the sweep says what it dropped ──");

  const sweep = await import("../src/lib/capacity/asana-sweep");
  const client = await db();

  const person = (email: string, name: string, alias: string, onBoard: boolean) => ({
    email,
    display_name: name,
    asana_gid: null,
    sheet_aliases: [alias],
    role_title: null,
    active: true,
    on_capacity_board: onBoard,
  });
  const tenant = (id: string, name: string, am: string) => ({
    id,
    name,
    account_manager: am,
    business_tier: 3,
    business_tier_raw: "3",
    business_type: "str",
    is_active: true,
  });

  const fixture = (paradiseOwner: string) => ({
    store: new Map([
      [
        "capacity_people",
        [
          person("nicole@hiddengem.media", "Nicole Araya", "nicole", true),
          person("kyle@hiddengem.media", "Kyle Bennett", "kyle", true),
          person("maya@hiddengem.media", "Maya Chen", "maya", false),
        ],
      ],
      [
        "tenants",
        [
          tenant("1111-1111", "Paradise Pointe", paradiseOwner),
          tenant("2222-2222", "Second Client", "nicole"),
          tenant("3333-3333", "Cliffside Cabins", "maya"),
          tenant("4444-4444", "Harbour Row", "maya"),
        ],
      ],
      [
        "capacity_client_map",
        [
          {
            asana_project_gid: "900",
            tenant_id: "1111-1111",
            client_key: "1111-1111",
            client_name: "Paradise Pointe",
          },
        ],
      ],
    ]) as Store,
    hideProvenance: false,
    faults: new Map(),
  });

  // ── the collision, out of the real loader ──────────────────────────────────
  CURRENT = fixture("nicole");
  const good = await sweep.loadCapacityInputs(client);
  const boardKey = good.projectToClient.get("900")?.clientKey;
  const sheetKey = good.clients.find((c) => c.client_name === "Paradise Pointe")?.client_key;
  eq("a mapped board resolves to the tenant uuid", boardKey, "1111-1111");
  eq("and the sheet side produces the same string for the same client", sheetKey, "1111-1111");
  check(
    "SO A TASK KEY AND A SHEET KEY ARE NOW THE SAME ALPHABET: a colleague's open task on a mapped board " +
      "is indistinguishable, downstream, from the sheet still naming that client",
    boardKey === sheetKey && typeof boardKey === "string",
    `board=${String(boardKey)} sheet=${String(sheetKey)}`
  );

  // ── the ordinary event that used to cost a week of history ─────────────────
  // The account_manager cell is retyped. loadCapacityInputs skips the tenant - it
  // warns and carries on, and the sweep still reports itself complete - so the
  // client leaves the SHEET list while the board keeps emitting its key.
  CURRENT = fixture("nicolle");
  const retyped = await sweep.loadCapacityInputs(client);
  eq(
    "a retyped account manager drops the client from the sheet list",
    retyped.clients.some((c) => c.client_key === "1111-1111"),
    false
  );
  eq(
    "  while the mapped board keeps emitting that exact key, under whoever holds the task",
    retyped.projectToClient.get("900")?.clientKey,
    "1111-1111"
  );
  check(
    "  and the loader says the name did not resolve",
    retyped.warnings.some((w) => w.includes("Paradise Pointe") && w.includes("nicolle")),
    JSON.stringify(retyped.warnings)
  );

  // ── the writer downstream has no way to act on that ────────────────────────
  const snapshotSrc = readFileSync(P(SNAPSHOT_FILE), "utf8");
  const tableType = snapshotSrc.slice(
    snapshotSrc.indexOf("export type SnapshotTable = {"),
    snapshotSrc.indexOf("export type SnapshotDb")
  );
  check(
    "SnapshotTable still declares no delete(), so a retraction cannot be written against these keys without first putting it back",
    tableType.length > 0 && !/\bdelete\s*\(/.test(tableType),
    tableType
  );
  // Comments stripped first, and that is not a nicety: snapshot.ts's own docstring
  // contains the string `db.from(SNAPSHOT_TABLE).delete()` while explaining that it
  // does not compile. An assertion that reads prose as code fails on the file it is
  // meant to pass on, and would have been "fixed" by weakening it.
  const codeOnly = snapshotSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  check(
    "  and no line of CODE in snapshot.ts calls .delete() (its docstring says the words, which is the point)",
    !/\.delete\s*\(/.test(codeOnly),
    (codeOnly.split("\n").find((l) => /\.delete\s*\(/.test(l)) ?? "").trim()
  );

  // ── the Board toggle this round ships ──────────────────────────────────────
  // One click sets on_capacity_board = false. Maya owns two sheet clients.
  check(
    "a person taken off the board takes her sheet clients with her - and the sweep NAMES her and counts them",
    good.warnings.some(
      (w) => w.includes("maya@hiddengem.media") && w.includes("2 sheet client") && w.includes("on_capacity_board")
    ),
    JSON.stringify(good.warnings.filter((w) => w.includes("maya")))
  );
  check(
    "  listing which clients, so the load that went missing is identifiable rather than a hole in a chart",
    good.warnings.some((w) => w.includes("Cliffside Cabins") && w.includes("Harbour Row")),
    JSON.stringify(good.warnings.filter((w) => w.includes("maya")))
  );
  check(
    "  and pointing at the screen that did it",
    good.warnings.some((w) => w.includes("/admin/capacity-people")),
    JSON.stringify(good.warnings.filter((w) => w.includes("maya")))
  );
  eq(
    "  she is not on the board, so nothing invents a person-week for her either",
    good.people.some((p) => p.email === "maya@hiddengem.media"),
    false
  );
  eq(
    "  and her clients really are absent from the sweep's client list, which is what makes the warning the only trace",
    good.clients.some((c) => c.person_email === "maya@hiddengem.media"),
    false
  );

  CURRENT = { store: new Map(), hideProvenance: false, faults: new Map() };
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION G5 - the seam: what is written is what the sweep reads
// ═════════════════════════════════════════════════════════════════════════════

async function sectionG5(): Promise<void> {
  console.log("\n── G5. every column this writer sends exists, and the sweep reads them ──");

  const sweep = readFileSync(P(SWEEP_FILE), "utf8");
  const mapSrc = readFileSync(P(MAP_FILE), "utf8");
  const sql87 = readFileSync(P(MIGRATION_87), "utf8");
  const sql89 = readFileSync(P(MIGRATION_89), "utf8");
  const sql = `${sql87}\n${sql89}`;

  // The consumer. If this select changes, the whole point of writing the table
  // changes with it, so it is read rather than assumed.
  check(
    "the sweep still reads capacity_client_map to resolve a project to a client",
    /\.from\("capacity_client_map"\)[\s\S]{0,120}asana_project_gid, tenant_id, client_key, client_name/.test(sweep),
    "loadCapacityInputs no longer selects those four columns, so this whole table has no reader"
  );
  check(
    "and it still prefers tenant_id over client_key, which is the order CAPACITY_SCHEMA.md defines",
    /row\.tenant_id != null[\s\S]{0,200}row\.client_key != null/.test(sweep)
  );

  // Every column the writer names must be defined by a migration. Parsed out of
  // the SQL rather than restated here, so the schema document cannot drift from
  // the code the way capacity_snapshots did.
  const writtenColumns = new Set<string>();
  for (const block of mapSrc.matchAll(/\.from\("capacity_client_map"\)\s*\.upsert\(/g)) {
    // The payload keys are the snake_case identifiers in the object literals this
    // module builds. Collected from the whole file, which over-collects rather
    // than under-collects: a column named here and not defined anywhere is the
    // failure being looked for.
    void block;
  }
  for (const m of mapSrc.matchAll(/^\s{4,6}([a-z_]+):\s/gm)) {
    if (m[1].includes("_")) writtenColumns.add(m[1]);
  }
  const declared = new Set<string>();
  for (const m of sql.matchAll(/add column if not exists ([a-z_]+)/g)) declared.add(m[1]);
  for (const m of sql87.matchAll(/^\s{2}([a-z_]+)\s+(text|uuid|boolean|timestamptz)/gm)) declared.add(m[1]);

  const undefinedColumns = [...writtenColumns].filter((c) => !declared.has(c)).sort();
  check(
    `every snake_case column this module writes is defined by 00087 or 00089 (${writtenColumns.size} checked)`,
    undefinedColumns.length === 0,
    `not defined anywhere: ${undefinedColumns.join(", ")}`
  );

  // The four columns 00089 exists for, by name, so deleting one from the
  // migration goes red here rather than at 3am in production.
  for (const col of ["match_confidence", "manual_override", "matched_at", "asana_project_name"]) {
    check(`00089 defines ${col}`, new RegExp(`add column if not exists ${col}\\b`).test(sql89));
  }
  check(
    "00089 marks pre-existing rows as manual, so the first auto run cannot overwrite a hand-made mapping",
    /update capacity_client_map[\s\S]{0,400}manual_override\s*=\s*true[\s\S]{0,200}where match_confidence is null/.test(sql89)
  );
  check(
    "and it is idempotent: every column add is `if not exists` and every constraint is dropped before it is added",
    !/add column (?!if not exists)/.test(sql89) &&
      (sql89.match(/add constraint/g) ?? []).length === (sql89.match(/drop constraint if exists/g) ?? []).length
  );

  // Nothing reachable from netlify/functions/ may use the "@/" alias, and
  // asana-sweep.ts is one import away from this module.
  check(
    "client-map.ts uses relative imports only, so wiring it into the cron cannot break the bundle",
    !/from "@\//.test(mapSrc),
    "an @/ import here fails at runtime in production only, because esbuild has no alias config"
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Mutations. Each entry reintroduces exactly one defect.
// ═════════════════════════════════════════════════════════════════════════════

type Mutation = { id: string; file: string; from: string; to: string; catches: string };

const MUTATIONS: Mutation[] = [
  {
    id: "cm1-ambiguous-prefix-picks-first",
    file: MAP_FILE,
    from: `    if (candidates.length > 1) {
      refusals.push({ ...base, reason: "ambiguous", candidates: names(candidates) });
      continue;
    }`,
    to: "    // guess",
    catches: 'G2: "Treetop" silently takes Treetop Escapes and its 40 open tasks with it',
  },
  // THERE IS NO cm2. It was `if (exact && exact.length > 1) { refuse }` in
  // matchBoards, and deleting it left this harness GREEN: the exact key is always
  // among its own prefix-candidate keys, so that case is refused by the prefix
  // half either way and the branch changed no outcome. Rather than keep an
  // assertion that cannot fail, the branch was deleted from the source. The
  // assertion it appeared to protect - "two clients whose names normalize to one
  // key are ambiguous, not last-one-wins" - is still in G2 and is now killed by
  // cm1 below.
  {
    id: "cm3-no-completeness-gate",
    file: MAP_FILE,
    from: `    if (!clientListComplete) {
      refusals.push({ ...base, reason: "withheld_incomplete", candidates: names(candidates) });
      continue;
    }`,
    to: "    // the list is always complete",
    catches: "G2: a prefix match made against a client list that was only half read",
  },
  {
    id: "cm4-overwrites-a-person",
    file: MAP_FILE,
    from: `    if (current?.manualOverride) {
      preservedManual.push(p.gid);
      continue;
    }`,
    to: "    // the matcher knows best",
    catches: "G3: the next run reverts every mapping a human decided",
  },
  {
    id: "cm5-writes-without-provenance",
    file: MAP_FILE,
    from: "  if (!stored.provenanceColumnsLive) {",
    to: "  if (false) {",
    catches: "G3: writing over rows it cannot tell apart from hand-made ones, with 00089 unapplied",
  },
  {
    id: "cm6-normalizer-drift",
    file: MAP_FILE,
    from: 'return s.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");',
    to: 'return s.trim().toLowerCase();',
    catches: "G1: the two matchers start disagreeing about which client a board belongs to",
  },
  {
    id: "cm7-queue-unordered",
    file: MAP_FILE,
    from: "  refusals.sort((a, b) => b.openTasks - a.openTasks || a.boardName.localeCompare(b.boardName));",
    to: "  refusals.sort((a, b) => a.boardName.localeCompare(b.boardName));",
    catches: "G2/G4: the review queue stops putting the heaviest unresolved board first",
  },
  {
    id: "cm8-reproposes-decided-boards",
    file: MAP_FILE,
    from: "const undecided = boardRead.boards.filter((b) => !mappedGids.has(b.gid));",
    to: "const undecided = boardRead.boards;",
    catches: "G4: settled boards go back into the queue every time the screen loads",
  },
  {
    id: "cm10-readall-always-complete",
    file: MAP_FILE,
    from: "  return { rows, complete: expected === null ? false : rows.length >= expected, error: null };",
    to: "  return { rows, complete: true, error: null };",
    catches:
      "G4b: a page-capped client list is reported whole, withheld_incomplete becomes unreachable in production, " +
      "and a board is bound to the survivor of a list that lost the client which made it ambiguous",
  },
  {
    id: "cm11-prefix-no-word-boundary",
    file: MAP_FILE,
    from: "    if (shortKey.length < MIN_PREFIX_KEY || !prefixIsWordAligned(shortKey, longName)) {",
    to: "    if (shortKey.length < MIN_PREFIX_KEY) {",
    catches: 'G2b: a client named "Stay" takes Staybridge Suites and its 40 open tasks, at confidence "prefix", unattended',
  },
  {
    id: "cm12-prefix-no-minimum-length",
    file: MAP_FILE,
    from: "    if (shortKey.length < MIN_PREFIX_KEY || !prefixIsWordAligned(shortKey, longName)) {",
    to: "    if (!prefixIsWordAligned(shortKey, longName)) {",
    catches: 'G2b: a one-character client name claims every board it is word-aligned with ("A" -> "A Team Board")',
  },
  {
    id: "cm13-namewords-drift",
    file: MAP_FILE,
    from: "    .split(/[^a-z0-9]+/)",
    to: "    .split(/\\s+/)",
    catches:
      "G2b: the word list stops being the key split up, so every boundary is measured against a string the matcher never compares",
  },
  {
    id: "cm14-gate-narrows-before-refusing",
    file: MAP_FILE,
    from: `    if (candidates.length > 1) {
      refusals.push({ ...base, reason: "ambiguous", candidates: names(candidates) });
      continue;
    }`,
    to: `    const aligned = candidates.filter((c) => {
      const k = normalizeClientName(c.name ?? "");
      const shorter = key.length <= k.length ? key : k;
      const longer = key.length <= k.length ? c.name : board.name ?? "";
      return shorter.length >= MIN_PREFIX_KEY && prefixIsWordAligned(shorter, longer);
    });
    if (aligned.length === 1) candidates.splice(0, candidates.length, aligned[0]);
    if (candidates.length > 1) {
      refusals.push({ ...base, reason: "ambiguous", candidates: names(candidates) });
      continue;
    }`,
    catches:
      "G2b: the loose-prefix gate promoted from a refusal into a TIE-BREAKER, turning a two-candidate refusal into a written mapping",
  },
  {
    id: "cm15-off-board-drop-is-silent",
    file: SWEEP_FILE,
    from: `  for (const [email, dropped] of droppedOffBoard) {
    warnings.push(`,
    to: `  for (const [email, dropped] of [] as Array<[string, { name: string; clients: string[] }]>) {
    warnings.push(`,
    catches:
      "G6: one click on the Board toggle drops every one of that person's sheet clients and the sweep reports itself complete with an empty warning list",
  },
  {
    id: "cm16-mapped-board-keyed-by-gid",
    file: SWEEP_FILE,
    from: `      const key =
        row.tenant_id != null
          ? String(row.tenant_id)`,
    to: `      const key =
        row.tenant_id != null
          ? \`asana:\${gid}\``,
    catches:
      "G6: a mapped board stops resolving to the tenant uuid, so the whole point of this table - and the key collision every downstream writer has to survive - goes unmeasured",
  },
  {
    id: "cm17-snapshot-table-offers-delete",
    file: SNAPSHOT_FILE,
    from: `export type SnapshotTable = {
  select(columns: string): SnapshotFilter;`,
    to: `export type SnapshotTable = {
  select(columns: string): SnapshotFilter;
  delete(): SnapshotFilter;`,
    catches: "G6: the type-system half of the no-deletion rule is removed and a retraction against these keys compiles again",
  },
  {
    id: "cm18-snapshot-retracts-again",
    file: SNAPSHOT_FILE,
    from: `  if (rowsToWrite.length > 0) {
    result.rowsWritten = await chunkUpsert(`,
    to: `  if (rowsToWrite.length > 0) {
    await (db.from(SNAPSHOT_TABLE) as unknown as { delete(): SnapshotFilter }).delete().eq("week_start", built.weekStart);
    result.rowsWritten = await chunkUpsert(`,
    catches: "G6: a retraction written through a cast, which the missing type declaration alone does not stop",
  },
  {
    id: "cm19-off-board-clients-swept-anyway",
    file: SWEEP_FILE,
    from: "    if (!lookup.person.onCapacityBoard) {",
    to: "    if (false) {",
    catches:
      "G6: a person deliberately taken off the board has her clients swept into the week anyway, under a person nothing writes a header for and the reader filters out",
  },
  {
    id: "cm20-readall-never-complete",
    file: MAP_FILE,
    from: "  return { rows, complete: expected === null ? false : rows.length >= expected, error: null };",
    to: "  return { rows, complete: false, error: null };",
    catches:
      "G4b: the over-correction. Every read is called partial, the prefix half never runs again in production, and the withholding warning becomes permanent wallpaper nobody reads",
  },
  {
    id: "cm21-unresolved-name-guesses",
    file: SWEEP_FILE,
    from: "    const lookup = resolver.bySheetName(t.account_manager);",
    to: `    const lookup = isResolved(resolver.bySheetName(t.account_manager))
      ? resolver.bySheetName(t.account_manager)
      : { status: "resolved" as const, person: resolver.board[0] };`,
    catches:
      "G6: a retyped account manager is attached to a plausible person instead of being reported, which is PLAN 7a's defect and the reason the retyped-cell fixture above is a real event",
  },
  {
    id: "cm9-empty-board-read-reads-as-done",
    file: MAP_FILE,
    from: `      fault:
        \`capacity_tasks could not be read (\${read.error}).`,
    to: `      fault:
        null && \`capacity_tasks could not be read (\${read.error}).`,
    catches: "G4: an unreadable task mirror renders as a fully mapped, empty queue",
  },
];

async function runAll(): Promise<void> {
  sectionG1();
  await sectionG2();
  await sectionG2b();
  await sectionG3();
  await sectionG4();
  await sectionG4b();
  await sectionG5();
  await sectionG6();
  if (SERVER) await SERVER.close();
}

async function main(): Promise<void> {
  const mutateArg = process.argv.find((a) => a.startsWith("--mutate="));

  if (!mutateArg) {
    await runAll();
    console.log(`\n${failures.length === 0 ? "GREEN" : "RED"}  ${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      for (const f of failures) console.log(`   - ${f}`);
      process.exitCode = 1;
    }
    return;
  }

  const want = mutateArg.slice("--mutate=".length);
  const chosen = want === "all" ? MUTATIONS : MUTATIONS.filter((m) => m.id === want);
  if (chosen.length === 0) {
    console.log(`no mutation "${want}". Known: ${MUTATIONS.map((m) => m.id).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const results: Array<{ id: string; verdict: string; catches: string }> = [];
  // A mutation left on disk is worse than no mutation testing at all, so the
  // restore is guaranteed three ways: the finally below, a normal exit, and Ctrl-C.
  const pendingRestores = new Set<() => void>();
  const drain = () => {
    for (const r of pendingRestores) r();
    pendingRestores.clear();
  };
  process.once("exit", drain);
  process.once("SIGINT", () => {
    drain();
    process.exit(130);
  });

  for (const m of chosen) {
    const abs = P(m.file);
    const original = readFileSync(abs, "utf8");
    const count = original.split(m.from).length - 1;
    if (count !== 1) {
      results.push({ id: m.id, verdict: `NOT APPLICABLE (patch site matched ${count} times)`, catches: m.catches });
      continue;
    }
    const restore = () => writeFileSync(abs, original, "utf8");
    pendingRestores.add(restore);
    try {
      writeFileSync(abs, original.replace(m.from, m.to), "utf8");
      const child = spawnSync("npx", ["tsx", P("scripts/capacity-client-map-proof.ts")], {
        cwd: ROOT,
        encoding: "utf8",
        env: process.env,
      });
      const out = `${child.stdout ?? ""}${child.stderr ?? ""}`;
      const red = child.status !== 0;
      console.log(`\n══ MUTANT ${m.id} - ${m.catches} ══`);
      const lines = out
        .split("\n")
        .filter((l) => l.includes("FAIL") || l.startsWith("RED") || l.startsWith("GREEN") || l.trimStart().startsWith("- "));
      console.log(lines.join("\n") || out.slice(-2000));
      results.push({ id: m.id, verdict: red ? "RED (assertion works)" : "GREEN - THE ASSERTION IS DEAD", catches: m.catches });
    } finally {
      restore();
      pendingRestores.delete(restore);
    }
  }

  console.log("\n══ mutation summary ══");
  for (const r of results) console.log(`  ${r.verdict.padEnd(34)} ${r.id}  ${r.catches}`);
  if (results.some((r) => r.verdict.startsWith("GREEN"))) {
    console.log("\nAt least one assertion cannot fail. Fix it or delete it and say which.");
    process.exitCode = 1;
  }
}

void main();
