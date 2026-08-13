import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isUnownedSystemKey, opsSessionSchema } from "@/lib/ops-agent/session-schema";

function auth(req: Request) {
  return !!req.headers.get("X-Dashboard-Session");
}

// Same rule as the sessions list: the verified login email is the only thing
// that grants access to a transcript. No email -> nothing.
function ownerEmail(req: Request): string | null {
  const e = req.headers.get("X-User-Email");
  return e ? e.toLowerCase() : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!auth(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const owner = ownerEmail(req);
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Session not found" }, { status: 404 });

  // 00083 is applied by hand and may not be live yet. No owner column means no
  // transcript can be shown to be the caller's, and serving it anyway is the
  // exact leak this route was fixed to close, so everything is "not found".
  const schema = await opsSessionSchema();
  if (!schema.owner) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const db = getOpsDb();

  // Ownership lives on the session, not on the individual messages, so the
  // session has to be claimed first. A session belonging to someone else, and
  // one that predates ownership (owner_email null, see migration 00083),
  // answer exactly as a session that does not exist: transcripts must not be
  // probeable by id.
  const { data: session, error: sessionError } = await db
    .from("ops_sessions")
    .select(schema.key ? "id, session_key" : "id")
    .eq("id", id)
    .eq("owner_email", owner)
    .maybeSingle();

  if (sessionError) {
    console.error(`[agents/sessions/messages] session lookup failed: ${sessionError.message}`);
    return NextResponse.json({ error: "Could not load messages" }, { status: 500 });
  }
  if (!session) return NextResponse.json({ error: "Session not found" }, { status: 404 });

  // This is the route the leak actually reads through, so the invariant is
  // re-checked here rather than trusted from upstream. debug:chat-events holds
  // decoded token claims from unverified callers and jarvis:accuracy-report
  // holds flagged excerpts from EVERY user's transcripts; both are supposed to
  // be unowned, but a half-applied 00083 lets a user own a row whose title is
  // one of those keys, and 00083's owner backfill rewrites only gchat rows. An
  // owner_email match is therefore not sufficient proof for these two. They
  // answer exactly as a session that does not exist.
  if (isUnownedSystemKey((session as { session_key?: string | null }).session_key)) {
    console.warn(
      `[agents/sessions/messages] refused system session ${id} to ${owner} - ` +
        "a system key must belong to nobody (migration 00083); the owner stamp on that row is wrong."
    );
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const { data, error } = await db
    .from("ops_messages")
    .select("id, role, content, created_at")
    .eq("session_id", id)
    .order("created_at", { ascending: true });

  if (error) {
    console.error(`[agents/sessions/messages] message load failed: ${error.message}`);
    return NextResponse.json({ error: "Could not load messages" }, { status: 500 });
  }
  return NextResponse.json({ messages: data ?? [] });
}
