import { getOpsDb } from "@/lib/supabase/ops-service";
import { runOpsAgentStream } from "./agent";

export type Schedule = "hourly" | "daily" | "weekdays" | "weekly" | "manual";

export type ScheduledTask = {
  id: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  last_run_at: string | null;
  last_status: "success" | "error" | null;
  last_result: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Whether a task is due to run, given its cadence and last run time.
 * The cron fires hourly; thresholds are slightly under the nominal period so a
 * task that ran at 8:59 still qualifies the next morning.
 */
export function isDue(
  schedule: Schedule,
  lastRunAt: string | null,
  now = new Date(),
  runHour: number | null = null
): boolean {
  if (schedule === "manual") return false;

  const dow = now.getUTCDay(); // 0 Sun … 6 Sat

  // runHour (UTC, 0-23) anchors daily/weekdays tasks to a stable hour: run on
  // the first hourly tick at/after the anchor each day, instead of the 23h
  // threshold that drifts ~1h earlier every day.
  if (runHour != null && (schedule === "daily" || schedule === "weekdays")) {
    if (schedule === "weekdays" && (dow === 0 || dow === 6)) return false;
    const anchor = new Date(now);
    anchor.setUTCHours(runHour, 0, 0, 0);
    if (now < anchor) return false;          // today's window hasn't opened yet
    if (!lastRunAt) return true;
    return new Date(lastRunAt) < anchor;     // hasn't run since today's anchor
  }

  if (!lastRunAt) return true; // never run → run on next opportunity

  const mins = (now.getTime() - new Date(lastRunAt).getTime()) / 60000;

  switch (schedule) {
    case "hourly":   return mins >= 55;
    case "daily":    return mins >= 23 * 60;
    case "weekdays": return dow >= 1 && dow <= 5 && mins >= 23 * 60;
    case "weekly":   return mins >= 7 * 24 * 60 - 60;
    default:         return false;
  }
}

const MAX_RESULT = 8000;

/**
 * Run a scheduled task's prompt through Jarvis in AUTONOMOUS mode and record
 * the result. When opts.notify is true, the result (plus any actions staged
 * for approval during the run) is emailed to the task's notify_email - the
 * verified email of whoever created it / enabled notify. OPS_MANAGER_EMAIL
 * is only a fallback for tasks with no stored recipient.
 */
export async function runScheduledTask(
  task: { id: string; prompt: string; title?: string },
  opts: { notify?: boolean; notifyEmail?: string | null } = {}
): Promise<{ status: "success" | "error"; result: string; pending_approvals: number }> {
  const db = getOpsDb();
  const source = `scheduled:${task.title ?? task.id}`;
  const startedAt = new Date().toISOString();
  let text = "";
  let status: "success" | "error" = "success";

  // The run acts AS the task's owner: their Google connection backs every
  // calendar/email/drive tool call (falling back to the owner account if
  // they never connected one).
  const ownerEmail = opts.notifyEmail || process.env.OPS_MANAGER_EMAIL || null;
  const user = ownerEmail ? { email: ownerEmail } : undefined;

  try {
    for await (const ev of runOpsAgentStream(task.prompt, null, { autonomous: true, source, user })) {
      if (ev.type === "delta") text += ev.text;
    }
    if (!text.trim()) text = "(Completed with no text output.)";
  } catch (err) {
    status = "error";
    text = err instanceof Error ? err.message : "Unknown error";
  }

  const result = text.slice(0, MAX_RESULT);
  const now = new Date().toISOString();
  await db.from("ops_scheduled_tasks")
    .update({ last_run_at: now, last_status: status, last_result: result })
    .eq("id", task.id);
  await db.from("ops_scheduled_runs").insert({ task_id: task.id, status, result });

  // Approvals staged by this run (matched by source + start time)
  const { count } = await db
    .from("ops_approvals")
    .select("id", { count: "exact", head: true })
    .eq("source", source)
    .eq("status", "pending")
    .gte("created_at", startedAt);
  const pendingApprovals = count ?? 0;

  // Deliver the result so autonomous work is seen, not buried in a tab.
  // Recipient: the user who owns this automation; env var is only a fallback.
  const recipient = opts.notifyEmail || process.env.OPS_MANAGER_EMAIL;
  if (opts.notify && recipient) {
    const title = task.title ?? "Scheduled task";
    const approvalNote = pendingApprovals > 0
      ? `\n\n>> ${pendingApprovals} action${pendingApprovals === 1 ? "" : "s"} awaiting your approval - open /agents to review.`
      : "";
    try {
      const { sendOpsEmail } = await import("@/lib/google-ops/gmail");
      await sendOpsEmail(
        recipient,
        `${status === "error" ? "[FAILED] " : ""}Jarvis: ${title}`,
        `${result}${approvalNote}`,
        ownerEmail
      );
    } catch (err) {
      console.warn("[ops-scheduled] notify email failed:", err instanceof Error ? err.message : err);
    }
  }

  return { status, result, pending_approvals: pendingApprovals };
}
