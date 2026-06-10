import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isDue, runScheduledTask, type Schedule } from "@/lib/ops-agent/scheduled";

export const runtime = "nodejs";
export const maxDuration = 60;

// Stop STARTING new tasks once this much wall-clock has elapsed, so an
// in-flight run can finish inside the function budget. Tasks not reached
// are picked up on the next hourly tick (ordered oldest-run first).
const START_DEADLINE_MS = 40_000;

// Invoked hourly by Netlify Scheduled Functions (see netlify.toml).
export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  const db = getOpsDb();
  const { data: tasks } = await db
    .from("ops_scheduled_tasks")
    .select("id, title, prompt, schedule, enabled, notify, notify_email, run_hour, last_run_at")
    .eq("enabled", true)
    .neq("schedule", "manual")
    .order("last_run_at", { ascending: true, nullsFirst: true });

  const now = new Date();
  const due = (tasks ?? []).filter((t) => isDue(t.schedule as Schedule, t.last_run_at, now, t.run_hour ?? null));

  const results: { id: string; title: string; status: string; pending_approvals: number }[] = [];
  let deferred = 0;
  for (const t of due) {
    if (Date.now() - started > START_DEADLINE_MS) { deferred = due.length - results.length; break; }
    const { status, pending_approvals } = await runScheduledTask(
      { id: t.id, prompt: t.prompt, title: t.title },
      { notify: t.notify === true, notifyEmail: t.notify_email }
    );
    results.push({ id: t.id, title: t.title, status, pending_approvals });
  }

  return NextResponse.json({ ran: results.length, deferred, results });
}
