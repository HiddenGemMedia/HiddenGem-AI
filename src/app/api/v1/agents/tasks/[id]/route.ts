import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

function auth(req: NextRequest) {
  return !!req.headers.get("X-Dashboard-Session");
}

// Per-user scoping - you can only touch your own tasks
function ownerEmail(req: NextRequest): string | null {
  const e = req.headers.get("X-User-Email");
  return e ? e.toLowerCase() : null;
}

const ALLOWED_FIELDS = ["title", "description", "status", "priority", "due_date", "assignee", "tags"];

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json();
  const patch = Object.fromEntries(
    Object.entries(body).filter(([k]) => ALLOWED_FIELDS.includes(k))
  );

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { data, error } = await getOpsDb()
    .from("ops_tasks")
    .update(patch)
    .eq("id", id)
    .eq("owner_email", owner)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ task: data });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { error } = await getOpsDb()
    .from("ops_tasks")
    .delete()
    .eq("id", id)
    .eq("owner_email", owner);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
