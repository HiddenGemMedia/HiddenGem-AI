import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

function auth(req: Request) {
  return !!req.headers.get("X-Dashboard-Session");
}

export async function GET(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "active";

  const db = getOpsDb();
  let query = db
    .from("ops_tasks")
    .select("*")
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false });

  if (status === "active") query = query.in("status", ["todo", "in_progress"]);
  else if (status !== "all") query = query.eq("status", status);

  const { data, error } = await query.limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tasks: data ?? [] });
}

export async function POST(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const { title, description, priority, due_date, assignee, tags, status } = body;
  if (!title?.trim()) return NextResponse.json({ error: "Title required" }, { status: 400 });

  const { data, error } = await getOpsDb()
    .from("ops_tasks")
    .insert({
      title: title.trim(),
      description: description?.trim() || null,
      priority: priority ?? "medium",
      due_date: due_date || null,
      assignee: assignee?.trim() || null,
      tags: tags ?? [],
      status: status ?? "todo",
      created_by: "User",
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ task: data }, { status: 201 });
}
