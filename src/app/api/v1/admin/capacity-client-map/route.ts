import { NextRequest, NextResponse } from "next/server";
import { isSuperPlus } from "@/lib/roles";
import { getOpsDb } from "@/lib/supabase/ops-service";
import {
  buildReview,
  runAutoMatch,
  setManualMapping,
  clearMapping,
} from "@/lib/capacity/client-map";

// Maintenance of capacity_client_map: which Asana board belongs to which client.
// Backs /admin/capacity-client-map.
//
// Super-admin and up, matching /api/v1/admin/capacity-people. This table decides
// whose load a board's work is counted against, so a wrong row here moves weight
// between account managers on a management board just as surely as a wrong
// registry row does.
//
// The response contract copies ../capacity-people/route.ts function for function,
// including `written`, and for the same reason: a mutation here is two round
// trips (the write, then the re-read that produces the fresh review) and only one
// of them has to fail. true = the write committed and only the list is unknown.
// false = nothing committed. Absent means something that is not this route
// answered.
//
// WHAT THIS ROUTE DOES NOT DO: it does not run on a schedule. The matcher runs
// when a person presses the button. An auto-matcher that ran unattended would be
// making mapping decisions nobody read, and the whole design here is that the
// machine proposes and a human disposes.
async function respond(work?: () => Promise<void>, alreadyWritten = false): Promise<NextResponse> {
  let written = alreadyWritten;
  try {
    if (work) {
      await work();
      written = true;
    }
    const review = await buildReview(getOpsDb());
    return NextResponse.json({ review });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[admin/capacity-client-map] ${message} (written=${written})`);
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

  // ── run the matcher over everything undecided ──────────────────────────────
  if (parsed.action === "run") {
    let result;
    try {
      result = await runAutoMatch(getOpsDb());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return NextResponse.json({ error: message, written: false }, { status: 500 });
    }
    // A run that could not write is NOT a success with a note attached. The most
    // likely cause by far is 00089 being unapplied, which applyProposals refuses
    // on rather than guessing which rows are its own, and reporting that as a
    // 200 would put a green tick on a screen where nothing happened.
    if (result.errors.length > 0 && result.written === 0) {
      return NextResponse.json(
        { error: result.errors.join(" | "), written: false, result },
        { status: 409 }
      );
    }
    try {
      const review = await buildReview(getOpsDb());
      return NextResponse.json({ review, result });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // The write landed. Say so, or the operator runs it again.
      return NextResponse.json({ error: message, written: true, result }, { status: 500 });
    }
  }

  // ── one board, decided by a person ─────────────────────────────────────────
  if (parsed.action === "map") {
    const gid = typeof parsed.gid === "string" ? parsed.gid.trim() : "";
    const clientKey = typeof parsed.clientKey === "string" ? parsed.clientKey.trim() : "";
    if (!gid) {
      return NextResponse.json({ error: "gid is required", written: false }, { status: 400 });
    }
    if (!clientKey) {
      return NextResponse.json(
        { error: "clientKey is required - a row that names no client maps nothing", written: false },
        { status: 400 }
      );
    }
    try {
      await setManualMapping(getOpsDb(), {
        gid,
        boardName: typeof parsed.boardName === "string" ? parsed.boardName : null,
        clientKey,
        clientName: typeof parsed.clientName === "string" ? parsed.clientName : null,
        // A tenant uuid when the client has one. Null is legitimate: PLAN 8c
        // clients exist with live Asana work and no tenants row, and the CHECK
        // constraint accepts a bare client_key for exactly that case.
        tenantId: typeof parsed.tenantId === "string" && parsed.tenantId.trim() ? parsed.tenantId.trim() : null,
        note: typeof parsed.note === "string" && parsed.note.trim() ? parsed.note.trim() : null,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return NextResponse.json({ error: message, written: false }, { status: 400 });
    }
    return respond(undefined, true);
  }

  return NextResponse.json(
    { error: `Unknown action "${String(parsed.action)}". Expected "run" or "map".`, written: false },
    { status: 400 }
  );
}

export async function DELETE(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized", written: false }, { status: 401 });
  }
  const gid = req.nextUrl.searchParams.get("gid");
  if (!gid) {
    return NextResponse.json({ error: "gid required", written: false }, { status: 400 });
  }
  return respond(() => clearMapping(getOpsDb(), gid));
}
