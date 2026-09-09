// One run of the Asana health update: the twice-weekly read on the whole board
// that goes to whoever is listed as an operations manager.
//
// Shared by the scheduled worker and the dry-run script, so what a dry run
// shows is what gets sent. Words in health-format.ts, delivery in chat-dm.ts.
//
// THE SNAPSHOT. Each complete run stores its figures in app_config under
// HEALTH_SNAPSHOT_KEY so the next one can say which way things are going. An
// INCOMPLETE sweep is never stored and never compared: it undercounts, so it
// would report an improvement that did not happen and then poison the baseline
// for the run after it.
//
// NOTE: relative imports only - bundled into Netlify functions.

import type { SupabaseClient } from "@supabase/supabase-js";
import { listDueTasks, listQuietTasks, nyToday, type DueTask } from "./asana";
import { getAsanaAlertConfig } from "./alert-config";
import { postDirectMessage, resolveDirectMessage, type DmOutcome } from "./chat-dm";
import { buildHealthUpdate, type HealthSnapshot, type Person } from "./health-format";
import { timeOfDay } from "./nudge-format";
import { alertWindowMinutes } from "./quiet-hours";

export const HEALTH_KIND = "asana-health";
export const HEALTH_SNAPSHOT_KEY = "asana_health_snapshot";
const OVERDUE_LOOKBACK_DAYS = 60; // older than this is archaeology, not this week's health
const WEEK_AHEAD = 7;
const QUIET_DAYS = 5;

export type HealthReport = {
  dry: boolean;
  day: string;
  complete: boolean;
  snapshot: HealthSnapshot;
  previous: HealthSnapshot | null;
  recipients: Array<{ email: string; outcome: string; detail?: string }>;
  /** The message itself, so a dry run can be read rather than described. */
  preview: string;
  summary: string;
};

/** The stored figures from the last COMPLETE run, or null. */
async function readSnapshot(db: SupabaseClient): Promise<HealthSnapshot | null> {
  try {
    const { data } = await db.from("app_config").select("value").eq("key", HEALTH_SNAPSHOT_KEY).maybeSingle();
    const raw = (data as { value?: string } | null)?.value;
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<HealthSnapshot>;
    if (typeof s.day !== "string" || typeof s.overdue !== "number") return null;
    return { day: s.day, overdue: s.overdue, dueToday: s.dueToday ?? 0, dueThisWeek: s.dueThisWeek ?? 0, quiet: s.quiet ?? 0 };
  } catch {
    return null; // a missing or unreadable snapshot costs a trend line, nothing more
  }
}

function tally(tasks: Array<{ assignee?: { name?: string } | null }>): Person[] {
  const by = new Map<string, number>();
  for (const t of tasks) {
    const name = t.assignee?.name?.trim();
    if (!name) continue;
    by.set(name, (by.get(name) ?? 0) + 1);
  }
  return [...by].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function runHealthUpdate(
  db: SupabaseClient,
  opts: { dry: boolean; only?: string[] }
): Promise<HealthReport> {
  const day = nyToday();
  const { assigneeEmails, opsManagerEmails } = await getAsanaAlertConfig();
  const only = (opts.only ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
  const audience = only.length > 0 ? [...new Set(only)] : opsManagerEmails;

  const [due, quiet] = await Promise.all([
    listDueTasks(WEEK_AHEAD, { overdueLookbackDays: OVERDUE_LOOKBACK_DAYS }),
    assigneeEmails.length > 0
      ? listQuietTasks({ assigneeEmails, quietDays: QUIET_DAYS, dueHorizonDays: 14 })
      : Promise.resolve({ tasks: [], truncated: false }),
  ]);
  const complete = !due.truncated && !quiet.truncated;
  const of = (k: DueTask["kind"]) => due.tasks.filter((t) => t.kind === k);
  const overdue = of("overdue");
  const snapshot: HealthSnapshot = {
    day,
    overdue: overdue.length,
    dueToday: of("due_today").length,
    dueThisWeek: of("due_soon").length,
    quiet: quiet.tasks.length,
  };
  const previous = complete ? await readSnapshot(db) : null;

  const oldest = [...overdue].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
  const waitingTasks = quiet.tasks.filter((t) => t.waitingTag).sort((a, b) => b.quietDays - a.quietDays);

  const report: HealthReport = {
    dry: opts.dry,
    day,
    complete,
    snapshot,
    previous,
    recipients: [],
    preview: "",
    summary: "",
  };

  if (audience.length === 0) {
    report.summary = `${opts.dry ? "DRY RUN " : ""}${day}: no operations managers configured (asana_alert_config.ops_manager_emails) - nothing to send`;
    return report;
  }

  const when = timeOfDay(alertWindowMinutes());
  // One message per manager, differing only in the greeting, so the preview is
  // the message.
  const results = new Map<string, DmOutcome>();
  for (const email of audience) {
    const name = email.split("@")[0].replace(/^./, (c) => c.toUpperCase());
    const text = buildHealthUpdate({
      firstName: name,
      when,
      now: snapshot,
      previous,
      oldestOverdue: oldest
        ? { name: oldest.name, dueDate: oldest.dueDate, owner: oldest.assignee?.name ?? null, url: oldest.permalink_url ?? null }
        : null,
      overdueBy: tally(overdue),
      quietBy: tally(quiet.tasks),
      waiting: waitingTasks.length > 0
        ? { count: waitingTasks.length, longestDays: waitingTasks[0].quietDays, owner: waitingTasks[0].assignee?.name ?? null }
        : null,
      complete,
    });
    if (!report.preview) report.preview = text;
    const outcome = opts.dry ? await resolveDirectMessage(email) : await postDirectMessage(email, text);
    results.set(email, outcome);
    report.recipients.push({
      email,
      outcome: outcome.ok ? (opts.dry ? "would deliver" : "delivered") : outcome.reason,
      ...(outcome.ok || !outcome.detail ? {} : { detail: outcome.detail }),
    });
  }

  // Only a COMPLETE sweep becomes the baseline, and only on a real run.
  if (complete && !opts.dry && [...results.values()].some((r) => r.ok)) {
    const { error } = await db
      .from("app_config")
      .upsert({ key: HEALTH_SNAPSHOT_KEY, value: JSON.stringify(snapshot) }, { onConflict: "key" });
    if (error) console.error(`[asana-health] snapshot write failed, the next run will have no trend: ${error.message}`);
  }

  const ok = [...results.values()].filter((r) => r.ok).length;
  const bad = [...results].filter(([, r]) => !r.ok).map(([e, r]) => `${e}:${(r as { reason: string }).reason}`);
  report.summary =
    `${opts.dry ? "DRY RUN " : ""}${day}: ${ok} ${opts.dry ? "reachable" : "delivered"}${bad.length ? `, ${bad.length} not (${bad.join(", ")})` : ""}; ` +
    `${snapshot.overdue} overdue, ${snapshot.dueToday} due today, ${snapshot.dueThisWeek} due this week, ${snapshot.quiet} quiet` +
    `${complete ? "" : "; SWEEP INCOMPLETE, no trend and no snapshot stored"}`;
  return report;
}
