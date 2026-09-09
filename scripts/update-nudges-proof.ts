// Proof of the words Jarvis sends when somebody's Asana tickets have gone
// quiet (src/lib/ops-agent/nudge-format.ts). Pure: no network, no clock.
//
//   npx tsx scripts/update-nudges-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.
//
// The message was rewritten on 9 Sep 2026 to read like a colleague rather than
// a system notification, so most of what is pinned here is TONE as much as
// fact: no field syntax, durations and dates said the way people say them, and
// a question rather than an instruction. The load-bearing invariants are
// unchanged: at most three tickets, `shown` matches the text exactly because
// the cooldown ledger stamps from it, and nobody else's name ever appears.

import { buildNudgeMessage, humanDue, humanQuiet, timeOfDay, MAX_PER_PERSON, CHAR_BUDGET } from "../src/lib/ops-agent/nudge-format";
import type { QuietTask } from "../src/lib/ops-agent/asana";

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
const says = (name: string, text: string, needle: string) => check(name, text.includes(needle), `expected "${needle}" in:\n${text}`);
const neverSays = (name: string, text: string, needle: string) => check(name, !text.includes(needle), `must not contain "${needle}" in:\n${text}`);

const TODAY = "2026-09-09";
let n = 0;
function task(name: string, extra: Partial<QuietTask> = {}): QuietTask {
  n += 1;
  return {
    gid: `g${n}`, name, due_on: null, due_at: null, completed: false,
    assignee: { gid: "u1", name: "Leshan Patterson", email: "leshan@hiddengem.media" },
    permalink_url: `https://app.asana.com/0/1/${n}`,
    modified_at: "2026-09-01T12:00:00Z", quietDays: 6, waitingTag: false,
    dueDate: "2026-09-12", projectGids: ["p1"], ...extra,
  } as QuietTask;
}

// ── Dates and durations, said the way a person says them ──────────────────
check("a past due date is called overdue, with the date", humanDue("2026-08-07", TODAY) === "overdue since Aug 7", humanDue("2026-08-07", TODAY));
check("today is today", humanDue("2026-09-09", TODAY) === "due today");
check("tomorrow is tomorrow", humanDue("2026-09-10", TODAY) === "due tomorrow");
check("this week is named by its day", humanDue("2026-09-11", TODAY) === "due Friday", humanDue("2026-09-11", TODAY));
check("further out gets a date", humanDue("2026-09-22", TODAY) === "due Sep 22", humanDue("2026-09-22", TODAY));
check("no due date is said plainly", humanDue(null, TODAY) === "no due date");
check("a few days is counted", humanQuiet(5) === "nothing for 5 days");
check("a week is a week", humanQuiet(7) === "nothing for a week");
check("nine days is over a week", humanQuiet(9) === "nothing for over a week");
check("a fortnight is two weeks", humanQuiet(15) === "nothing for two weeks");
check("a month is a month, not 32 days", humanQuiet(32) === "nothing for over a month", humanQuiet(32));
check("very old is months", humanQuiet(200) === "nothing for months");
neverSays("no field syntax survives anywhere", humanQuiet(32), "32d");
check("the scheduled 11:07 send greets the morning", timeOfDay(11 * 60 + 7) === "morning");
check("the 13:07 send greets the afternoon", timeOfDay(13 * 60 + 7) === "afternoon");
check("a night test send greets the evening", timeOfDay(22 * 60) === "evening");

// ── One ticket: a sentence, not a list of one ─────────────────────────────
const one = buildNudgeMessage([task("AI Content Batch 2", { quietDays: 9, dueDate: "2026-09-11" })], { firstName: "Kyle Zinger", when: "morning", today: TODAY });
says("it opens like a person", one.text, "Morning Kyle.");
neverSays("and not with a system header", one.text, "*Jarvis");
neverSays("nor with an italic instruction line", one.text, "_A one-line status");
says("it names the ticket as a link", one.text, "<https://app.asana.com/0/1/1|AI Content Batch 2>");
says("it says how long in words", one.text, "has had nothing on it for over a week");
says("and when it is due, by day name", one.text, "is due Friday and");
says("it asks a question", one.text, "Where has it got to?");
says("and offers to do the writing", one.text, "I will put it on the ticket for you");
neverSays("a single ticket is not bulleted", one.text, "•");
check("no em or en dashes", !/[–—]/.test(one.text), "house style");

// ── Several tickets ───────────────────────────────────────────────────────
const many = buildNudgeMessage(
  [
    task('Remove North Carolina from "All Listings"', { quietDays: 32, dueDate: "2026-08-07" }),
    task("FLOHOM Update with Clients Feedback", { quietDays: 18, dueDate: "2026-08-07" }),
    task("THE COHOST", { quietDays: 15, dueDate: "2026-08-24" }),
  ],
  { firstName: "Leshan Patterson", when: "afternoon", today: TODAY }
);
says("the afternoon greeting", many.text, "Afternoon Leshan.");
says("it counts them in words, as a sentence", many.text, "Three of your tickets have gone quiet");
check("the count is capitalised, not a bare word", !/^\s*three of your/m.test(many.text), "sentence must not open lower case");
says("and leads with the worst one", many.text, "the oldest has had nothing on it for over a month");
says("each ticket is a bullet with its state", many.text, '• <https://app.asana.com/0/1/2|Remove North Carolina from "All Listings">, overdue since Aug 7, nothing for over a month');
says("it asks for a line on each", many.text, "Could you give me a line on each?");
check("all three are named", many.shown.length === 3);
check("no em or en dashes", !/[–—]/.test(many.text), "house style");
for (const other of ["Makenna", "Charlotte", "Alicia", "Ananya", "Chiara", "Nicole", "the team"]) {
  neverSays(`nobody else appears in a person's DM (${other})`, many.text, other);
}

// ── Waiting on a third party is said, not tagged ──────────────────────────
const waiting = buildNudgeMessage([task("DNS for the new client site", { waitingTag: true, quietDays: 21, dueDate: null })], { firstName: "Kyle", when: "morning", today: TODAY });
says("it says what waiting means in words", waiting.text, "is down as waiting on a third party and has had nothing on it for three weeks");
says("and asks the question that fits", waiting.text, "Has it come back to you?");
neverSays("no hourglass field", waiting.text, "⏳");

// ── The cap, and what is held back ────────────────────────────────────────
const five = buildNudgeMessage(Array.from({ length: 5 }, (_, i) => task(`Ticket ${i + 1}`)), { firstName: "Ananya", when: "morning", today: TODAY });
check(`at most ${MAX_PER_PERSON} tickets are named`, five.shown.length === MAX_PER_PERSON, `${five.shown.length}`);
says("the rest are offered, not dumped", five.text, "There are 2 more in the same state, say the word and I will send them over.");
check("shown lists exactly the named tickets, in order", five.shown.map((t) => t.name).join(",") === "Ticket 1,Ticket 2,Ticket 3");
for (const t of five.shown) says(`the ledger stamps only what was named (${t.name})`, five.text, t.name);
neverSays("and a ticket that was held back is not named", five.text, "Ticket 4");
const four = buildNudgeMessage(Array.from({ length: 4 }, (_, i) => task(`T${i + 1}`)), { firstName: "Ananya", when: "morning", today: TODAY });
says("one held back is said in the singular", four.text, "There is one more in the same state");

// ── Edges ─────────────────────────────────────────────────────────────────
check("no tickets means no message at all", buildNudgeMessage([], { firstName: "Kyle", when: "morning", today: TODAY }).text === "");
const noName = buildNudgeMessage([task("Something")], { firstName: null, when: "morning", today: TODAY });
says("an unknown name still greets, without a blank", noName.text, "Morning.");
neverSays("and never greets a null", noName.text, "null");
const overdue = buildNudgeMessage([task("THE COHOST", { quietDays: 15, dueDate: "2026-08-24" })], { firstName: "Leshan", when: "morning", today: TODAY });
says("an overdue single ticket reads as one sentence", overdue.text, "was due Aug 24 and has had nothing on it for two weeks. Where has it got to?");
const undated = buildNudgeMessage([task("No date here", { dueDate: null, quietDays: 9 })], { firstName: "Kyle", when: "morning", today: TODAY });
says("with no due date the sentence still runs", undated.text, "No date here> has had nothing on it for over a week. Where has it got to?");
neverSays("and invents no date", undated.text, "due");
const long = buildNudgeMessage([task("x".repeat(120))], { firstName: "Kyle", when: "morning", today: TODAY });
says("a long ticket name is trimmed", long.text, `${"x".repeat(69)}…`);
check("every message fits Google Chat", [one, many, waiting, five, four, long].every((m) => m.text.length < CHAR_BUDGET), "over budget");
// Same INPUT, not merely the same call: the helper mints a new permalink each
// time it is used, so the task is built once and passed to both.
const stable = task("Same", { quietDays: 9 });
check(
  "the same input always produces the same message",
  buildNudgeMessage([stable], { firstName: "Kyle", when: "morning", today: TODAY }).text ===
    buildNudgeMessage([stable], { firstName: "Kyle", when: "morning", today: TODAY }).text
);

// ── Every ticket named is a link into Asana. Leshan, 9 Sep: "leave links to
//    the asana tickets". Pinned for every shape the message can take, so no
//    later rewrite of the prose can quietly drop them. ─────────────────────
for (const [shape, built] of [["one", one], ["several", many], ["waiting", waiting], ["capped", five], ["overdue", overdue], ["undated", undated]] as const) {
  check(
    `every ticket named carries its Asana link (${shape})`,
    built.shown.every((t) => built.text.includes(`<${t.permalink_url}|`)),
    built.text
  );
  check(
    `the link is on the ticket's own name (${shape})`,
    built.shown.every((t) => built.text.includes(`<${t.permalink_url}|${t.name.trim().slice(0, 69)}`)),
    built.text
  );
}
const noLink = buildNudgeMessage([task("No permalink", { permalink_url: undefined as unknown as string })], { firstName: "Kyle", when: "morning", today: TODAY });
says("a ticket Asana gave no link for is still named", noLink.text, "No permalink");
neverSays("and never renders a broken link", noLink.text, "<undefined");

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
