import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

export async function GET(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getOpsDb();
  const { data, error } = await db
    .from("ops_sessions")
    .select("id, title, created_at")
    .order("created_at", { ascending: false })
    .limit(30);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ sessions: data ?? [] });
}

export async function DELETE(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await req.json().catch(() => ({}));
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const db = getOpsDb();
  await db.from("ops_sessions").delete().eq("id", id);
  return NextResponse.json({ deleted: true });
}
