// Proof of the words Jarvis sends when it asks for a status on quiet Asana
// tickets (src/lib/ops-agent/nudge-format.ts), and of the caps that keep the
// message from nagging. Pure: no network, no clock.
//
//   npx tsx scripts/update-nudges-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.

import { buildNudgeMessage, MAX_PER_PERSON, MAX_TOTAL } from "../src/lib/ops-agent/nudge-format";
import { parseNudgeRecipients, runMarkerRow, RUN_MARKER_KIND } from "../src/lib/ops-agent/update-nudges-run";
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
const says = (name: string, text: string, needle: string) => check(name, text.includes(needle), `expected to contain "${needle}" in:\n${text}`);
const neverSays = (name: string, text: string, needle: string) => check(name, !text.includes(needle), `must not contain "${needle}" in:\n${text}`);

let n = 0;
function task(email: string, name: string, extra: Partial<QuietTask> = {}): QuietTask {
  n += 1;
  return {
    gid: `g${n}`,
    name,
    due_on: null,
    due_at: null,
    completed: false,
    assignee: { gid: `u-${email}`, name: email.split("@")[0].replace(/^./, (c) => c.toUpperCase()), email },
    permalink_url: `https://app.asana.com/0/1/${n}`,
    modified_at: "2026-09-01T12:00:00Z",
    quietDays: 6,
    waitingTag: false,
    dueDate: "2026-09-12",
    projectGids: ["p1"],
    ...extra,
  } as QuietTask;
}

// ── One person's DM: the shape the worker sends ───────────────────────────
const mine = [
  task("leshan@hiddengem.media", "Fix the booking widget on Taberg Falls"),
  task("leshan@hiddengem.media", "DNS for the new client site", { waitingTag: true, quietDays: 9, dueDate: null }),
];
const dm = buildNudgeMessage(mine, new Map(), { nameHeader: false });
says("it is signed as Jarvis", dm.text, "*Jarvis - quiet tickets check-in*");
says("it asks for a one-line status", dm.text, "A one-line status on each");
says("and says where to answer", dm.text, "reply here or comment on the task");
says("each ticket is a link", dm.text, "<https://app.asana.com/0/1/1|Fix the booking widget on Taberg Falls>");
says("with its due date", dm.text, "due Sep 12");
says("or 'no due date' when it has none", dm.text, "no due date");
says("a waiting tag is called out", dm.text, "⏳ waiting on 3rd party");
says("and how long it has been quiet", dm.text, "quiet 9d");
neverSays("in a DM the reader's own name is not a header", dm.text, "*Leshan*");
check("the message is under Chat's limit", dm.text.length < 4096, `${dm.text.length} chars`);
check("shown lists exactly the tickets in the message", dm.shown.length === 2 && dm.shown[0].gid === "g1" && dm.shown[1].gid === "g2");
neverSays("no overflow trailer when nothing is hidden", dm.text, "more quiet ticket");

// ── The room shape still works for anyone who asks for it ─────────────────
const room = buildNudgeMessage(mine, new Map(), { nameHeader: true });
says("with the header on, the person's name sits above their tickets", room.text, "*Leshan*");
const mentioned = buildNudgeMessage(mine, new Map([["leshan@hiddengem.media", "<users/123>"]]));
says("and a known mention replaces the name (default header on)", mentioned.text, "<users/123>");

// ── Caps: at most 3 per person, overflow counted not spammed ──────────────
const five = Array.from({ length: 5 }, (_, i) => task("kyle@hiddengem.media", `Ticket ${i + 1}`));
const capped = buildNudgeMessage(five, new Map(), { nameHeader: false });
check(`at most ${MAX_PER_PERSON} tickets per person`, capped.shown.length === MAX_PER_PERSON, `${capped.shown.length}`);
says("the two left out are counted", capped.text, "...and 2 more quiet ticket(s)");
says("and the reader is told how to get them", capped.text, "ask me for the full list");
check("shown is the first three, in order", capped.shown.map((t) => t.name).join(",") === "Ticket 1,Ticket 2,Ticket 3");

// ── Caps: at most 12 per message across people (the room shape) ───────────
const many: QuietTask[] = [];
for (const who of ["a", "b", "c", "d", "e"]) for (let i = 0; i < 3; i += 1) many.push(task(`${who}@hiddengem.media`, `${who} ticket ${i + 1}`));
const total = buildNudgeMessage(many, new Map());
check(`at most ${MAX_TOTAL} tickets in one message`, total.shown.length === MAX_TOTAL, `${total.shown.length}`);
says("the rest are counted", total.text, "...and 3 more quiet ticket(s)");

// ── Nothing quiet: the worker never calls this, but if it did ─────────────
const empty = buildNudgeMessage([], new Map(), { nameHeader: false });
check("an empty list yields no tickets shown", empty.shown.length === 0);

// ── A long name is trimmed, not allowed to blow the line ──────────────────
const long = buildNudgeMessage([task("a@hiddengem.media", "x".repeat(120))], new Map(), { nameHeader: false });
says("a long ticket name is cut with an ellipsis", long.text, `${"x".repeat(69)}\u2026`);

// ── House style, on every shape the builder can produce ───────────────────
for (const [name, text] of [["dm", dm.text], ["room", room.text], ["mentioned", mentioned.text], ["capped", capped.text], ["total", total.text], ["long", long.text]] as const) {
  check(`no em or en dashes (${name})`, !/[\u2013\u2014]/.test(text), "house style");
}

// ── The recipient list: one parser for the worker's ?to= and the dry script ─
check("addresses are trimmed, lower-cased and deduplicated", parseNudgeRecipients(" Kyle@HiddenGem.media , kyle@hiddengem.media,").join(",") === "kyle@hiddengem.media");
check("a bare name is not an address", parseNudgeRecipients("kyle").length === 0);
check("a stray token is dropped, the addresses kept", parseNudgeRecipients("a@x.com, b, c@x.com").join(",") === "a@x.com,c@x.com");
check("empty and null parse to nothing", parseNudgeRecipients("").length === 0 && parseNudgeRecipients(null).length === 0 && parseNudgeRecipients(undefined).length === 0);
const marker = runMarkerRow("2026-09-10");
check("the day marker is keyed by day, in its own kind, away from ticket gids", marker.task_gid === "run:2026-09-10" && marker.kind === RUN_MARKER_KIND && String(marker.kind) !== "nudge" && marker.due_date === "2026-09-10");

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
