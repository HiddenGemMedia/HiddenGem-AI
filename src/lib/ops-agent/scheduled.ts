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
export function isDue(schedule: Schedule, lastRunAt: string | null, now = new Date()): boolean {
  if (schedule === "manual") return false;
  if (!lastRunAt) return true; // never run → run on next opportunity

  const mins = (now.getTime() - new Date(lastRunAt).getTime()) / 60000;
  const dow = now.getDay(); // 0 Sun … 6 Sat

  switch (schedule) {
    case "hourly":   return mins >= 55;
    case "daily":    return mins >= 23 * 60;
    case "weekdays": return dow >= 1 && dow <= 5 && mins >= 23 * 60;
    case "weekly":   return mins >= 7 * 24 * 60 - 60;
    default:         return false;
  }
}

const MAX_RESULT = 8000;

/** Run a scheduled task's prompt through Jarvis and record the result. */
export async function runScheduledTask(task: { id: string; prompt: string }): Promise<{ status: "success" | "error"; result: string }> {
  const db = getOpsDb();
  let text = "";
  let status: "success" | "error" = "success";

  try {
    for await (const ev of runOpsAgentStream(task.prompt, null)) {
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

  return { status, result };
}
