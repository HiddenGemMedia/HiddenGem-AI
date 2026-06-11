import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

const ALLOWED = ["title", "prompt", "schedule", "enabled", "notify", "run_hour"];
const SCHEDULES = ["hourly", "daily", "weekdays", "weekly", "manual"];

function auth(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = await req.json();
  const patch = Object.fromEntries(Object.entries(body).filter(([k]) => ALLOWED.includes(k)));
  if ("schedule" in patch && !SCHEDULES.includes(patch.schedule as string)) {
    return NextResponse.json({ error: "Invalid schedule" }, { status: 400 });
  }

  if ("run_hour" in patch) {
    const rh = patch.run_hour;
    if (rh !== null && !(Number.isInteger(rh) && (rh as number) >= 0 && (rh as number) <= 23)) {
      return NextResponse.json({ error: "run_hour must be 0-23 or null" }, { status: 400 });
    }
  }

  // Turning notify on routes delivery to the person doing it (verified email)
  const userEmail = req.headers.get("X-User-Email");
  if (patch.notify === true && userEmail) patch.notify_email = userEmail;

  const owner = userEmail?.toLowerCase();
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { data, error } = await getOpsDb()
    .from("ops_scheduled_tasks")
    .update(patch)
    .eq("id", id)
    .eq("owner_email", owner)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ task: data });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const owner = req.headers.get("X-User-Email")?.toLowerCase();
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });
  const { error } = await getOpsDb().from("ops_scheduled_tasks").delete().eq("id", id).eq("owner_email", owner);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
