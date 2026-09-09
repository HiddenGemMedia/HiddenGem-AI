// One run of the capacity self-report nudge: who is asked, who is skipped, what is
// sent, what is stamped. Shared by the background worker (the real Monday and
// Thursday sends) and the synchronous dry-run endpoint, so the two can never drift
// in who they would reach.
//
// A Netlify background function answers 202 before it does anything and keeps its
// output to itself, which is right for the real send and useless for checking one:
// the first dry run of this feature (8 Sep 2026) came back as an empty 202. The
// dry-run endpoint calls this with { dry: true } and returns the report in the
// response, and nothing here sends or stamps in that mode.
//
// NOTE: relative imports only - this is bundled into Netlify functions.

import type { SupabaseClient } from "@supabase/supabase-js";
import { nyToday } from "../ops-agent/asana";
import { postDirectMessage, resolveDirectMessage, summarise, type DmOutcome } from "../ops-agent/chat-dm";
import { alertWindowMinutes } from "../ops-agent/quiet-hours";
import { buildSelfReportNudge, nudgeLedgerRow, timeOfDay } from "./self-report-nudge";
import { isoWeekStart } from "./week";
import { assignSlugs } from "../../components/capacity/read";

export const NUDGE_KIND = "capacity-self-report";

export type NudgeReport = {
  day: string;
  weekStart: string;
  weekday: string;
  dry: boolean;
  recipients: Array<{ email: string; outcome: string; detail?: string }>;
  skipped: { answeredThisWeek: string[]; alreadyNudgedToday: string[] };
  summary: string;
};

/**
 * Ask every active person on the capacity board, or in a dry run, find out who
 * could be asked. `weekday` is the New York weekday the caller has already
 * checked ("Mon" or "Thu" on a real run; whatever today is on a dry run), and
 * `baseUrl` is where the person's page lives.
 */
export async function runSelfReportNudge(
  db: SupabaseClient,
  opts: {
    dry: boolean;
    weekday: string;
    baseUrl: string;
    /**
     * A TEST SEND to named people instead of the board: any active registry
     * address, on or off the board, so the first real message can go to one
     * person ("send me one first") rather than to six. Only the cron secret can
     * set it. Everything else, the words, the ledger stamp, the skip for a week
     * already answered, applies exactly as it would on a Thursday.
     */
    only?: string[];
  }
): Promise<NudgeReport> {
  const day = nyToday();
  const weekStart = isoWeekStart(day);
  // "as the board reads it this morning" is true of the 9:35 ET scheduled sends;
  // a test send at eight in the evening says evening.
  const when = timeOfDay(alertWindowMinutes());
  const report: NudgeReport = {
    day,
    weekStart,
    weekday: opts.weekday,
    dry: opts.dry,
    recipients: [],
    skipped: { answeredThisWeek: [], alreadyNudgedToday: [] },
    summary: "",
  };

  // Who is on the board. The registry, not the alert config: this question is
  // for the people whose weeks the board measures.
  const only = (opts.only ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
  let query = db.from("capacity_people").select("email, display_name").eq("active", true);
  query = only.length > 0 ? query.in("email", only) : query.eq("on_capacity_board", true);
  const { data: people, error: peopleErr } = await query;
  if (peopleErr) throw new Error(`capacity_people read failed: ${peopleErr.message}`);
  const roster = ((people ?? []) as Array<{ email: string; display_name: string | null }>)
    .map((p) => ({ email: p.email.trim().toLowerCase(), name: (p.display_name ?? p.email).trim() }))
    .filter((p) => p.email.includes("@"));
  if (roster.length === 0) {
    report.summary = "nobody is on the capacity board";
    return report;
  }
  // The same slugs the pages use, so the link lands where the person's week is.
  const slugs = assignSlugs(roster);

  const emails = roster.map((p) => p.email);
  const [{ data: answered }, { data: nudged }, { data: weeks }] = await Promise.all([
    db.from("capacity_self_reports").select("person_email").eq("week_start", weekStart).in("person_email", emails),
    db.from("asana_alert_ledger").select("task_gid").eq("kind", NUDGE_KIND).eq("due_date", day),
    db
      .from("capacity_person_weeks")
      .select("person_email, open_tasks, dated_tasks, late_tasks")
      .eq("week_start", weekStart)
      .in("person_email", emails),
  ]);
  const answeredSet = new Set(((answered ?? []) as Array<{ person_email: string }>).map((r) => r.person_email.toLowerCase()));
  const nudgedSet = new Set(((nudged ?? []) as Array<{ task_gid: string }>).map((r) => r.task_gid));
  const weekByEmail = new Map(
    ((weeks ?? []) as Array<{ person_email: string; open_tasks: number; dated_tasks: number; late_tasks: number | null }>).map((w) => [
      w.person_email.toLowerCase(),
      { open: w.open_tasks, dated: w.dated_tasks, late: w.late_tasks ?? 0 },
    ])
  );

  const results = new Map<string, DmOutcome>();
  const ledgerRows: Array<{ task_gid: string; kind: string; due_date: string }> = [];
  for (const p of roster) {
    if (answeredSet.has(p.email)) {
      report.skipped.answeredThisWeek.push(p.email);
      continue;
    }
    const row = nudgeLedgerRow(p.email, day);
    if (nudgedSet.has(row.task_gid)) {
      report.skipped.alreadyNudgedToday.push(p.email);
      continue;
    }
    const text = buildSelfReportNudge({
      name: p.name,
      slug: slugs.get(p.email) ?? p.email.split("@")[0],
      baseUrl: opts.baseUrl,
      week: weekByEmail.get(p.email) ?? null,
      when,
    });
    const outcome = opts.dry ? await resolveDirectMessage(p.email) : await postDirectMessage(p.email, text);
    results.set(p.email, outcome);
    report.recipients.push({
      email: p.email,
      outcome: outcome.ok ? (opts.dry ? "would deliver" : "delivered") : outcome.reason,
      ...(outcome.ok || !outcome.detail ? {} : { detail: outcome.detail }),
    });
    if (outcome.ok && !opts.dry) ledgerRows.push(row);
  }

  // Stamped only for messages that were actually delivered, so a failed send is
  // asked again on the next tick rather than recorded as done.
  if (ledgerRows.length > 0) {
    const { error } = await db.from("asana_alert_ledger").upsert(ledgerRows, { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
    if (error) console.error(`[self-report-nudge] ledger write failed: ${error.message}`);
  }

  report.summary =
    `${opts.dry ? "DRY RUN " : ""}${opts.weekday} ${day}: ${summarise(results)}; ` +
    `${report.skipped.answeredThisWeek.length} already answered this week, ${report.skipped.alreadyNudgedToday.length} already asked today`;
  return report;
}
