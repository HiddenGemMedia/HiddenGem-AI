// Screenshot harness for the capacity views: the REAL components, rendered with
// the REAL stylesheet, screenshotted beside the approved mockup at the matching
// route, at 1440x900 and at 390 wide.
//
//   npx tsx scripts/capacity-screenshots.ts --out=/some/dir
//
// Writes live-*.html and live-*.png (the shipped components under
// src/app/capacity/capacity.module.css), mock-*.png (the approved mockup at #/,
// #/nicole, #/nicole/paradise-pointe and #/me with the mock's role toggle set
// to the account manager), and manifest.json listing every (live, mockup) pair.
// Nothing here touches the database, Asana or the network: every view is fed a
// fixture shaped like the six people in the mockup.
//
// Five pairs: the fleet, Nicole's week as management sees it, her own week, her
// Paradise Pointe drill-down and her week with the Tasks pane showing. The
// drill-down is PersonView with `drill`, composed the way [client]/page.tsx
// composes it, because that IS the live client page: ClientTasks on its own is
// a pane, not a route. Every view is rendered with jarvis: true so the docked
// panel, the rail's height budget and the trend's shrink under it are in the
// shot. The Tasks pane cannot be pressed in static markup, so that variant
// flips the two .worklist [hidden] attributes in the HTML after rendering and
// presses the mockup's own tab through the host page.
//
// -- WHY THIS EXISTS, AND WHAT IT IS NOT -------------------------------------
// scripts/capacity-views-proof.ts renders the same components and asserts the
// SENTENCES on them. Its header is explicit about the one thing it cannot see:
// "Class names render as their own keys, so this file proves which class was
// asked for and never what that class looks like. Layout, colour and contrast
// are not testable here and are not claimed." This file is the missing half.
// The identity-key trick is turned to advantage: because every className is
// rendered as its own key, inlining the raw module text into a <style> makes the
// selectors match, and the page paints exactly as the route does. It asserts
// nothing. It produces pictures for a person to compare.
//
// -- THE MECHANISM IS THE PROOF'S, COPIED NOT SHARED -------------------------
// installComponentHooks() below is the proof file's, verbatim in effect: three
// hooks on Node's CJS loader (the "@/" alias, a CSS-module stand-in whose keys
// are their own class names, a plain <a> for next/link, plus a no-op next/cache
// for the self-report action). It is copied rather than imported because the
// proof is a test with exit codes and a PostgREST stand-in, and importing it
// would run all of that. The proof file is not modified.
//
// -- HEADLESS CHROME CLAMPS THE WINDOW TO 500px ------------------------------
// --window-size=390,N does not produce a 390px viewport; Chrome widens it to
// 500. So the 390 renders go through a host page holding an
// <iframe width=390 height=2600>, shot at 500x2600 with
// --allow-file-access-from-files (file:// pages cannot frame file:// pages
// without it), and the PNG is cropped to 390 with Python PIL afterwards.
//
// -- AND ON THIS MACHINE IT DOES NOT EXIT ------------------------------------
// Measured 5 Sep 2026, Chrome at /Applications: --headless=new --screenshot
// writes the PNG within about two seconds, logs "N bytes written to file", and
// then the browser process never terminates (45s alarm, three variants: with
// and without --virtual-time-budget, direct and through the iframe host). A
// spawnSync on it blocks forever. So Chrome is spawned detached, watched for
// that log line or a PNG whose size has stopped changing, and then its process
// group is killed. The screenshot is complete by then; only the shutdown is not.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Module from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
// TYPE ONLY: erased before installComponentHooks() runs, so no CSS module is
// resolved by these lines. Same reason the proof file gives.
import type { ClientRow, FleetSnapshot, PersonWeek } from "../src/components/capacity/model";
import type {
  ClientTask,
  ClientTasksRead,
  LateShareSeries,
  PersonTask,
  PersonTasksRead,
} from "../src/components/capacity/read";

const REPO = join(__dirname, "..");
const CSS_PATH = join(REPO, "src", "app", "capacity", "capacity.module.css");
const MOCKUP = "/Users/Leshan/Desktop/Projects/am-capacity-dashboard/capacity-dashboard.html";
const CHROME =
  process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ---------------------------------------------------------------------------
// Arguments. --out=<dir> is where everything lands; the default is under the OS
// temp dir so a bare run never writes into the repo.
// ---------------------------------------------------------------------------

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const OUT = arg("out") ?? join(tmpdir(), "capacity-screenshots");
/** Height of the 390-wide iframe. The pages stack at that width and scroll
 *  the document, so this is the whole page height that gets captured. */
const TALL = Number(arg("tall") ?? 2600);
const SKIP_MOCKUP = process.argv.includes("--no-mockup");

// ---------------------------------------------------------------------------
// 1. The loader hooks, from capacity-views-proof.ts.
// ---------------------------------------------------------------------------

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
    if (request === "next/cache") return { __esModule: true, revalidatePath: () => {} };
    const rewritten = request.startsWith("@/") ? join(REPO, "src", request.slice(2)) : request;
    return origLoad.call(this, rewritten, parent, isMain);
  };
}

// ---------------------------------------------------------------------------
// 2. Fixtures. The six people of the approved mockup (capacity-dashboard.html,
//    the PEOPLE array), with the same loads, ceilings and late counts, so the
//    bands come out as the mockup draws them: Nicole and Makenna over,
//    Charlotte stretched, Alicia, Anna and Chiara healthy. Checked against
//    model.ts::bandOf with CAPACITY_THRESHOLDS: Charlotte 43/45 = 0.956 is past
//    the 0.92 stretched line and her 21% late share is past the 15% healthy
//    line; Alicia 38/42 = 0.905 and 11% late is inside both.
//
//    One thing is NOT live-shaped, on purpose: on the live board load equals
//    open tasks (the 25 Aug 2026 call recorded in FleetView's explainer), while
//    the mockup's load and open differ. The mockup's numbers are kept because
//    this is a visual comparison against that mockup, not a data audit.
// ---------------------------------------------------------------------------

const NOW = new Date();
const READ_AT = new Date(NOW.getTime() - 6 * 60_000).toISOString(); // "Read 6 minutes ago"

function isoDaysFromNow(n: number): string {
  return new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

/** The Monday of the week containing `iso`, as an ISO date. */
function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

const WEEK = mondayOf(isoDaysFromNow(0));

function weeksBack(n: number): string {
  const d = new Date(`${WEEK}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 7 * n);
  return d.toISOString().slice(0, 10);
}

type PersonSeed = {
  name: string;
  clients: number;
  load: number;
  ceiling: number;
  late: number;
  dated: number;
  open: number;
  weeks: number;
  said: PersonWeek["selfReport"];
};

const SEEDS: PersonSeed[] = [
  { name: "Nicole", clients: 7, load: 32, ceiling: 25, late: 22, dated: 34, open: 43, weeks: 9, said: "underwater" },
  { name: "Makenna", clients: 7, load: 43, ceiling: 37, late: 15, dated: 39, open: 45, weeks: 9, said: "underwater" },
  { name: "Charlotte", clients: 11, load: 43, ceiling: 45, late: 11, dated: 53, open: 58, weeks: 9, said: "about_right" },
  { name: "Alicia", clients: 9, load: 38, ceiling: 42, late: 8, dated: 76, open: 87, weeks: 9, said: "underwater" },
  { name: "Anna", clients: 4, load: 11, ceiling: 38, late: 4, dated: 47, open: 59, weeks: 8, said: "room" },
  { name: "Chiara", clients: 2, load: 6, ceiling: 36, late: 2, dated: 46, open: 48, weeks: 8, said: null },
];

function personOf(sd: PersonSeed): PersonWeek {
  const slug = sd.name.toLowerCase();
  return {
    slug,
    email: `${slug}@hiddengem.media`,
    name: sd.name,
    title: "Account manager",
    clients: sd.clients,
    clientsOffSheet: 0,
    load: sd.load,
    ceiling: sd.ceiling,
    ceilingProvenance: "own",
    ceilingConfidence: sd.weeks >= 9 ? "medium" : "low",
    ceilingWeeks: sd.weeks,
    open: sd.open,
    dated: sd.dated,
    overdue: sd.late,
    weightMode: "proxy",
    selfReport: sd.said,
  };
}

const PEOPLE: PersonWeek[] = SEEDS.map(personOf);
const NICOLE = PEOPLE[0];

/** [name, weight, open, overdue, services]. Weights sum to each person's load,
 *  as the mockup's BOOKS do, so the book's total reconciles with the bar. */
type BookSeed = [string, number, number, number, string[]];

const BOOK_SEEDS: Record<string, BookSeed[]> = {
  nicole: [
    ["Paradise Pointe", 7, 9, 5, ["pms", "ghl", "meta", "email"]],
    ["Stay Saluda", 6, 8, 4, ["pms", "meta", "email"]],
    ["Treetop", 5, 7, 4, ["pms", "ghl"]],
    ["Cohost", 5, 7, 3, ["pms", "meta"]],
    ["Wanderin' Star Farms", 4, 5, 3, ["pms", "website"]],
    ["Harbor & Pine", 3, 4, 2, ["pms"]],
    ["Willow Creek", 2, 3, 1, ["pms"]],
  ],
  makenna: [
    ["GVR Woodland Cabins", 9, 9, 4, ["pms", "ghl", "meta", "email"]],
    ["Treetop", 8, 8, 3, ["pms", "ghl", "meta"]],
    ["Blue Ridge Retreats", 7, 7, 3, ["pms", "meta"]],
    ["Cohost", 6, 6, 2, ["pms", "ghl"]],
    ["Summit Cabins", 5, 6, 1, ["pms"]],
    ["Stay Saluda", 4, 5, 1, ["pms", "email"]],
    ["Lakehouse Collective", 4, 4, 1, ["pms"]],
  ],
  charlotte: [
    ["Paradise Pointe", 6, 8, 2, ["pms", "ghl", "meta"]],
    ["GVR Woodland Cabins", 5, 7, 2, ["pms", "meta"]],
    ["Treetop", 5, 6, 1, ["pms", "ghl"]],
    ["Cohost", 4, 6, 1, ["pms"]],
    ["Apple Mountain", 4, 5, 1, ["pms", "email"]],
    ["Summit Cabins", 4, 5, 1, ["pms"]],
    ["Blue Ridge Retreats", 4, 5, 1, ["pms", "meta"]],
    ["Harbor & Pine", 3, 5, 1, ["pms"]],
    ["Willow Creek", 3, 4, 1, ["pms"]],
    ["Lakehouse Collective", 3, 4, 0, ["pms"]],
    ["Stay Saluda", 2, 3, 0, ["pms"]],
  ],
  alicia: [
    ["Cohost", 7, 15, 2, ["pms", "ghl", "meta", "email"]],
    ["Stay Saluda", 6, 13, 1, ["pms", "ghl", "meta"]],
    ["Treetop", 5, 11, 1, ["pms", "ghl"]],
    ["Summit Cabins", 4, 10, 1, ["pms", "meta"]],
    ["Blue Ridge Retreats", 4, 10, 1, ["pms"]],
    ["Harbor & Pine", 4, 9, 1, ["pms", "email"]],
    ["Willow Creek", 3, 7, 1, ["pms"]],
    ["Apple Mountain", 3, 7, 0, ["pms"]],
    ["Lakehouse Collective", 2, 5, 0, ["pms"]],
  ],
  anna: [
    ["Paradise Pointe", 4, 22, 2, ["pms", "ghl", "meta"]],
    ["Cohost", 3, 16, 1, ["pms", "meta"]],
    ["Willow Creek", 2, 11, 1, ["pms"]],
    ["Harbor & Pine", 2, 10, 0, ["pms"]],
  ],
  chiara: [
    ["Treetop", 4, 32, 2, ["pms", "ghl", "meta"]],
    ["Stay Saluda", 2, 16, 0, ["pms", "email"]],
  ],
};

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function bookOf(slug: string): ClientRow[] {
  return (BOOK_SEEDS[slug] ?? []).map(([name, weight, open, overdue, services]) => ({
    // The id is the client's own slug, so clientSlug(id) yields it unchanged
    // and the row hrefs read /capacity/nicole/paradise-pointe, as the mockup's do.
    id: slugify(name),
    name,
    weight,
    open,
    overdue,
    services,
    onSheet: true,
    stale: false,
    superseded: false,
    remapped: false,
    confirmedAt: READ_AT,
  }));
}

const BOOKS: Record<string, ClientRow[]> = Object.fromEntries(
  PEOPLE.map((p) => [p.slug, bookOf(p.slug)])
);

/** A fixture that does not hold what a render needs is a broken fixture, not an
 *  empty page. Typed never so the value it stands in for is definite. */
function missingFixture(what: string): never {
  throw new Error(what);
}

/** The row the client drill-down renders, looked up in the book the way
 *  [client]/page.tsx looks it up, so the harness composes the same tree the
 *  route does. */
const PARADISE: ClientRow =
  BOOKS.nicole.find((c) => c.id === "paradise-pointe") ?? missingFixture("the Nicole fixture has no paradise-pointe row");

const FLEET: FleetSnapshot = {
  weekStart: WEEK,
  readAt: READ_AT,
  truncated: false,
  sweepStale: null,
  registryFault: null,
  // The mockup's "Unassigned clients 2" tile. The live tile is "Clients not
  // counted" and splits the reasons.
  unassignedClients: { total: 2, blankOwner: 2, unresolvedOwner: 0, ownerOffBoard: 0, countedAt: READ_AT },
  withheld: null,
  people: PEOPLE,
  books: BOOKS,
};

function series(shares: number[]): LateShareSeries {
  return {
    points: shares.map((share, i) => ({ weekStart: weeksBack(shares.length - 1 - i), share })),
    fault: null,
  };
}

/** The fleet trend the mockup draws: 14% eight weeks ago to 21% now. */
const FLEET_SERIES = series([0.14, 0.12, 0.16, 0.17, 0.19, 0.2, 0.21, 0.21]);
/** Nicole's: climbing steadily to 65%. */
const NICOLE_SERIES = series([0.3, 0.34, 0.4, 0.46, 0.5, 0.56, 0.61, 0.65]);

type TaskSeed = {
  name: string;
  /** Days from today; null for undated. */
  d: number | null;
  kind: ClientTask["kind"];
  est: number | null;
  /** Days since Asana last saw an edit; null when unknown. */
  touched: number | null;
  client: string;
};

/** Nicole's Paradise Pointe work: three overdue (one untouched for three
 *  weeks), one due today, two this week, one later, two undated; five with an
 *  estimate, four without. The titles are the mockup's TASKS entries where it
 *  has them for this client. */
const PARADISE_TASKS: TaskSeed[] = [
  { name: "Reply to the August reporting questions", d: -11, kind: "overdue", est: 30, touched: 21, client: "Paradise Pointe" },
  { name: "Rebuild the abandoned booking email", d: -8, kind: "overdue", est: 90, touched: 2, client: "Paradise Pointe" },
  { name: "Approve September social calendar", d: -6, kind: "overdue", est: null, touched: null, client: "Paradise Pointe" },
  { name: "Quarterly review deck", d: 0, kind: "due_today", est: 120, touched: 1, client: "Paradise Pointe" },
  { name: "Publish the September newsletter", d: 1, kind: "due_soon", est: null, touched: 0, client: "Paradise Pointe" },
  { name: "Confirm the rate change with the PM", d: 4, kind: "due_soon", est: 15, touched: 3, client: "Paradise Pointe" },
  { name: "Collect testimonials for the new page", d: 9, kind: "due_later", est: 45, touched: 5, client: "Paradise Pointe" },
  { name: "Refresh the listing photos", d: null, kind: "no_due_date", est: null, touched: 12, client: "Paradise Pointe" },
  { name: "Send Monday Update", d: null, kind: "no_due_date", est: 10, touched: 4, client: "Paradise Pointe" },
];

/** The rest of Nicole's week, for the person page's Tasks pane. */
const OTHER_TASKS: TaskSeed[] = [
  { name: "Rebuild the abandoned booking email", d: -8, kind: "overdue", est: 60, touched: 9, client: "Stay Saluda" },
  { name: "Approve September social calendar", d: -6, kind: "overdue", est: 20, touched: 1, client: "Treetop" },
  { name: "Chase the missing owner photos", d: -3, kind: "overdue", est: null, touched: 14, client: "Cohost" },
  { name: "Send Monday Update", d: 2, kind: "due_soon", est: 10, touched: 0, client: "Stay Saluda" },
  { name: "Send Monday Update", d: 2, kind: "due_soon", est: 10, touched: 0, client: "Treetop" },
  { name: "Onboarding call follow up", d: 12, kind: "due_later", est: 30, touched: 6, client: "Willow Creek" },
];

function taskOf(sd: TaskSeed, i: number, prefix: string): ClientTask {
  // The harness seeds a calendar kind; the late flag and the tab follow it the way
  // read.ts's bucketOf would for a task whose first-seen date is its current one.
  const late = sd.kind === "overdue";
  return {
    gid: `${prefix}${i + 1}`,
    name: sd.name,
    due: sd.d === null ? null : isoDaysFromNow(sd.d),
    kind: sd.kind,
    late,
    firstDue: null,
    bucket: late
      ? "late"
      : sd.kind === "due_today"
        ? "today"
        : sd.kind === "due_soon"
          ? "this_week"
          : sd.kind === "due_later"
            ? "later"
            : "undated",
    estimatedMinutes: sd.est,
    url: `https://app.asana.com/0/1200000000000000/${prefix}${i + 1}`,
    modifiedAt: sd.touched === null ? null : new Date(NOW.getTime() - sd.touched * 86_400_000).toISOString(),
  };
}

const CLIENT_READ: ClientTasksRead = {
  tasks: PARADISE_TASKS.map((t, i) => taskOf(t, i, "pp")),
  boards: ["Paradise Pointe - Management"],
  fault: null,
};

const PERSON_READ: PersonTasksRead = {
  tasks: [...PARADISE_TASKS, ...OTHER_TASKS].map(
    (t, i): PersonTask => ({ ...taskOf(t, i, "nw"), sub: t.client })
  ),
  fault: null,
};

// ---------------------------------------------------------------------------
// 3. Rendering, wrapping, writing.
// ---------------------------------------------------------------------------

function html(title: string, inner: string, css: string): string {
  // Mirrors src/app/capacity/layout.tsx: .root owns the tokens and the page
  // paint, the skip link is the route's only one, and the view renders inside
  // <main id="capacity-main">. The body margin is what the platform's global
  // reset removes; without it the page would sit 8px in from the mockup.
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title><style>body{margin:0}</style><style>${css}</style></head>` +
    `<body><div class="root"><a href="#capacity-main" class="skip">Skip to capacity</a>` +
    `<main id="capacity-main">${inner}</main></div></body></html>`
  );
}

function hostPage(src: string, width: number, height: number, clickSelector: string | null): string {
  // The host that frames a page at a width headless Chrome will not give a
  // top-level window. `clickSelector`, when set, is pressed inside the frame
  // after it loads: the mockup's role toggle is a mock-only control and the
  // only way to reach its account-manager treatment.
  const click = clickSelector
    ? `<script>document.getElementById("f").addEventListener("load",function(){` +
      `try{var b=this.contentDocument.querySelector(${JSON.stringify(clickSelector)});` +
      `if(b)b.click();}catch(e){document.title="click failed: "+e}});</script>`
    : "";
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>html,body{margin:0;padding:0;background:#fff}iframe{display:block;border:0}</style></head>` +
    `<body><iframe id="f" src="${src}" width="${width}" height="${height}"></iframe>${click}</body></html>`
  );
}

type Shot = { view: string; width: number; livePath: string; mockupPath: string };
const shots: Shot[] = [];
const renderErrors: string[] = [];

function run(cmd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  return { ok: r.status === 0, out };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long to wait for the PNG before giving up on one shot. */
const SHOT_TIMEOUT_MS = 40_000;

let shotNo = 0;

async function chrome(url: string, png: string, w: number, h: number, extra: string[] = []): Promise<void> {
  shotNo += 1;
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--no-first-run",
    "--disable-extensions",
    // A fresh profile per shot: a profile still locked by a browser that has not
    // exited would otherwise hand the next launch to that browser.
    `--user-data-dir=${join(OUT, ".chrome-profile", String(shotNo))}`,
    `--window-size=${w},${h}`,
    "--virtual-time-budget=4000",
    `--screenshot=${png}`,
    ...extra,
    url,
  ];
  const child = spawn(CHROME, args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout?.on("data", (d) => (log += String(d)));
  child.stderr?.on("data", (d) => (log += String(d)));
  let exited = false;
  child.on("exit", () => (exited = true));

  const deadline = Date.now() + SHOT_TIMEOUT_MS;
  let lastSize = -1;
  let stable = 0;
  while (Date.now() < deadline && !exited) {
    await sleep(250);
    if (/bytes written to file/.test(log)) {
      // Chrome has closed the file. One more beat so the write is flushed.
      await sleep(250);
      break;
    }
    if (existsSync(png)) {
      const size = statSync(png).size;
      if (size > 0 && size === lastSize) {
        stable += 1;
        if (stable >= 3) break;
      } else {
        stable = 0;
        lastSize = size;
      }
    }
  }
  if (!exited && child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
  if (!existsSync(png)) {
    renderErrors.push(`chrome wrote no screenshot for ${url} -> ${png}: ${log.trim() || "(no output)"}`);
  }
}

/** Crop a PNG to its left `width` pixels, in place. */
function cropTo(png: string, width: number): void {
  const r = run("python3", [
    "-c",
    `from PIL import Image\nim=Image.open(${JSON.stringify(png)})\nim.crop((0,0,${width},im.height)).save(${JSON.stringify(png)})\nprint(im.height)`,
  ]);
  if (!r.ok) renderErrors.push(`PIL crop failed for ${png}: ${r.out}`);
}

/** Shoot `url` at 1440x900 and at 390 wide (through the iframe host). */
async function shootBoth(
  name: string,
  url: string,
  clickSelector: string | null = null
): Promise<{ wide: string; narrow: string }> {
  const wide = join(OUT, `${name}-1440.png`);
  const narrow = join(OUT, `${name}-390.png`);
  if (clickSelector) {
    // Even the wide shot goes through a host when a click is needed.
    const host = join(OUT, `host-${name}-1440.html`);
    writeFileSync(host, hostPage(url, 1440, 900, clickSelector));
    await chrome(`file://${host}`, wide, 1440, 900, ["--allow-file-access-from-files"]);
  } else {
    await chrome(url, wide, 1440, 900);
  }
  const host = join(OUT, `host-${name}-390.html`);
  writeFileSync(host, hostPage(url, 390, TALL, clickSelector));
  await chrome(`file://${host}`, narrow, 500, TALL, ["--allow-file-access-from-files"]);
  if (existsSync(narrow)) cropTo(narrow, 390);
  console.log(`shot ${name}: ${wide} ${narrow}`);
  return { wide, narrow };
}

async function main(): Promise<void> {
  installComponentHooks();
  mkdirSync(OUT, { recursive: true });
  // Never called during a render; set so nothing downstream trips on a missing
  // variable while it merely constructs.
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:1";
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= "unused-by-this-harness";

  if (!existsSync(CHROME)) {
    console.error(`Chrome not found at ${CHROME}; set CHROME=<path>`);
    process.exit(1);
  }

  const css = readFileSync(CSS_PATH, "utf8");

  const FleetView = (await import("../src/components/capacity/FleetView")).default;
  const PersonView = (await import("../src/components/capacity/PersonView")).default;
  const ClientTasks = (await import("../src/components/capacity/ClientTasks")).default;

  type Live = {
    name: string;
    view: string;
    title: string;
    el: () => React.ReactElement;
    mock: string;
    /** A mock-only control to press inside the mockup's frame after it loads. */
    click?: string;
    /** A rewrite of the rendered markup before it is written, for the one state
     *  static markup cannot reach by itself (the Tasks pane showing). */
    post?: (markup: string) => string;
  };

  /** Management's view of Nicole's week, the prop bag three of the five pairs
   *  share. `jarvis: true` on every one, because the route passes it for any
   *  viewer canUseJarvis clears and the docked panel changes the right-hand
   *  column's layout. */
  const nicoleAsLead = {
    person: NICOLE,
    clients: BOOKS.nicole,
    others: PEOPLE.slice(1),
    weekStart: WEEK,
    readAt: READ_AT,
    truncated: false,
    registryFault: null,
    series: NICOLE_SERIES,
    tasks: PERSON_READ,
    isManagement: true,
    viewerEmail: "leshan@hiddengem.media",
    jarvis: true,
  };

  const LIVE: Live[] = [
    {
      name: "live-fleet",
      view: "fleet (management)",
      title: "Capacity",
      el: () => React.createElement(FleetView, { snapshot: FLEET, series: FLEET_SERIES, jarvis: true }),
      mock: `${MOCKUP}#/`,
    },
    {
      name: "live-person-lead",
      view: "person (management viewer, Nicole)",
      title: "Nicole",
      el: () => React.createElement(PersonView, nicoleAsLead),
      mock: `${MOCKUP}#/nicole`,
    },
    {
      name: "live-person-own",
      view: "person (own week, Nicole as viewer)",
      title: "My week",
      el: () =>
        React.createElement(PersonView, {
          ...nicoleAsLead,
          // read.ts returns an empty `others` for a non-management viewer.
          others: [],
          isManagement: false,
          viewerEmail: NICOLE.email,
        }),
      // The mock's own-week treatment is behind its role toggle, which is a
      // mock-only control: the host page presses "Nicole" after load, and the
      // mock then routes itself to #/me.
      mock: `${MOCKUP}#/`,
      click: '.seg [data-role="am"]',
    },
    {
      name: "live-client-lead",
      view: "client (management, Nicole / Paradise Pointe)",
      title: "Paradise Pointe",
      // The live client route is the person page with the book pane swapped for
      // one client, so that is what is rendered: the same PersonView, with the
      // drill [client]/page.tsx builds from the authorised book row.
      el: () =>
        React.createElement(PersonView, {
          ...nicoleAsLead,
          drill: {
            clientName: PARADISE.name,
            node: React.createElement(ClientTasks, {
              read: CLIENT_READ,
              client: PARADISE,
              personName: NICOLE.name,
              personSlug: NICOLE.slug,
              readAt: READ_AT,
              ownWeek: false,
            }),
          },
        }),
      mock: `${MOCKUP}#/nicole/paradise-pointe`,
    },
    {
      name: "live-person-tasks",
      view: "person, Tasks pane showing (management viewer, Nicole)",
      title: "Nicole",
      el: () => React.createElement(PersonView, nicoleAsLead),
      // WorkTabs mounts both panes and hides one with [hidden]; a static render
      // cannot press the pill, so the two attributes are swapped in the markup.
      // The ids are React's useId output and are matched by suffix only.
      post: (m) =>
        m
          .replace(/id="([^"]*)-tasks" hidden=""/, 'id="$1-tasks"')
          .replace(/id="([^"]*)-book"/, 'id="$1-book" hidden=""'),
      mock: `${MOCKUP}#/nicole`,
      click: '.seg.tiny [data-tab="tasks"]',
    },
  ];

  for (const v of LIVE) {
    let markup: string;
    try {
      markup = renderToStaticMarkup(v.el());
    } catch (e) {
      renderErrors.push(`${v.name}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      continue;
    }
    if (v.post) markup = v.post(markup);
    const file = join(OUT, `${v.name}.html`);
    writeFileSync(file, html(v.title, markup, css));
    console.log(`wrote ${file} (${markup.length} chars of markup)`);

    const live = await shootBoth(v.name, `file://${file}`);
    const mockName = v.name.replace(/^live-/, "mock-");
    const mock = SKIP_MOCKUP
      ? { wide: "(skipped)", narrow: "(skipped)" }
      : await shootBoth(mockName, `file://${v.mock}`, v.click ?? null);

    shots.push({ view: v.view, width: 1440, livePath: live.wide, mockupPath: mock.wide });
    shots.push({ view: v.view, width: 390, livePath: live.narrow, mockupPath: mock.narrow });
  }

  const manifest = { out: OUT, week: WEEK, readAt: READ_AT, shots, renderErrors };
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest, null, 2));
  if (renderErrors.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`UNCAUGHT: ${err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
});
