import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isUnownedSystemKey, opsSessionSchema } from "@/lib/ops-agent/session-schema";

function auth(req: Request) {
  return !!req.headers.get("X-Dashboard-Session");
}

// Sessions are per-user, like ops_tasks: scope everything to the verified login
// email set by middleware. No email -> no rows, never all rows (cron callers
// get a dashboard session with no identity attached, so they get nothing here).
function ownerEmail(req: Request): string | null {
  const e = req.headers.get("X-User-Email");
  return e ? e.toLowerCase() : null;
}

// ops_sessions.id is a uuid. Rejecting a malformed id up front keeps a bad
// value out of PostgREST, where it would come back as a 22P02 error and be
// hard to tell apart from a real database fault.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  // 00083 is applied by hand and may not be live yet. Ownership cannot be
  // established without the column, and "all sessions" is the leak this route
  // was fixed to close, so the honest degraded answer is "you have none".
  const schema = await opsSessionSchema();
  if (!schema.owner) {
    return NextResponse.json({ sessions: [] });
  }

  const db = getOpsDb();
  const { data, error } = await db
    .from("ops_sessions")
    .select(schema.key ? "id, title, created_at, session_key" : "id, title, created_at")
    .eq("owner_email", owner)
    .order("created_at", { ascending: false })
    .limit(30);

  if (error) {
    console.error(`[agents/sessions] list failed: ${error.message}`);
    return NextResponse.json({ error: "Could not load sessions" }, { status: 500 });
  }

  // A second lock on the same door. debug:chat-events and jarvis:accuracy-report
  // hold other people's content and are supposed to carry no owner at all, but
  // "supposed to" is a property of two backfills and a webhook, not of this
  // route: a half-applied 00083 lets a user own a row whose title is one of
  // those keys, and 00083's owner backfill only rewrites gchat rows. If such a
  // row ever reaches this query it is not listed, whatever owner_email says.
  // session_key is dropped from the response too - it is the service namespace
  // and nothing in the UI needs it.
  const rows = (data ?? []) as unknown as Array<{
    id: string;
    title: string | null;
    created_at: string;
    session_key?: string | null;
  }>;
  const sessions = rows
    .filter((r) => !isUnownedSystemKey(r.session_key))
    .map((r) => ({ id: r.id, title: r.title, created_at: r.created_at }));
  return NextResponse.json({ sessions });
}

export async function DELETE(req: Request) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { id } = await req.json().catch(() => ({}));
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  // Someone else's session answers the same as one that does not exist, so the
  // response cannot be used to confirm an id belongs to a colleague.
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  // Without owner_email nothing can be shown to belong to the caller, and a
  // delete that ignores ownership would remove anyone's session. Same answer
  // as a session that does not exist.
  const schema = await opsSessionSchema();
  if (!schema.owner) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const db = getOpsDb();

  // Same guard as the list, for the same reason: a system session that has
  // wrongly acquired an owner is not this caller's to destroy either. Checked
  // by a read first because "not in (...)" is null-valued for the null
  // session_key every dashboard session has, which would silently match
  // nothing and break deletion for everyone.
  if (schema.key) {
    const { data: target } = await db
      .from("ops_sessions")
      .select("session_key")
      .eq("id", id)
      .eq("owner_email", owner)
      .maybeSingle();
    if (isUnownedSystemKey((target as { session_key?: string | null } | null)?.session_key)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
  }

  const { data, error } = await db
    .from("ops_sessions")
    .delete()
    .eq("id", id)
    .eq("owner_email", owner)
    .select("id");

  if (error) {
    console.error(`[agents/sessions] delete failed: ${error.message}`);
    return NextResponse.json({ error: "Could not delete session" }, { status: 500 });
  }
  if (!data?.length) return NextResponse.json({ error: "Session not found" }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
