import { NextRequest, NextResponse } from "next/server";
import { isSuperPlus } from "@/lib/roles";
import { listAgentAccess, setAgentAccess, removeAgentAccess } from "@/lib/agent-access";

// Agent access management is super-admin-and-up only.
//
// Every handler answers exactly one of two shapes: `200 {access:[...]}` or a
// non-2xx `{error, written}` - 401, 400 and 500 alike, so `written` is missing
// only when something that is not this route answered. Never a 200 with a stale
// or empty list, and never an uncaught throw.
// The lib functions throw on any DB fault by design (an
// unreadable allowlist is unknown, and on this screen "empty" means "everyone
// has access"), but before this catch existed the throw escaped the handler and
// Next answered with its own error page - measured as a non-JSON body, which
// the admin UI's fetch could not parse, so the screen fell back to rendering
// the empty list and told the admin everybody had access at the exact moment
// canUseAgents was denying everybody. src/components/admin/ApiAdminView.tsx
// (tryAccess) is the other half of this contract.
//
// `written` exists because a mutating request does TWO round trips - the write,
// then the re-read that produces the fresh list - and only one of them has to
// fail. Measured: with the upsert answering 201 and only the follow-up select
// answering 502, this handler used to return
// `500 {"error":"Could not read agent_access: <html>...502..."}`, byte-shaped
// exactly like the 500 a genuinely failed write produces
// (`"Could not update agent_access: ..."`). The handler knew which had happened
// and threw the fact away, so the screen guessed, and it guessed "nothing was
// changed" while the grant was live in the database. `written` is that fact,
// machine-readable: true = the mutation committed and only the list is unknown;
// false = the mutation did not commit (or none was attempted, as on GET).
// The free-text message is for humans and must never be the only signal.
async function respond(work?: () => Promise<void>): Promise<NextResponse> {
  let written = false;
  try {
    if (work) {
      await work();
      // setAgentAccess/removeAgentAccess throw unless PostgREST accepted the
      // write, so reaching here means it committed.
      written = true;
    }
    return NextResponse.json({ access: await listAgentAccess() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[admin/agent-access] ${message} (written=${written})`);
    return NextResponse.json({ error: message, written }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  return respond();
}

export async function POST(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  // A malformed body is a 400, not an uncaught throw rendered as HTML.
  const parsed = await req.json().catch(() => null);
  const email = (parsed as { email?: unknown } | null)?.email;
  const allowed = (parsed as { allowed?: unknown } | null)?.allowed;
  if (typeof email !== "string" || !email.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required", written: false }, { status: 400 });
  }
  return respond(() => setAgentAccess(email, allowed !== false));
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  const email = req.nextUrl.searchParams.get("email");
  if (!email) return NextResponse.json({ error: "email required", written: false }, { status: 400 });
  return respond(() => removeAgentAccess(email));
}
