// The staff-registry track's proof. Run it:
//
//     npx tsx scripts/capacity-registry-proof.ts
//     npx tsx scripts/capacity-registry-proof.ts --mutate=<id>     one defect back
//     npx tsx scripts/capacity-registry-proof.ts --mutate=all      each in turn
//
// ══════════════════════════════════════════════════════════════════════════════
// WHY THE MUTATION MODE IS THE POINT AND NOT A FLOURISH
//
// Nine rounds of this project shipped assertions that could not fail: a scope
// that excluded the live blocker, an invariant false in zero of thirty thousand
// histories, a live round trip that logged SKIP on every failure path. Last
// round somebody built the code with three fixes reverted and the surviving
// harness produced byte-identical output.
//
// So every assertion here is paired with a MUTATION: a named, exact textual
// reversal of the fix it exists to protect, applied TO THE REAL SOURCE FILE ON
// DISK, after which this same harness is re-run in a child process. If the
// mutant does not go red, the assertion is decoration and must be fixed or
// deleted. `--mutate=all` prints that table.
//
// The mutation patches are reversals of the shipped code, so they are also the
// most precise possible statement of what each fix actually changed. Read the
// MUTATIONS array as the changelog.
//
// ── what is proven here, and what is not ─────────────────────────────────────
//   A. contrast, by arithmetic over the real Tailwind v4 palette and the real
//      class strings read out of the real .tsx files. Not a render. It cannot
//      catch a colour that arrives from a stylesheet this harness does not read,
//      which is why section A also refuses to pass if an unrecognised background
//      appears in either file.
//   B/C. the reader, driven end to end over a real supabase-js client against an
//      in-process PostgREST stand-in. loadFleet is the real loadFleet.
//   D. the registry's reading of the sweep's assignee rows, over the REAL
//      aggregatePeople from asana-sweep.ts. The one thing it restates rather
//      than calls is persistSweep's `assigneeEmail ?? ""` row mapping, and there
//      is an assertion that reads that line out of asana-sweep.ts so the
//      restatement cannot drift.
// ══════════════════════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = (rel: string) => path.join(ROOT, rel);

const SECTION_FILE = "src/components/admin/CapacityPeopleSection.tsx";
const PAGE_FILE = "src/app/admin/capacity-people/page.tsx";
const READ_FILE = "src/components/capacity/read.ts";
const PEOPLE_FILE = "src/lib/capacity/people.ts";
const FLEETVIEW_FILE = "src/components/capacity/FleetView.tsx";
const SWEEP_FILE = "src/lib/capacity/asana-sweep.ts";
const ROUTE_FILE = "src/app/api/v1/admin/capacity-people/route.ts";
const SYNC_SHEET_FILE = "src/app/api/v1/admin/sync-sheet/route.ts";
const CLIENT_MAP_FILE = "src/components/admin/CapacityClientMapSection.tsx";
const CLIENT_MAP_PAGE = "src/app/admin/capacity-client-map/page.tsx";

/**
 * Every screen this track owns, and the list is the SCOPE of section A.
 *
 * The client-map screen was added to it in the same change that built it. A
 * proof scoped to the files that existed when it was written is the exact defect
 * this section was created for - a real measurement of one panel, generalised in
 * prose to the whole surface - and building a second admin screen with the same
 * palette and leaving it unmeasured would have repeated it at a larger size.
 */
const UI_FILES = [SECTION_FILE, PAGE_FILE, CLIENT_MAP_FILE, CLIENT_MAP_PAGE];

/** The two files whose every colour is bounded rather than placed. See A8. */
const BOUNDED_FILES = [CLIENT_MAP_FILE, CLIENT_MAP_PAGE];

// ─────────────────────────────────────────────────────────────────────────────
// Assertions
// ─────────────────────────────────────────────────────────────────────────────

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
// SECTION A - contrast
//
// The method is calibrated against the reviewer's independently produced hexes
// before it is trusted: slate-400 must come out of the oklch conversion as
// #90a1b9 and amber-50 at 60% over white as #fffdf3. Both are asserted below.
// A converter that agreed with nothing would let every ratio here be wrong in
// the same direction and still look like a clean run.
// ═════════════════════════════════════════════════════════════════════════════

type RGB = [number, number, number];

/** oklch -> sRGB, the same transform browsers apply to Tailwind v4's tokens. */
function oklchToSrgb(L: number, C: number, hDeg: number): RGB {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  const enc = (u: number): number => {
    const v = u <= 0.0031308 ? 12.92 * u : 1.055 * Math.pow(u, 1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, Math.round(v * 255)));
  };
  return [enc(lr), enc(lg), enc(lb)];
}

/**
 * The palette, READ FROM node_modules/tailwindcss/theme.css.
 *
 * Not transcribed. A hardcoded palette is a second copy of a fact, and the
 * version of Tailwind installed here is the one whose numbers actually ship.
 */
function loadPalette(): Map<string, RGB> {
  const css = readFileSync(P("node_modules/tailwindcss/theme.css"), "utf8");
  const out = new Map<string, RGB>();
  for (const line of css.split("\n")) {
    const m = line.match(/--color-([a-z]+)-(\d+):\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/);
    if (m) out.set(`${m[1]}-${m[2]}`, oklchToSrgb(Number(m[3]) / 100, Number(m[4]), Number(m[5])));
  }
  out.set("white", [255, 255, 255]);
  return out;
}

const PALETTE = loadPalette();

function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function toHex(c: RGB): string {
  return "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

/** A colour as written in a class: a palette name, a #hex, or an rgba(). */
function resolveColor(token: string): RGB {
  if (token.startsWith("#")) return hexToRgb(token);
  const rgba = token.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  const p = PALETTE.get(token);
  if (!p) throw new Error(`unknown colour token "${token}"`);
  return p;
}

/** Alpha of a class token, from either `rgba(...,a)` or a Tailwind `/NN` suffix. */
function alphaOf(token: string): number {
  const rgba = token.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/);
  if (rgba) return Number(rgba[1]);
  const slash = token.match(/\/(\d{1,3})$/);
  if (slash) return Number(slash[1]) / 100;
  return 1;
}

function stripAlpha(token: string): string {
  return token.replace(/\/\d{1,3}$/, "");
}

function composite(fg: RGB, alpha: number, bg: RGB): RGB {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function luminance(c: RGB): number {
  const f = (v: number): number => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function ratio(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A background is a stack, painted bottom first. Each layer may be translucent. */
function paint(stack: string[]): RGB {
  let acc = resolveColor(stripAlpha(stack[0]));
  for (const layer of stack.slice(1)) {
    acc = composite(resolveColor(stripAlpha(layer)), alphaOf(layer), acc);
  }
  return acc;
}

// ── reading a class string back out of the source ────────────────────────────
//
// THE COLOURS ARE NOT WRITTEN DOWN IN THIS FILE. Every foreground below is read
// out of the .tsx at run time, which is the whole reason the mutation mode can
// work: reverting a class in the component changes what this harness measures.
// A table of hardcoded hexes would agree with itself for ever.

type Span = { start: number; end: number; text: string };

/**
 * Comments out of a class string.
 *
 * Necessary because this file's own explanations live INSIDE the interpolations
 * they explain - `${/* why bg-slate-50 * / p.active ? "" : "bg-slate-50"}` and
 * friends - so a scanner reading raw span text finds every retired token in the
 * prose that retired it. This is the second time that trap was walked into while
 * writing this harness, which is roughly the point.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

/** Every className= value in a file, as raw source text. */
function classNameSpans(src: string): Span[] {
  const out: Span[] = [];
  const re = /className=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let i = m.index + m[0].length;
    if (src[i] === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) continue;
      out.push({ start: m.index, end, text: stripComments(src.slice(i + 1, end)) });
    } else if (src[i] === "{") {
      // Depth-count to the matching brace, skipping over string and template
      // literals so a `}` inside one cannot close the attribute early.
      let depth = 0;
      const from = i;
      for (; i < src.length; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === "`") {
          const quote = ch;
          i++;
          while (i < src.length && src[i] !== quote) {
            if (src[i] === "\\") i++;
            // A ${ } inside a template literal is ordinary source; the brace
            // counter below sees it after the literal closes, which is fine
            // because both braces are inside the same literal.
            i++;
          }
          continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      out.push({ start: m.index, end: i, text: stripComments(src.slice(from + 1, i)) });
    }
  }
  return out;
}

/**
 * The className belonging to the element identified by `anchor`.
 *
 * `where` locates it relative to the anchor:
 *    0  the className whose value CONTAINS the anchor (a ternary of classes)
 *   -1  the nearest className before it (the anchor is the element's own text)
 *   -2  the one before that (the anchor is inside a nested span)
 *   +1  the nearest className after it (the anchor is an earlier attribute)
 *
 * Anchors must be unique in the file, which is asserted rather than hoped: a
 * duplicated anchor would silently measure whichever element came first.
 */
function classAt(file: string, anchor: string, where: number): string {
  const src = readFileSync(P(file), "utf8");
  const first = src.indexOf(anchor);
  if (first < 0) throw new Error(`anchor not found in ${file}: ${anchor}`);
  if (src.indexOf(anchor, first + 1) >= 0) {
    throw new Error(`anchor is not unique in ${file}: ${anchor}`);
  }
  const spans = classNameSpans(src);
  if (where === 0) {
    const holder = spans.find((s) => s.start <= first && first <= s.end);
    if (!holder) throw new Error(`anchor is not inside a className in ${file}: ${anchor}`);
    return holder.text;
  }
  const before = spans.filter((s) => s.end < first);
  const after = spans.filter((s) => s.start > first);
  const picked = where < 0 ? before[before.length + where] : after[where - 1];
  if (!picked) throw new Error(`no className at offset ${where} from anchor in ${file}`);
  return picked.text;
}

/**
 * A class string held in a plain const rather than on an element - inputCls, the
 * one shared box style on this screen. Read the same way and for the same reason:
 * so that changing it changes what this proof measures.
 */
function classConst(file: string, name: string): string {
  const src = readFileSync(P(file), "utf8");
  const m = src.match(new RegExp(`const ${name} =\\s*\n?\\s*"([\\s\\S]*?)";`));
  if (!m) throw new Error(`no class const "${name}" in ${file}`);
  return m[1];
}

/**
 * Every class string in a file: element classNames plus the shared class consts.
 *
 * The banned-token sweep runs over THIS and never over the raw source, because
 * the raw source contains prose about the tokens that were removed. The first
 * version of that check read the whole file and was defeated by the comment
 * explaining the fix - a small, exact instance of the thing this harness exists
 * to stop, an assertion reporting on its own documentation.
 */
function allClassText(file: string): string {
  const src = readFileSync(P(file), "utf8");
  const consts = [...src.matchAll(/const \w*[Cc]ls\w* =\s*\n?\s*"([\s\S]*?)";/g)].map((m) => m[1]);
  return [...classNameSpans(src).map((sp) => sp.text), ...consts].join(" \n ");
}

/**
 * Is this utility class actually applied to something in this file?
 *
 * Variant prefixes count: `hover:text-red-500` is the same colour arriving by a
 * different door, and the first version of this check let it through because the
 * boundary before the token was a `:` rather than whitespace. Nothing was wrong
 * on screen when that was found - both hover states were already red-700 - but an
 * assertion with a documented hole in it is the failure mode of the last nine
 * rounds, not a near miss.
 */
function classTokenPresent(file: string, token: string): boolean {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s"'\`])(?:[a-z-]+:)*${esc}(?:[\\s"'\`]|$)`).test(allClassText(file));
}

/** The colour-bearing utility tokens in a class string, by prefix and property. */
function colorTokens(cls: string, prop: "text" | "bg", variant: string): string[] {
  const esc = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:^|[\\s"'\`])${esc}${prop}-(\\[(?:#[0-9a-fA-F]{3,8}|rgba?\\([^\\)]*\\))\\](?:/\\d{1,3})?|[a-z]+-\\d{2,3}(?:/\\d{1,3})?|white)`,
    "g"
  );
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(cls)) !== null) out.push(m[1].replace(/^\[|\]$/g, "").replace(/\]\//, "/"));
  return out;
}

type Pair = {
  id: string;
  file: string;
  /** Either an anchor + offset, or the name of a shared class const. */
  anchor?: string;
  where?: number;
  fromConst?: string;
  prop: "text" | "bg";
  /** "" for the base utility, "hover:" / "placeholder:" for a variant. */
  variant: string;
  /** Which of several matching tokens in the same class string. Default 0. */
  pick?: number;
  /** Bottom-up background stack. */
  bg: string[];
  min: number;
  what: string;
  /**
   * This element lives inside a table row, so it is painted TWICE: once on the
   * stack above, and once with the inactive row's own background spliced in
   * after the panel.
   *
   * The defect that added this flag: the headline fix of the contrast round was
   * replacing opacity-55 with bg-slate-50 on inactive rows, and every pair in the
   * row was still measured with bg: ["white"] only. Nothing held the number the
   * comment at the ternary asserts, so changing that one token to bg-slate-100 put
   * the email line at 4.35:1 and the harness stayed green. The row background is
   * READ OUT OF THE SOURCE (inactiveRowBackground below) rather than written here,
   * so editing the ternary edits what this proof measures.
   */
  onRowBg?: true;
};

/**
 * The inactive row's background, read from the ternary that sets it.
 *
 * Null when the row states no background at all - which is what the opacity-55
 * regression looks like from here, and which is reported as a failure rather than
 * throwing, so that mutant produces a red run instead of a crashed one.
 */
function inactiveRowBackground(): string | null {
  const src = readFileSync(P(SECTION_FILE), "utf8");
  const m = src.match(/p\.active \? "" : "([^"]*)"/);
  if (!m) return null;
  const tok = m[1].split(/\s+/).find((t) => t.startsWith("bg-"));
  if (!tok) return null;
  return tok.replace(/^bg-/, "").replace(/^\[|\]$/g, "");
}

/**
 * Every colour pair on the two files this track owns.
 *
 * THE LIST IS THE WHOLE SCREEN, not the ones a report happened to measure. The
 * defect that produced this section was precisely a scope error: a real
 * measurement of one panel, generalised in prose to "all 11 pairs pass".
 */
const PAIRS: Pair[] = [
  // ── the page shell, on bg-[#f6f8fc] ───────────────────────────────────────
  { id: "back-link", file: PAGE_FILE, anchor: "&larr;", where: -1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "the way back to /admin" },
  { id: "intro-para", file: SECTION_FILE, anchor: "People are joined by email, never by name", where: -1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "the paragraph explaining the Anna/Ananya join" },
  { id: "intro-emphasis", file: SECTION_FILE, anchor: "Ananya Arora</span>", where: -1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "the two emphasised names in it" },
  { id: "closing-para", file: SECTION_FILE, anchor: "Titles come from the CRM sheet", where: -1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "the paragraph saying nothing is guessed - it was the least readable text on the page" },
  { id: "error-line", file: SECTION_FILE, anchor: "{err && <p className=", where: 1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "the error line, the one piece of text that only appears when something is wrong" },
  { id: "reload-button", file: SECTION_FILE, anchor: "            setLoading(true);", where: 1, prop: "text", variant: "", bg: ["#f6f8fc"], min: 4.5, what: "Reload" },

  // ── the unregistered panel, on bg-white ───────────────────────────────────
  { id: "unreg-icon", file: SECTION_FILE, anchor: "<UserPlus size={15}", where: 1, prop: "text", variant: "", bg: ["white"], min: 3, what: "the panel's icon (SC 1.4.11, a graphic)" },
  { id: "unreg-heading", file: SECTION_FILE, anchor: "Carrying Asana work, not registered", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "its heading" },
  { id: "unreg-unavailable", file: SECTION_FILE, anchor: "Cannot be checked: {unregistered.reason}", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "the sweep-table-missing sentence" },
  { id: "unreg-name", file: SECTION_FILE, anchor: '{name || "no name in Asana"}', where: -1, prop: "text", variant: "", bg: ["white", "amber-50/60"], min: 4.5, what: "an unregistered person's name" },
  { id: "unreg-email", file: SECTION_FILE, anchor: "break-all, because an assignee_email is arbitrary text", where: 1, prop: "text", variant: "", bg: ["white", "amber-50/60"], min: 4.5, what: "their email or gid" },
  { id: "unreg-count", file: SECTION_FILE, anchor: "{u.count} open {u.count === 1", where: -1, prop: "text", variant: "", bg: ["white", "amber-50/60"], min: 4.5, what: "how many open tasks they hold" },
  { id: "unattributed-body", file: SECTION_FILE, anchor: "The sweep records a task with no assignee", where: -2, prop: "text", variant: "", bg: ["white", "slate-50"], min: 4.5, what: "the unattributed-load card added by defect 4" },
  { id: "unattributed-lede", file: SECTION_FILE, anchor: "attributed to anyone.", where: -1, prop: "text", variant: "", bg: ["white", "slate-50"], min: 4.5, what: "its opening clause, which carries the figure" },

  // ── the table, on bg-white ────────────────────────────────────────────────
  { id: "table-head", file: SECTION_FILE, anchor: '<th className="px-4 py-3">Person</th>', where: -1, prop: "text", variant: "", bg: ["white", "slate-50/60"], min: 4.5, what: "the column headings" },
  { id: "row-name", file: SECTION_FILE, anchor: "{p.displayName}</div>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "a person's display name", onRowBg: true },
  { id: "row-email", file: SECTION_FILE, anchor: "{p.email}</div>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "their email under it", onRowBg: true },
  { id: "row-gid", file: SECTION_FILE, anchor: "{p.asanaGid}</span>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "their Asana gid", onRowBg: true },
  { id: "row-not-linked", file: SECTION_FILE, anchor: "not linked, Asana work will not attribute", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "the warning when they have no gid", onRowBg: true },
  { id: "auto-chip-label", file: SECTION_FILE, anchor: "{p.displayName.toLowerCase()}", where: -1, prop: "text", variant: "", bg: ["white", "slate-100"], min: 4.5, what: "the implicit display-name alias chip", onRowBg: true },
  { id: "auto-chip-tag", file: SECTION_FILE, anchor: "                              auto", where: -1, prop: "text", variant: "", bg: ["white", "slate-100"], min: 4.5, what: 'its "auto" tag', onRowBg: true },
  { id: "alias-chip-label", file: SECTION_FILE, anchor: "h-6 w-6, not a bare 11px icon", where: -1, prop: "text", variant: "", bg: ["white", "rgba(47,102,229,0.09)"], min: 4.5, what: "a hand-entered sheet alias", onRowBg: true },
  { id: "alias-chip-x", file: SECTION_FILE, anchor: "aria-label={`Remove sheet name ${a} from ${p.displayName}`}", where: 1, prop: "text", variant: "", bg: ["white", "rgba(47,102,229,0.09)"], min: 3, what: "the button that removes it (SC 1.4.11, icon only)", onRowBg: true },
  { id: "title-fixed-tag", file: SECTION_FILE, anchor: "                              fixed", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: 'the "fixed" tag on Dustin and Gillian', onRowBg: true },
  { id: "title-from-sheet", file: SECTION_FILE, anchor: "from the sheet</span>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "the placeholder for an untitled person", onRowBg: true },
  { id: "row-delete", file: SECTION_FILE, anchor: "aria-label={`Remove ${p.displayName} from the registry`}", where: 1, prop: "text", variant: "", bg: ["white"], min: 3, what: "the delete button (SC 1.4.11, icon only)", onRowBg: true },

  // THE "+ SHEET NAME" BOX. The single control this whole screen exists to
  // provide, and it was the 43rd pair - absent from a list that called itself
  // "every pair on both files this track owns". It does not use inputCls, so its
  // placeholder had NO colour token of any kind: Tailwind v4 preflight painted it
  // color-mix(in oklab, currentcolor 50%, transparent) over --foreground #0f172a,
  // which is #878b95 on white (3.41:1) and 3.38:1 on an inactive row. A scanner
  // that reads colour-bearing tokens out of class strings cannot see a failure
  // that consists of a missing token, which is why A6 below enumerates the INPUTS
  // instead and these two pairs only measure what A6 proves is present.
  { id: "alias-input-placeholder", file: SECTION_FILE, anchor: 'placeholder="+ sheet name"', where: 1, prop: "text", variant: "placeholder:", bg: ["white"], min: 4.5, what: 'the "+ sheet name" box\'s placeholder, the one control this screen exists for', onRowBg: true },
  { id: "alias-input-value", file: SECTION_FILE, anchor: 'placeholder="+ sheet name"', where: 1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "the alias you type into it", onRowBg: true },

  // ── the add form and the stat tiles ───────────────────────────────────────
  { id: "input-placeholder", file: SECTION_FILE, fromConst: "inputCls", prop: "text", variant: "placeholder:", bg: ["white"], min: 4.5, what: "every placeholder in the Add-someone form" },
  { id: "input-value", file: SECTION_FILE, fromConst: "inputCls", prop: "text", variant: "", bg: ["white"], min: 4.5, what: "what you type into it" },
  { id: "field-label", file: SECTION_FILE, anchor: "{label}</span>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "the labels above those boxes" },
  { id: "stat-value", file: SECTION_FILE, anchor: "        {value}", where: -1, prop: "text", variant: "", pick: 1, bg: ["white"], min: 4.5, what: "a stat tile's number" },
  { id: "stat-value-warn", file: SECTION_FILE, anchor: "        {value}", where: -1, prop: "text", variant: "", pick: 0, bg: ["white", "amber-50"], min: 4.5, what: "and the amber it turns when somebody on the board has no alias" },
  { id: "stat-label", file: SECTION_FILE, anchor: "{label}</div>", where: -1, prop: "text", variant: "", bg: ["white"], min: 4.5, what: "its caption" },
  { id: "add-button-text", file: SECTION_FILE, anchor: "!newEmail.includes(\"@\")", where: 1, prop: "text", variant: "", bg: ["#2f66e5"], min: 4.5, what: "the Add button's label on its blue fill" },

  // ── the collision banner, on bg-amber-50 ──────────────────────────────────
  { id: "collision-icon", file: SECTION_FILE, anchor: "<AlertTriangle size={16}", where: 1, prop: "text", variant: "", bg: ["amber-50"], min: 3, what: "the collision banner's icon" },
  { id: "collision-body", file: SECTION_FILE, anchor: "Two people claim the same sheet name.", where: -2, prop: "text", variant: "", bg: ["amber-50"], min: 4.5, what: "its text" },

  // ── the toggles, as user interface components (SC 1.4.11) ────────────────
  { id: "toggle-track-off", file: SECTION_FILE, anchor: 'on ? "bg-[#2f66e5]" : "bg-slate-500"', where: 0, prop: "bg", variant: "", pick: 1, bg: ["white"], min: 3, what: "an OFF switch against the panel" },
  { id: "toggle-track-on", file: SECTION_FILE, anchor: 'on ? "bg-[#2f66e5]" : "bg-slate-500"', where: 0, prop: "bg", variant: "", pick: 0, bg: ["white"], min: 3, what: "an ON switch against the panel" },
];

/**
 * The knob is measured against BOTH track colours, because the knob's position
 * is what carries the switch's state and a knob you cannot see carries nothing.
 * Written out rather than driven from PAIRS because the background is another
 * class in the same component rather than a fixed stack.
 */
const KNOB_TRACKS: Array<{ id: string; track: string; min: number }> = [
  { id: "toggle-knob-on-blue", track: "#2f66e5", min: 3 },
  { id: "toggle-knob-on-grey", track: "slate-500", min: 3 },
];

/**
 * Backgrounds this file is allowed to paint on, with the measured luminance that
 * makes the banned-token proof below valid.
 *
 * IF AN UNRECOGNISED BACKGROUND APPEARS THIS SECTION FAILS. That is deliberate.
 * Section A's banned-token sweep proves a token cannot pass against ANY
 * background in this file; the proof is only sound while the set of backgrounds
 * is known. A dark panel added later must force a re-measurement rather than
 * quietly invalidating the argument.
 */
const KNOWN_BACKGROUNDS = [
  "bg-[#1f54cf]",
  "bg-[#2f66e5]",
  "bg-[#f6f8fc]",
  "bg-[rgba(47,102,229,0.09)]",
  "bg-amber-50",
  "bg-amber-50/60",
  "bg-slate-100",
  "bg-slate-50",
  "bg-slate-50/60",
  "bg-slate-500",
  "bg-white",
];

/** Foregrounds proven unusable anywhere in these two files. */
const BANNED_FOREGROUNDS = ["text-slate-300", "text-slate-400", "text-red-500"];

function sectionA(): void {
  console.log("\n── A. contrast, WCAG 2.2 AA, computed over the real palette ──");

  // A0. Calibration. If these two disagree with the numbers an independent
  // reviewer produced by a different route, nothing below this line is evidence.
  eq("calibration: slate-400 converts to the hex an independent review measured", toHex(PALETTE.get("slate-400")!), "#90a1b9");
  eq("calibration: amber-50 at 60% over white composites to the same hex too", toHex(paint(["white", "amber-50/60"])), "#fffdf3");
  eq("calibration: slate-500 on that composite reproduces the one ratio the implementer's report got right", ratio(resolveColor("slate-500"), paint(["white", "amber-50/60"])).toFixed(2), "4.66");

  // A1. The background set is closed.
  const bgRe = /\bbg-(?:\[[^\]]*\]|[a-z]+-\d{2,3}(?:\/\d{1,3})?|white|transparent)/g;
  const seen = new Set<string>();
  for (const f of UI_FILES) {
    for (const m of readFileSync(P(f), "utf8").matchAll(bgRe)) seen.add(m[0]);
  }
  const unknown = [...seen].filter((b) => !KNOWN_BACKGROUNDS.includes(b)).sort();
  check(
    `every background painted by the ${UI_FILES.length} files this track owns is one this proof has measured against`,
    unknown.length === 0,
    `unmeasured background(s): ${unknown.join(", ")} - add them to KNOWN_BACKGROUNDS and re-run, do not assume`
  );

  // A2. Every pair, on every background it is actually painted on.
  //
  // ROW-LEVEL PAIRS ARE MEASURED TWICE. The inactive row's own background is read
  // out of the source, so the second measurement moves when that ternary moves.
  // Measuring the row's text against white alone was how bg-slate-50 could become
  // bg-slate-100 - putting the email line under the floor - with no assertion
  // noticing.
  const rowBg = inactiveRowBackground();
  check(
    "the inactive row states a background colour this proof can measure against",
    rowBg !== null,
    'no bg- token in `p.active ? "" : "..."` - a row that is faded rather than tinted has no background of its own, and every foreground in it is then unmeasurable by class name'
  );

  let worst = { id: "", r: Infinity, min: 0 };
  for (const p of PAIRS) {
    let tokens: string[];
    try {
      const cls = p.fromConst ? classConst(p.file, p.fromConst) : classAt(p.file, p.anchor!, p.where ?? -1);
      tokens = colorTokens(cls, p.prop, p.variant);
    } catch (e) {
      check(`${p.id} - ${p.what}`, false, e instanceof Error ? e.message : String(e));
      continue;
    }
    const token = tokens[p.pick ?? 0];
    if (token === undefined) {
      check(`${p.id} - ${p.what}`, false, `no ${p.variant}${p.prop}- token found (saw ${tokens.length})`);
      continue;
    }
    const stacks: Array<{ suffix: string; bg: string[] }> = [{ suffix: "", bg: p.bg }];
    if (p.onRowBg && rowBg !== null) {
      stacks.push({
        suffix: ` [on an inactive row's bg-${rowBg}]`,
        bg: [p.bg[0], rowBg, ...p.bg.slice(1)],
      });
    }
    for (const stack of stacks) {
      const bg = paint(stack.bg);
      const fg = composite(resolveColor(stripAlpha(token)), alphaOf(token), bg);
      const r = ratio(fg, bg);
      if (r / p.min < worst.r / (worst.min || 1)) worst = { id: p.id, r, min: p.min };
      check(
        `${r.toFixed(2)}:1 (needs ${p.min}) ${p.id} - ${p.what}${stack.suffix}`,
        r >= p.min,
        `${p.variant}${p.prop}-${token} = ${toHex(resolveColor(stripAlpha(token)))} on ${toHex(bg)}`
      );
    }
  }

  // A3. The knob against both tracks.
  for (const k of KNOB_TRACKS) {
    const cls = classAt(SECTION_FILE, 'on ? "translate-x-4" : "translate-x-0"', 0);
    const knob = colorTokens(cls, "bg", "")[0];
    check(
      `${knob === undefined ? "?" : ratio(resolveColor(knob), resolveColor(k.track)).toFixed(2)}:1 (needs ${k.min}) ${k.id} - the switch knob, which is what states the switch`,
      knob !== undefined && ratio(resolveColor(knob), resolveColor(k.track)) >= k.min,
      `knob bg-${knob} against track ${k.track}`
    );
  }

  // A4. Tokens that cannot pass anywhere in these files, proven rather than
  // asserted: the best ratio each achieves against the lightest known background
  // is still under the floor, so no future placement of it can be correct here.
  for (const banned of BANNED_FOREGROUNDS) {
    const colour = resolveColor(banned.replace("text-", ""));
    const best = Math.max(
      ...KNOWN_BACKGROUNDS.map((b) => {
        const raw = b.replace("bg-", "").replace(/^\[|\]$/g, "");
        return ratio(colour, paint(["white", raw]));
      })
    );
    check(
      `${banned} cannot reach 4.5:1 on ANY background in these files (best ${best.toFixed(2)}:1), so its absence is a proof and not a preference`,
      best < 4.5
    );
    const hits = UI_FILES.filter((f) => classTokenPresent(f, banned));
    check(`  and ${banned} is on no element in either file`, hits.length === 0, `found in ${hits.join(", ")}`);
  }

  // A5. opacity-55 on a table row was a whole-row failure that no class-name
  // audit would see, because the classes it faded were all individually fine.
  const faded = composite(resolveColor("slate-500"), 0.55, resolveColor("white"));
  check(
    `an inactive row is tinted, not faded: opacity-55 put its email line at ${ratio(faded, resolveColor("white")).toFixed(2)}:1`,
    !classTokenPresent(SECTION_FILE, "opacity-55")
  );
  eq(
    "and the tint it was replaced by keeps that line legible",
    ratio(resolveColor("slate-500"), resolveColor("slate-50")) >= 4.5,
    true
  );

  // A6. EVERY input, enumerated, must STATE a placeholder colour.
  //
  // This is not a second way of measuring the pairs above; it is the check that
  // can see a failure made of a missing token. Tailwind v4 preflight paints an
  // unstyled placeholder `color-mix(in oklab, currentcolor 50%, transparent)`
  // (node_modules/tailwindcss/preflight.css), and currentColor inherits from
  // --foreground #0f172a (src/app/globals.css), which composites to #878b95 on
  // white: 3.41:1, under the floor, carrying no class token for any scanner to
  // find. The rule is therefore structural - state the colour - and it is applied
  // to inputs found in the file rather than to a list written here.
  for (const file of UI_FILES) {
    for (const el of elementsOf(file, "input")) {
      const has = /(?:^|[\s"'`])placeholder:text-/.test(el.cls);
      check(
        `${file.split("/").pop()} input at ${el.at} states a placeholder colour rather than inheriting preflight's`,
        has,
        `no placeholder: colour utility. Preflight would paint it ${toHex(
          composite(hexToRgb("#0f172a"), 0.5, resolveColor("white"))
        )} on white (${ratio(composite(hexToRgb("#0f172a"), 0.5, resolveColor("white")), resolveColor("white")).toFixed(2)}:1). class was: ${el.cls.trim().slice(0, 160)}`
      );
    }
  }

  // A7. TARGET SIZE, WCAG 2.2 AA SC 2.5.8, 24x24 CSS px.
  //
  // Nothing measured a target size at all before this, on a screen whose own
  // comments reason about the rule for one button and then ship a 22px switch and
  // an 11px remove button. Tailwind v4 preflight zeroes button padding at the
  // universal rule and sets svg to display:block, so an icon-only button with no
  // size classes is EXACTLY its icon: the alias-remove button was 11x11.
  //
  // The rule enforced is "state the height", not "compute the height". A height
  // that is the sum of a font size and two paddings is a number that drifts the
  // moment either changes, and the file's own comment on the Register button says
  // so. So every interactive element must carry an explicit h-* or min-h-* of at
  // least 24px, and an element whose whole content is an icon must carry an
  // explicit width too - text sets its own width, an icon does not.
  for (const file of UI_FILES) {
    for (const tag of ["button", "input", "select", "textarea", "Link"] as const) {
      for (const el of elementsOf(file, tag)) {
        const h = heightFloorPx(el.cls);
        check(
          `${h === null ? "unstated" : `${h}px`} (needs 24) target height - ${file.split("/").pop()} <${tag}> ${el.label}`,
          h !== null && h >= 24,
          h === null
            ? `no h-* or min-h-* on this element, so its height is whatever padding and font size happen to produce. class was: ${el.cls.trim().slice(0, 160)}`
            : `h/min-h resolves to ${h}px`
        );
        if (el.iconOnly) {
          const w = widthFloorPx(el.cls);
          check(
            `${w === null ? "unstated" : `${w}px`} (needs 24) target width  - ${file.split("/").pop()} <${tag}> ${el.label}, which has no text to widen it`,
            w !== null && w >= 24,
            `class was: ${el.cls.trim().slice(0, 160)}`
          );
        }
      }
    }
  }
  // A8. THE CLIENT-MAP SCREEN, BOUNDED RATHER THAN PLACED.
  //
  // PAIRS above works by naming an element and the stack it sits on, which is
  // exact and is also how a 43rd pair went unmeasured for a round. For the second
  // screen the question is asked the other way round and the answer is complete
  // by construction: EVERY text colour it uses, against EVERY background it
  // paints, worst case, must clear the floor. Nothing has to be enumerated by
  // hand, and no colour can be added to that file without being measured.
  //
  // This is a BOUND, not a placement, and it over-constrains on purpose: a colour
  // used only on white is still judged against slate-100. The price is a slightly
  // darker palette and it is worth paying for a check that cannot have a hole in
  // it. It is not applied to the registry screen, whose 3:1 icon colours are
  // correct BECAUSE of where they sit and which PAIRS already enumerates element
  // by element.
  //
  // TWO PARTITIONS, both computed rather than listed, because the first version of
  // this check demanded text that reads on white AND on the brand blue, which no
  // colour satisfies:
  //
  //   - backgrounds split into light surfaces and dark fills by asking whether
  //     WHITE text clears 4.5:1 on them. A dark fill carries light text; a light
  //     surface carries dark text.
  //   - foregrounds split the same way, by their own luminance, and each is
  //     bounded only against the half it can legitimately land on.
  //
  // The one other distinction is graphic versus text: a className on a lucide icon
  // component is a graphic under SC 1.4.11 and needs 3:1, everything else is text
  // and needs 4.5:1. The icon names are read from the file's own import statement.
  for (const file of BOUNDED_FILES) {
    const src = readFileSync(P(file), "utf8");
    const icons = new Set(
      (src.match(/import \{([^}]*)\} from "lucide-react"/)?.[1] ?? "")
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean)
    );
    const backgrounds = [
      ...new Set(
        [...src.matchAll(/\bbg-(\[[^\]]*\]|[a-z]+-\d{2,3}(?:\/\d{1,3})?|white)/g)].map((m) =>
          m[1].replace(/^\[|\]$/g, "")
        )
      ),
    ];
    const light = backgrounds.filter((b) => ratio(resolveColor("white"), paint(["white", b])) < 4.5);
    const dark = backgrounds.filter((b) => ratio(resolveColor("white"), paint(["white", b])) >= 4.5);
    check(
      `${file.split("/").pop()} paints ${light.length} light surfaces and ${dark.length} dark fills, and every foreground below is bounded against the half it can land on`,
      backgrounds.length > 0 && light.length > 0
    );

    for (const span of classNameSpans(src)) {
      // The JSX tag this className belongs to, so an icon can be told from text.
      const before = src.slice(0, span.start);
      const tag = [...before.matchAll(/<([A-Za-z][\w.]*)/g)].pop()?.[1] ?? "";
      const floor = icons.has(tag) ? 3 : 4.5;
      for (const token of colorTokens(span.text, "text", "").concat(colorTokens(span.text, "text", "placeholder:"))) {
        const colour = resolveColor(stripAlpha(token));
        // A foreground light enough that it needs a dark fill, or dark enough that
        // it needs a light surface. The threshold is the same question asked of the
        // colour that a light foreground has to beat: mid-grey.
        const wantsDark = luminance(colour) > luminance(resolveColor("slate-400"));
        const against = wantsDark ? dark : light;
        if (against.length === 0) continue;
        let worstBg = "";
        let worstRatio = Infinity;
        for (const b of against) {
          const bg = paint(["white", b]);
          const fg = composite(colour, alphaOf(token), bg);
          const r = ratio(fg, bg);
          if (r < worstRatio) {
            worstRatio = r;
            worstBg = b;
          }
        }
        check(
          `${worstRatio.toFixed(2)}:1 (needs ${floor}) text-${token} on <${tag || "?"}> in ${file.split("/").pop()}, worst of every ${wantsDark ? "dark fill" : "light surface"} this file paints`,
          worstRatio >= floor,
          `worst was bg-${worstBg}. This is a bound, not a placement: raise the colour, because the element is unsafe wherever else it lands in this file.`
        );
      }
    }
  }
}

// ── enumerating interactive elements, and sizing them ────────────────────────
//
// Deliberately an ENUMERATION over the source rather than a list in this file.
// Every defect this section exists for was a real control that no list mentioned,
// so a list is the wrong shape: adding a fourth button to the screen has to add a
// check here without anybody remembering to.

type Element = { at: number; label: string; cls: string; iconOnly: boolean };

/** Class consts (inputCls and friends) substituted into a className expression. */
function expandConsts(file: string, text: string): string {
  const src = readFileSync(P(file), "utf8");
  let out = text;
  for (const m of src.matchAll(/const (\w*[Cc]ls\w*) =\s*\n?\s*"([\s\S]*?)";/g)) {
    out = out.split(m[1]).join(` ${m[2]} `);
  }
  return out;
}

/** JSX text content with tags and interpolations removed, to spot an icon-only button. */
function visibleText(inner: string): string {
  let t = inner;
  for (let i = 0; i < 12; i++) {
    const next = t.replace(/\{[^{}]*\}/g, " ");
    if (next === t) break;
    t = next;
  }
  return t.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Every `<tag ...>` in a file, with its resolved className and whether its whole
 * content is an icon.
 */
function elementsOf(file: string, tag: string): Element[] {
  const src = readFileSync(P(file), "utf8");
  const spans = classNameSpans(src);
  const out: Element[] = [];
  const re = new RegExp(`<${tag}(?=[\\s/>])`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const at = m.index;
    // The element's own className is the first one at or after its tag, and it
    // must be inside this element rather than inside a child, so the search stops
    // at the end of the opening tag.
    const openEnd = endOfOpeningTag(src, at);
    const own = spans.find((s) => s.start >= at && s.end <= openEnd + 1);
    const cls = own ? expandConsts(file, own.text) : "";
    const selfClosing = src.slice(openEnd - 1, openEnd + 1).includes("/");
    let inner = "";
    if (!selfClosing) {
      const close = src.indexOf(`</${tag}>`, openEnd);
      inner = close > 0 ? src.slice(openEnd + 1, close) : "";
    }
    out.push({
      at,
      label: labelOf(src.slice(at, openEnd + 1), visibleText(inner)),
      cls,
      iconOnly: !selfClosing && visibleText(inner) === "",
    });
  }
  return out;
}

/** Offset of the `>` that closes an opening tag, skipping braces and strings. */
function endOfOpeningTag(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return i;
  }
  return src.length - 1;
}

/** Something a human can find the element by: its aria-label, placeholder, or text. */
function labelOf(openingTag: string, innerText: string): string {
  const aria = openingTag.match(/aria-label=(?:"([^"]*)"|\{`([^`]*)`\}|\{(\w+)\})/);
  if (aria) return (aria[1] ?? aria[2] ?? `aria-label={${aria[3]}}`).slice(0, 60);
  const ph = openingTag.match(/placeholder="([^"]*)"/);
  if (ph) return `placeholder "${ph[1]}"`;
  const role = openingTag.match(/role="([^"]*)"/);
  return innerText ? innerText.slice(0, 40) : role ? `role="${role[1]}"` : "(no label)";
}

/**
 * A Tailwind length token to CSS px. `h-6` is 6 * 0.25rem = 24px on the default
 * --spacing scale; `h-[24px]` is itself. Anything this cannot read returns null,
 * which fails rather than passing.
 */
function lengthPx(value: string): number | null {
  const arb = value.match(/^\[(\d+(?:\.\d+)?)px\]$/);
  if (arb) return Number(arb[1]);
  const rem = value.match(/^\[(\d+(?:\.\d+)?)rem\]$/);
  if (rem) return Number(rem[1]) * 16;
  const scale = value.match(/^(\d+(?:\.\d+)?)$/);
  if (scale) return Number(scale[1]) * 4;
  return null;
}

function floorFor(cls: string, prop: "h" | "w"): number | null {
  let best: number | null = null;
  const re = new RegExp(`(?:^|[\\s"'\`])(?:min-)?${prop}-(\\[[^\\]]+\\]|\\d+(?:\\.\\d+)?)(?=[\\s"'\`]|$)`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(cls)) !== null) {
    const px = lengthPx(m[1]);
    if (px === null) continue;
    best = best === null ? px : Math.max(best, px);
  }
  return best;
}

const heightFloorPx = (cls: string) => floorFor(cls, "h");
const widthFloorPx = (cls: string) => floorFor(cls, "w");

// ═════════════════════════════════════════════════════════════════════════════
// A PostgREST stand-in, so loadFleet can be the real loadFleet.
//
// Small on purpose: read.ts issues select + eq + order + limit and nothing else,
// which is asserted below by driving it rather than by reading it. `faultOn`
// makes one table answer the way a database with an unapplied migration answers.
// ═════════════════════════════════════════════════════════════════════════════

type Store = Map<string, Array<Record<string, unknown>>>;
type Faults = Map<string, { code: string; message: string }>;

/**
 * ONE server for the whole run, whose contents are swapped between scenarios.
 *
 * Not one per scenario, which is what this was first: getOpsDb caches its client
 * on first call and ops-service is not re-imported when read.ts is, so the second
 * scenario's client kept talking to the first scenario's closed port and every
 * assertion after it failed with "fetch failed". A harness that cannot survive
 * its own second test case proves nothing about the first.
 */
let CURRENT: { store: Store; faults: Faults } = { store: new Map(), faults: new Map() };

/**
 * Every non-GET request this stand-in received, in order.
 *
 * Section F needs it because "the write was refused" and "the write failed" look
 * identical from the caller's side: both are a thrown Error. The only evidence
 * that a refusal happened BEFORE the database was touched is that the database
 * was never touched, so the requests are recorded and asserted on.
 */
const WRITES: Array<{ method: string; table: string; body: string }> = [];

function startDb() {
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const table = url.pathname.replace(/^\/rest\/v1\//, "");
      const fault = CURRENT.faults.get(table);
      const send = (status: number, body: unknown) => {
        const json = JSON.stringify(body);
        res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(json) });
        res.end(json);
      };
      if (fault) {
        return send(404, { code: fault.code, message: fault.message, details: null, hint: null });
      }
      if ((req.method ?? "GET") !== "GET") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          WRITES.push({ method: req.method ?? "?", table, body: Buffer.concat(chunks).toString("utf8") });
          send(201, []);
        });
        return;
      }
      let rows = [...(CURRENT.store.get(table) ?? [])];
      for (const [key, value] of url.searchParams) {
        if (key === "select" || key === "order" || key === "limit" || key === "offset") continue;
        // eq AND neq. loadOthers is `.neq("person_email", email)`, and a stand-in
        // that silently ignored the operator it did not know returned the viewer
        // inside her own "other people" list - a fake failure that looks exactly
        // like a real one and cost a debugging cycle to tell apart.
        const m = value.match(/^(eq|neq)\.(.*)$/);
        if (!m) continue;
        rows = rows.filter((r) => (m[1] === "eq" ? String(r[key]) === m[2] : String(r[key]) !== m[2]));
      }
      const order = url.searchParams.get("order");
      if (order) {
        const [col, dir] = order.split(".");
        rows.sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return (av < bv ? -1 : av > bv ? 1 : 0) * (dir === "desc" ? -1 : 1);
        });
      }
      const limit = url.searchParams.get("limit");
      if (limit) rows = rows.slice(0, Number(limit));
      send(200, rows);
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

const WEEK = "2026-08-10";

function personWeek(email: string, name: string, capturedAt: string): Record<string, unknown> {
  return {
    week_start: WEEK,
    person_email: email,
    person_name: name,
    open_tasks: 40,
    dated_tasks: 30,
    overdue_tasks: 6,
    unattributed_open_tasks: 0,
    estimated_minutes: 0,
    estimated_minutes_tasks: 0,
    clients_swept: 4,
    clients_on_management_tab: 4,
    clients_off_management_tab: 0,
    sweep_complete: true,
    captured_at: capturedAt,
  };
}

function clientWeek(email: string, key: string, capturedAt: string): Record<string, unknown> {
  return {
    week_start: WEEK,
    person_email: email,
    client_key: key,
    client_name: key,
    active_services: 2,
    service_names: ["seo"],
    properties: 1,
    business_tier: "standard",
    business_tier_raw: "Standard",
    business_type: "hotel",
    on_management_tab: true,
    has_live_asana_work: true,
    open_tasks: 10,
    dated_tasks: 8,
    overdue_tasks: 2,
    estimated_minutes: 0,
    sweep_complete: true,
    captured_at: capturedAt,
  };
}

function registryRow(email: string, name: string): Record<string, unknown> {
  return { email, display_name: name, role_title: null, active: true, on_capacity_board: true };
}

type Reader = typeof import("../src/components/capacity/read");

let SERVER: { url: string; close: () => Promise<void> } | null = null;
let READER: Reader | null = null;

/** Bring up the stand-in and import the REAL reader against it, exactly once. */
async function reader(): Promise<Reader> {
  if (READER) return READER;
  SERVER = await startDb();
  process.env.NEXT_PUBLIC_SUPABASE_URL = SERVER.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "proof-service-role-key";
  (process.env as Record<string, string>).NODE_ENV = "production";
  READER = (await import("../src/components/capacity/read")) as Reader;
  return READER;
}

/** Run one scenario against a given database contents and fault set. */
async function withDb<T>(store: Store, faults: Faults, run: (read: Reader) => Promise<T>): Promise<T> {
  const read = await reader();
  CURRENT = { store, faults };
  return run(read);
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION B - a registry failure must not be reported as an Asana failure
// ═════════════════════════════════════════════════════════════════════════════

async function sectionB(): Promise<void> {
  console.log("\n── B. an unreadable registry says so, in its own words ──");

  const store: Store = new Map([
    ["capacity_person_weeks", [personWeek("nicole@hiddengem.media", "Nicole Araya", "2026-08-13T09:00:00Z")]],
    ["capacity_client_weeks", [clientWeek("nicole@hiddengem.media", "acme", "2026-08-13T09:00:00Z")]],
    ["capacity_people", [registryRow("nicole@hiddengem.media", "Nicole Araya")]],
    ["capacity_self_reports", []],
    ["capacity_sweeps", [{ status: "succeeded", truncated: false, started_at: "2026-08-13T09:00:00Z" }]],
  ]);

  // The exact production condition: 00086 not pasted, everything else healthy.
  const fault = new Map([
    [
      "capacity_people",
      { code: "PGRST205", message: "Could not find the table 'public.capacity_people' in the schema cache" },
    ],
  ]);

  const degraded = await withDb(store, fault, (read) => read.loadFleet());
  check("the page still renders rather than going blank", degraded.status === "ok", degraded.status);
  if (degraded.status !== "ok") return;

  check(
    "and it carries a REASON the view can print",
    degraded.snapshot.registryFault !== null,
    "registryFault was null, so the view has nothing but the Asana banner to show"
  );
  check(
    "which names the table that is actually missing",
    (degraded.snapshot.registryFault ?? "").includes("capacity_people"),
    degraded.snapshot.registryFault ?? "(null)"
  );
  check(
    "and tells the operator to paste a migration rather than to wait for a sweep",
    /migration/i.test(degraded.snapshot.registryFault ?? ""),
    degraded.snapshot.registryFault ?? "(null)"
  );
  eq(
    "the sweep is NOT reported as truncated, because the sweep was fine",
    degraded.snapshot.truncated,
    false
  );
  check(
    "the numbers survive the degradation - this is a naming failure, not a data one",
    degraded.snapshot.people.length === 1 && degraded.snapshot.people[0].open === 40,
    JSON.stringify(degraded.snapshot.people.map((p) => [p.name, p.open]))
  );
  eq(
    "and the name falls back to the one stamped on the row at capture time",
    degraded.snapshot.people[0].name,
    "Nicole Araya"
  );

  // The healthy control. Without it, "registryFault is set" could be a constant.
  const healthy = await withDb(store, new Map(), (read) => read.loadFleet());
  check(
    "with the table present, registryFault is null and no banner appears",
    healthy.status === "ok" && healthy.snapshot.registryFault === null,
    healthy.status === "ok" ? String(healthy.snapshot.registryFault) : healthy.status
  );

  // The view has to be able to reach it. A SOURCE assertion, and it is labelled
  // as one: it proves the branch exists and what it says, not that React lays it
  // out correctly. FleetView imports a CSS module, so it cannot be rendered by a
  // plain tsx process, and claiming a render here would be the lie this whole
  // round is about.
  const fleetSrc = readFileSync(P(FLEETVIEW_FILE), "utf8");
  const branchAt = fleetSrc.indexOf("snapshot.registryFault ?");
  check("FleetView branches on registryFault, so the reason has somewhere to go", branchAt > 0);
  if (branchAt > 0) {
    // The banner's own markup: from the branch to the ternary that closes it.
    const end = fleetSrc.indexOf(") : null}", branchAt);
    const banner = fleetSrc.slice(branchAt, end > 0 ? end : branchAt + 1200);
    check(
      "and the banner it renders does not send anybody to Asana",
      !/Asana did not return every board/.test(banner),
      banner.slice(0, 200)
    );
    check(
      "it names the registry as the thing that failed",
      /registry could not be read/i.test(banner)
    );
    check(
      "and it prints the reason rather than only a heading",
      /\{snapshot\.registryFault\}/.test(banner)
    );
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION C - taking somebody off the board must not freeze the clock
// ═════════════════════════════════════════════════════════════════════════════

async function sectionC(): Promise<void> {
  console.log("\n── C. an off-board row leaves the chart AND the freshness stamp ──");

  const MONDAY = "2026-08-10T08:00:00Z";
  const THURSDAY = "2026-08-13T09:30:00Z";

  const store: Store = new Map([
    [
      "capacity_person_weeks",
      [
        personWeek("nicole@hiddengem.media", "Nicole Araya", THURSDAY),
        personWeek("alicia@hiddengem.media", "Alicia Morin", THURSDAY),
        // Toggled off the board on Monday. persistSnapshot never deletes person
        // rows and snapshot.ts stops writing them, so the row simply stands.
        personWeek("dustin@hiddengem.media", "Dustin Baker", MONDAY),
      ],
    ],
    [
      "capacity_client_weeks",
      [
        clientWeek("nicole@hiddengem.media", "acme", THURSDAY),
        clientWeek("alicia@hiddengem.media", "brightwater", THURSDAY),
        clientWeek("dustin@hiddengem.media", "stale-co", MONDAY),
      ],
    ],
    [
      "capacity_people",
      [
        registryRow("nicole@hiddengem.media", "Nicole Araya"),
        registryRow("alicia@hiddengem.media", "Alicia Morin"),
        // Dustin: registered, active, NOT on the board.
        { email: "dustin@hiddengem.media", display_name: "Dustin Baker", role_title: "CEO", active: true, on_capacity_board: false },
      ],
    ],
    ["capacity_self_reports", []],
    ["capacity_sweeps", [{ status: "succeeded", truncated: false, started_at: THURSDAY }]],
  ]);

  const fleet = await withDb(store, new Map(), (read) => read.loadFleet());
  check("the board renders", fleet.status === "ok", fleet.status);
  if (fleet.status !== "ok") return;

  const names = fleet.snapshot.people.map((p) => p.name).sort();
  check(
    "the person taken off the board is off the skyline",
    !names.includes("Dustin Baker"),
    `skyline shows ${JSON.stringify(names)}`
  );
  eq("and the two who are on it are both still there", names.join(","), "Alicia Morin,Nicole Araya");

  eq(
    "the header dates the board from the rows it is showing, not from the abandoned one",
    fleet.snapshot.readAt,
    THURSDAY
  );
  // The consequence, said the way the header says it. This is the assertion that
  // would have caught the defect as an operator would have met it.
  const { freshness } = await import("../src/components/capacity/model");
  eq(
    'so the header reads "Read 30 minutes ago" and not "Read 3 days ago"',
    freshness(fleet.snapshot.readAt, new Date("2026-08-13T10:00:00Z")),
    "Read 30 minutes ago"
  );
  eq(
    "and nothing about this looks like a truncated sweep, because it is not one",
    fleet.snapshot.truncated,
    false
  );

  // The guard on the guard: with the registry unreadable, the filter must NOT
  // run, or an unapplied migration would empty the whole board.
  const blind = await withDb(
    store,
    new Map([["capacity_people", { code: "PGRST205", message: "Could not find the table 'public.capacity_people' in the schema cache" }]]),
    (read) => read.loadFleet()
  );
  check(
    "with the registry unreadable the filter stands down: three rows render rather than none",
    blind.status === "ok" && blind.snapshot.people.length === 3,
    blind.status === "ok" ? `${blind.snapshot.people.length} people` : blind.status
  );
  check(
    "and THAT degradation is the one the registry banner exists to explain",
    blind.status === "ok" && blind.snapshot.registryFault !== null
  );

  // ── THE OTHER HALF OF THE STAND-DOWN, which nothing drove ────────────────────
  //
  // `registryDecidesTheBoard = reg.fault === null && registry.size > 0`. Only the
  // fault half was exercised above, so deleting `&& registry.size > 0` left the
  // harness green - and that deletion is not hypothetical. 00086's seed is
  // `on conflict (email) do nothing`, so pasting it onto a database that already
  // has the table adds nobody; and the admin screen this track built has a Board
  // switch per row, so an operator can empty the board by hand. In both cases the
  // registry reads back CLEANLY with zero rows, `named` becomes empty, loadFleet
  // falls through `if (people.length === 0) return { status: "awaiting" }` and
  // /capacity renders AwaitingSweep - no banner, no fault, no figures - over a
  // database holding a complete week. That is worse than the stale row the filter
  // was added to remove.
  const emptyRegistry: Store = new Map(store);
  emptyRegistry.set("capacity_people", []);

  const unfiltered = await withDb(emptyRegistry, new Map(), (read) => read.loadFleet());
  eq(
    "a registry that reads back EMPTY does not empty the board: it renders rather than awaiting a sweep",
    unfiltered.status,
    "ok"
  );
  check(
    "and every row in the week is shown, because an empty registry knows nothing about who belongs",
    unfiltered.status === "ok" && unfiltered.snapshot.people.length === 3,
    unfiltered.status === "ok" ? `${unfiltered.snapshot.people.length} people` : unfiltered.status
  );
  check(
    "with no registry fault, because there was no fault - the table was readable and held nobody",
    unfiltered.status === "ok" && unfiltered.snapshot.registryFault === null,
    unfiltered.status === "ok" ? String(unfiltered.snapshot.registryFault) : unfiltered.status
  );

  // ── the twin gate in loadOthers ──────────────────────────────────────────────
  //
  // Same two conditions, second call site, and it was likewise undriven: replacing
  // the whole expression with `rows` also ran green. This list is PersonView's "If
  // you need to move work" card, so an off-board colleague offered here is a
  // rebalancing target behind a link resolveSlug then answers with notFound().
  const mine = await withDb(store, new Map(), (read) =>
    read.loadPerson("me", "nicole@hiddengem.media", true)
  );
  check("a manager's own week renders", mine.status === "ok", mine.status);
  if (mine.status === "ok") {
    const others = mine.bundle.others.map((o) => o.name).sort();
    check(
      "the rebalancing card does not offer the colleague who was taken off the board",
      !others.includes("Dustin Baker"),
      `others: ${JSON.stringify(others)}`
    );
    eq("and does offer the one who is still on it", others.join(","), "Alicia Morin");
  }

  const mineBlind = await withDb(emptyRegistry, new Map(), (read) =>
    read.loadPerson("me", "nicole@hiddengem.media", true)
  );
  check("her week still renders against an empty registry", mineBlind.status === "ok", mineBlind.status);
  if (mineBlind.status === "ok") {
    const others = mineBlind.bundle.others.map((o) => o.name).sort();
    eq(
      "and the card stands down rather than emptying: an empty registry cannot say who is off the board",
      others.join(","),
      "Alicia Morin,Dustin Baker"
    );
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION D - the sweep's null-assignee bucket is not a person, in either
//             direction, and the order of two tasks cannot change who exists
// ═════════════════════════════════════════════════════════════════════════════

async function sectionD(): Promise<void> {
  console.log("\n── D. work nobody can be blamed for is reported as exactly that ──");

  const sweep = await import("../src/lib/capacity/asana-sweep");
  const people = await import("../src/lib/capacity/people");

  // The bridge between the two modules is one line of persistSweep. Asserted out
  // of the source so this section cannot keep passing after that line changes.
  const sweepSrc = readFileSync(P(SWEEP_FILE), "utf8");
  check(
    'persistSweep still writes the null-assignee bucket as assignee_email "" (this section assumes it)',
    /assignee_email:\s*p\.assigneeEmail\s*\?\?\s*""/.test(sweepSrc)
  );
  check(
    "and aggregatePeople still folds every null-email task into one bucket (this is the defect's cause, not a guess)",
    /const key = t\.assigneeEmail \?\? "\\0unassigned"/.test(sweepSrc)
  );

  type SweptTask = Parameters<typeof sweep.aggregatePeople>[0][number];
  const task = (over: Partial<SweptTask>, i: number): SweptTask =>
    ({
      gid: `t${i}`,
      name: `task ${i}`,
      assigneeGid: null,
      assigneeEmail: null,
      assigneeName: null,
      dueDate: null,
      kind: "no_due_date",
      createdAt: null,
      modifiedAt: null,
      permalinkUrl: null,
      projectGids: ["p1"],
      projectNames: ["Board"],
      privateOnly: false,
      estimatedMinutes: null,
      team: null,
      ...over,
    }) as SweptTask;

  const unassigned = (i: number) => task({}, i);
  // A real Asana account with no email on it. asana-sweep's own parser maps that
  // to assigneeEmail null while keeping the gid, which is the whole defect.
  const noEmailPerson = (i: number) => task({ assigneeGid: "7777", assigneeName: "Automation Bot" }, i);

  const resolver = people.buildPeopleResolver([
    {
      email: "nicole@hiddengem.media",
      displayName: "Nicole Araya",
      asanaGid: "1210864107154407",
      sheetAliases: [],
      roleTitle: null,
      active: true,
      onCapacityBoard: true,
    },
  ]);

  /** aggregatePeople -> the rows persistSweep would write -> the registry's read. */
  const throughTheSweep = (tasks: SweptTask[]) =>
    people.unregisteredAssignees(
      resolver,
      sweep.aggregatePeople(tasks).map((p) => ({
        email: p.assigneeEmail ?? "",
        name: p.assigneeName,
        gid: p.assigneeGid,
        openTasks: p.openTasks,
      }))
    );

  // THE TWO ORDERS. Same three tasks, same workspace, different sort.
  const personLast = throughTheSweep([unassigned(1), unassigned(2), noEmailPerson(3)]);
  const personFirst = throughTheSweep([noEmailPerson(1), unassigned(2), unassigned(3)]);

  eq("with the no-email account seen LAST, no phantom person is invented", personLast.people.length, 0);
  eq("with it seen FIRST, still no phantom person", personFirst.people.length, 0);
  check(
    "and the screen no longer attributes the whole unassigned pile to one gid",
    personFirst.people.every((p) => p.query !== "7777"),
    JSON.stringify(personFirst.people)
  );

  check("the work is not swallowed either: it is reported as unattributed", personLast.unattributed !== null);
  eq("with the full count of the bucket", personLast.unattributed?.openTasks, 3);
  eq("and the same count whichever order the tasks arrived in", personFirst.unattributed?.openTasks, 3);

  // The one thing order legitimately changes is how much can be PROVEN about the
  // bucket, and the type says so rather than pretending otherwise.
  eq(
    "seen first, the row proves a real account is hidden in there",
    personFirst.unattributed?.containsNamedAccount,
    true
  );
  eq("and offers its gid as a lead for a human", personFirst.unattributed?.sampleGid, "7777");
  eq(
    "seen last, nothing is proven, and the field says false rather than claiming the bucket is clean",
    personLast.unattributed?.containsNamedAccount,
    false
  );

  // A genuinely unregistered person, with an email, is still found. Without this
  // the section could pass by reporting nobody at all, for ever.
  const withEmail = throughTheSweep([
    unassigned(1),
    task({ assigneeGid: "9999", assigneeEmail: "newhire@hiddengem.media", assigneeName: "New Hire" }, 2),
    task({ assigneeGid: "9999", assigneeEmail: "newhire@hiddengem.media", assigneeName: "New Hire" }, 3),
  ]);
  eq("a registered-nowhere assignee WITH an email is still surfaced", withEmail.people.length, 1);
  eq("  by email, not by gid", withEmail.people[0]?.query, "newhire@hiddengem.media");
  eq("  weighted by the open tasks they hold", withEmail.people[0]?.count, 2);
  eq("  and the unassigned task beside them stays in its own bucket", withEmail.unattributed?.openTasks, 1);

  // A registered person is not reported as missing.
  const registered = throughTheSweep([
    task({ assigneeGid: "1210864107154407", assigneeEmail: "nicole@hiddengem.media", assigneeName: "Nicole Araya" }, 1),
  ]);
  eq("a registered assignee produces no line at all", registered.people.length, 0);
  eq("and no unattributed bucket, because there was nothing in one", registered.unattributed, null);

  // The card must not offer to Register the bucket.
  const sectionSrc = readFileSync(P(SECTION_FILE), "utf8");
  const cardStart = sectionSrc.indexOf("unregistered.unattributed !== null");
  check("the admin screen renders the unattributed bucket", cardStart > 0);
  if (cardStart > 0) {
    const card = sectionSrc.slice(cardStart, cardStart + 2600);
    check(
      "and offers no Register button on it, because there is nobody to register",
      !card.includes(">Register<") && !/startAdding\(/.test(card)
    );
    check(
      "and says in words that registering somebody will not reduce it",
      /will not reduce it/.test(card)
    );
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION E - bySheetName, the function this whole module exists for
//
// It had no assertion anywhere in the repository. `grep -rn bySheetName scripts/`
// matched one string in this file's own mutation table and nothing else, and
// buildPeopleResolver was constructed once, in section D, where only byEmail was
// called. A first-name fallback - if the exact alias misses, resolve to any
// single-owner alias whose first word matches - could be pasted into people.ts
// and every proof in this project stayed green.
//
// That mutant is not a strawman. It is the Anna/Ananya defect itself, the one the
// file's opening comment says must never be reintroduced: a tenant whose
// account_manager cell reads "Anna Smith" would resolve to ananya@hiddengem.media
// at asana-sweep.ts's loadCapacityInputs, that client's weight would be written
// into Ananya's capacity_person_weeks row, and PLAN 4f would calibrate against it
// in eight weeks. Two production entry points reach the same call.
//
// This section is PURE - buildPeopleResolver takes an array - so there is no
// database, no fixture format and nothing between the assertion and the function.
// ═════════════════════════════════════════════════════════════════════════════

async function sectionE(): Promise<void> {
  console.log("\n── E. a name resolves exactly, or it resolves to nobody ──");

  const people = await import("../src/lib/capacity/people");
  type Person = Parameters<typeof people.buildPeopleResolver>[0][number];

  const person = (email: string, displayName: string, aliases: string[] = []): Person => ({
    email,
    displayName,
    asanaGid: null,
    sheetAliases: aliases,
    roleTitle: null,
    active: true,
    onCapacityBoard: true,
  });

  // 00086's seed, reduced to the rows that matter: Ananya carries the one alias
  // the migration ships, and Nicole carries none.
  const resolver = people.buildPeopleResolver([
    person("ananya@hiddengem.media", "Ananya Arora", ["anna"]),
    person("nicole@hiddengem.media", "Nicole Araya"),
    person("alicia@hiddengem.media", "Alicia Morin"),
  ]);

  /** The lookup as its two call sites use it: an email, or null. */
  const who = (name: string | null | undefined): string | null => {
    const lookup = resolver.bySheetName(name);
    return people.isResolved(lookup) ? lookup.person.email : null;
  };
  const why = (name: string | null | undefined): string => {
    const lookup = resolver.bySheetName(name);
    return lookup.status === "resolved" ? "resolved" : lookup.reason;
  };

  // What must resolve. Without these the section could pass by resolving nothing.
  eq('the seeded alias resolves: "Anna" is Ananya', who("Anna"), "ananya@hiddengem.media");
  eq("  and it is case and spacing insensitive, which is the whole of the normalizer", who("  ANNA  "), "ananya@hiddengem.media");
  eq("a display name is an implicit alias, so the ordinary case needs no hand entry", who("Nicole Araya"), "nicole@hiddengem.media");
  eq("  including with the spacing a spreadsheet mangles", who(" ananya   arora "), "ananya@hiddengem.media");

  // THE MUTANT'S TARGET. Every one of these is a first-name relationship that a
  // fuzzy matcher would resolve and this module must not.
  eq('"Anna Smith" is not Anna: a longer name is a DIFFERENT name', who("Anna Smith"), null);
  eq("  and it says why, so the miss can be acted on", why("Anna Smith"), "unknown_sheet_name");
  eq('"Ananya" alone does not reach "Ananya Arora"', who("Ananya"), null);
  eq('"Nicole" alone does not reach "Nicole Araya" - the file\'s own worked example', who("Nicole"), null);
  eq('"Alicia M" does not reach "Alicia Morin" either', who("Alicia M"), null);
  eq("and a name belonging to nobody here stays nobody", who("Kristin Ehrgott"), null);

  // The blank cell. Not a miss, and counting it as one buries the real ones.
  eq("an empty cell is blank_query, not an unknown person", why(""), "blank_query");
  eq("  and so is a null one, which is what a sheet with no Account Manager column gives", why(null), "blank_query");

  // Two rows claiming one spelling: refuse, name both, pick neither.
  const collided = people.buildPeopleResolver([
    person("ananya@hiddengem.media", "Ananya Arora", ["anna"]),
    person("annabel@hiddengem.media", "Annabel Reid", ["anna"]),
  ]);
  const amb = collided.bySheetName("anna");
  eq("a spelling two rows claim resolves to nobody rather than to whichever row came first", amb.status, "unresolved");
  eq("  and is reported as ambiguous, not as unknown - the registry is broken, not the sheet", amb.status === "unresolved" ? amb.reason : "resolved", "ambiguous_sheet_name");
  eq("  naming both rows so a human can delete the wrong one", amb.status === "unresolved" ? (amb.candidates ?? []).join(",") : "", "ananya@hiddengem.media,annabel@hiddengem.media");

  // THE TWO PRODUCTION ENTRY POINTS. Read out of the source, because an assertion
  // about a resolver nothing calls is an assertion about nothing. Both lines are
  // where a wrong answer becomes a stored week or a stored tenant row.
  const sweepSrc = readFileSync(P(SWEEP_FILE), "utf8");
  check(
    "the sweep's client loader still resolves the sheet's owner column through bySheetName",
    /resolver\.bySheetName\(t\.account_manager\)/.test(sweepSrc),
    "loadCapacityInputs no longer calls it, so this section guards nothing that ships"
  );
  const syncSrc = readFileSync(P(SYNC_SHEET_FILE), "utf8");
  check(
    "and the CRM sheet sync still checks both of its person columns through it",
    /registry\.resolver\.bySheetName\(assignment\.am\)/.test(syncSrc) &&
      /registry\.resolver\.bySheetName\(assignment\.ma\)/.test(syncSrc),
    "the sync route stopped consulting the registry"
  );

  // And the consequence, stated as the sweep states it: this is the exact
  // expression at the call site above, run on the exact cell from the defect.
  eq(
    'so a tenant whose account_manager cell reads "Anna Smith" attaches to NO person, and its weight is written into nobody\'s week',
    who("Anna Smith"),
    null
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SECTION F - the registry's own reads and writes, against a real client
//
// Two invariants people.ts states in capitals and nothing held:
//
//   listCapacityPeople THROWS on a failed read rather than answering []. Swapping
//   the throw for `return []` made /api/v1/admin/capacity-people answer 200 with
//   an empty list, and CapacityPeopleSection then renders its people.length === 0
//   branch: "No one is registered ... migration 00086 has not been applied" - a
//   confident, specific, wrong sentence about a database where the table exists
//   and could not be read.
//
//   upsertCapacityPerson REFUSES an alias another row already claims. Neutering
//   that let "anna" onto a second row, after which every sheet lookup for it
//   returns ambiguous_sheet_name for ever and that account manager's clients are
//   silently dropped at the sweep's call site.
//
// Both are driven through the real supabase-js client against the stand-in, and
// the refusal is proved by the DATABASE NOT BEING TOUCHED, not by the throw: a
// refusal and a failed write are the same Error from the caller's side.
// ═════════════════════════════════════════════════════════════════════════════

async function sectionF(): Promise<void> {
  console.log("\n── F. an unreadable registry is unknown, never empty ──");

  await reader(); // brings up the stand-in and points getOpsDb at it
  const people = await import("../src/lib/capacity/people");

  const row = (email: string, name: string, aliases: string[]) => ({
    email,
    display_name: name,
    asana_gid: null,
    sheet_aliases: aliases,
    role_title: null,
    active: true,
    on_capacity_board: true,
  });
  const store: Store = new Map([
    [
      "capacity_people",
      [
        row("ananya@hiddengem.media", "Ananya Arora", ["anna"]),
        row("nicole@hiddengem.media", "Nicole Araya", []),
      ],
    ],
  ]);

  // The control first. Without it "it threw" could be true of every path.
  CURRENT = { store, faults: new Map() };
  const healthy = await people.listCapacityPeople().then(
    (p) => ({ ok: true as const, p }),
    (e) => ({ ok: false as const, e })
  );
  check("a healthy read answers with the rows", healthy.ok && healthy.p.length === 2, healthy.ok ? `${healthy.p.length} rows` : String(healthy.e));

  // The invariant.
  CURRENT = {
    store,
    faults: new Map([["capacity_people", { code: "PGRST205", message: "Could not find the table 'public.capacity_people' in the schema cache" }]]),
  };
  const failed = await people.listCapacityPeople().then(
    (p) => ({ ok: true as const, p }),
    (e) => ({ ok: false as const, e })
  );
  check(
    "a FAILED read throws rather than answering []",
    !failed.ok,
    failed.ok
      ? `it answered with ${failed.p.length} rows, so /admin/capacity-people renders "No one is registered ... 00086 has not been applied" about a database whose table exists and could not be read`
      : ""
  );
  check(
    "  and the thrown message names the table, so the screen can say which one",
    !failed.ok && String((failed.e as Error).message).includes("capacity_people"),
    failed.ok ? "" : String((failed.e as Error).message)
  );

  // tryGetPeopleResolver is the SOFT door, and it must stay soft: the CRM sync
  // predates this table and has to keep writing account managers where 00086 is
  // unapplied. "unavailable with a reason" and "nobody is registered" are two
  // different sentences all the way to the screen.
  const soft = await people.tryGetPeopleResolver();
  eq("the soft reader turns that same failure into a value rather than a crash", soft.status, "unavailable");
  check(
    "  carrying the reason, so the sync can log which migration is missing",
    soft.status === "unavailable" && soft.reason.includes("capacity_people"),
    soft.status === "unavailable" ? soft.reason : "(resolver)"
  );

  console.log("\n── F2. a sheet name two rows claim is refused at the point of entry ──");

  CURRENT = { store, faults: new Map() };

  const attempt = async (input: Parameters<typeof people.upsertCapacityPerson>[0]) => {
    WRITES.length = 0;
    const result = await people.upsertCapacityPerson(input).then(
      () => ({ threw: false as const, message: "" }),
      (e) => ({ threw: true as const, message: e instanceof Error ? e.message : String(e) })
    );
    return { ...result, writes: WRITES.filter((w) => w.table === "capacity_people").length };
  };

  // The control: a free alias saves, and the save reaches the database.
  const free = await attempt({
    email: "lily@hiddengem.media",
    displayName: "Lily Phanthavong",
    sheetAliases: ["lily p"],
  });
  check("a sheet name nobody claims is accepted", !free.threw, free.message);
  eq("  and it actually reaches capacity_people", free.writes, 1);

  // The refusal.
  const taken = await attempt({
    email: "annabel@hiddengem.media",
    displayName: "Annabel Reid",
    sheetAliases: ["anna"],
  });
  check("an alias another row already holds is REFUSED", taken.threw, "it was accepted");
  check(
    "  naming who holds it, because the person at the screen has to know which row to fix",
    taken.threw && taken.message.includes("ananya@hiddengem.media"),
    taken.message
  );
  eq(
    "  and nothing was written: the refusal happens before the database is touched",
    taken.writes,
    0
  );

  // The other door onto the same collision. The resolver treats a display name as
  // an implicit alias, so guarding only the alias list leaves this reachable.
  const byDisplayName = await attempt({
    email: "annabel@hiddengem.media",
    displayName: "Anna",
    sheetAliases: [],
  });
  check(
    "and a DISPLAY NAME that collides with a stored alias is refused by the same guard",
    byDisplayName.threw,
    "accepted - registering a new person called \"Anna\" collides with the seeded alias on ananya@hiddengem.media just as surely as typing it into her alias box"
  );
  eq("  with nothing written there either", byDisplayName.writes, 0);

  // What the collision would have cost, stated by running the resolver over the
  // registry the refused write would have produced.
  const broken = people.buildPeopleResolver([
    { email: "ananya@hiddengem.media", displayName: "Ananya Arora", asanaGid: null, sheetAliases: ["anna"], roleTitle: null, active: true, onCapacityBoard: true },
    { email: "annabel@hiddengem.media", displayName: "Annabel Reid", asanaGid: null, sheetAliases: ["anna"], roleTitle: null, active: true, onCapacityBoard: true },
  ]);
  const after = broken.bySheetName("anna");
  eq(
    'had it been accepted, every sheet row saying "Anna" would resolve to nobody for ever',
    after.status === "unresolved" ? after.reason : "resolved",
    "ambiguous_sheet_name"
  );
  eq("  and the admin screen would report the collision it could no longer prevent", broken.aliasCollisions.length, 1);

  // Re-adding an already-registered email is the other write that used to destroy
  // an alias column, and it is refused with the same kind of message.
  const readd = await attempt({
    email: "ananya@hiddengem.media",
    displayName: "Ananya Arora",
    sheetAliases: [],
    intent: "create",
  });
  check("re-adding a registered email through the Add form is refused", readd.threw, "accepted");
  eq("  and writes nothing, so her hand-entered aliases survive", readd.writes, 0);

  // ═══════════════════════════════════════════════════════════════════════════
  // F3 - THE SECOND GUARD, which had no assertion at all
  //
  // upsertCapacityPerson's docstring calls these "TWO GUARDS AGAINST THE SAME
  // DESTRUCTION". Everything above this line tests guard 1, the refusal on
  // intent:"create". Guard 2 is the line that makes an OMITTED field mean
  // unchanged:
  //
  //     input.sheetAliases === undefined ? (current?.sheetAliases ?? []) : ...
  //
  // Deleting it left this harness at GREEN 220/0 (measured, 13 Aug 2026). And it
  // is not decoration: /api/v1/admin/capacity-people passes
  // `sheetAliases: has("sheetAliases") ? ... : undefined` for exactly this
  // reason, so with the guard gone any caller that posts {email, displayName,
  // active} - a body this route accepts and answers 200 to - empties that
  // person's hand-entered aliases. The alias is the one fact in this table no API
  // can restore: 00086's seed is `on conflict do nothing`, so re-pasting the
  // migration brings back nothing, and every sheet row spelled that way then
  // resolves to nobody until somebody types it again from memory.
  //
  // Guard 1 does not cover this door. It fires on intent "create"; this is a
  // save.
  // ═══════════════════════════════════════════════════════════════════════════

  console.log("\n── F3. a field nobody mentioned is a field nobody changed ──");

  const bodyOfLastWrite = (): Record<string, unknown> => {
    const w = [...WRITES].reverse().find((x) => x.table === "capacity_people");
    if (!w) return {};
    const parsed = JSON.parse(w.body) as Record<string, unknown> | Record<string, unknown>[];
    return (Array.isArray(parsed) ? parsed[0] : parsed) ?? {};
  };

  // The control: a save that DOES mention aliases still changes them, or "nothing
  // was blanked" would be true of a function that ignores its argument.
  const said = await attempt({
    email: "ananya@hiddengem.media",
    displayName: "Ananya Arora",
    sheetAliases: ["anna", "ananya a"],
  });
  check("a save that names the aliases still sets them", !said.threw, said.message);
  eq(
    "  and what it sets is what was asked for",
    JSON.stringify(bodyOfLastWrite().sheet_aliases),
    JSON.stringify(["anna", "ananya a"])
  );

  // Clearing on purpose is still one call. The guard must not make the column
  // read-only, only unchanged-by-silence.
  const cleared = await attempt({
    email: "ananya@hiddengem.media",
    displayName: "Ananya Arora",
    sheetAliases: [],
  });
  check("an alias list cleared OUT LOUD is still cleared", !cleared.threw, cleared.message);
  eq("  to empty, because [] is a value and not an absence", JSON.stringify(bodyOfLastWrite().sheet_aliases), "[]");

  // THE GUARD. The exact body the route builds from {email, displayName, active}.
  const quiet = await attempt({
    email: "ananya@hiddengem.media",
    displayName: "Ananya Arora",
    active: true,
  });
  check("a save that never mentions aliases is accepted", !quiet.threw, quiet.message);
  eq("  and it reaches the database", quiet.writes, 1);
  eq(
    "  CARRYING HER STORED ALIASES, not an empty column: the sheet name is the one fact no API can restore",
    JSON.stringify(bodyOfLastWrite().sheet_aliases),
    JSON.stringify(["anna"])
  );
  eq(
    "  and her board setting survives the same silence, which is what the one-click Board toggle depends on",
    bodyOfLastWrite().on_capacity_board,
    true
  );

  // The route is the caller that depends on it, and it says so in code rather
  // than in a comment. If this stops being true the guard is being fed [] and
  // the guard cannot help.
  const routeSrc = readFileSync(P(ROUTE_FILE), "utf8");
  check(
    "the admin route passes an ABSENT alias list through as undefined rather than as []",
    /sheetAliases: has\("sheetAliases"\) \? \(rawAliases as string\[\]\) : undefined/.test(routeSrc),
    "route.ts no longer distinguishes absent from empty, so guard 2 never sees the case it exists for"
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Mutations. Each entry reintroduces exactly one shipped defect.
// ═════════════════════════════════════════════════════════════════════════════

type Mutation = { id: string; file: string; from: string; to: string; catches: string };

const MUTATIONS: Mutation[] = [
  {
    id: "d1-closing-para",
    file: SECTION_FILE,
    from: 'className="max-w-3xl text-[12px] leading-relaxed text-slate-600"',
    to: 'className="max-w-3xl text-[12px] leading-relaxed text-slate-400"',
    catches: "A: the closing paragraph back to 2.47:1",
  },
  {
    id: "d1-delete-icon",
    file: SECTION_FILE,
    from: 'justify-center rounded text-slate-500 transition-colors hover:text-red-700"',
    to: 'justify-center rounded text-slate-300 transition-colors hover:text-red-500"',
    catches: "A: the row delete icon back to 1.48:1",
  },
  {
    id: "d1-alias-x",
    file: SECTION_FILE,
    from: 'justify-center rounded text-[#1f54cf] transition-colors hover:text-red-700"',
    to: 'justify-center rounded text-[#2f66e5]/60 transition-colors hover:text-red-500"',
    catches: "A: the alias remove button back to 2.34:1",
  },
  {
    id: "d1-toggle",
    file: SECTION_FILE,
    from: 'on ? "bg-[#2f66e5]" : "bg-slate-500"',
    to: 'on ? "bg-[#2f66e5]" : "bg-slate-200"',
    catches: "A: the OFF switch back to 1.23:1 as a UI component",
  },
  {
    id: "d1-inactive-row",
    file: SECTION_FILE,
    from: 'p.active ? "" : "bg-slate-50"',
    to: 'p.active ? "" : "opacity-55"',
    catches: "A: the whole inactive row faded back under the floor",
  },
  {
    id: "d1-back-link",
    file: PAGE_FILE,
    from: 'text-[13px] font-medium text-slate-600 transition-colors',
    to: 'text-[13px] font-medium text-slate-500 transition-colors',
    catches: "A: the back link back to 4.48:1",
  },
  {
    // Anchored on `transition-all`, which is inputCls's. There are two
    // placeholder colours on this screen now and a patch matching both would
    // report NOT APPLICABLE and silently stop testing anything.
    id: "d1-placeholder",
    file: SECTION_FILE,
    from: "transition-all placeholder:text-slate-500",
    to: "transition-all placeholder:text-slate-400",
    catches: "A: the Add-someone form placeholders back to 2.63:1",
  },
  {
    id: "d1-auto-tag",
    file: SECTION_FILE,
    from: '"ml-1.5 text-[10px] uppercase tracking-wide text-slate-600"',
    to: '"ml-1.5 text-[10px] uppercase tracking-wide text-slate-400"',
    catches: "A: the auto tag on the implicit alias chip back to 2.40:1",
  },
  {
    id: "d2-banner-words",
    file: FLEETVIEW_FILE,
    from: "The staff registry could not be read",
    to: "This sweep did not finish",
    catches: "B: the registry banner starts calling itself a sweep failure again",
  },
  {
    id: "d4-register-button",
    file: SECTION_FILE,
    from: "                Registering somebody will not reduce it.",
    to: "                <button onClick={() => startAdding(\"\", \"\", \"\")}>Register</button>",
    catches: "D: the unattributed pile offers a Register button again",
  },
  {
    id: "d1-hover-red",
    file: SECTION_FILE,
    from: 'justify-center rounded text-slate-500 transition-colors hover:text-red-700"',
    to: 'justify-center rounded text-slate-500 transition-colors hover:text-red-500"',
    catches: "A: a banned colour returning by the variant door the check used to miss",
  },
  {
    id: "d2-registry-fault",
    file: READ_FILE,
    // Re-anchored 13 Aug 2026. The previous anchor ended at a comment reading
    // "// No source stores it.", which the read.ts rewrite that removed retraction
    // moved, and the runner reported NOT APPLICABLE (patch site matched 0 times) -
    // i.e. section B's registryFault assertions had quietly stopped being
    // falsifiable. That is the failure this whole mutation table exists to catch,
    // so it is worth saying that it caught it on its own file. This anchor points
    // at loadFleet's return, which is the one section B drives; the identical line
    // in loadPerson is what makes the trailing comment part of the patch.
    from: "registryFault: registryFaultLine(reg.fault),\n        // The clients that fall outside every figure above",
    to: "registryFault: null,\n        // The clients that fall outside every figure above",
    catches: "B: the registry reason stops reaching the view",
  },
  {
    id: "d3-off-board-row",
    file: READ_FILE,
    // Re-anchored 13 Aug 2026, same reason as d2 above: the filter this patched is
    // gone from read.ts and the drop is now a branch inside the row loop, which
    // also counts an unknown address on the way past. Disabling the branch is the
    // same defect - the off-board row is drawn again and its captured_at goes back
    // into the minimum the whole board is dated from.
    from: "if (registryDecidesTheBoard && !registry.has(email)) {",
    to: "if (false && registryDecidesTheBoard && !registry.has(email)) {",
    catches: "C: the off-board row returns, and freezes the clock with it",
  },
  {
    // THIS PATCH WAS WRONG THE FIRST TIME AND THE HARNESS SAID SO, which is the
    // only reason it is right now. It replaced the lookup line alone, leaving the
    // early return above it in place - so the mutant behaved identically, ran
    // GREEN, and reported an assertion that could not fail. The reversal has to
    // remove the guard as well, because the guard IS the fix.
    id: "d4-gid-fallback",
    file: PEOPLE_FILE,
    from: `    if (!email) {
      rowsSeen++;
      openTasks += Number.isFinite(row.openTasks) ? Math.max(0, Math.trunc(row.openTasks)) : 0;
      const gid = row.gid?.trim() || null;
      const name = row.name?.trim() || null;
      if (gid) containsNamedAccount = true;
      sampleGid ??= gid;
      sampleName ??= name;
      continue;
    }
    const lookup = resolver.byEmail(email);`,
    to: "    const lookup = email ? resolver.byEmail(email) : resolver.byAsanaGid(row.gid);",
    catches: "D: the null-assignee bucket resolved by its stamped gid again",
  },

  // ── the six defects this round closed ──────────────────────────────────────

  {
    // The Anna/Ananya defect itself, in the one function the module exists for.
    // Pasted into people.ts, every proof in this project used to stay green.
    id: "d1-first-name-fallback",
    file: PEOPLE_FILE,
    from: `      const bucket = byAlias.get(key);
      if (!bucket || bucket.length === 0) {
        return { status: "unresolved", reason: "unknown_sheet_name", query };
      }`,
    to: `      let bucket = byAlias.get(key);
      if (!bucket || bucket.length === 0) {
        const first = key.split(" ")[0];
        const near = [...byAlias.entries()].filter(([a, b]) => b.length === 1 && a.split(" ")[0] === first);
        if (near.length === 1) bucket = near[0][1];
      }
      if (!bucket || bucket.length === 0) {
        return { status: "unresolved", reason: "unknown_sheet_name", query };
      }`,
    catches: 'E: a first-name fallback, so "Anna Smith" resolves to ananya@hiddengem.media again',
  },
  {
    id: "d2-alias-placeholder",
    file: SECTION_FILE,
    from: "transition-colors placeholder:text-slate-500 focus:border-[#2f66e5]",
    to: "transition-colors focus:border-[#2f66e5]",
    catches: 'A6: the "+ sheet name" placeholder back to preflight\'s 3.41:1, carrying no token to find',
  },
  {
    id: "d3-inactive-row-bg",
    file: SECTION_FILE,
    from: 'p.active ? "" : "bg-slate-50"',
    to: 'p.active ? "" : "bg-slate-100"',
    catches: "A2: one token darker, and an inactive row's email drops under the floor",
  },
  {
    id: "d4-fleet-size-gate",
    file: READ_FILE,
    from: "const registryDecidesTheBoard = reg.fault === null && registry.size > 0;",
    to: "const registryDecidesTheBoard = reg.fault === null;",
    catches: "C: an empty registry empties the whole board and renders AwaitingSweep",
  },
  {
    id: "d4-others-gate",
    file: READ_FILE,
    from: 'const gated = registry.size > 0 ? rows.filter((r) => registry.has(str(r.person_email)?.toLowerCase() ?? "")) : rows;',
    to: "const gated = rows;",
    catches: "C: the rebalancing card offers an off-board colleague again",
  },
  {
    id: "d4-others-empty-registry",
    file: READ_FILE,
    from: 'const gated = registry.size > 0 ? rows.filter((r) => registry.has(str(r.person_email)?.toLowerCase() ?? "")) : rows;',
    to: 'const gated = rows.filter((r) => registry.has(str(r.person_email)?.toLowerCase() ?? ""));',
    catches: "C: the same card empties itself when the registry reads back with nobody in it",
  },
  {
    id: "d5-list-returns-empty",
    file: PEOPLE_FILE,
    from: 'if (error) throw new Error(`Could not read capacity_people: ${error.message}`);',
    to: "if (error) return [];",
    catches: 'F: an unreadable registry answers [] and the screen says "No one is registered"',
  },
  {
    id: "d5-alias-collision",
    file: PEOPLE_FILE,
    from: "    if (owner) {\n      throw new Error(",
    to: '    if (owner && owner.email === "\\0never") {\n      throw new Error(',
    catches: "F2: a second row takes a claimed sheet name and every lookup for it dies ambiguous",
  },
  {
    id: "d6-toggle-size",
    file: SECTION_FILE,
    from: "h-[24px] w-[40px] rounded-full p-[4px]",
    to: "h-[22px] w-[38px] rounded-full p-[3px]",
    catches: "A7: the Board/Active switch back to 22px, under SC 2.5.8's 24px",
  },
  {
    id: "d6-alias-x-size",
    file: SECTION_FILE,
    from: 'className="inline-flex h-6 w-6 items-center justify-center rounded text-[#1f54cf]',
    to: 'className="text-[#1f54cf]',
    catches: "A7: the alias remove button back to an 11x11 target",
  },
  {
    id: "d6-delete-size",
    file: SECTION_FILE,
    from: 'className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-slate-500',
    to: 'className="text-slate-500',
    catches: "A7: the row delete button back to a 14x14 target",
  },

  // ── the second screen, inside the same scope ───────────────────────────────

  {
    id: "d7-client-map-colour",
    file: CLIENT_MAP_FILE,
    from: '<div className="text-[11.5px] text-slate-600">{label}</div>',
    to: '<div className="text-[11.5px] text-slate-500">{label}</div>',
    catches: "A8: a colour on the client-map screen that fails on one of the surfaces that screen paints",
  },
  {
    id: "d7-client-map-target",
    file: CLIENT_MAP_FILE,
    from: 'className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-slate-600',
    to: 'className="ml-auto text-slate-600',
    catches: "A7: the Unmap button on the client-map screen back to a 12x12 target",
  },
  {
    id: "d7-client-map-unknown-bg",
    file: CLIENT_MAP_FILE,
    from: 'warn ? "border-amber-200 bg-amber-50" : "border-[rgba(211,223,244,0.92)] bg-white"',
    to: 'warn ? "border-amber-200 bg-amber-100" : "border-[rgba(211,223,244,0.92)] bg-white"',
    catches: "A1: a background nothing in this proof has ever measured against, on the new screen",
  },
  {
    id: "f3-guard2-blanks-aliases",
    file: PEOPLE_FILE,
    from: `  const aliases =
    input.sheetAliases === undefined
      ? (current?.sheetAliases ?? [])
      : [...new Set(input.sheetAliases.map(normalizeName).filter(Boolean))];`,
    to: `  const aliases = [...new Set((input.sheetAliases ?? []).map(normalizeName).filter(Boolean))];`,
    catches:
      "F3: guard 2 of the two the docstring names. A save that does not mention aliases empties them and answers 200, and 00086's seed is on-conflict-do-nothing so nothing brings them back",
  },
  {
    id: "f3-guard2-over-corrects",
    file: PEOPLE_FILE,
    from: `    input.sheetAliases === undefined
      ? (current?.sheetAliases ?? [])`,
    to: `    input.sheetAliases === undefined || input.sheetAliases.length === 0
      ? (current?.sheetAliases ?? [])`,
    catches:
      "F3: the over-correction in the other direction - absent and empty flattened the other way, so the alias column can never be cleared and the screen's remove button silently does nothing",
  },
  {
    id: "f3-guard2-blanks-board-flag",
    file: PEOPLE_FILE,
    from: `  const onCapacityBoard =
    input.onCapacityBoard === undefined
      ? (current?.onCapacityBoard ?? false)
      : input.onCapacityBoard === true;`,
    to: `  const onCapacityBoard = input.onCapacityBoard === true;`,
    catches:
      "F3: any save that does not mention the board flag takes that person off the capacity board, which is this round's one-click destruction from a second direction",
  },
  {
    id: "f3-alias-write-ignored",
    file: PEOPLE_FILE,
    from: "      sheet_aliases: aliases,",
    to: "      sheet_aliases: current?.sheetAliases ?? [],",
    catches:
      "F3: the alias column stops taking what the caller asked for, so the screen's + box and its remove button both answer 200 and change nothing",
  },
  {
    id: "f3-route-flattens-absent-aliases",
    file: ROUTE_FILE,
    from: 'sheetAliases: has("sheetAliases") ? (rawAliases as string[]) : undefined,',
    to: "sheetAliases: (rawAliases ?? []) as string[],",
    catches: "F3: the route stops distinguishing absent from empty, so guard 2 never sees the case it exists for",
  },
];

async function runAll(): Promise<void> {
  sectionA();
  await sectionB();
  await sectionC();
  await sectionD();
  await sectionE();
  await sectionF();
  if (SERVER) await SERVER.close();
}

async function main(): Promise<void> {
  const mutateArg = process.argv.find((a) => a.startsWith("--mutate="));

  if (!mutateArg) {
    await runAll();
    console.log(
      `\n${failures.length === 0 ? "GREEN" : "RED"}  ${passed} passed, ${failures.length} failed`
    );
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
    // try/finally AND a process guard: a mutation left on disk is worse than no
    // mutation testing at all.
    // Registered in a set that the two process-level handlers below drain, rather
    // than one handler pair per mutation: `once` per iteration leaks listeners and
    // Node starts warning at ten, which on a longer table would bury the result.
    const restore = () => writeFileSync(abs, original, "utf8");
    pendingRestores.add(restore);
    try {
      writeFileSync(abs, original.replace(m.from, m.to), "utf8");
      const child = spawnSync("npx", ["tsx", P("scripts/capacity-registry-proof.ts")], {
        cwd: ROOT,
        encoding: "utf8",
        env: process.env,
      });
      const out = `${child.stdout ?? ""}${child.stderr ?? ""}`;
      const red = child.status !== 0;
      console.log(`\n══ MUTANT ${m.id} - ${m.catches} ══`);
      const lines = out.split("\n").filter((l) => l.includes("FAIL") || l.startsWith("RED") || l.startsWith("GREEN") || l.trimStart().startsWith("- "));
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
