import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";

function auth(req: Request) {
  return !!req.headers.get("X-Dashboard-Session");
}

// Tasks are per-user: scope everything to the verified login email set by
// middleware. No email -> no task access (cron callers use other routes).
function ownerEmail(req: Request): string | null {
  const e = req.headers.get("X-User-Email");
  return e ? e.toLowerCase() : null;
}


export async function GET(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "active";

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const db = getOpsDb();
  let query = db
    .from("ops_tasks")
    .select("*")
    .eq("owner_email", owner)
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

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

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
      created_by: owner,
      owner_email: owner,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ task: data }, { status: 201 });
}
