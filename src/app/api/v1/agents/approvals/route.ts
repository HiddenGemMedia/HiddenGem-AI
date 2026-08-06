import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { canUseAgents } from "@/lib/agent-access";
import { sendOpsEmail } from "@/lib/google-ops/gmail";
import { sendChatMessage } from "@/lib/google-ops/chat";
import { performAsanaCreate, performAsanaUpdate, performAsanaComment } from "@/lib/ops-agent/tools/asana";

export const runtime = "nodejs";
export const maxDuration = 30;

async function authorized(req: Request) {
  if (req.headers.get("X-Dashboard-Session") !== "1") return false;
  return canUseAgents(req.headers.get("X-User-Email"));
}

export async function GET(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await getOpsDb()
    .from("ops_approvals")
    .select("id, action_type, payload, summary, source, status, error, created_at, decided_at, executed_at")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ approvals: data ?? [] });
}

// Decide an approval: { id, decision: "approve" | "reject" }
export async function POST(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, decision } = await req.json();
  if (!id || !["approve", "reject"].includes(decision)) {
    return NextResponse.json({ error: "id and decision (approve|reject) required" }, { status: 400 });
  }

  const db = getOpsDb();
  const { data: approval } = await db
    .from("ops_approvals")
    .select("id, action_type, payload, status")
    .eq("id", id)
    .maybeSingle();

  if (!approval) return NextResponse.json({ error: "Approval not found" }, { status: 404 });
  if (approval.status !== "pending") return NextResponse.json({ error: `Already ${approval.status}` }, { status: 409 });

  if (decision === "reject") {
    await db.from("ops_approvals")
      .update({ status: "rejected", decided_at: new Date().toISOString() })
      .eq("id", id);
    return NextResponse.json({ status: "rejected" });
  }

  // Approve -> execute the staged action. On failure the approval stays
  // pending with the error recorded, so it can be retried (e.g. after
  // connecting Google).
  try {
    if (approval.action_type === "send_email") {
      const p = approval.payload as { to: string; subject: string; body: string };
      // Send from the approver's connected Google account - they own the action
      await sendOpsEmail(p.to, p.subject, p.body, req.headers.get("X-User-Email"));
    } else if (approval.action_type === "send_chat_message") {
      const p = approval.payload as { space: string; text: string };
      await sendChatMessage(p.space, p.text, req.headers.get("X-User-Email"));
    } else if (approval.action_type === "create_calendar_event") {
      const p = approval.payload as Record<string, unknown>;
      const { executeCreateCalendarEvent } = await import("@/lib/ops-agent/tools/google-calendar");
      await executeCreateCalendarEvent({ ...p, confirmed: true }, { user: { email: req.headers.get("X-User-Email") ?? undefined } });
    } else if (approval.action_type === "asana_create_task") {
      await performAsanaCreate(approval.payload as Record<string, unknown>);
    } else if (approval.action_type === "asana_update_task") {
      await performAsanaUpdate(approval.payload as Record<string, unknown>);
    } else if (approval.action_type === "asana_comment") {
      await performAsanaComment(approval.payload as Record<string, unknown>);
    } else {
      throw new Error(`Unknown action_type: ${approval.action_type}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Execution failed";
    await db.from("ops_approvals").update({ error: msg }).eq("id", id);
    return NextResponse.json({ error: `Approved action failed to execute: ${msg}` }, { status: 502 });
  }

  const now = new Date().toISOString();
  await db.from("ops_approvals")
    .update({ status: "approved", decided_at: now, executed_at: now, error: null })
    .eq("id", id);
  return NextResponse.json({ status: "approved", executed: true });
}
