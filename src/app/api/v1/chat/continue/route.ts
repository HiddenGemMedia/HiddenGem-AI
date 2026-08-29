import { NextRequest, NextResponse } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { canUseChat } from "@/lib/chat-access";
import { getServiceClient } from "@/lib/supabase/service";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

// Fallback for chats whose streaming run died (the edge runtime kills long
// multi-tool runs): verifies access + ownership, then hands the conversation
// to the chat-continue background function (15 min budget) and returns
// immediately. The client polls the conversation for the finished reply.

export const runtime = "nodejs";

function getPublicOrigin(req: NextRequest): string {
  if (process.env.URL) return process.env.URL;
  return req.nextUrl.origin;
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { tenant_id?: string; conversation_id?: string };

  // Auth mirrors /api/v1/chat: API key first, then allowlisted dashboard session.
  const apiKeyAuth = await validateApiKey(req);
  let tenantId = apiKeyAuth?.tenantId ?? null;
  if (!tenantId && req.headers.get("X-Dashboard-Session") === "1") {
    if (!(await canUseChat(req.headers.get("X-User-Email")))) {
      return NextResponse.json({ error: "Chat access is turned off for your account" }, { status: 403 });
    }
    tenantId = body.tenant_id ?? null;
  }
  if (!tenantId || !body.conversation_id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getServiceClient();
  const { data: conv } = await db
    .from("conversations")
    .select("id")
    .eq("id", body.conversation_id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!conv) return NextResponse.json({ error: "Unknown conversation" }, { status: 404 });

  const res = await fetch(`${getPublicOrigin(req)}/.netlify/functions/chat-continue-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify({ tenant_id: tenantId, conversation_id: body.conversation_id }),
  }, NET_TIMEOUT.interactive)).catch(() => null);

  if (!res || (res.status !== 202 && !res.ok)) {
    return NextResponse.json({ error: "Could not start the background run" }, { status: 502 });
  }
  return NextResponse.json({ triggered: true }, { status: 202 });
}
