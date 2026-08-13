import { NextResponse } from "next/server";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";
import { canUseAgents } from "@/lib/agent-access";
import { getOpsDb } from "@/lib/supabase/ops-service";
import {
  isUnownedSystemKey,
  opsSessionSchema,
  sessionTitleFromMessage,
  NEUTRAL_SESSION_TITLE,
} from "@/lib/ops-agent/session-schema";

export const runtime = "nodejs";
export const maxDuration = 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request) {
  // Auth is enforced by middleware (Supabase session required)
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Access control - must be granted agent access from the admin page
  if (!(await canUseAgents(req.headers.get("X-User-Email")))) {
    return NextResponse.json({ error: "You don't have access to the agent. Ask an admin to grant it." }, { status: 403 });
  }

  let body: { message: string; sessionId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.message?.trim()) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  // Verified identity from middleware - lets Jarvis know who it's talking to
  const userEmail = req.headers.get("X-User-Email") ?? undefined;
  const rawName = req.headers.get("X-User-Name");
  let userName: string | undefined;
  try { userName = rawName ? decodeURIComponent(rawName) : undefined; } catch { userName = rawName ?? undefined; }

  // Sessions are per-user (migration 00083). Resolve the session HERE rather
  // than letting the runner create one, so that a new row is stamped with its
  // owner, and so that a resumed id is checked against that owner first: the
  // runner replays the last 20 messages of whatever id it is handed as
  // conversation history, so an unchecked id reads a colleague's transcript
  // straight into this chat. Someone else's session answers the same as one
  // that does not exist.
  //
  // Owning a row created from user text is only safe because service callers
  // no longer resolve sessions by title - see src/lib/ops-agent/session-schema.ts.
  const owner = userEmail ? userEmail.toLowerCase() : null;
  if (!owner) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const db = getOpsDb();
  // Migrations here are applied by hand, so this code can be live before 00083
  // is. Probe rather than assume: without the probe every message 500s on a
  // missing column and Jarvis is down for everyone until someone pastes SQL.
  const schema = await opsSessionSchema();
  let sessionId: string | null = null;

  if (body.sessionId) {
    if (!UUID_RE.test(body.sessionId)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    if (schema.owner) {
      // session_key comes back with the id because ownership alone is not proof
      // enough to replay a transcript - see the system-key refusal below. The
      // column is only selected when 00083's session_key half is live; before
      // that there is no such column to read and the select would 42703.
      const { data: owned, error: lookupError } = await db
        .from("ops_sessions")
        .select(schema.key ? "id, session_key" : "id")
        .eq("id", body.sessionId)
        .eq("owner_email", owner)
        .maybeSingle();
      if (lookupError) {
        console.error(`[agents/chat] session lookup failed: ${lookupError.message}`);
        return NextResponse.json({ error: "Could not start a session" }, { status: 500 });
      }
      if (!owned) return NextResponse.json({ error: "Session not found" }, { status: 404 });

      // Cast as the sessions list does: a select built from a ternary is not a
      // literal, so postgrest-js resolves the row type to ParserError.
      const row = owned as unknown as { id: string; session_key?: string | null };

      // The same refusal the transcript and list routes make, made here too,
      // because this is the read path that matters most: an accepted id goes
      // to runOpsAgentStream, which replays the last 20 messages of that
      // session into the model as conversation history (agent.ts). Serving
      // debug:chat-events (decoded token claims from unverified callers) or
      // jarvis:accuracy-report (flagged excerpts from EVERY user's transcripts)
      // here would hand back, inside this chat, exactly the content the other
      // routes 404. Those rows are supposed to carry no owner at all, but
      // "supposed to" is a property of a backfill and a webhook, not of this
      // route - a half-applied 00083 lets a user own a row whose title is one
      // of those keys, and 00083's owner backfill rewrites only gchat rows. So
      // an owner_email match is checked, then not trusted.
      if (isUnownedSystemKey(row.session_key)) {
        console.warn(
          `[agents/chat] refused resume of system session ${body.sessionId} by ${owner} - ` +
            "a system key must belong to nobody (migration 00083); the owner stamp on that row is wrong."
        );
        return NextResponse.json({ error: "Session not found" }, { status: 404 });
      }
      sessionId = row.id;
    } else {
      // Degraded (00083 not applied): ownership cannot be proven, so resuming
      // any id would hand back a transcript we cannot attribute. Start a fresh
      // session instead of erroring - the answer still comes back, only the
      // memory of this conversation is lost until the migration lands.
      console.warn("[agents/chat] resume ignored: ops_sessions.owner_email not live - apply migration 00083");
    }
  }

  if (!sessionId) {
    // The title is the first 80 chars of the message and stays free-form user
    // text: nothing resolves a session by title any more (00083 moved the
    // service callers onto session_key), so a message that spells out a
    // colleague's Google Chat session key claims nothing. This row never gets a
    // session_key, which is the only thing the bridge looks at.
    //
    // sessionTitleFromMessage does that slicing, and one thing more, which is
    // the part that matters here. Before 00083 is fully applied - the shipping
    // state, since the SQL is pasted by hand after the deploy - 00055's index
    // on title is still live, so a title inside its predicate collides with
    // whichever row already holds it. That row is someone else's, and a request
    // that fails ONLY when a colleague's row exists is an existence oracle,
    // enumerable one message at a time from a space id anyone can read off a
    // Chat URL. Suppressing the error text does NOT close that: measured, the
    // status alone carried it (500 for a taken key, 200 for a free one). The
    // substituted title is what closes it, and it is substituted unconditionally
    // so nothing about the answer depends on another user's rows.
    const insert = (title: string) => {
      const row: Record<string, unknown> = { title };
      if (schema.owner) row.owner_email = owner;
      return db.from("ops_sessions").insert(row).select("id").single();
    };

    let created = await insert(sessionTitleFromMessage(body.message));
    if (created.error) {
      // Backstop, not the fix: it covers a unique constraint on this table that
      // is not in supabase/migrations (which is the only inventory available
      // from here). Retrying with a title no predicate can single out keeps the
      // response shape identical either way; the honest cost is that the caller
      // sees a neutral title, which is why prevention is done above rather than
      // relying on this. Against a plain outage both attempts fail and the 500
      // below is the truthful answer; if instead the first insert committed and
      // only its response was lost, this leaves one stray "New chat" row, which
      // is the cheaper of the two mistakes.
      console.warn(`[agents/chat] session create failed, retrying with a neutral title: ${created.error.message}`);
      created = await insert(NEUTRAL_SESSION_TITLE);
    }
    if (created.error || !created.data) {
      // The database error text never reaches the caller - it names the
      // constraint - but suppressing it is defense in depth, not the thing that
      // closes the oracle. Detail goes to the server log only.
      console.error(`[agents/chat] session create failed: ${created.error?.message ?? "no row returned"}`);
      return NextResponse.json({ error: "Could not start a session" }, { status: 500 });
    }
    sessionId = created.data.id as string;
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of runOpsAgentStream(body.message, sessionId, { user: { name: userName, email: userEmail } })) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: msg })}\n\n`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
