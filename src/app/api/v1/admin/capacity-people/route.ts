import { NextRequest, NextResponse } from "next/server";
import { isSuperPlus } from "@/lib/roles";
import {
  listCapacityPeople,
  upsertCapacityPerson,
  deleteCapacityPerson,
  buildPeopleResolver,
  listUnregisteredAssignees,
} from "@/lib/capacity/people";

// Maintenance of the email-keyed staff registry (PLAN section 7). Backs
// /admin/capacity-people.
//
// Super-admin and up, not admin-plus. This table decides whose numbers appear
// on a management capacity board and which Asana identity each name binds to,
// so it sits with Agent Access and Permissions rather than with API Keys. It is
// not the /capacity access gate itself - that is the capacity_access table
// (migration 00092), decided in src/lib/capacity-access.ts and edited from the
// Capacity Access tab at /admin via ../capacity-access/route.ts. It used to be
// a hardcoded Set in src/lib/internal-access.ts and this comment used to say
// so; the Set is gone.
//
// The response contract copies ../chat-access/route.ts deliberately, function
// for function: every handler answers either `200 {people, collisions}` or a
// non-2xx `{error, written}`. `written` distinguishes the two ways a mutating
// request fails, because a write is two round trips (the mutation, then the
// re-read that produces the fresh list) and only one of them has to fail.
// true = the mutation committed and only the list is unknown. false = nothing
// committed. Its absence means something that is not this route answered.
//
// Note what is NOT caught: listCapacityPeople throws on a failed read and that
// throw is converted to a 500 here rather than to an empty list. An empty
// registry is a meaningful value on this screen (it means nobody is registered
// and every join is unresolved), so a read fault must never be able to render
// as one.
//
// `alreadyWritten` covers the POST path, where the mutation is run outside this
// helper so that a duplicate alias can answer 409 instead of 500. Without it, a
// write that committed followed by a failed re-read would report written=false,
// which is the one thing `written` exists to get right.
async function respond(
  work?: () => Promise<void>,
  alreadyWritten = false
): Promise<NextResponse> {
  let written = alreadyWritten;
  try {
    if (work) {
      await work();
      written = true;
    }
    const people = await listCapacityPeople();
    // Collisions are computed server-side and shipped with the list so the
    // screen can show a broken registry rather than waiting for someone to
    // notice a wrong number on the board.
    const resolver = buildPeopleResolver(people);

    // Who is carrying open Asana work and is not in the list above. SOFT on
    // purpose: capacity_person_load comes from 00087, which is unapplied
    // everywhere today, and a registry screen that will not render until a
    // sweep table exists helps nobody register anybody. The reason travels with
    // the answer so the screen says "not available because X" rather than
    // showing a reassuring empty section.
    let unregistered;
    try {
      unregistered = await listUnregisteredAssignees(resolver);
    } catch (e) {
      unregistered = {
        status: "unavailable" as const,
        reason: e instanceof Error ? e.message : String(e),
      };
    }

    return NextResponse.json({
      people,
      collisions: resolver.aliasCollisions,
      unregistered,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[admin/capacity-people] ${message} (written=${written})`);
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
  const parsed = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!parsed) {
    return NextResponse.json({ error: "A JSON body is required", written: false }, { status: 400 });
  }

  const email = parsed.email;
  const displayName = parsed.displayName;
  if (typeof email !== "string" || !email.trim() || !email.includes("@")) {
    return NextResponse.json({ error: "A valid email is required", written: false }, { status: 400 });
  }
  if (typeof displayName !== "string" || !displayName.trim()) {
    return NextResponse.json({ error: "A display name is required", written: false }, { status: 400 });
  }
  // Aliases arrive as an array of strings and are rejected outright otherwise.
  // Silently coercing a malformed alias list is how a name join goes wrong.
  const rawAliases = parsed.sheetAliases;
  if (rawAliases !== undefined && !Array.isArray(rawAliases)) {
    return NextResponse.json({ error: "sheetAliases must be an array", written: false }, { status: 400 });
  }
  if (Array.isArray(rawAliases) && rawAliases.some((a) => typeof a !== "string")) {
    return NextResponse.json({ error: "Every sheet alias must be text", written: false }, { status: 400 });
  }

  // ABSENT AND FALSE ARE NOT THE SAME THING, and this route used to flatten
  // them: `active: parsed.active !== false` turns an unmentioned field into
  // true and `onCapacityBoard: parsed.onCapacityBoard === true` turns one into
  // false, so any body that did not name a column silently rewrote it. That is
  // how "Add someone" with an already-registered email erased a hand-entered
  // alias, a title and a board setting and answered 200. Absent is passed on as
  // undefined and the library leaves the stored value alone; null still means
  // clear, which is what the row editors send when they clear something.
  const has = (k: string) =>
    Object.prototype.hasOwnProperty.call(parsed, k) && parsed[k] !== undefined;
  if (has("active") && typeof parsed.active !== "boolean") {
    return NextResponse.json({ error: "active must be true or false", written: false }, { status: 400 });
  }
  if (has("onCapacityBoard") && typeof parsed.onCapacityBoard !== "boolean") {
    return NextResponse.json(
      { error: "onCapacityBoard must be true or false", written: false },
      { status: 400 }
    );
  }
  const intent = parsed.intent === "create" ? ("create" as const) : ("save" as const);

  // A duplicate alias or gid, or an add that is really an edit, is a 409 with
  // the offending owner named rather than a 500: each is a thing the person at
  // the screen can fix in ten seconds, and the message has to tell them who
  // already holds it.
  try {
    await upsertCapacityPerson({
      email,
      displayName,
      asanaGid: has("asanaGid")
        ? typeof parsed.asanaGid === "string"
          ? parsed.asanaGid
          : null
        : undefined,
      sheetAliases: has("sheetAliases") ? (rawAliases as string[]) : undefined,
      roleTitle: has("roleTitle")
        ? typeof parsed.roleTitle === "string"
          ? parsed.roleTitle
          : null
        : undefined,
      active: has("active") ? (parsed.active as boolean) : undefined,
      onCapacityBoard: has("onCapacityBoard") ? (parsed.onCapacityBoard as boolean) : undefined,
      intent,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const conflict =
      message.includes("already claimed") ||
      message.includes("already belongs") ||
      message.includes("is already registered");
    return NextResponse.json(
      { error: message, written: false },
      { status: conflict ? 409 : 400 }
    );
  }
  return respond(undefined, true);
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  }
  const email = req.nextUrl.searchParams.get("email");
  if (!email) {
    return NextResponse.json({ error: "email required", written: false }, { status: 400 });
  }
  return respond(() => deleteCapacityPerson(email));
}
