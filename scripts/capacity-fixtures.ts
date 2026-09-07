// Shared fixtures and loader hooks for the two scripts that RENDER the capacity
// views outside Next: scripts/capacity-screenshots.ts (pictures beside the mockup)
// and scripts/capacity-layout-proof.ts (measured geometry at a matrix of viewports).
//
// Both used to carry their own copy of this, per the screenshot harness's header
// ("copied not shared"), because the views PROOF (capacity-views-proof.ts) is a test
// with exit codes and a PostgREST stand-in and importing it would run all of that.
// This file is neither: it exports data and two functions and runs nothing at load,
// so the two renderers can share one set of people, books and tasks and a change to
// a fixture cannot leave the pictures and the measurements disagreeing about what
// was rendered. capacity-views-proof.ts is NOT modified and keeps its own copy.
//
// The people are the approved mockup's six (capacity-dashboard.html, the PEOPLE
// array), with the same loads, ceilings and late counts, so the bands come out as
// the mockup draws them.

import { join } from "node:path";
import Module from "node:module";
import React from "react";
// TYPE ONLY: erased before installComponentHooks() runs, so no CSS module is
// resolved by these lines.
import type { ClientRow, FleetSnapshot, PersonWeek } from "../src/components/capacity/model";
import type { ClientTask, ClientTasksRead, LateShareSeries, PersonTask, PersonTasksRead } from "../src/components/capacity/read";

export const REPO = join(__dirname, "..");
export const CSS_PATH = join(REPO, "src", "app", "capacity", "capacity.module.css");
export const MOCKUP = "/Users/Leshan/Desktop/Projects/am-capacity-dashboard/capacity-dashboard.html";
export const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ---------------------------------------------------------------------------
// The loader hooks, from capacity-views-proof.ts: the "@/" alias, a CSS-module
// stand-in whose keys are their own class names, a plain <a> for next/link, a
// no-op next/cache for the self-report action.
// ---------------------------------------------------------------------------

type LoaderInternals = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (mod: { exports: unknown }, filename: string) => void>;
};

export function installComponentHooks(): void {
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
// Fixtures.
// ---------------------------------------------------------------------------

export const NOW = new Date();
export const READ_AT = new Date(NOW.getTime() - 6 * 60_000).toISOString(); // "Read 6 minutes ago"

export function isoDaysFromNow(n: number): string {
  return new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

/** The Monday of the week containing `iso`, as an ISO date. */
function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

export const WEEK = mondayOf(isoDaysFromNow(0));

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

export const PEOPLE: PersonWeek[] = SEEDS.map(personOf);
export const NICOLE = PEOPLE[0];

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

export const BOOKS: Record<string, ClientRow[]> = Object.fromEntries(PEOPLE.map((p) => [p.slug, bookOf(p.slug)]));

function missingFixture(what: string): never {
  throw new Error(what);
}

export const PARADISE: ClientRow =
  BOOKS.nicole.find((c) => c.id === "paradise-pointe") ?? missingFixture("the Nicole fixture has no paradise-pointe row");

export const FLEET: FleetSnapshot = {
  weekStart: WEEK,
  readAt: READ_AT,
  truncated: false,
  sweepStale: null,
  registryFault: null,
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

export const FLEET_SERIES = series([0.14, 0.12, 0.16, 0.17, 0.19, 0.2, 0.21, 0.21]);
export const NICOLE_SERIES = series([0.3, 0.34, 0.4, 0.46, 0.5, 0.56, 0.61, 0.65]);

type TaskSeed = {
  name: string;
  d: number | null;
  kind: ClientTask["kind"];
  est: number | null;
  touched: number | null;
  client: string;
};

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

const OTHER_TASKS: TaskSeed[] = [
  { name: "Rebuild the abandoned booking email", d: -8, kind: "overdue", est: 60, touched: 9, client: "Stay Saluda" },
  { name: "Approve September social calendar", d: -6, kind: "overdue", est: 20, touched: 1, client: "Treetop" },
  { name: "Chase the missing owner photos", d: -3, kind: "overdue", est: null, touched: 14, client: "Cohost" },
  { name: "Send Monday Update", d: 2, kind: "due_soon", est: 10, touched: 0, client: "Stay Saluda" },
  { name: "Send Monday Update", d: 2, kind: "due_soon", est: 10, touched: 0, client: "Treetop" },
  { name: "Onboarding call follow up", d: 12, kind: "due_later", est: 30, touched: 6, client: "Willow Creek" },
];

function taskOf(sd: TaskSeed, i: number, prefix: string): ClientTask {
  // The seed is a calendar kind; the late flag and the tab follow it the way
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

export const CLIENT_READ: ClientTasksRead = {
  tasks: PARADISE_TASKS.map((t, i) => taskOf(t, i, "pp")),
  boards: ["Paradise Pointe - Management"],
  fault: null,
};

export const PERSON_READ: PersonTasksRead = {
  tasks: [...PARADISE_TASKS, ...OTHER_TASKS].map((t, i): PersonTask => ({ ...taskOf(t, i, "nw"), sub: t.client })),
  fault: null,
};

// ---------------------------------------------------------------------------
// The page wrapper.
// ---------------------------------------------------------------------------

/** Mirrors src/app/capacity/layout.tsx: .root owns the tokens and the page paint,
 *  the skip link is the route's only one, and the view renders inside
 *  <main id="capacity-main">. `extraHead` is for a script the caller wants run
 *  in the page (the layout proof's measurer). */
export function pageHtml(title: string, inner: string, css: string, extraHead = ""): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title><style>body{margin:0}</style><style>${css}</style>${extraHead}</head>` +
    `<body><div class="root"><a href="#capacity-main" class="skip">Skip to capacity</a>` +
    `<main id="capacity-main">${inner}</main></div></body></html>`
  );
}

/** The prop bag three of the views share: management's view of Nicole's week,
 *  with Jarvis docked, because the route passes jarvis: true for any viewer
 *  canUseJarvis clears and the docked panel changes the right column's layout. */
export const NICOLE_AS_LEAD = {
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
