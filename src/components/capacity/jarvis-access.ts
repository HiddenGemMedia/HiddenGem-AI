import { canUseAgents } from "@/lib/agent-access";
import {
  bandLabel,
  calibratedFrom,
  ceilingSentence,
  dueLabel,
  estimateLabel,
  fleetLede,
  fleetSublede,
  fmt,
  freshness,
  noActionsReason,
  overdueShare,
  pct,
  rankPeople,
  rankedActions,
  roomLabel,
  selfReportPhrase,
  totalHeadroom,
  movedLabel,
  touchedLabel,
  undated,
  weekOf,
  type FleetSnapshot,
  type PersonWeek,
  type WithRoom,
} from "./model";
import type { PersonBundle, PersonTask } from "./read";
import { LATE_RULE, effectiveDueDate } from "@/lib/capacity/lateness";

// Who may use Jarvis on /capacity, and what Jarvis may see once they do.
//
// ── TWO ACCESS SYSTEMS MEET HERE, AND THEY ARE NOT THE SAME ONE (PLAN 8e) ──
// Seeing /capacity is decided by resolveCapacityViewer in ./access.ts. Using
// Jarvis at all is decided by the agent_access allowlist, which is the same
// table that gates the Operations Agent chat, read through the same function
// (canUseAgents) so the two surfaces cannot disagree about who has the
// assistant. That function's rules are inherited unchanged, including the one
// worth knowing about: an EMPTY allowlist means every @hiddengem.media address,
// which agent-access.ts documents as a bootstrap convenience that migration
// 00040's seeded owner row makes unreachable on any migrated database. A read
// failure there is a denial, never an empty list.
//
// An account manager may therefore legitimately have her own week and no
// assistant. When that happens the views do not render the panel at all
// (GAUNTLET 11), rather than rendering it and refusing everything, which reads
// as broken rather than as not-granted.
//
// ── AND WHAT JARVIS IS ALLOWED TO ANSWER FROM ─────────────────────────────
// The same stored rows the page rendered, so an answer can never disagree with
// the figure beside it (PLAN 8e: "if Jarvis says nine and the chart says eight,
// the whole thing loses its credibility"). This file turns those rows into a
// plain-text fact sheet, and that sheet is the whole of what the model sees.
//
// The sheet is built HERE, in pure functions, rather than inside the route, so
// scripts/capacity-views-proof.ts can prove the property PLAN 7a exists for: a
// viewer who may not see her colleagues gets a sheet that does not contain
// their names. That holds structurally rather than by filtering. loadPerson
// returns `others` empty for a non-management viewer, nothing in this file
// reads a table, and the fleet sheet is only ever built from a loadFleet the
// route refuses to run for anyone but management (see effectiveScope).

/**
 * Whether this signed-in person may use Jarvis anywhere on /capacity.
 *
 * Fails CLOSED on every path: a blank address, a thrown read, a rejected
 * promise. canUseAgents already returns false on a failed read; the catch here
 * is the second defence, not the first, for the same reason access.ts keeps
 * one around canSeeAllCapacity.
 */
export async function canUseJarvis(email: string): Promise<boolean> {
  const e = (email ?? "").trim().toLowerCase();
  if (!e) return false;
  try {
    return (await canUseAgents(e)) === true;
  } catch {
    return false;
  }
}

/** What the panel asks about. `name` and `ownWeek` on the panel's own scope
 *  prop are display hints and never reach this type: the route re-derives both
 *  from the viewer's session. */
export type JarvisScope = { kind: "fleet" } | { kind: "person"; slug: string };

/**
 * The scope the route actually reads for, given who is asking.
 *
 * A non-management viewer asking "across the fleet" is answered about her own
 * week and nothing else, which is what the fleet page itself does for her
 * (page.tsx redirects her to /capacity/me). A person scope is never widened
 * here: loadPerson enforces it in the query and returns "none" for anyone she
 * may not see, and the route turns "none" into the same 404 a missing person
 * gets.
 */
export function effectiveScope(requested: JarvisScope, isManagement: boolean): JarvisScope {
  if (requested.kind === "fleet" && !isManagement) return { kind: "person", slug: "me" };
  return requested;
}

/** How many task rows the person sheet lists in full. Enough for any real week
 *  on this board to be answered line by line; past it the sheet says how many
 *  more there are rather than pretending the list is complete. */
const TASK_LINES = 60;

function ceilingKind(p: PersonWeek): string {
  if (!calibratedFrom(p)) return "a seeded estimate";
  const weeks = p.ceilingWeeks !== null ? `${fmt(p.ceilingWeeks)} recorded weeks` : "recorded weeks";
  return `calculated from ${weeks}, confidence ${p.ceilingConfidence ?? "low"}`;
}

/** One person, one line, every figure the page prints about them. The pronouns
 *  are they/their throughout, which is the live board's decision: it carries
 *  marketing assistants as well as account managers. */
function personLine(r: WithRoom): string {
  const p = r.person;
  const over = p.load - p.ceiling;
  const standing =
    p.ceiling <= 0
      ? "no ceiling on record"
      : over > 0
        ? `${fmt(over)} past their ceiling`
        : `${fmt(-over)} to spare`;
  const book = `${fmt(p.clients)} client${p.clients === 1 ? "" : "s"} on the sheet${
    p.clientsOffSheet > 0 ? ` plus ${fmt(p.clientsOffSheet)} off it` : ""
  }`;
  return (
    `${p.name}${p.title ? ` (${p.title})` : ""}: load ${fmt(p.load)} against a ceiling of ${fmt(p.ceiling)} ` +
    `(${ceilingKind(p)}), ${standing}; band ${bandLabel(r.band)}; ` +
    `${fmt(p.overdue)} of ${fmt(p.dated)} dated tasks are late (${pct(overdueShare(p))}), ` +
    `${fmt(p.open)} open in total, ${fmt(undated(p))} with no due date; ${book}; ` +
    `room: ${roomLabel(r)}; own read this week: ${p.selfReport ? selfReportPhrase(p.selfReport) : "not reported"}.`
  );
}

function actionLines(rows: WithRoom[]): string[] {
  const actions = rankedActions(rows);
  if (actions.length === 0) return [`- none: ${noActionsReason(totalHeadroom(rows)).headline}`];
  return actions.map((a, i) => `${i + 1}. ${a.act}. ${a.why}`);
}

/**
 * The whole board, for a management viewer. Everything the fleet view prints:
 * the lede, every person's line, the ranked actions and the headroom total,
 * with the same warnings the page puts above its numbers.
 */
export function fleetFactSheet(snapshot: FleetSnapshot, now: Date = new Date()): string {
  const rows = rankPeople(snapshot.people);
  const headroom = totalHeadroom(rows);
  const lines: string[] = [];

  lines.push(`CAPACITY BOARD, ${weekOf(snapshot.weekStart)}. ${freshness(snapshot.readAt, now)}.`);
  if (snapshot.truncated) {
    lines.push("WARNING: the last sweep did not finish, so every late count below is a floor rather than a total.");
  }
  if (snapshot.sweepStale) lines.push(`WARNING: ${snapshot.sweepStale}`);
  lines.push(`Headline: ${fleetLede(rows)} ${fleetSublede(rows)}`);

  lines.push("", `ACCOUNT MANAGERS (${rows.length}), heaviest load first:`);
  for (const r of [...rows].sort((a, b) => b.person.load - a.person.load)) lines.push(`- ${personLine(r)}`);

  lines.push("", "ACTIONS, in priority order:", ...actionLines(rows));

  lines.push(
    "",
    `HEADROOM: ${
      headroom.total === null
        ? "not measured"
        : `about ${headroom.total} more client${headroom.total === 1 ? "" : "s"} across ${headroom.measured} ${headroom.measured === 1 ? "person" : "people"}`
    }${headroom.unmeasured > 0 ? `; room could not be measured for ${headroom.unmeasured}` : ""}. ` +
      "Headroom rests on the ceilings, so it is an estimate too."
  );
  lines.push("", "The person asking is management and may ask about anyone listed above.");
  return lines.join("\n");
}

/** Late first (the sweep's flag, lateness.ts), oldest due date first; then dated
 *  work by due date; then the undated tail. ISO dates sort correctly as strings. */
function orderTasks(tasks: ReadonlyArray<PersonTask>): PersonTask[] {
  const rank = (t: PersonTask) => (t.late ? 0 : t.due ? 1 : 2);
  return [...tasks].sort((a, b) => rank(a) - rank(b) || (a.due ?? "").localeCompare(b.due ?? ""));
}

function taskLine(t: PersonTask, now: Date): string {
  const touched = touchedLabel(t.modifiedAt, now);
  const est = estimateLabel(t.estimatedMinutes);
  // The judged date, when it differs from the current one: the model must not
  // describe a late task by a date that was pushed after it was given.
  const judged = effectiveDueDate(t.firstDue, t.due);
  const moved = judged !== null && judged !== t.due ? `, ${movedLabel(judged, t.due)}` : "";
  return (
    `- ${t.name} for ${t.sub ?? "no client on record"}: ${t.late ? "LATE, " : ""}${dueLabel(t.due, now)}${moved}` +
    `${touched ? `, ${touched}` : ""}${est ? `, estimated ${est}` : ""}`
  );
}

/**
 * One person's week, for whoever loadPerson has already cleared to see it.
 *
 * `bundle.others` is what decides whether colleagues appear at all, and it is
 * loadPerson's decision, not this file's: empty for a non-management viewer,
 * everyone else for management. `asking` says who the model is talking to, so
 * a refusal can be worded for her rather than for a manager.
 */
export function personFactSheet(
  bundle: PersonBundle,
  tasks: ReadonlyArray<PersonTask>,
  asking: { isManagement: boolean; ownWeek: boolean },
  now: Date = new Date()
): string {
  const { person: p, clients, others } = bundle;
  const rows = rankPeople([p, ...others]);
  const mine = rows.find((r) => r.person.slug === p.slug) ?? rows[0];
  const lines: string[] = [];

  lines.push(`${p.name.toUpperCase()}'S WEEK, ${weekOf(bundle.weekStart)}. ${freshness(bundle.readAt, now)}.`);
  if (bundle.truncated) {
    lines.push("WARNING: the last sweep did not finish, so the late counts below are a floor rather than a total.");
  }
  lines.push(`- ${personLine(mine)}`);
  lines.push(`- ${ceilingSentence(p)}`);

  const counted = clients.filter((c) => !c.superseded && !c.remapped);
  lines.push(
    "",
    `CLIENT BOOK (${counted.length} counted${
      clients.length !== counted.length ? `, ${clients.length - counted.length} listed but not counted` : ""
    }), heaviest first:`
  );
  if (clients.length === 0) lines.push("- no client rows on record this week");
  for (const c of clients) {
    lines.push(
      `- ${c.name}: ${fmt(c.open)} open, ${fmt(c.overdue)} late` +
        `${c.onSheet ? "" : ", not on the sheet"}` +
        `${c.stale ? ", not re-confirmed by the last complete sweep" : ""}` +
        `${c.superseded ? ", left this book for another manager, not counted" : ""}` +
        `${c.remapped ? ", duplicate of a row above under an older key, not counted" : ""}`
    );
  }

  const ordered = orderTasks(tasks);
  const shown = ordered.slice(0, TASK_LINES);
  lines.push("", `OPEN TASKS (${ordered.length}), late first, then by due date:`);
  if (ordered.length === 0) lines.push("- none on record");
  for (const t of shown) lines.push(taskLine(t, now));
  if (ordered.length > shown.length) lines.push(`- and ${ordered.length - shown.length} more not listed here`);

  if (others.length > 0) {
    lines.push("", `OTHER ACCOUNT MANAGERS ON THE BOARD (${others.length}):`);
    for (const r of rows.filter((r) => r.person.slug !== p.slug)) lines.push(`- ${personLine(r)}`);
    lines.push("", "TEAM ACTIONS, in priority order:", ...actionLines(rows));
  }

  lines.push(
    "",
    asking.isManagement
      ? "The person asking is management and may ask about anyone listed above."
      : asking.ownWeek
        ? `The person asking is ${p.name}, about their own week. Nobody else's figures are available here, and that is deliberate.`
        : `The person asking may see ${p.name}'s week and nobody else's.`
  );
  return lines.join("\n");
}
