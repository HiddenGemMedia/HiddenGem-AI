// The self-report nudge: Jarvis asking one account manager, in her own Jarvis
// DM, whether the board's reading of her week matches how the week feels.
//
// ── WHY ───────────────────────────────────────────────────────────────────
// The capacity board carries one input nobody has ever filled in: the self-report
// ("Does this match how your week feels?" with three answers). It is the only
// thing on the page that can see calls, escalations and work that never reaches
// Asana, and four weeks after launch capacity_self_reports holds zero rows. The
// question sits at the foot of a page the account managers are not opening.
// Leshan, 7 Sep 2026: have Jarvis ask, as itself, privately, on Mondays and
// Thursdays.
//
// ── WHAT THIS FILE IS ─────────────────────────────────────────────────────
// The words, pure, so they can be proved (scripts/capacity-self-report-nudge-
// proof.ts) without a network or a clock. The worker
// (netlify/functions/capacity-self-report-nudge-bg-background.mts) decides who
// and when and sends through chat-dm.ts, which posts as the Jarvis Chat app into
// the person's own DM and never into a room.
//
// ── THE MESSAGE IS ABOUT HER WEEK AND NOBODY ELSE'S ───────────────────────
// It carries her own three figures and a link to her own page. No colleague is
// named and no team figure appears: the same rule PLAN 9 sets for the page an
// account manager sees, applied to the DM that leads there.
//
// NOTE: relative imports only - this is bundled into a Netlify function.

import { pct } from "../../components/capacity/model";

export type NudgeInput = {
  /** Display name, for the greeting. */
  name: string;
  /** Her page: `${baseUrl}/capacity/${slug}`. */
  slug: string;
  baseUrl: string;
  /** This week's row as the sweep last wrote it, or null when there is none yet. */
  week: { open: number; dated: number; late: number } | null;
  /** Time of day in New York when the message goes out, for "as the board reads it
   *  this morning". The scheduled sends are always mornings; a test send is whenever
   *  it is sent, and must not call an evening a morning. */
  when: TimeOfDay;
};

export type TimeOfDay = "morning" | "afternoon" | "evening";

/** The New York time of day from minutes since midnight (quiet-hours alertWindowMinutes):
 *  morning until noon, afternoon until 5pm, evening after. NaN (a clock the platform
 *  could not read) is treated as morning, the scheduled case. */
export function timeOfDay(minutesSinceMidnight: number): TimeOfDay {
  if (!Number.isFinite(minutesSinceMidnight) || minutesSinceMidnight < 12 * 60) return "morning";
  return minutesSinceMidnight < 17 * 60 ? "afternoon" : "evening";
}

/** The three answers, in the page's own words and order (model.ts SELF_REPORT_OPTIONS). */
export const ANSWERS = ["I have room", "About right", "Underwater"] as const;

/** The ledger key for one person's nudge on one New York day: with kind
 *  "capacity-self-report" and due_date = the day, the ledger's primary key makes
 *  a second send on the same day impossible, whatever retries the scheduler does. */
export function nudgeLedgerRow(email: string, nyDay: string) {
  return { task_gid: `self-report:${email.trim().toLowerCase()}`, kind: "capacity-self-report", due_date: nyDay };
}

export function buildSelfReportNudge(input: NudgeInput): string {
  const first = input.name.trim().split(/\s+/)[0] || input.name.trim();
  const url = `${input.baseUrl.replace(/\/$/, "")}/capacity/${input.slug}`;
  const when = `this ${input.when}`;
  const reading =
    input.week === null
      ? `The board has no reading of your week yet ${when}; the first sweep will fill it in.`
      : input.week.dated > 0
        ? `Here is your week as the board reads it ${when}: ${input.week.open} open tasks, ${input.week.late} late (${pct(input.week.late / input.week.dated)} of your dated work).`
        : `Here is your week as the board reads it ${when}: ${input.week.open} open tasks, none of them dated, so nothing is counted late.`;
  return [
    "*Jarvis - how is your week?*",
    `Hi ${first}. ${reading}`,
    "Does that match how the week feels? One tap on your page records it beside the numbers:",
    ...ANSWERS.map((a) => `• ${a}`),
    `<${url}|Open your week>`,
    "_Only you and management see the answer. I ask on Mondays and Thursdays, and stop for the week once you have answered._",
  ].join("\n");
}
