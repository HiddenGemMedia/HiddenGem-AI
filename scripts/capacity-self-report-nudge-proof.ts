// Proof of the words Jarvis sends when it asks an account manager how her week
// is (src/lib/capacity/self-report-nudge.ts). Pure: no network, no clock.
//
//   npx tsx scripts/capacity-self-report-nudge-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.

import { buildSelfReportNudge, nudgeLedgerRow, ANSWERS } from "../src/lib/capacity/self-report-nudge";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(name);
    console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}
const says = (name: string, text: string, needle: string) => check(name, text.includes(needle), `expected to contain "${needle}" in:\n${text}`);
const neverSays = (name: string, text: string, needle: string) => check(name, !text.includes(needle), `must not contain "${needle}" in:\n${text}`);

const base = "https://hiddengem-ai.netlify.app";
const nicole = buildSelfReportNudge({ name: "Nicole Araya", slug: "nicole", baseUrl: base, week: { open: 42, dated: 42, late: 26 }, weekday: "Mon" });

says("it is signed as Jarvis", nicole, "*Jarvis - how is your week?*");
says("it greets by first name only", nicole, "Hi Nicole.");
neverSays("and not by the full name in the greeting", nicole, "Hi Nicole Araya");
says("it states her open tasks", nicole, "42 open tasks");
says("her late count", nicole, "26 late");
says("and the late share in the page's own percent form", nicole, "(62% of your dated work)");
says("on a Monday it says this morning", nicole, "this morning");
for (const a of ANSWERS) says(`it lists the answer "${a}" in the page's words`, nicole, `• ${a}`);
says("it links to her own week", nicole, `<${base}/capacity/nicole|Open your week>`);
says("it says who sees the answer", nicole, "Only you and management see the answer");
says("and when it asks", nicole, "Mondays and Thursdays");
says("and that it stops once answered", nicole, "stop for the week once you have answered");
check("it fits Chat's text limit with room to spare", nicole.length < 1200, `${nicole.length} chars`);
check("no em or en dashes", !/[\u2013\u2014]/.test(nicole), "house style");
for (const other of ["Makenna", "Charlotte", "Alicia", "Ananya", "Chiara", "team", "the board's"]) {
  neverSays(`it names no colleague or team figure (${other})`, nicole, other);
}

const thursday = buildSelfReportNudge({ name: "Chiara Henry", slug: "chiara", baseUrl: `${base}/`, week: { open: 29, dated: 29, late: 5 }, weekday: "Thu" });
says("on a Thursday it says right now", thursday, "right now");
says("a trailing slash on the base URL does not double up", thursday, `<${base}/capacity/chiara|`);
neverSays("no double slash in the link", thursday, "//capacity");

const noWeek = buildSelfReportNudge({ name: "Alicia Morin", slug: "alicia", baseUrl: base, week: null, weekday: "Mon" });
says("with no row yet it says so rather than inventing figures", noWeek, "no reading of your week yet");
neverSays("and prints no zero", noWeek, "0 open");

const undated = buildSelfReportNudge({ name: "Kyle Zinger", slug: "kyle", baseUrl: base, week: { open: 20, dated: 0, late: 0 }, weekday: "Mon" });
says("with no dated work it says nothing is counted late", undated, "none of them dated, so nothing is counted late");
neverSays("and never divides by zero into NaN", undated, "NaN");

const row = nudgeLedgerRow("Nicole@HiddenGem.media", "2026-09-07");
check("the ledger key is per person, lower-cased", row.task_gid === "self-report:nicole@hiddengem.media", row.task_gid);
check("with its own kind", row.kind === "capacity-self-report", row.kind);
check("and the New York day as the third key, so one per person per day", row.due_date === "2026-09-07", row.due_date);

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
