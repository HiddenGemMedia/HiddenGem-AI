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
// -- THE MECHANISM IS THE PROOF'S, SHARED WITH THE LAYOUT PROOF ------------
// installComponentHooks() and every fixture live in scripts/capacity-fixtures.ts,
// used by this file and by scripts/capacity-layout-proof.ts. They are the proof
// file's hooks in effect (the "@/" alias, a CSS-module stand-in whose keys are
// their own class names, a plain <a> for next/link, a no-op next/cache); they are
// not imported from the proof because the proof is a test with exit codes and a
// PostgREST stand-in, and importing it would run all of that.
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
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
// The people, books, tasks, loader hooks and page wrapper are shared with
// scripts/capacity-layout-proof.ts through capacity-fixtures.ts (7 Sep 2026), so
// the pictures and the measurements are always of the same rendered thing.
import {
  BOOKS,
  CHROME,
  CLIENT_READ,
  CSS_PATH,
  FLEET,
  FLEET_SERIES,
  MOCKUP,
  NICOLE,
  NICOLE_SERIES,
  PARADISE,
  PEOPLE,
  PERSON_READ,
  READ_AT,
  WEEK,
  installComponentHooks,
  pageHtml,
} from "./capacity-fixtures";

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
/** The desktop window, WxH. 1440x900 unless --wide=1178x880 or the like. */
const WIDE = (arg("wide") ?? "1440x900").split("x").map(Number) as [number, number];

// ---------------------------------------------------------------------------
// 3. Rendering, wrapping, writing.
// ---------------------------------------------------------------------------

const html = pageHtml;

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
  const wide = join(OUT, `${name}-${WIDE[0]}.png`);
  const narrow = join(OUT, `${name}-390.png`);
  if (clickSelector) {
    // Even the wide shot goes through a host when a click is needed.
    const host = join(OUT, `host-${name}-${WIDE[0]}.html`);
    writeFileSync(host, hostPage(url, WIDE[0], WIDE[1], clickSelector));
    await chrome(`file://${host}`, wide, WIDE[0], WIDE[1], ["--allow-file-access-from-files"]);
  } else {
    await chrome(url, wide, WIDE[0], WIDE[1]);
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

    shots.push({ view: v.view, width: WIDE[0], livePath: live.wide, mockupPath: mock.wide });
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
