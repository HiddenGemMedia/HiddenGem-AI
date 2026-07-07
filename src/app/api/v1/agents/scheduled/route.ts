import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

const SCHEDULES = ["hourly", "daily", "weekdays", "weekly", "manual"];

function auth(req: Request) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Per-user: each agent user manages their own automations
  const owner = req.headers.get("X-User-Email")?.toLowerCase();
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });
  const { data, error } = await getOpsDb()
    .from("ops_scheduled_tasks")
    .select("*")
    .eq("owner_email", owner)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tasks: data ?? [] });
}

export async function POST(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json();
  const { title, prompt, schedule, enabled, notify, run_hour } = body;
  if (!title?.trim() || !prompt?.trim()) {
    return NextResponse.json({ error: "Title and prompt are required" }, { status: 400 });
  }
  const sched = SCHEDULES.includes(schedule) ? schedule : "daily";
  const runHour = Number.isInteger(run_hour) && run_hour >= 0 && run_hour <= 23 ? run_hour : null;

  // Results are delivered to the creator's verified login email
  const userEmail = req.headers.get("X-User-Email");

  const { data, error } = await getOpsDb()
    .from("ops_scheduled_tasks")
    .insert({
      title: title.trim(),
      prompt: prompt.trim(),
      schedule: sched,
      enabled: enabled ?? true,
      notify: notify === true,
      notify_email: userEmail ?? null,
      run_hour: runHour,
      created_by: userEmail ?? "User",
      owner_email: userEmail?.toLowerCase() ?? null,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ task: data }, { status: 201 });
}
