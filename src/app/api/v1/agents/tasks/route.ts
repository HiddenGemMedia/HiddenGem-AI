import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

export async function GET(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "active";

  const db = getOpsDb();
  let query = db.from("ops_tasks").select("*").order("due_date", { ascending: true, nullsFirst: false });

  if (status === "active") query = query.in("status", ["todo", "in_progress"]);
  else query = query.eq("status", status);

  const { data, error } = await query.limit(100);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tasks: data ?? [] });
}
