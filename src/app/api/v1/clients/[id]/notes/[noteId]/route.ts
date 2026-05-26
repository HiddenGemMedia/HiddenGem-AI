import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, noteId } = await params;
  const body = await req.json();

  const db = getServiceClient();
  const update: { content?: string; is_done?: boolean; updated_at: string } = { updated_at: new Date().toISOString() };
  if (body.content !== undefined) update.content = body.content.trim();
  if (body.is_done !== undefined) update.is_done = body.is_done;

  const { data, error } = await db
    .from("client_notes")
    .update(update)
    .eq("id", noteId)
    .eq("tenant_id", id)
    .select("id, content, is_done, created_at, updated_at")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ note: data });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, noteId } = await params;
  const db = getServiceClient();
  const { error } = await db
    .from("client_notes")
    .delete()
    .eq("id", noteId)
    .eq("tenant_id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}
