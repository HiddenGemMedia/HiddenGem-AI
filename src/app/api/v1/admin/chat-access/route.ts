import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { listChatAccess, setChatAccess, removeChatAccess } from "@/lib/chat-access";

// Chat access management is admin-and-up (per Leshan 2026-08-09: admin tier
// = API Keys, Chat Access, Site Command). Agent access stays super-only.
//
// respond() is deliberately identical to the one in ../agent-access/route.ts.
// It is duplicated rather than shared because the two files are the only two
// callers and each is short; if a third allowlist ever appears, lift it out.
// The contract it enforces is the same and is not optional here: the lib
// functions now throw on any DB fault, so without this catch the throw escapes
// and Next answers with its own HTML error page - which is precisely the body
// that made the admin screen render "No one added yet - all @hiddengem.media
// users currently have access" while the gate was denying everybody.
//
// Every handler answers exactly one of two shapes: `200 {access:[...]}` or a
// non-2xx `{error, written}` - 401, 400 and 500 alike, so `written` is missing
// only when something that is not this route answered.
//
// `written` distinguishes the two ways a mutating request fails. A write is two
// round trips (the mutation, then the re-read that produces the fresh list) and
// only one of them has to fail. true = the mutation committed and only the list
// is unknown; false = it did not commit (or none was attempted, as on GET).
// src/components/admin/ApiAdminView.tsx reads it; the message text is for
// humans and must never be the only signal.
async function respond(work?: () => Promise<void>): Promise<NextResponse> {
  let written = false;
  try {
    if (work) {
      // setChatAccess/removeChatAccess throw unless PostgREST accepted the
      // write, so reaching here means it committed.
      await work();
      written = true;
    }
    return NextResponse.json({ access: await listChatAccess() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[admin/chat-access] ${message} (written=${written})`);
    return NextResponse.json({ error: message, written }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  return respond();
}

export async function POST(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  // A malformed body is a 400, not an uncaught throw rendered as HTML.
  const parsed = await req.json().catch(() => null);
  const email = (parsed as { email?: unknown } | null)?.email;
  const allowed = (parsed as { allowed?: unknown } | null)?.allowed;
  if (typeof email !== "string" || !email.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required", written: false }, { status: 400 });
  }
  return respond(() => setChatAccess(email, allowed !== false));
}

export async function DELETE(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  const email = req.nextUrl.searchParams.get("email");
  if (!email) return NextResponse.json({ error: "email required", written: false }, { status: 400 });
  return respond(() => removeChatAccess(email));
}
