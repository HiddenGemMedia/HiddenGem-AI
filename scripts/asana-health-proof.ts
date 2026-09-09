// Proof of the Asana health update (src/lib/ops-agent/health-format.ts), the
// message an operations manager gets twice a week. Pure: no network, no clock.
//
//   npx tsx scripts/asana-health-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.
//
// The two things most worth pinning are not wording. First, a manager's message
// NAMES PEOPLE, which every other Jarvis DM is forbidden to do, so the rule that
// permits it must be visible and tested. Second, the trend line must never
// report an improvement that did not happen: an incomplete Asana sweep
// undercounts, so comparing it with a whole one would read as progress.

import { buildHealthUpdate, movement, sinceWhen, nameCounts, quietRoll, type HealthSnapshot } from "../src/lib/ops-agent/health-format";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) { passed += 1; console.log(`PASS  ${name}`); }
  else { failures.push(name); console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`); }
}
const says = (n: string, t: string, needle: string) => check(n, t.includes(needle), `expected "${needle}" in:\n${t}`);
const neverSays = (n: string, t: string, needle: string) => check(n, !t.includes(needle), `must not contain "${needle}" in:\n${t}`);

const TODAY = "2026-09-09";
const now: HealthSnapshot = { day: TODAY, overdue: 101, dueToday: 66, dueThisWeek: 183, quiet: 10 };
const monday: HealthSnapshot = { day: "2026-09-07", overdue: 95, dueToday: 40, dueThisWeek: 170, quiet: 8 };
const base = {
  firstName: "Gillian Conley",
  when: "morning" as const,
  now,
  previous: monday,
  oldestOverdue: { name: "PMS & StayFi Integration", dueDate: "2026-08-07", owner: "Shawal Nazir", url: "https://app.asana.com/0/1/9" },
  overdueBy: [{ name: "Vicky Si", count: 15 }, { name: "Lily Phanthavong", count: 14 }, { name: "Alicia Morin", count: 3 }],
  quietBy: [{ name: "AnhTuan Bui", count: 4 }, { name: "Brandon Nguyen", count: 4 }, { name: "Kyle Zinger", count: 1 }],
  waiting: null,
  complete: true,
};
const msg = buildHealthUpdate(base);

// ── The shape of it ───────────────────────────────────────────────────────
says("it greets her by first name", msg, "Morning Gillian.");
neverSays("not by her full name", msg, "Gillian Conley");
says("the three headline figures are one sentence", msg, "Asana across the agency: 101 overdue, 66 due today, 183 due over the next week.");
says("the oldest overdue is named, dated and owned", msg, "The oldest is <https://app.asana.com/0/1/9|PMS & StayFi Integration>, due Aug 7, with Shawal.");
says("it says where the overdue is concentrated", msg, "Most of the overdue sits with Vicky (15) and Lily (14).");
says("it rolls up the quiet work by person", msg, "3 people have work that has gone quiet: AnhTuan 4, Brandon 4, Kyle 1");
check("the headcount counts PEOPLE, not tickets (10 tickets across 3 people)", msg.includes("3 people") && !msg.includes("10 people"));
says("and says they are being chased", msg, "Each of them gets a check-in from me about it.");
says("it offers the detail rather than dumping it", msg, "Ask me for any of these lists and I will pull it up.");
check("no em or en dashes", !/[–—]/.test(msg), "house style");
check("it fits Google Chat with room to spare", msg.length < 1600, `${msg.length} chars`);

// ── A manager's message names people. Every personal DM must not. ─────────
check("this message names colleagues, which is the whole point of it", ["Vicky", "Lily", "AnhTuan", "Brandon", "Kyle", "Shawal"].every((n) => msg.includes(n)));

// ── The trend, and the honesty of it ──────────────────────────────────────
says("it says which way overdue is going, and since when", msg, "Overdue is up 6 since Monday.");
check("movement counts up", movement(101, 95) === "up 6");
check("and down", movement(95, 101) === "down 6");
check("and says unchanged rather than up 0", movement(50, 50) === "unchanged");
says("unchanged reads as a sentence", buildHealthUpdate({ ...base, previous: { ...monday, overdue: 101 } }), "Overdue is unchanged since Monday.");
check("a recent baseline is named by weekday", sinceWhen("2026-09-07", TODAY) === "since Monday");
check("an older one by date, since the weekday would be ambiguous", sinceWhen("2026-08-27", TODAY) === "since Aug 27");
check("a baseline exactly a week old uses the date", sinceWhen("2026-09-02", TODAY) === "since Sep 2");

const firstRun = buildHealthUpdate({ ...base, previous: null });
neverSays("the first ever run claims no trend", firstRun, "Overdue is");
says("but still reports the figures", firstRun, "101 overdue");

// THE ONE THAT MATTERS: a partial sweep must not look like progress.
const partial = buildHealthUpdate({ ...base, complete: false, now: { ...now, overdue: 40 } });
says("an incomplete sweep says so", partial, "That sweep did not finish, so those counts are a floor");
neverSays("and gives no trend at all", partial, "Overdue is");
neverSays("so it cannot report a fall that did not happen", partial, "down");

// ── Edges ─────────────────────────────────────────────────────────────────
const calm = buildHealthUpdate({ ...base, quietBy: [] });
says("with nothing quiet it says so plainly", calm, "Nothing on the web team has gone quiet");
neverSays("and names nobody to chase", calm, "check-in from me");
const one = buildHealthUpdate({ ...base, quietBy: [{ name: "Kyle Zinger", count: 2 }] });
says("one person reads as one person", one, "one person has work that has gone quiet: Kyle 2");
const unowned = buildHealthUpdate({ ...base, oldestOverdue: { name: "Orphan", dueDate: "2026-08-01", owner: null, url: null } });
says("an unassigned oldest item says so", unowned, "with nobody assigned");
neverSays("and renders no empty link", unowned, "<|");
const waiting = buildHealthUpdate({ ...base, waiting: { count: 3, longestDays: 21, owner: "Brandon Nguyen" } });
says("third-party waits are surfaced", waiting, "3 tickets are down as waiting on a third party.");
says("with the worst one named", waiting, "The longest is Brandon's, at 21 days.");
const oneWait = buildHealthUpdate({ ...base, waiting: { count: 1, longestDays: 9, owner: null } });
says("one wait reads as one", oneWait, "One ticket is down as waiting on a third party.");
check("no counts helper output when nobody has any", nameCounts([{ name: "A", count: 0 }]) === "");
check("a single owner needs no 'and'", nameCounts([{ name: "Vicky Si", count: 4 }]) === "Vicky (4)");
check("the roll is first names only", quietRoll([{ name: "AnhTuan Bui", count: 2 }]) === "AnhTuan 2");
const noName = buildHealthUpdate({ ...base, firstName: null });
says("an unknown recipient still gets a greeting", noName, "Morning.");
neverSays("and never greets a null", noName, "null");
check("afternoon and evening greetings follow the clock", buildHealthUpdate({ ...base, when: "afternoon" }).startsWith("Afternoon Gillian.") && buildHealthUpdate({ ...base, when: "evening" }).startsWith("Evening Gillian."));
check("the same input always produces the same message", buildHealthUpdate(base) === buildHealthUpdate(base));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
