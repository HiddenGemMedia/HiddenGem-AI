// One run of the quiet-ticket update nudge: whose tickets are swept, which have
// gone quiet, which are on cooldown or already answered, what each person is
// sent, and what is stamped. Shared by the Monday and Thursday worker
// (netlify/functions/update-nudges-bg-background.mts) and the dry-run script
// (scripts/update-nudges-dry.ts), so the two can never drift in who they reach.
//
// ── THE MESSAGE ───────────────────────────────────────────────────────────
// This is the Asana status check-in the team had in the Client Websites room
// until 20 Aug 2026: Jarvis lists the tickets that have gone quiet and asks
// for a one-line status on each. Leshan, 1 Sep 2026: send it to each person's
// own Jarvis DM instead of the room; 8 Sep 2026: as Jarvis, Monday and
// Thursday, "ask about asana status like before". The words are in
// nudge-format.ts and have not changed; only the envelope has.
//
// ── ANTI-NAG BY CONSTRUCTION (unchanged from the room version) ────────────
//   - a ticket qualifies only when it is relevant (overdue, due within 14 days,
//     or tagged waiting on a third party) AND untouched for 5+ days;
//   - a nudged ticket gets a 7-day cooldown before it can be nudged again;
//   - any comment on the ticket in the last 5 days drops it out: people who
//     answer are never re-pinged;
//   - caps of 3 tickets per person and 12 per message; overflow is counted in
//     the message, not spammed;
//   - nothing qualifies -> no message at all.
// Only tickets that were actually SHOWN in a DELIVERED message are stamped,
// so a failed send is asked again next time rather than recorded as done.
//
// ── DRY RUNS ──────────────────────────────────────────────────────────────
// { dry: true } does everything except send and stamp: the sweep, the
// cooldown, the story check, and for every person the same DM lookup a real
// send would make ("would deliver", or why not). The report is the same shape
// either way.
//
// NOTE: relative imports only - this is bundled into Netlify functions.

import type { SupabaseClient } from "@supabase/supabase-js";
import { asanaFetch, listQuietTasks, nyToday, addDays, type QuietTask } from "./asana";
import { buildNudgeMessage, timeOfDay } from "./nudge-format";
import { postDirectMessage, resolveDirectMessage, groupByAssignee, type DmOutcome } from "./chat-dm";
import { alertWindowMinutes } from "./quiet-hours";
import { getAsanaAlertConfig } from "./alert-config";
import { getOrCreateServiceSession, chatSessionKey, chatSessionTitle } from "./session-schema";

export const NUDGE_KIND = "nudge";
/** The marker a SCHEDULED run writes once it has delivered, so the second tick of
 *  the day stays quiet. Test sends never write it, so a test send in the morning
 *  cannot cancel that day's team send. task_gid = `run:<day>`. */
export const RUN_MARKER_KIND = "nudge-run";
export const runMarkerRow = (day: string) => ({ task_gid: `run:${day}`, kind: RUN_MARKER_KIND, due_date: day });

/**
 * The one parser for a recipient list, shared by the worker's `?to=` and the dry
 * script's argument: comma separated, trimmed, lower-cased, only entries with an
 * "@" kept, duplicates dropped. The worker decides whether to skip its gates from
 * THIS list, and the run picks its focus from THIS list, so a typo such as
 * `?to=kyle` cannot open the gates in one place and widen to everyone in the other.
 */
export function parseNudgeRecipients(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const e = part.trim().toLowerCase();
    if (e.includes("@")) seen.add(e);
  }
  return [...seen];
}
export const QUIET_DAYS = 5; // untouched this long = quiet
export const COOLDOWN_DAYS = 7; // min days between nudges for the same ticket
export const DUE_HORIZON_DAYS = 14;
const STORY_CHECK_LIMIT = 20; // bounded Asana lookups for the recent-comment check

export type NudgeRecipient = {
  email: string;
  /** "delivered" | "would deliver" | a DmOutcome failure reason. */
  outcome: string;
  detail?: string;
  /** Ticket names actually in the message, in order. */
  tickets: string[];
  /** Quiet tickets of this person left out by the per-person cap. */
  hidden: number;
  /** The message was filed in this person's Jarvis conversation, so a reply to
   *  it lands in context. Null on a dry run; a string when filing failed. */
  remembered?: boolean | string;
};

export type UpdateNudgeReport = {
  dry: boolean;
  day: string;
  /** Whose tickets were swept: the `only` list, else asana_alert_config. */
  focus: string[];
  /** The Asana sweep did not finish; the run worked from what it saw. */
  truncated: boolean;
  counts: { quiet: number; onCooldown: number; alreadyReplied: number; eligible: number };
  recipients: NudgeRecipient[];
  /** Tickets stamped with today's cooldown (real runs only). */
  stamped: number;
  /** Messages filed into their reader's Jarvis conversation (real runs only). */
  remembered: number;
  /** Operations managers left out: they get the health update, not a nudge. */
  opsManagers: string[];
  ledgerError?: string;
  summary: string;
};

/**
 * Record a message Jarvis sent on its own initiative into the reader's Jarvis
 * conversation, as a turn Jarvis spoke, so their reply arrives with it in view.
 *
 * The conversation is the one the Chat webhook uses, resolved through the same
 * key builder (session-schema.chatSessionKey) so the two cannot drift apart.
 * The space id comes from the delivery itself, which is the space the message
 * actually landed in, not a guess.
 *
 * FAILS SOFT, ALWAYS. The message has already been delivered by the time this
 * runs; a database problem here must not fail the send, un-stamp the cooldown,
 * or throw out of the run. It returns true, or the reason it could not.
 */
async function rememberMessage(
  db: SupabaseClient,
  email: string,
  space: string,
  text: string
): Promise<boolean | string> {
  try {
    const sid = await getOrCreateServiceSession(chatSessionKey(space, email), {
      title: chatSessionTitle(space),
      ownerEmail: email,
    });
    if (!sid) return "no session (ops_sessions has no session_key column yet)";
    const { error } = await db.from("ops_messages").insert({ session_id: sid, role: "assistant", content: text });
    return error ? error.message : true;
  } catch (e) {
    return e instanceof Error ? e.message : "failed";
  }
}

export async function runUpdateNudges(
  db: SupabaseClient,
  opts: {
    dry: boolean;
    /**
     * A TEST SEND to named people instead of the configured focus list: their
     * quiet tickets are swept and only they are messaged. Only the cron secret
     * can set it. Everything else, the words, the cooldown, the story check,
     * the stamp, applies exactly as it would on a Thursday.
     */
    only?: string[];
  }
): Promise<UpdateNudgeReport> {
  const day = nyToday();
  const onlyGiven = (opts.only ?? []).some((e) => e.trim().length > 0);
  const only = parseNudgeRecipients((opts.only ?? []).join(","));
  const config = await getAsanaAlertConfig();
  // A test-send list that names nobody valid is refused, never widened to the
  // configured list: the caller asked for named people and got a typo.
  const named = only.length > 0 ? only : onlyGiven ? [] : config.assigneeEmails;
  // An operations manager never gets the personal check-in, however they were
  // named, including by an explicit test send. Leshan, 9 Sep 2026: "instead of
  // nudges can we provide her with Asana health updates." Asking a manager for
  // a status on their own stalled tickets is the wrong message for the job, and
  // they receive the whole-board health update in the same slot instead.
  const managers = new Set(config.opsManagerEmails);
  const focus = named.filter((e) => !managers.has(e));
  const report: UpdateNudgeReport = {
    dry: opts.dry,
    day,
    focus,
    truncated: false,
    counts: { quiet: 0, onCooldown: 0, alreadyReplied: 0, eligible: 0 },
    recipients: [],
    stamped: 0,
    remembered: 0,
    opsManagers: named.filter((e) => managers.has(e)),
    summary: "",
  };
  const prefix = opts.dry ? "DRY RUN " : "";
  if (focus.length === 0) {
    report.summary =
      report.opsManagers.length > 0 && named.length === report.opsManagers.length
        ? `${prefix}${day}: everyone named is an operations manager (${report.opsManagers.join(", ")}), who gets the health update instead of a check-in - nothing to nudge`
        : onlyGiven
          ? `${prefix}${day}: the test-send list names nobody with a valid address - refusing`
          : `${prefix}${day}: no focus assignees configured - refusing to nudge everyone`;
    return report;
  }

  const { tasks: quiet, truncated } = await listQuietTasks({
    assigneeEmails: focus,
    quietDays: QUIET_DAYS,
    dueHorizonDays: DUE_HORIZON_DAYS,
  });
  report.truncated = truncated;
  report.counts.quiet = quiet.length;
  if (quiet.length === 0) {
    report.summary = `${prefix}${day}: nothing quiet - no message${truncated ? " (sweep incomplete)" : ""}`;
    return report;
  }

  // Cooldown: skip anything nudged in the last COOLDOWN_DAYS.
  const cooldownFloor = addDays(day, -COOLDOWN_DAYS);
  const gids = quiet.map((t) => t.gid);
  const onCooldown = new Set<string>();
  for (let i = 0; i < gids.length; i += 200) {
    const { data, error } = await db
      .from("asana_alert_ledger")
      .select("task_gid, due_date")
      .eq("kind", NUDGE_KIND)
      .in("task_gid", gids.slice(i, i + 200))
      .gt("due_date", cooldownFloor);
    if (error) throw new Error(`cooldown read failed: ${error.message}`);
    for (const r of (data ?? []) as Array<{ task_gid: string }>) onCooldown.add(r.task_gid);
  }
  report.counts.onCooldown = onCooldown.size;
  let fresh = quiet.filter((t) => !onCooldown.has(t.gid));
  if (fresh.length === 0) {
    report.summary = `${prefix}${day}: ${quiet.length} quiet ticket(s), all inside cooldown - no message`;
    return report;
  }

  // Fairness double-check on the tickets that could actually be nudged: a very
  // recent comment means the person already spoke up. modified_at should have
  // caught it, but a story check is the ground truth. Bounded lookups.
  const recentCut = Date.now() - QUIET_DAYS * 86400000;
  const spoke = new Set<string>();
  for (const t of fresh.slice(0, STORY_CHECK_LIMIT)) {
    const st = await asanaFetch(`/tasks/${t.gid}/stories?opt_fields=type,created_at&limit=100`);
    if (!st.ok) continue;
    const stories = (st.body?.data ?? []) as Array<{ type?: string; created_at?: string }>;
    if (stories.some((s) => s.type === "comment" && s.created_at && new Date(s.created_at).getTime() > recentCut)) {
      spoke.add(t.gid);
    }
  }
  report.counts.alreadyReplied = spoke.size;
  fresh = fresh.filter((t) => !spoke.has(t.gid));
  report.counts.eligible = fresh.length;
  if (fresh.length === 0) {
    report.summary = `${prefix}${day}: everyone already commented recently - no message`;
    return report;
  }

  // One DM per assignee, holding that person's tickets and nothing else. There
  // is no fallback recipient here: listQuietTasks only returns tickets that
  // belong to someone in `focus`, so an unowned ticket cannot reach this point.
  const { byPerson } = groupByAssignee(fresh, null);
  // The greeting says the time of day it was actually sent, so a test send at
  // night does not open with "Morning".
  const when = timeOfDay(alertWindowMinutes());
  const results = new Map<string, DmOutcome>();
  const delivered: QuietTask[] = [];
  for (const [email, tasks] of byPerson) {
    const built = buildNudgeMessage(tasks, { firstName: tasks[0]?.assignee?.name ?? null, when, today: day });
    if (!built.text) continue; // nothing to say to this person
    const outcome = opts.dry ? await resolveDirectMessage(email) : await postDirectMessage(email, built.text);
    results.set(email, outcome);
    // File the message in the reader's own Jarvis conversation. Without this,
    // Jarvis has no idea it asked: the message is posted straight to Google by
    // this cron and never passes through the webhook that records a turn, so a
    // reply of "the first one is waiting on the client" reaches an agent with an
    // empty history. Filing it is what makes "reply here" mean anything.
    const remembered = outcome.ok && !opts.dry ? await rememberMessage(db, email, outcome.space, built.text) : undefined;
    if (remembered === true) report.remembered += 1;
    report.recipients.push({
      email,
      outcome: outcome.ok ? (opts.dry ? "would deliver" : "delivered") : outcome.reason,
      ...(outcome.ok || !outcome.detail ? {} : { detail: outcome.detail }),
      tickets: built.shown.map((t) => t.name),
      hidden: tasks.length - built.shown.length,
      ...(remembered === undefined ? {} : { remembered }),
    });
    if (outcome.ok && !opts.dry) delivered.push(...built.shown);
  }

  // Stamp ONLY what landed in somebody's DM, so nobody is skipped because of a
  // failed send and one unreachable person cannot retire another's tickets.
  if (delivered.length > 0) {
    const rows = delivered.map((t) => ({ task_gid: t.gid, kind: NUDGE_KIND, due_date: day }));
    const { error } = await db.from("asana_alert_ledger").upsert(rows, { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
    if (error) report.ledgerError = error.message;
    else report.stamped = rows.length;
  }

  // Like chat-dm's summarise, but honest about the mode: a dry run reaches, it
  // does not deliver.
  const ok = [...results].filter(([, r]) => r.ok).length;
  const bad = [...results].filter(([, r]) => !r.ok).map(([email, r]) => `${email}:${(r as { reason: string }).reason}`);
  const outcomes = `${ok} ${opts.dry ? "reachable" : "delivered"}${bad.length ? `, ${bad.length} not (${bad.join(", ")})` : ""}`;
  const shown = report.recipients.reduce((n, r) => n + r.tickets.length, 0);
  const hidden = report.recipients.reduce((n, r) => n + r.hidden, 0);
  report.summary =
    `${prefix}${day}: ${outcomes}; ` +
    `${shown} of ${fresh.length} eligible ticket(s) ${opts.dry ? "would be shown" : `shown, ${report.stamped} stamped`}` +
    `${hidden ? `, ${hidden} held back by the per-person cap` : ""} across ${byPerson.size} DM(s)` +
    `${opts.dry ? "" : `, ${report.remembered} filed in the reader's Jarvis conversation`} ` +
    `(${quiet.length} quiet, ${onCooldown.size} on cooldown, ${spoke.size} already replied)` +
    `${truncated ? "; sweep incomplete" : ""}` +
    `${report.opsManagers.length > 0 ? `; ${report.opsManagers.length} operations manager(s) left to the health update` : ""}` +
    `${report.ledgerError ? `; LEDGER WRITE FAILED: ${report.ledgerError}` : ""}`;
  return report;
}
