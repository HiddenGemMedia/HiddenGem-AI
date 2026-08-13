import { NextRequest, NextResponse } from "next/server";
import { isSuperPlus } from "@/lib/roles";
import {
  listCapacityAccess,
  setCapacityScope,
  removeCapacityAccess,
  CapacityAccessRefused,
  type CapacityScope,
} from "@/lib/capacity-access";

// Who may see the whole team at /capacity (PLAN 7a). Backs the Capacity Access
// tab in src/components/admin/ApiAdminView.tsx.
//
// Super-admin and up, not admin-plus, matching /admin/capacity-people and Agent
// Access: this decides who may read every account manager's workload, so it
// belongs with the privileged tabs rather than with API Keys.
//
// EVERY HANDLER RE-CHECKS THE ROLE, on every call, from the middleware-verified
// header. PLAN 8e states the rule and this route is not an exception to it: the
// page gate protects a render and nothing else, and this endpoint is reachable
// by anyone who can type a URL. isSuperPlus reads user_roles fresh each time
// (see src/lib/roles.ts), so a demotion takes effect on the next request rather
// than whenever some warm instance expires.
//
// The response contract copies ../capacity-people/route.ts function for
// function: every handler answers either `200 {access:[...]}` or a non-2xx
// `{error, written}`, never a 200 with a stale or empty list and never an
// uncaught throw. `written` distinguishes the two ways a mutating request
// fails, because a write is two round trips - the mutation, then the re-read
// that produces the fresh list - and only one of them has to fail. true = the
// mutation committed and only the list is unknown; false = nothing committed.
// Its absence means something that is not this route answered.

/**
 * Who is making the change, for the audit column and the self-lockout guard.
 *
 * Only from X-User-Email, and only when X-Dashboard-Session says the middleware
 * verified a session - the same pair roleFromRequest trusts. Null for the
 * X-Admin-Secret script bypass, which presents no identity and is passed
 * through as null rather than as a guessed name; the library treats null as
 * "no identity presented" and keeps the last-viewer guard regardless.
 */
function actorFrom(req: NextRequest): string | null {
  if (req.headers.get("X-Dashboard-Session") !== "1") return null;
  const email = req.headers.get("X-User-Email");
  return email ? email.trim().toLowerCase() || null : null;
}

async function respond(work?: () => Promise<void>): Promise<NextResponse> {
  let written = false;
  try {
    if (work) {
      // The lib functions throw unless PostgREST accepted the write, so
      // reaching here means it committed.
      await work();
      written = true;
    }
    return NextResponse.json({ access: await listCapacityAccess() });
  } catch (e) {
    // A refusal is not a fault. It is the guard in migration 00092 doing its
    // job, so it answers 409 with the sentence the admin needs to read, and
    // written is false. That last part is a fact rather than a hope: the guard
    // raises inside the same transaction as the write it is guarding, so the
    // statement rolls back whole and the refused change cannot be half-applied.
    if (e instanceof CapacityAccessRefused) {
      console.warn(`[admin/capacity-access] refused: ${e.message}`);
      return NextResponse.json({ error: e.message, written: false }, { status: 409 });
    }
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[admin/capacity-access] ${message} (written=${written})`);
    return NextResponse.json({ error: message, written }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  }
  return respond();
}

export async function POST(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  }
  // A malformed body is a 400, not an uncaught throw rendered as HTML.
  const parsed = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const email = parsed?.email;
  const scope = parsed?.scope;
  if (typeof email !== "string" || !email.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required", written: false }, { status: 400 });
  }
  // The scope is required and is never inferred. `scope !== "own_week"` would
  // turn a typo, or a body that forgot the field, into a grant of the whole
  // team - the one direction this endpoint must not guess in.
  if (scope !== "team" && scope !== "own_week") {
    return NextResponse.json(
      { error: 'scope must be "team" or "own_week"', written: false },
      { status: 400 }
    );
  }
  return respond(() => setCapacityScope(email, scope as CapacityScope, actorFrom(req)));
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  }
  const email = req.nextUrl.searchParams.get("email");
  if (!email) {
    return NextResponse.json({ error: "email required", written: false }, { status: 400 });
  }
  return respond(() => removeCapacityAccess(email, actorFrom(req)));
}
