// The words of the Asana health update: the twice-weekly read on the whole
// board that goes to an operations manager, not to the person who owns the
// work.
//
// ── WHY THIS IS NOT A NUDGE ───────────────────────────────────────────────
// Leshan, 9 Sep 2026: "Gillian is the Operations Manager, instead of nudges can
// we provide her with Asana health updates." The quiet-ticket check-in asks one
// person about their own stalled tickets and, by design, names nobody else. An
// operations manager needs the opposite: the shape of the whole board, and who
// is carrying what. So this message DOES name people. That is the deliberate
// difference between the two, and the only reason it is allowed here is that
// the recipient is listed as an operations manager in asana_alert_config.
//
// ── IT MUST NOT REPORT AN IMPROVEMENT THAT DID NOT HAPPEN ─────────────────
// The counts come from a sweep of every active board, and that sweep can come
// back incomplete. A partial sweep undercounts, so comparing it with a complete
// one from Monday would read as "overdue is down 12" when nothing has changed.
// When the sweep is incomplete this says so and gives no trend at all, and the
// caller must not store the snapshot.
//
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import type { TimeOfDay } from "./nudge-format";

/** The figures kept between runs so the next one can say which way it is going. */
export type HealthSnapshot = {
  /** New York date of the run that produced these. */
  day: string;
  overdue: number;
  dueToday: number;
  dueThisWeek: number;
  quiet: number;
};

export type Person = { name: string; count: number };

export type HealthInput = {
  firstName: string | null;
  when: TimeOfDay;
  now: HealthSnapshot;
  /** The last COMPLETE sweep, for the trend. Null on the first ever run. */
  previous: HealthSnapshot | null;
  oldestOverdue: { name: string; dueDate: string; owner: string | null; url: string | null } | null;
  /** Who the overdue work sits with, biggest first. */
  overdueBy: Person[];
  /** Who on the watched team has work that has gone quiet, biggest first. */
  quietBy: Person[];
  waiting: { count: number; longestDays: number; owner: string | null } | null;
  /** False when the Asana sweep did not finish. */
  complete: boolean;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const asDate = (d: string) => new Date(`${d}T12:00:00Z`);
const fmtDate = (d: string) => `${MONTHS[asDate(d).getUTCMonth()]} ${asDate(d).getUTCDate()}`;
const daysBetween = (from: string, to: string) => Math.round((asDate(to).getTime() - asDate(from).getTime()) / 86400000);

/** "since Thursday" while that is unambiguous, "since Aug 27" once it is not. */
export function sinceWhen(previousDay: string, today: string): string {
  const gap = daysBetween(previousDay, today);
  return gap > 0 && gap < 7 ? `since ${DAYS[asDate(previousDay).getUTCDay()]}` : `since ${fmtDate(previousDay)}`;
}

/** "up 6", "down 4", "unchanged". */
export function movement(now: number, before: number): string {
  const d = now - before;
  if (d === 0) return "unchanged";
  return d > 0 ? `up ${d}` : `down ${-d}`;
}

/** "Vicky (12) and Charlotte (9)", or one name, or "". */
export function nameCounts(people: Person[], limit = 2): string {
  const top = people.filter((p) => p.count > 0).slice(0, limit).map((p) => `${p.name.trim().split(/\s+/)[0]} (${p.count})`);
  if (top.length === 0) return "";
  if (top.length === 1) return top[0];
  return `${top.slice(0, -1).join(", ")} and ${top[top.length - 1]}`;
}

/** "AnhTuan 4, Brandon 4, Kyle 1". First names, biggest first. */
export function quietRoll(people: Person[]): string {
  return people.filter((p) => p.count > 0).map((p) => `${p.name.trim().split(/\s+/)[0]} ${p.count}`).join(", ");
}

function greet(firstName: string | null, when: TimeOfDay): string {
  const hello = when === "morning" ? "Morning" : when === "afternoon" ? "Afternoon" : "Evening";
  return firstName ? `${hello} ${firstName.trim().split(/\s+/)[0]}.` : `${hello}.`;
}

export function buildHealthUpdate(input: HealthInput): string {
  const n = input.now;
  const lines: string[] = [greet(input.firstName, input.when), ""];

  lines.push(
    `Asana across the agency: ${n.overdue} overdue, ${n.dueToday} due today, ${n.dueThisWeek} due over the next week.`
  );

  // The trend, only when both sides of the comparison are whole.
  if (!input.complete) {
    lines.push("", "That sweep did not finish, so those counts are a floor rather than the whole picture, and I am not comparing them with last time.");
  } else if (input.previous) {
    const overdue = movement(n.overdue, input.previous.overdue);
    const when = sinceWhen(input.previous.day, n.day);
    lines.push("", overdue === "unchanged" ? `Overdue is unchanged ${when}.` : `Overdue is ${overdue} ${when}.`);
  }

  const detail: string[] = [];
  if (input.oldestOverdue) {
    const o = input.oldestOverdue;
    const link = o.url ? `<${o.url}|${o.name}>` : o.name;
    const owner = o.owner ? `, with ${o.owner.trim().split(/\s+/)[0]}` : ", with nobody assigned";
    detail.push(`The oldest is ${link}, due ${fmtDate(o.dueDate)}${owner}.`);
  }
  const concentration = nameCounts(input.overdueBy);
  if (concentration) detail.push(`Most of the overdue sits with ${concentration}.`);
  if (detail.length > 0) lines.push("", detail.join(" "));

  const roll = quietRoll(input.quietBy);
  if (roll) {
    const heads = input.quietBy.filter((p) => p.count > 0).length;
    lines.push(
      "",
      `On the web team, ${heads === 1 ? "one person has" : `${heads} people have`} work that has gone quiet: ${roll}. Each of them gets a check-in from me about it.`
    );
  } else {
    lines.push("", "Nothing on the web team has gone quiet, so there is nobody for me to chase this time.");
  }

  if (input.waiting && input.waiting.count > 0) {
    const who = input.waiting.owner ? ` The longest is ${input.waiting.owner.trim().split(/\s+/)[0]}'s, at ${input.waiting.longestDays} days.` : "";
    lines.push("", `${input.waiting.count === 1 ? "One ticket is" : `${input.waiting.count} tickets are`} down as waiting on a third party.${who}`);
  }

  lines.push("", "Ask me for any of these lists and I will pull it up.");
  return lines.join("\n");
}
