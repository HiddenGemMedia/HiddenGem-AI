import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isDue, runScheduledTask, type Schedule } from "@/lib/ops-agent/scheduled";

export const runtime = "nodejs";
export const maxDuration = 60;

// Run at most this many due tasks per invocation to stay within the function
// time budget. The hourly cadence catches up any overflow on the next run.
const MAX_PER_RUN = 3;

// Invoked hourly by Netlify Scheduled Functions (see netlify.toml).
export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getOpsDb();
  const { data: tasks } = await db
    .from("ops_scheduled_tasks")
    .select("id, prompt, schedule, enabled, last_run_at")
    .eq("enabled", true)
    .neq("schedule", "manual")
    .order("last_run_at", { ascending: true, nullsFirst: true });

  const now = new Date();
  const due = (tasks ?? []).filter((t) => isDue(t.schedule as Schedule, t.last_run_at, now)).slice(0, MAX_PER_RUN);

  const results: { id: string; status: string }[] = [];
  for (const t of due) {
    const { status } = await runScheduledTask({ id: t.id, prompt: t.prompt });
    results.push({ id: t.id, status });
  }

  return NextResponse.json({ ran: results.length, results });
}
