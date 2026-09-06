import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { taskActivity } from "@/lib/capacity/asana-comments";

// One task's Asana comments and due-date history, read on demand.
//
//   GET ?task=<asana task gid>
//
// ── THIS ROUTE IS THE ACCESS BOUNDARY, unlike loadClientTasks ─────────────
// read.ts says of loadClientTasks that it "enforces no access and must not be
// called as though it did", because the PAGE settles who may see whom before
// calling it. This route has no page in front of it: it is a URL anybody with a
// session can type, with a task id in the query string. So it makes the whole
// decision itself, and it is the same decision /capacity/[person] makes:
//
//   management                       -> any task
//   an account manager               -> only tasks assigned to her
//   anyone else, or not signed in    -> 404
//
// A task the caller may not see returns exactly what a task that does not exist
// returns. Not 403, which would confirm the id is real and let the endpoint be
// used to enumerate the workspace one gid at a time. Same rule, same reason, as
// the person route's notFound().
//
// ── IT READS FROM OUR OWN TABLE FIRST ─────────────────────────────────────
// The assignee is taken from capacity_tasks, never from the caller and never
// from Asana. Asking Asana who owns the task would mean one unauthenticated
// round trip before the authorisation decision, which is a lookup an attacker
// controls the timing of; and capacity_tasks is the same row the page rendered
// from, so the two cannot disagree about who owns what.
//
// Nothing is written to Asana here. The mockup's composer posts through the
// task-comment route beside this one, which makes this same decision, in this
// same order, before it writes; the two must never disagree about who may see
// a task, because a comment somebody may post on a thread they may not read is
// the enumeration this route exists to prevent, one step later.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(req: NextRequest) {
  const viewer = await resolveCapacityViewer();
  if (!viewer) return NOT_FOUND();

  const gid = (req.nextUrl.searchParams.get("task") ?? "").trim();
  // Shape-checked before it reaches a query or Asana. Asana task ids are
  // decimal strings; anything else is not a task and is not worth a round trip.
  if (!/^\d{1,25}$/.test(gid)) return NOT_FOUND();

  // Who owns this task, per OUR record of the last sweep.
  const db = getOpsDb();
  const { data, error } = await db
    .from("capacity_tasks")
    .select("assignee_email")
    .eq("task_gid", gid)
    .maybeSingle();

  // A read failure is not "you may not see this", but it is also not a reason
  // to answer, so it fails closed like every other branch here.
  if (error || !data) return NOT_FOUND();

  const owner = String((data as { assignee_email: string | null }).assignee_email ?? "")
    .trim()
    .toLowerCase();
  if (!viewer.isManagement && owner !== viewer.email.trim().toLowerCase()) return NOT_FOUND();

  const activity = await taskActivity(gid);
  return NextResponse.json(activity, {
    // Never cached at the edge: this is one person's client conversation, and
    // the response varies by who is asking.
    headers: { "Cache-Control": "no-store" },
  });
}
