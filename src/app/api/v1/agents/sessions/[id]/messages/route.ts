import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getOpsDb();
  const { data, error } = await db
    .from("ops_messages")
    .select("id, role, content, created_at")
    .eq("session_id", id)
    .order("created_at", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ messages: data ?? [] });
}
