// The words Jarvis sends when somebody's Asana tickets have gone quiet.
//
// ── IT HAS TO READ LIKE A PERSON WROTE IT ─────────────────────────────────
// Leshan, 9 Sep 2026: "Jarvis should communicate like how a real person would,
// and not like a robot with the DM." The old version opened with a bold title,
// an italic instruction and a row of fields ("quiet 32d"), which is the shape
// of a system notification, not of a colleague asking how something is going.
// It reads as prose now: a greeting, what Jarvis noticed, the tickets, and a
// question. Durations are said the way people say them ("nothing for over a
// month", not "quiet 32d") and dates the way people read them ("overdue since
// Aug 7", "due Friday", not "due 2026-09-12").
//
// Nothing here is random. Every difference between two messages comes from the
// facts: how many tickets, how long they have been sitting, what time it was
// sent. So the same input always produces the same message and the proof can
// pin it (scripts/update-nudges-proof.ts).
//
// ── WHAT MUST NOT CHANGE ──────────────────────────────────────────────────
// One reader per message. `shown` is authoritative for the cooldown ledger:
// only tickets actually named may be stamped, so anything held back by the cap
// stays eligible for the next run. At most MAX_PER_PERSON tickets, under
// CHAR_BUDGET, and no colleague or team figure ever appears in somebody's DM.
//
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import type { QuietTask } from "./asana";

export const MAX_PER_PERSON = 3;
export const CHAR_BUDGET = 3800; // headroom under Google Chat's 4096
const NAME_MAX = 70;

export type TimeOfDay = "morning" | "afternoon" | "evening";

/** The New York time of day from minutes since midnight, for the greeting.
 *  The scheduled runs are 11:07 and 13:07 ET, so this is normally morning or
 *  afternoon; a test send at night says evening rather than pretending. An
 *  unreadable clock falls back to the scheduled case. */
export function timeOfDay(minutesSinceMidnight: number): TimeOfDay {
  if (!Number.isFinite(minutesSinceMidnight) || minutesSinceMidnight < 12 * 60) return "morning";
  return minutesSinceMidnight < 17 * 60 ? "afternoon" : "evening";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const COUNT_WORDS = ["no", "one", "two", "three"];

const asDate = (d: string) => new Date(`${d}T12:00:00Z`);
const fmtDate = (d: string) => `${MONTHS[asDate(d).getUTCMonth()]} ${asDate(d).getUTCDate()}`;
const daysBetween = (from: string, to: string) => Math.round((asDate(to).getTime() - asDate(from).getTime()) / 86400000);

/** A due date the way somebody would say it out loud. */
export function humanDue(dueDate: string | null, today: string): string {
  if (!dueDate) return "no due date";
  const diff = daysBetween(today, dueDate);
  if (diff < 0) return `overdue since ${fmtDate(dueDate)}`;
  if (diff === 0) return "due today";
  if (diff === 1) return "due tomorrow";
  if (diff <= 6) return `due ${DAYS[asDate(dueDate).getUTCDay()]}`;
  return `due ${fmtDate(dueDate)}`;
}

/** How long it has sat, in the words people actually use. */
export function humanQuiet(days: number): string {
  if (days <= 1) return "nothing since yesterday";
  if (days < 7) return `nothing for ${days} days`;
  if (days === 7) return "nothing for a week";
  if (days < 14) return "nothing for over a week";
  if (days < 21) return "nothing for two weeks";
  if (days < 28) return "nothing for three weeks";
  if (days < 45) return "nothing for over a month";
  if (days < 75) return "nothing for two months";
  return "nothing for months";
}

/** The due date as a clause inside a sentence: "was due Aug 24", "is due Friday". */
function dueClause(dueDate: string | null, today: string): string {
  if (!dueDate) return "";
  return daysBetween(today, dueDate) < 0 ? `was due ${fmtDate(dueDate)}` : `is ${humanDue(dueDate, today)}`;
}

/** "nothing for two weeks" as something a ticket has had. */
const hasHad = (days: number) => `has had ${humanQuiet(days).replace(/^nothing/, "nothing on it")}`;

function greet(firstName: string | null, when: TimeOfDay): string {
  const hello = when === "morning" ? "Morning" : when === "afternoon" ? "Afternoon" : "Evening";
  return firstName ? `${hello} ${firstName}.` : `${hello}.`;
}

function label(t: QuietTask): string {
  const name = t.name.trim().length > NAME_MAX ? `${t.name.trim().slice(0, NAME_MAX - 1)}…` : t.name.trim();
  return t.permalink_url ? `<${t.permalink_url}|${name}>` : name;
}

function detail(t: QuietTask, today: string): string {
  const bits = [humanDue(t.dueDate, today)];
  if (t.waitingTag) bits.push("down as waiting on a third party");
  bits.push(humanQuiet(t.quietDays));
  return bits.join(", ");
}

/**
 * The message for ONE person, and the tickets it actually names.
 *
 * `firstName` greets them; pass null and the greeting simply has no name. `today`
 * is the New York date the message is sent on, which is what "overdue" and "due
 * Friday" are measured against.
 */
export function buildNudgeMessage(
  tasks: QuietTask[],
  opts: { firstName?: string | null; when?: TimeOfDay; today: string }
): { text: string; shown: QuietTask[] } {
  const when = opts.when ?? "morning";
  const first = (opts.firstName ?? "").trim().split(/\s+/)[0] || null;
  const today = opts.today;
  const shown: QuietTask[] = [];
  for (const t of tasks.slice(0, MAX_PER_PERSON)) {
    const line = `• ${label(t)}, ${detail(t, today)}`;
    if (shown.length > 0 && line.length > CHAR_BUDGET / MAX_PER_PERSON) break;
    shown.push(t);
  }
  const hidden = tasks.length - shown.length;

  if (shown.length === 0) return { text: "", shown };

  const lines: string[] = [greet(first, when), ""];

  if (shown.length === 1) {
    const t = shown[0];
    const due = dueClause(t.dueDate, today);
    const opener = t.waitingTag
      ? `${label(t)} is down as waiting on a third party and ${hasHad(t.quietDays)}. Has it come back to you?`
      : `${label(t)} ${due ? `${due} and ` : ""}${hasHad(t.quietDays)}. Where has it got to?`;
    lines.push(opener, "", "Tell me here and I will put it on the ticket for you, so you do not have to go into Asana.");
  } else {
    const oldest = shown.reduce((a, b) => (b.quietDays > a.quietDays ? b : a));
    const count = COUNT_WORDS[shown.length] ?? String(shown.length);
    lines.push(
      `${count[0].toUpperCase()}${count.slice(1)} of your tickets have gone quiet, and the oldest ${hasHad(oldest.quietDays)}.`,
      ""
    );
    for (const t of shown) lines.push(`• ${label(t)}, ${detail(t, today)}`);
    lines.push("", "Could you give me a line on each? Tell me here and I will put it on the tickets for you.");
  }

  if (hidden > 0) {
    lines.push("", hidden === 1 ? "There is one more in the same state, say the word and I will send it over." : `There are ${hidden} more in the same state, say the word and I will send them over.`);
  }

  let text = lines.join("\n");
  if (text.length > CHAR_BUDGET) text = `${text.slice(0, CHAR_BUDGET - 1)}…`;
  return { text, shown };
}
