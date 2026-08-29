// Every outbound connection has a deadline, proved rather than described.
//
//   npx tsx scripts/net-deadline-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHAT IT IS GUARDING ────────────────────────────────────────────────────
// fetch() has no default timeout in any runtime this platform runs on. A server
// that accepts the connection and then says nothing produces the worst failure
// available on serverless: the socket is open, so nothing throws, nothing
// retries, and the function sits there holding a user's request until the
// platform kills the whole invocation. The log then blames OUR function, not
// the provider that stalled.
//
// A try/catch does not help. catch handles an ERROR; a hang is the absence of
// one. Only a deadline turns a hang into something catchable.
//
// So: no server-side call may go out unbounded. This file walks the source and
// fails if one does. It is written as a proof, not a lint rule, because the
// rule it enforces is about WHERE the call runs (a hung browser fetch spins one
// tab; a hung server fetch takes down a request), and that is not something a
// generic no-unbounded-fetch rule can tell apart.
//
// ── WHAT IS DELIBERATELY NOT COVERED, AND WHY ──────────────────────────────
// scripts/    - manual tools run from a terminal by somebody who can press
//               Ctrl-C. Nothing here is deployed or on a schedule.
// components/ - browser calls to our own API. A hang there is a spinner in one
//               tab, not a held server request, and a blanket deadline would
//               abort admin actions that legitimately run for a minute. The
//               chat's stream has its own idle watchdog for this reason, which
//               is the right shape for a stream and the wrong shape here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOTS = ["src/app", "src/lib", "netlify/functions"];
// Generated at build time from a source file that is itself checked.
const SKIP_FILE = /chat-continue-background\.mjs$/;
const EXT = /\.(ts|tsx|mts|mjs)$/;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  if (ok) { passed++; return; }
  failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(p) && !SKIP_FILE.test(p)) out.push(p);
  }
  return out;
}

/**
 * Comments blanked, string CONTENTS preserved but MARKED.
 *
 * Two failures this guards against, both of which produce a confident wrong
 * answer rather than a visible error:
 *
 *   1. The naive stripper treats the // in https:// as a line comment, blanks
 *      the rest of the call, and then reports that no third-party call is
 *      unbounded. Quote state is tracked so that cannot happen.
 *   2. Tool-schema prose says things like "which conversations to fetch
 *      (default unread)". That is not a call site, and counting it as one
 *      means this file fails forever on something nobody can fix. So string
 *      contents are marked, and matches inside a string are skipped.
 *
 * `${...}` inside a template is marked as CODE, not string: a real call there
 * would otherwise be invisible to this walk, and a false negative is the only
 * outcome worse than a false positive.
 */
function stripComments(src: string): { text: string; inString: Uint8Array } {
  let out = "";
  const mark: number[] = [];
  let quote: string | null = null;
  const tmpl: number[] = []; // brace depth per open interpolation
  for (let i = 0; i < src.length; i++) {
    const c = src[i], d = src[i + 1];
    const push = (ch: string, isStr: boolean) => { out += ch; mark.push(isStr ? 1 : 0); };

    if (quote === "`" && tmpl.length === 0 && c === "$" && d === "{") {
      push("$", false); push("{", false); tmpl.push(1); i++; continue;
    }
    if (tmpl.length > 0) {
      if (c === "{") tmpl[tmpl.length - 1]++;
      else if (c === "}") { tmpl[tmpl.length - 1]--; if (tmpl[tmpl.length - 1] === 0) tmpl.pop(); }
      push(c, false); continue;
    }
    if (quote) {
      if (c === "\\") { push(c, true); push(d ?? "", true); i++; continue; }
      push(c, true);
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; push(c, false); continue; }
    if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") { push(" ", false); i++; } push("\n", false); continue; }
    if (c === "/" && d === "*") {
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { push(src[i] === "\n" ? "\n" : " ", false); i++; }
      push(" ", false); push(" ", false); i++; continue;
    }
    push(c, false);
  }
  return { text: out, inString: Uint8Array.from(mark) };
}

/** The text of a call, from its ( to the matching ), quotes respected. */
function callText(src: string, open: number): string {
  let depth = 0, quote: string | null = null, tmpl = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === "\\") { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "`") { tmpl ^= 1; continue; }
    if (tmpl) continue;
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  return src.slice(open);
}

// A call is bounded if it carries its own AbortSignal, or goes through the
// shared helper, or is one of the wrappers that applies the helper to whatever
// it is handed.
const BOUNDED = /\bsignal\s*:|\bwithDeadline\s*\(|\bdeadlineFetch\s*\(/;

console.log("");
console.log("SERVER-SIDE fetch() CALLS");
console.log("-".repeat(78));

const unbounded: string[] = [];
let total = 0;
for (const file of ROOTS.flatMap((r) => walk(r))) {
  const raw = readFileSync(file, "utf8");
  // A React component is a browser call: excluded, and the reason is at the
  // top of this file.
  if (/^\s*["']use client["']/m.test(raw)) continue;
  const { text: src, inString } = stripComments(raw);
  const re = /\bfetch\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (inString[m.index]) continue; // prose, not a call - see stripComments
    const open = m.index + m[0].length - 1;
    const text = callText(src, open);
    total++;
    if (BOUNDED.test(text)) continue;
    const line = src.slice(0, m.index).split("\n").length;
    unbounded.push(`${relative(process.cwd(), file)}:${line}`);
  }
}

console.log(`  ${total} server-side fetch() call sites`);
check("every server-side fetch() carries a deadline", unbounded.length === 0,
  unbounded.length ? unbounded.join(", ") : "");
for (const u of unbounded) console.log(`  UNBOUNDED  ${u}`);

// The transports. These are the reason the count above is achievable at all:
// bounding one wrapper bounds every adapter behind it, and bounding the
// Supabase clients bounds a call this walk can never see, because supabase-js
// never writes the word fetch in our source.
console.log("");
console.log("SHARED TRANSPORTS");
console.log("-".repeat(78));
const transports: Array<[string, string]> = [
  ["every PMS request (Guesty, Hostaway, Hostfully, Streamline)", "src/lib/pms/safe-fetch.ts"],
  ["every GHL read", "src/lib/ghl/read-only.ts"],
  ["the service-role DB client", "src/lib/supabase/service.ts"],
  ["the ops DB client", "src/lib/supabase/ops-service.ts"],
  ["the server (cookie) DB client", "src/lib/supabase/server.ts"],
  ["the browser DB client", "src/lib/supabase/browser.ts"],
];
for (const [what, file] of transports) {
  const src = readFileSync(file, "utf8");
  check(`${what} is bounded`, BOUNDED.test(src), file);
  console.log(`  ${BOUNDED.test(src) ? "ok  " : "FAIL"}  ${what.padEnd(58)} ${file}`);
}

// The tiers exist so that a deadline is never set above the budget of the thing
// that has to survive it. A scheduled Netlify function is killed at 30s, so a
// 30s deadline inside one can never fire; the platform wins first and the log
// says nothing about which call stalled.
console.log("");
console.log("DEADLINES SIT INSIDE THE BUDGET THEY PROTECT");
console.log("-".repeat(78));
const t = readFileSync("src/lib/net/timeout.ts", "utf8");
const value = (name: string) => Number((t.match(new RegExp(`${name}: ([\\d_]+)`))?.[1] ?? "0").replace(/_/g, ""));
const interactive = value("interactive"), standard = value("standard");
const bulk = value("bulk"), scheduled = value("scheduled"), job = value("job");
check("scheduled is under Netlify's 30s cap for a scheduled function", scheduled < 30_000, `${scheduled}`);
check("job is over the 60s maxDuration of the route it awaits", job > 60_000, `${job}`);
check("interactive is the tightest tier", interactive < standard && interactive < bulk, `${interactive}`);
check("standard is under the 30s maxDuration of the TTS route", standard < 30_000, `${standard}`);
console.log(`  interactive ${interactive}ms | standard ${standard}ms | bulk ${bulk}ms | scheduled ${scheduled}ms | job ${job}ms`);

// The chat stream must NOT be given a total deadline. fetch's signal aborts the
// body as well as the headers, so a total deadline on a stream that runs for
// minutes would cut every long reply off mid-sentence. What bounds a stream is
// an idle timeout, and the client already has one.
console.log("");
console.log("THE CHAT STREAM IS BOUNDED BY IDLE TIME, NOT TOTAL TIME");
console.log("-".repeat(78));
const chat = readFileSync("src/components/chat/ChatInterface.tsx", "utf8");
check("the stream has an idle watchdog", /IDLE_MS|STREAM_IDLE/.test(chat));
check("and no total deadline was put on the streaming request",
  !/stream: true[\s\S]{0,400}?AbortSignal\.timeout/.test(chat));
console.log("  ok    reader.read() is raced against an idle timer; the request itself is not capped");

console.log("");
console.log("=".repeat(78));
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
console.log("network deadlines: OK");
