// The sheet reconciliation, proved rather than described.
//
//   npx tsx scripts/sheet-reconcile-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHAT IT IS GUARDING ────────────────────────────────────────────────────
// One rule, and everything here serves it: AN EMPTY LIST IS A CLAIM. "Nothing
// has drifted" may only be said by a section that was really read. The route
// answers `null` for a section whose tab it could not read, and the screen must
// render null and [] differently - "not checked" against "checked, and nothing
// differs". Collapse those two and the screen shows a row of green ticks over a
// sheet nobody managed to open, which is the one output that stops anybody
// looking again.
//
// It renders the REAL component. The default export fetches in an effect, so a
// static render of it produces only a spinner; ReportBody is exported for this
// reason and is the pure half - hand it a report, get the markup. Asserting on
// the markup is the point: reading the source and agreeing with it proves
// nothing about what a person sees.
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportBody, type Report } from "../src/components/admin/SheetReconcileSection";
import { clientsFrom, maAssignmentsFrom, matchTenant, normaliseName, tabNamed, type SheetTab } from "../src/lib/crm-sheet";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`); }
}
const says = (n: string, h: string, needle: string) => check(n, h.includes(needle), `missing ${JSON.stringify(needle)}`);
const never = (n: string, h: string, needle: string) => check(n, !h.includes(needle), `should not contain ${JSON.stringify(needle)}`);

const report = (over: Partial<Report["drift"]>, counts?: Partial<Report["counts"]>): Report => ({
  sheet: {
    id: "x",
    tabsFound: ["Clients - Onboarding", "MA Capacity", "Old Clients"],
    tabsRead: ["Clients - Onboarding"],
    tabsMissing: [],
    tabsReadBySyncSheet: ["Clients - Onboarding"],
  },
  counts: {
    sheetCurrentClients: 48, sheetOldClients: null, sheetMastermindClients: 8,
    maAssignments: null, tenantsTotal: 42, tenantsActive: 42, ...counts,
  },
  drift: {
    sheetClientsWithNoTenant: [], mastermindClientsWithNoTenant: [],
    activeTenantsOnOldClientsTab: null, activeTenantsOnNoTab: null,
    maAssignmentsNotInPlatform: null, nameDrift: [], ...over,
  },
});
const render = (r: Report) => renderToStaticMarkup(React.createElement(ReportBody, { report: r }));

console.log("=".repeat(78));
console.log("A. NULL IS NOT EMPTY, ON THE PAGE");
console.log("=".repeat(78));
{
  const h = render(report({}));
  says("an unread section says it was not checked", h, "Not checked.");
  says("and names the tab it could not read", h, "Old Clients");
  says("and says in words that this is not none", h, "This is not “none”.");
  says("a read-and-clean section says so instead", h, "Checked, and nothing differs.");
  says("and only that one carries the green badge", h, "border-emerald-300");
  check("the two states render different sentences",
    h.includes("Not checked.") && h.includes("Checked, and nothing differs."));

  // The strongest form: with EVERY section unread, no green may appear at all.
  const blind = render(report({
    sheetClientsWithNoTenant: null, mastermindClientsWithNoTenant: null,
    activeTenantsOnOldClientsTab: null, activeTenantsOnNoTab: null,
    maAssignmentsNotInPlatform: null, nameDrift: null,
  }));
  never("with nothing read, no green badge is rendered anywhere", blind, "border-emerald-300");
  never("and no section claims nothing differs", blind, "Checked, and nothing differs.");
  says("every section says not checked", blind, "Not checked.");
}

console.log("");
console.log("=".repeat(78));
console.log("B. AN UNREAD COUNT IS NOT ZERO");
console.log("=".repeat(78));
{
  const h = render(report({}));
  says("an unread count renders a dash, not a number", h, "aria-hidden=\"true\">—<");
  // The words, not only the glyph: title= is not exposed on touch and is
  // announced inconsistently, and this figure's whole point is that it is
  // unknown. sr-only keeps it in the accessibility tree.
  says("and says 'not read' in the DOM rather than in a title attribute", h, "not read");
  never("the dash is not left to a title attribute alone", h, 'title="not read"');
  // slate-400 measured 2.56:1 on white and was the only visual carrier of
  // "unknown"; slate-600 is 7.58:1.
  never("and the dash is not slate-400, which failed contrast", h, 'class="text-slate-400"');
  check("and no unread count renders as a literal 0",
    (h.match(/>0</g) ?? []).length === 0, `${(h.match(/>0</g) ?? []).length} found`);
  const zeroed = render(report({}, { sheetOldClients: 0 }));
  says("a real zero still renders as 0", zeroed, ">0<");
  check("so 0 and unread are distinguishable", !render(report({})).includes(">0<") && zeroed.includes(">0<"));
}

console.log("");
console.log("=".repeat(78));
console.log("C. FINDINGS SAY WHAT THEY FOUND");
console.log("=".repeat(78));
{
  const h = render(report({
    sheetClientsWithNoTenant: [{ name: "Little River Landing", accountManager: "Makenna", marketingAssistant: null }],
    activeTenantsOnOldClientsTab: [{ name: "Pine Valley Cabins", accountManager: "Nicole", oldClientsRow: "Pine Valley Cabins" }],
    nameDrift: [{ platform: "Stay Saluda", sheet: "Stay Saluda NC", matchedOn: "prefix" }],
    maAssignmentsNotInPlatform: [
      { client: "Cohost Comapny", marketingAssistant: "Lily Phanthavong", accountManager: "Makenna", services: ["reels"], reason: "no_tenant", platformClient: null, storedMarketingAssistant: null },
      { client: "Dwell", marketingAssistant: "Vicky Si", accountManager: "Charlotte", services: [], reason: "marketing_assistant_differs", platformClient: "Dwell Luxury Rentals", storedMarketingAssistant: "Vicky" },
    ],
  }));
  says("a missing client is named", h, "Little River Landing");
  says("with its account manager", h, "AM Makenna");
  says("a churned tenant names the Old Clients row it matched", h, "Old Clients row: Pine Valley Cabins");
  says("a rename shows both names", h, "Stay Saluda NC");
  says("an MA row with no client record is tagged as such", h, "no client record");
  says("an MA row whose assistant disagrees is tagged differently", h, "different assistant here");
  says("and says who the platform has instead", h, "platform has Vicky");
  says("an assignment with no service marked yes says so", h, "no service marked yes");
}

console.log("");
console.log("=".repeat(78));
console.log("D. THE MATCHER LABELS RATHER THAN GUESSES");
console.log("=".repeat(78));
{
  // A report that calls a spelling difference a missing client is one nobody
  // opens twice. These are the four cases that decide whether it does.
  check("an exact name matches exactly", matchTenant("Stay Saluda", [{ name: "Stay Saluda" }])?.how === "exact");
  check("a rename matches on prefix", matchTenant("Stay Saluda NC", [{ name: "Stay Saluda" }])?.how === "prefix");
  check("a spacing difference matches", matchTenant("Stay Luxe", [{ name: "StayLuxe" }])?.how === "tokens");
  check("a typo does NOT match, so somebody is told about it",
    matchTenant("Cohost Comapny", [{ name: "The Cohost Company" }]) === null);
  // TWO AMBIGUITIES, BECAUSE THERE ARE TWO GUARDS. The first is caught by the
  // prefix pass (both candidates extend the same name); the second gets past
  // prefix and is caught by the token pass's tie test. A proof that only
  // exercised the first would go green with the second guard deleted - which is
  // exactly what happened the first time this was mutated.
  check("an ambiguous PREFIX refuses rather than picking one",
    matchTenant("Starlight Haven", [{ name: "Starlight Haven Hot Springs" }, { name: "Starlight Haven Weiss Lake" }]) === null);
  // AND ONE WHERE REMOVING THAT GUARD PRODUCES A CONFIDENT WRONG ANSWER, which
  // the Starlight case does not: two prefix candidates of DIFFERENT lengths
  // score differently on tokens, so with the prefix tie-break deleted the token
  // pass picks the shorter one and returns it as a match. Deleting the guard
  // left the Starlight assertion green, so it was proving nothing about it.
  check("two prefix candidates of different lengths still refuse",
    matchTenant("North Star Lodge Resort", [
      { name: "North Star Lodge Resort East" },
      { name: "North Star Lodge Resort West Spa" },
    ]) === null);
  // Same words, different order, in two candidates: no exact match, no prefix
  // relation either way, so both reach the token pass and score identically.
  // The first attempt at this case used "Ridge Falls Retreat North", which the
  // PREFIX pass resolves - so it proved nothing about the tie test and went
  // green with that test deleted.
  check("an ambiguous TOKEN match refuses too",
    matchTenant("North Star Lodge", [{ name: "Star North Lodge" }, { name: "Lodge Star North" }]) === null);
  check("an ambiguous EXACT match refuses (two tenants, one name)",
    matchTenant("Home Base", [{ name: "Home Base" }, { name: "Home  Base" }]) === null);
  check("and one shared word is not a match",
    matchTenant("Stay Saluda", [{ name: "Stay Different" }]) === null);
  check("normalising keeps whole words", normaliseName("Wanderin' Star Farms **") === "wanderin star farms");
}

console.log("");
console.log("=".repeat(78));
console.log("E. THE SHEET'S OWN FURNITURE IS NOT A CLIENT");
console.log("=".repeat(78));
{
  const rows: string[][] = [
    ["", "Client Business", "Account Manager"],
    ["", "", ""],
    ["", "Copy & Paste incomplete sections -->", ""],
    ["", "Real Client", "Alicia"],
  ];
  const got = clientsFrom(rows, "t").map((c) => c.name);
  check("template and instruction rows are dropped", got.length === 1 && got[0] === "Real Client", got.join(", "));

  const ma: string[][] = [
    ["Client", "MA", "AM", "#", "Reels", "Emails", "Stories"],
    ["A", "Vicky", "Charlotte", "1", "Yes", "Not Needed", "yes"],
  ];
  const svc = maAssignmentsFrom(ma)[0].services;
  check('"Not Needed" is not a yes', !svc.includes("emails"), svc.join(","));
  check("and a lowercase yes is", svc.includes("reels") && svc.includes("stories_carousels_tiktok"), svc.join(","));

  const tabs: SheetTab[] = [{ gid: "1", name: "Clients - Onboarding" }];
  check("a tab that is not there resolves to null, not to the first tab",
    tabNamed(tabs, "MA Capacity") === null);
  check("and a present tab resolves by name", tabNamed(tabs, "clients - onboarding")?.gid === "1");
}

console.log("");
console.log("=".repeat(78));
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
console.log("sheet reconciliation: OK");
