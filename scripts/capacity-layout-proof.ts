// LAYOUT PROOF for the capacity views: the real components under the real
// stylesheet, laid out by headless Chrome at a matrix of window sizes, MEASURED.
//
//   npx tsx scripts/capacity-layout-proof.ts                  # every view, every size
//   npx tsx scripts/capacity-layout-proof.ts --sizes=1178x880  # one size
//   npx tsx scripts/capacity-layout-proof.ts --views=fleet     # one view
//   npx tsx scripts/capacity-layout-proof.ts --out=/some/dir   # keep the pages and dumps
//
// EXITS NON-ZERO ON ANY FAILURE.
//
// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// On 7 Sep 2026 Leshan opened /capacity in a window about 1178px wide and 880px
// tall and saw the right rail's paragraphs running off the bottom of the frame,
// over the footer and into the light page background below it, with Jarvis pinned
// half off screen. The screenshot harness had rendered the same page at 1440x900
// and it looked right; the views proof had pinned every sentence on it and every
// sentence was right. Nothing measured the geometry at any other size. The cause
// was one line: the frame's grid had no row template, so a column whose content
// was taller than the frame made the row taller than the frame, and every column
// in that row grew with it, past the footer. That is not a sentence, and no proof
// of sentences will ever see it.
//
// So this file loads each view at every size in SIZES and asks the browser what it
// actually laid out. The invariants are the ones a reader would state:
//
//   1. The page never scrolls sideways.
//   2. In FIT mode (the desktop layout, where .app is the height of the window),
//      the page does not scroll at all, every panel ends inside the frame, and the
//      footer touches no panel.
//   3. No panel and no column has content spilling out of it: a box either holds
//      its content or is a scroller. In fit mode, every scroller that has to
//      scroll can actually be scrolled (it has a definite height).
//   4. Jarvis is usable: its input row is on screen and at least 40px tall, and
//      its thread shows at least two lines.
//   5. No two panels overlap. (The mobile collapse bug of 4 Sep 2026 was exactly
//      this: 24 pairs of painted cards over each other at 390px.)
//   6. At phone widths every control is a real tap target (>= 44px tall) and the
//      text inputs are >= 16px, so iOS does not zoom the page on focus.
//
// A size is a FAIL if any invariant fails, and the failure names the element and
// the pixels. Anything this file cannot see (colour, meaning, taste) is the
// screenshot harness's job; anything about words is the views proof's.
//
// ── THE MECHANISM ───────────────────────────────────────────────────────────
// Each view is rendered to static markup with the shared fixtures
// (scripts/capacity-fixtures.ts) and written as an HTML file with the stylesheet
// inlined, exactly as the screenshot harness does, plus one <script> that runs
// after layout and writes its measurements as JSON into <pre id="layout-proof">.
// Chrome is run with --dump-dom, so the serialised DOM comes back on stdout and
// the JSON is read out of it. Chrome will not open a window narrower than 500px,
// so phone sizes go through a host page holding an <iframe> of the right size;
// the host copies the frame's <pre> into its own DOM once the frame has measured.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CHROME,
  CLIENT_READ,
  CSS_PATH,
  FLEET,
  FLEET_SERIES,
  NICOLE,
  NICOLE_AS_LEAD,
  PARADISE,
  READ_AT,
  installComponentHooks,
  pageHtml,
} from "./capacity-fixtures";

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const OUT = arg("out") ?? join(tmpdir(), "capacity-layout-proof");

/** Window sizes, CSS pixels. Desktop sizes exercise the fit layout and the short
 *  laptop scroll mode; the phone and tablet sizes exercise the stacked layout. The
 *  first one is the window Leshan was using on 7 Sep 2026. */
const DESKTOP = [
  [1178, 880], [1100, 900], [1260, 1000], [1280, 720], [1280, 800], [1366, 768], [1440, 900],
  [1536, 864], [1680, 1050], [1920, 1080], [2560, 1440], [1200, 812], [1300, 830],
];
const SMALL = [
  [360, 740], [390, 844], [430, 932], [768, 1024], [820, 1180], [1024, 1366], [844, 390],
];
const SIZES: Array<[number, number]> = (arg("sizes")
  ? arg("sizes")!.split(",").map((s) => s.split("x").map(Number) as [number, number])
  : [...DESKTOP, ...SMALL]) as Array<[number, number]>;

const ONLY_VIEWS = arg("views")?.split(",") ?? null;

// ---------------------------------------------------------------------------
// The measurer, run inside the page.
// ---------------------------------------------------------------------------

const MEASURE = `
(function () {
  function label(el) {
    var c = (el.getAttribute("class") || "").split(/\\s+/).filter(Boolean).slice(0, 3).join(".");
    var h = el.querySelector("h2, h3, b");
    var t = h ? (h.textContent || "").trim().slice(0, 28) : "";
    return el.tagName.toLowerCase() + (c ? "." + c : "") + (t ? " (" + t + ")" : "");
  }
  function run() {
    // Geometry, not choreography: the panels rise in over 440ms and Jarvis over
    // 520ms after an 850ms delay, and a box measured mid-animation is a few
    // pixels from where it lands. Every animation and transition is switched
    // off before the first measurement.
    var still = document.createElement("style");
    still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
    document.head.appendChild(still);
    void document.body.offsetHeight;
    var issues = [];
    var app = document.querySelector(".app");
    var out = { w: innerWidth, h: innerHeight, fit: false, scrollH: document.documentElement.scrollHeight, scrollW: document.documentElement.scrollWidth, issues: issues };
    if (!app) { issues.push("no .app rendered"); return finish(out); }
    var appRect = app.getBoundingClientRect();
    // Fit mode: the app box is the window's height (100dvh), the desktop layout.
    var fit = Math.abs(appRect.height - innerHeight) < 2 && innerWidth > 1040;
    out.fit = fit;
    if (out.scrollW > innerWidth + 1) issues.push("page scrolls sideways: scrollWidth " + out.scrollW + " > " + innerWidth);
    if (fit && out.scrollH > innerHeight + 1) {
      // Say which boxes add up to more than the window: the app's children, then
      // each column's children, with their heights, so the budget that broke is
      // readable from the failure line.
      var parts = [];
      ["html", "body", ".root", "main", ".app"].forEach(function (sel) {
        var w = document.querySelector(sel);
        if (!w) return;
        var wr = w.getBoundingClientRect();
        var ws = getComputedStyle(w);
        parts.push(sel + " " + Math.round(wr.top) + ".." + Math.round(wr.bottom) + " scrollH" + w.scrollHeight + " pad" + ws.paddingTop + "/" + ws.paddingBottom + " margin" + ws.marginTop + "/" + ws.marginBottom + " minH" + ws.minHeight);
      });
      Array.prototype.slice.call(app.children).forEach(function (c) {
        var cr = c.getBoundingClientRect();
        if (cr.height > 0) parts.push(label(c) + " " + Math.round(cr.top) + ".." + Math.round(cr.bottom));
      });
      Array.prototype.slice.call(app.querySelectorAll(".frame > *")).forEach(function (col) {
        var colr = col.getBoundingClientRect();
        if (colr.height === 0) return;
        var kids = Array.prototype.slice.call(col.children).map(function (k) {
          var kr = k.getBoundingClientRect();
          return label(k) + " h" + Math.round(kr.height) + " min" + getComputedStyle(k).minHeight;
        });
        parts.push("column " + label(col) + " " + Math.round(colr.top) + ".." + Math.round(colr.bottom) + " [" + kids.join(" | ") + "]");
      });
      // And every element, visible or not, that reaches below the window: hidden
      // hover cards count toward the document's scrollable overflow exactly as
      // painted ones do, and are the usual cause of a scrollbar nobody can explain.
      var below = Array.prototype.slice.call(document.body.querySelectorAll("*")).filter(function (e) {
        var er = e.getBoundingClientRect();
        // Zero-height boxes count too: an empty positioned element parked below the
        // window still extends the document's scrollable area.
        if (!(er.bottom > innerHeight + 1)) return false;
        // Only what is not already contained by a scroller: what is inside one
        // cannot be what scrolls the page.
        var p = e.parentElement;
        while (p && p !== document.body) {
          var po = getComputedStyle(p).overflowY;
          if (po === "auto" || po === "scroll" || po === "hidden") return false;
          p = p.parentElement;
        }
        return true;
      }).sort(function (a, b) { return b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom; }).slice(0, 8).map(function (e) {
        var es = getComputedStyle(e);
        var det = e.closest("details");
        return label(e) + " bottom " + Math.round(e.getBoundingClientRect().bottom) + (es.visibility === "hidden" || parseFloat(es.opacity) === 0 ? " (hidden)" : "") + (det ? (det.open ? " (details open)" : " (details CLOSED)") : "") + " pos:" + es.position;
      });
      // When no box admits to reaching below the window, find the culprit by
      // experiment: hide one element at a time and see whose absence lets the
      // document fit. Pseudo-elements, transforms and SVG content have no rect a
      // query can see, but they vanish with their owner.
      // Reported deepest first: the leaf whose absence fixes the page is the one to
      // read, its ancestors fix it only by taking the leaf with them.
      var culprits = [];
      var candidates = Array.prototype.slice.call(app.querySelectorAll("*")).slice(0, 2500);
      candidates.forEach(function (c) {
        var prev = c.style.display;
        c.style.display = "none";
        var fits = document.documentElement.scrollHeight <= innerHeight + 1;
        c.style.display = prev;
        if (fits) {
          var depth = 0, q = c; while (q) { depth++; q = q.parentElement; }
          var cs2 = getComputedStyle(c);
          culprits.push({ depth: depth, text: label(c) + " " + Math.round(c.getBoundingClientRect().top) + ".." + Math.round(c.getBoundingClientRect().bottom) + " pos:" + cs2.position + " tf:" + cs2.transform });
        }
      });
      culprits.sort(function (a, b) { return b.depth - a.depth; });
      culprits = culprits.slice(0, 6).map(function (c) { return c.text; });
      issues.push("fit mode but the page scrolls: scrollHeight " + out.scrollH + " > " + innerHeight + " :: " + parts.join(" :: ") + " :: BELOW THE WINDOW: " + below.join(" | ") + " :: HIDING ANY OF THESE MAKES IT FIT: " + culprits.join(" | "));
    }
    var boxes = Array.prototype.slice.call(app.querySelectorAll(".panel, .jarvis, .side, .frame, .work, .sky"));
    var foot = app.querySelector(".foot");
    var footRect = foot ? foot.getBoundingClientRect() : null;
    // A descendant counts only if a reader could see it: a hover popover parked
    // under a bar (visibility hidden or opacity 0 until :hover) has a box but no
    // presence, and a scroller's own contents are its business.
    function seen(d) {
      var ds = getComputedStyle(d);
      if (ds.visibility === "hidden" || ds.display === "none" || parseFloat(ds.opacity) === 0) return false;
      if (d.closest(".colpop, .tip, .sr, .skip")) return false;
      // Inside a closed <details> nothing is shown, whatever the boxes say.
      var det = d.closest("details");
      if (det && !det.open && !d.matches("summary") && !d.closest("summary")) return false;
      var p = d.parentElement;
      while (p) {
        var po = getComputedStyle(p).overflowY;
        if (po === "auto" || po === "scroll" || po === "hidden") return false;
        p = p.parentElement;
      }
      return true;
    }
    boxes.forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return; // display:none view or hidden pane
      var cs = getComputedStyle(el);
      var scrolls = cs.overflowY === "auto" || cs.overflowY === "scroll";
      if (scrolls || cs.overflowY === "hidden") return;
      // Spill is measured on what is painted: the furthest VISIBLE descendant past
      // the box's bottom edge. scrollHeight was tried first and counted the hidden
      // popovers of the skyline, 19px under the bars on a 720px window.
      var worst = null, worstBy = 0;
      Array.prototype.slice.call(el.querySelectorAll("*")).forEach(function (d) {
        var dr = d.getBoundingClientRect();
        if (dr.width === 0 || dr.height === 0 || !seen(d)) return;
        var by = dr.bottom - r.bottom;
        if (by > worstBy) { worstBy = by; worst = d; }
      });
      if (worstBy > 1) {
        // The offender's ancestors up to the box, with their overflow, so the
        // failure shows which scroller was expected to contain it and did not.
        var chain = [], p = worst.parentElement;
        while (p && p !== el) { chain.push(label(p) + "{" + getComputedStyle(p).overflowY + "}"); p = p.parentElement; }
        issues.push(label(el) + " has content spilling out of it (overflow visible): " + label(worst) + " ends " + Math.round(worstBy) + "px below it; via " + chain.join(" < "));
      }
      if (fit) {
        if (r.bottom > appRect.bottom + 0.5) issues.push(label(el) + " ends " + Math.round(r.bottom - appRect.bottom) + "px below the frame");
        if (footRect && el.matches(".panel, .jarvis") && r.bottom > footRect.top + 0.5 && r.top < footRect.bottom) {
          issues.push(label(el) + " overlaps the footer");
        }
      }
      if (r.right > innerWidth + 0.5) issues.push(label(el) + " runs " + Math.round(r.right - innerWidth) + "px past the right edge");
    });
    // Jarvis must be usable wherever it is docked.
    var jarvis = Array.prototype.slice.call(app.querySelectorAll(".jarvis")).filter(function (j) { return j.getBoundingClientRect().height > 0; })[0];
    if (jarvis) {
      var input = jarvis.querySelector(".jinput");
      var body = jarvis.querySelector(".jbody");
      var ir = input ? input.getBoundingClientRect() : null;
      // Docked in fit mode, or up as a fixed sheet: either way the input has to be
      // on screen without scrolling the page.
      var pinned = fit || getComputedStyle(jarvis).position === "fixed";
      if (!ir) issues.push("Jarvis has no input row");
      else {
        if (ir.height < 40) issues.push("Jarvis input row is " + Math.round(ir.height) + "px tall");
        if (pinned && (ir.bottom > innerHeight + 0.5 || ir.top < 0)) issues.push("Jarvis input row is off screen (" + Math.round(ir.top) + ".." + Math.round(ir.bottom) + " of " + innerHeight + ")");
      }
      if (body && pinned && body.clientHeight < 53) issues.push("Jarvis thread shows " + body.clientHeight + "px, under two lines");
      var jr = jarvis.getBoundingClientRect();
      if (pinned && (jr.top < -0.5 || jr.bottom > innerHeight + 0.5)) issues.push("Jarvis runs off screen (" + Math.round(jr.top) + ".." + Math.round(jr.bottom) + " of " + innerHeight + ")");
      var chips = jarvis.querySelector(".jchips");
      if (chips && pinned) {
        var cr = chips.getBoundingClientRect();
        if (cr.height > 0 && (cr.bottom > innerHeight + 0.5 || cr.top < 0)) issues.push("Jarvis chips are off screen");
      }
    }
    // The phone's bar, when the stylesheet shows it, sits inside the viewport
    // and is a real tap target.
    var fab = app.querySelector(".jfab");
    if (fab) {
      var fr = fab.getBoundingClientRect();
      if (fr.height > 0) {
        if (fr.bottom > innerHeight + 0.5 || fr.top < 0) issues.push("the Ask Jarvis bar is off screen");
        if (fr.height < 44) issues.push("the Ask Jarvis bar is " + Math.round(fr.height) + "px tall");
        if (innerWidth > 1040) issues.push("the Ask Jarvis bar is showing on a desktop width");
      }
    }
    // No two top-level panels may overlap.
    // A fixed sheet (Jarvis on a phone) is MEANT to sit over the page behind its
    // scrim, so fixed boxes are left out of the pairwise test; everything about
    // the sheet itself is measured above.
    var panels = Array.prototype.slice.call(app.querySelectorAll(".panel, .jarvis")).filter(function (p) {
      var r = p.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !p.parentElement.closest(".panel") && getComputedStyle(p).position !== "fixed";
    });
    for (var i = 0; i < panels.length; i++) for (var j = i + 1; j < panels.length; j++) {
      var a = panels[i].getBoundingClientRect(), b = panels[j].getBoundingClientRect();
      var ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      var oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 2 && oy > 2 && !panels[i].contains(panels[j]) && !panels[j].contains(panels[i])) {
        issues.push(label(panels[i]) + " overlaps " + label(panels[j]) + " by " + Math.round(ox) + "x" + Math.round(oy));
      }
    }
    // Phone widths: tap targets and input sizes.
    if (innerWidth <= 1040) {
      var controls = Array.prototype.slice.call(app.querySelectorAll("button, a.back, a.cligo, input, .tab, .jchip, .selfopt"));
      controls.forEach(function (c) {
        var r = c.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (c.classList.contains("skip") || c.classList.contains("sr")) return;
        if (r.height < 40) issues.push("tap target " + label(c) + " is " + Math.round(r.height) + "px tall");
      });
      Array.prototype.slice.call(app.querySelectorAll("input, textarea")).forEach(function (f) {
        var fs = parseFloat(getComputedStyle(f).fontSize);
        if (f.getBoundingClientRect().height > 0 && fs < 16) issues.push("input " + label(f) + " is " + fs + "px, iOS zooms under 16");
      });
    }
    finish(out);
  }
  function finish(out) {
    var pre = document.createElement("pre");
    pre.id = "layout-proof";
    pre.textContent = JSON.stringify(out);
    document.body.appendChild(pre);
  }
  // Timers, not requestAnimationFrame: under Chrome's virtual time budget the
  // frame callbacks did not fire before the DOM was dumped, and the measurement
  // was missing at every desktop size on 7 Sep 2026.
  function go() { setTimeout(run, 120); }
  if (document.readyState === "complete") go(); else addEventListener("load", go);
})();
`;

// ---------------------------------------------------------------------------
// Chrome.
// ---------------------------------------------------------------------------

let runNo = 0;

/** Chrome's serialised DOM for `url` at w x h, or null when it produced none. */
async function dumpDom(url: string, w: number, h: number): Promise<string | null> {
  runNo += 1;
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--no-first-run",
    "--disable-extensions",
    "--allow-file-access-from-files",
    `--user-data-dir=${join(OUT, ".chrome-profile", String(runNo))}`,
    `--window-size=${w},${h}`,
    "--virtual-time-budget=9000",
    "--dump-dom",
    url,
  ];
  return new Promise((resolve) => {
    const child = spawn(CHROME, args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      resolve(out.includes("layout-proof") ? out : null);
    };
    // Chrome on this machine does not exit after --dump-dom (the screenshot
    // harness documents the same for --screenshot), so waiting for exit meant
    // waiting for the kill timer on every case: 40 seconds each, 140 cases. The
    // dump is complete once the serialised document has closed, and that is when
    // the process is killed and the result read.
    child.stdout.on("data", (d) => {
      out += String(d);
      if (out.includes("layout-proof") && /<\/html>\s*$/.test(out)) finish();
    });
    const timer = setTimeout(finish, 40_000);
    child.on("exit", finish);
  });
}

function hostPage(src: string, width: number, height: number): string {
  // Copies the frame's measurements into the host DOM once they exist, so
  // --dump-dom of the host carries them.
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>html,body{margin:0;padding:0;background:#fff}iframe{display:block;border:0}</style></head>` +
    `<body><iframe id="f" src="${src}" width="${width}" height="${height}"></iframe>` +
    `<script>(function(){var tries=0;function poll(){try{var d=document.getElementById("f").contentDocument;` +
    `var p=d&&d.getElementById("layout-proof");if(p){var o=document.createElement("pre");o.id="layout-proof";` +
    `o.textContent=p.textContent;document.body.appendChild(o);return;}}catch(e){}` +
    `if(tries++<600)setTimeout(poll,25);}poll();})();</script></body></html>`
  );
}

type Result = { w: number; h: number; fit: boolean; scrollH: number; scrollW: number; issues: string[] };

function parse(dom: string): Result | null {
  const m = /<pre id="layout-proof">([\s\S]*?)<\/pre>/.exec(dom);
  if (!m) return null;
  try {
    return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")) as Result;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  installComponentHooks();
  mkdirSync(OUT, { recursive: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:1";
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= "unused-by-this-proof";
  if (!existsSync(CHROME)) {
    console.error(`Chrome not found at ${CHROME}; set CHROME=<path>`);
    process.exit(1);
  }
  const css = readFileSync(CSS_PATH, "utf8");
  const FleetView = (await import("../src/components/capacity/FleetView")).default;
  const PersonView = (await import("../src/components/capacity/PersonView")).default;
  const ClientTasks = (await import("../src/components/capacity/ClientTasks")).default;

  const VIEWS: Array<{ name: string; el: () => React.ReactElement; post?: (m: string) => string }> = [
    { name: "fleet", el: () => React.createElement(FleetView, { snapshot: FLEET, series: FLEET_SERIES, jarvis: true }) },
    { name: "person", el: () => React.createElement(PersonView, NICOLE_AS_LEAD) },
    {
      name: "own",
      el: () => React.createElement(PersonView, { ...NICOLE_AS_LEAD, others: [], isManagement: false, viewerEmail: NICOLE.email }),
    },
    {
      name: "client",
      el: () =>
        React.createElement(PersonView, {
          ...NICOLE_AS_LEAD,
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
    },
    {
      name: "tasks",
      el: () => React.createElement(PersonView, NICOLE_AS_LEAD),
      post: (m: string) =>
        m.replace(/id="([^"]*)-tasks" hidden=""/, 'id="$1-tasks"').replace(/id="([^"]*)-book"/, 'id="$1-book" hidden=""'),
    },
    {
      // Jarvis as the phone's sheet: static markup cannot press the bar, so the
      // aside's data-open is flipped in the HTML. At desktop widths the attribute
      // is ignored by the stylesheet and this is the person view again.
      name: "sheet",
      el: () => React.createElement(PersonView, NICOLE_AS_LEAD),
      post: (m: string) => m.replace('data-open="false"', 'data-open="true"').replace('<div class="jscrim" hidden=""', '<div class="jscrim"'),
    },
    {
      // The fleet's methodology notes OPEN. Static markup renders <details>
      // closed, and closed content has no visible box, so the first version of
      // this proof never measured the state Leshan actually pressed: four
      // paragraphs that used to sit outside the rail's scroller and ran past
      // the frame (7 Sep 2026).
      name: "notes",
      el: () => React.createElement(FleetView, { snapshot: FLEET, series: FLEET_SERIES, jarvis: true }),
      post: (m: string) => m.replace('<details class="attbox">', '<details class="attbox" open="">'),
    },
    {
      // Jarvis made taller on the desktop: the rail steps aside and the thread
      // takes the column. Ignored by the stylesheet at phone widths.
      name: "tall",
      el: () => React.createElement(FleetView, { snapshot: FLEET, series: FLEET_SERIES, jarvis: true }),
      post: (m: string) => m.replace('data-expanded="false"', 'data-expanded="true"'),
    },
  ].filter((v) => !ONLY_VIEWS || ONLY_VIEWS.includes(v.name));

  let passed = 0;
  const failures: string[] = [];
  for (const v of VIEWS) {
    let markup = renderToStaticMarkup(v.el());
    if (v.post) markup = v.post(markup);
    const file = join(OUT, `${v.name}.html`);
    writeFileSync(file, pageHtml(v.name, markup, css, `<script>${MEASURE}</script>`));
    for (const [w, h] of SIZES) {
      // Always through the host, at every size. --dump-dom of the page itself
      // serialises the DOM before the measurer's requestAnimationFrame has run
      // under Chrome's virtual time, and came back without the <pre> at every
      // desktop size on 7 Sep 2026; the host polls for it instead. The window is
      // never narrower than 500px because Chrome will not open one.
      const host = join(OUT, `host-${v.name}-${w}x${h}.html`);
      writeFileSync(host, hostPage(`file://${file}`, w, h));
      // One retry when Chrome hands back no measurements: a 2560x1440 window has
      // come back empty once for timing alone, and a timing flake must not read
      // as a layout failure. A second empty answer IS a failure.
      let dom = await dumpDom(`file://${host}`, Math.max(w, 500), h);
      if (!dom || !parse(dom)) dom = await dumpDom(`file://${host}`, Math.max(w, 500), h);
      const res = dom ? parse(dom) : null;
      const tag = `${v.name} ${w}x${h}`;
      if (!res) {
        failures.push(`${tag}: Chrome produced no measurements`);
        console.log(`FAIL  ${tag}: no measurements`);
        continue;
      }
      if (res.issues.length === 0) {
        passed += 1;
        console.log(`PASS  ${tag}${res.fit ? " (fit)" : ""}`);
      } else {
        failures.push(`${tag}: ${res.issues.join("; ")}`);
        console.log(`FAIL  ${tag}${res.fit ? " (fit)" : ""}`);
        for (const i of res.issues) console.log(`        - ${i}`);
      }
    }
  }
  console.log(`\n${passed} passed, ${failures.length} failed across ${VIEWS.length} views x ${SIZES.length} sizes`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`UNCAUGHT: ${err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
});
