import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { runScheduledTask } from "@/lib/ops-agent/scheduled";

export const runtime = "nodejs";
export const maxDuration = 60;

function auth(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

// Run a scheduled task on demand ("Run now").
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;

  const owner = req.headers.get("X-User-Email")?.toLowerCase();
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { data: task } = await getOpsDb()
    .from("ops_scheduled_tasks")
    .select("id, prompt, title")
    .eq("id", id)
    .eq("owner_email", owner)
    .maybeSingle();

  if (!task) return NextResponse.json({ error: "Task not found" }, { status: 404 });

  // Manual runs show the result in the UI - no notify email needed. The
  // requester's email still flows through so Google tools act as them.
  const { status, result, pending_approvals } = await runScheduledTask(task, {
    notify: false,
    notifyEmail: req.headers.get("X-User-Email"),
  });
  return NextResponse.json({ status, result, pending_approvals });
}
