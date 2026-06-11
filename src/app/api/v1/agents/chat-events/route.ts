import { NextRequest, NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { canUseAgents } from "@/lib/agent-access";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";

export const runtime = "nodejs";
// Google Chat expects a synchronous reply within ~30s
export const maxDuration = 26;

// Google Chat signs every event with a JWT from this issuer. The audience is
// either our Cloud project number or this endpoint's URL, depending on the
// "Authentication audience" setting in the Chat app config - accept both.
// Verifying issuer + audience is what stops anyone else on the internet from
// POSTing here and running the agent.
const CHAT_ISSUER = "chat@system.gserviceaccount.com";
const CERTS_URL = `https://www.googleapis.com/service_accounts/v1/metadata/x509/${CHAT_ISSUER}`;

async function isFromGoogleChat(authHeader: string | null): Promise<boolean> {
  const audiences = [
    process.env.GOOGLE_CHAT_PROJECT_NUMBER,
    `${process.env.URL ?? "https://hiddengem-ai.netlify.app"}/api/v1/agents/chat-events`,
  ].filter((a): a is string => !!a);
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token || audiences.length === 0) return false;
  try {
    const certs = await (await fetch(CERTS_URL)).json();
    await new OAuth2Client().verifySignedJwtWithCertsAsync(token, certs, audiences, [CHAT_ISSUER]);
    return true;
  } catch (err) {
    console.warn("[chat-events] token verification failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

type ChatEvent = {
  type?: string; // MESSAGE | ADDED_TO_SPACE | REMOVED_FROM_SPACE
  message?: {
    text?: string;
    argumentText?: string; // text minus the @Jarvis mention
    sender?: { email?: string; displayName?: string };
  };
  user?: { email?: string; displayName?: string };
  space?: { name?: string; displayName?: string };
};

/** Google Chat renders *bold* (single asterisk) and no headings - downshift markdown. */
function toChatFormat(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*");
}

export async function POST(req: NextRequest) {
  if (!(await isFromGoogleChat(req.headers.get("authorization")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const event = (await req.json()) as ChatEvent;

  if (event.type === "ADDED_TO_SPACE") {
    return NextResponse.json({
      text: "Jarvis at your service. Ask me about tasks, client health, your calendar, email, Drive, or anything operations.",
    });
  }
  if (event.type !== "MESSAGE") return NextResponse.json({});

  // Only users granted agents access get a response - same gate as /agents.
  const email = (event.message?.sender?.email ?? event.user?.email ?? "").toLowerCase() || null;
  const name = event.message?.sender?.displayName ?? event.user?.displayName ?? undefined;
  if (!email || !(await canUseAgents(email))) {
    return NextResponse.json({
      text: "Sorry - you don't have access to Jarvis. Ask an admin to enable agents for you in HiddenGem AI.",
    });
  }

  const text = (event.message?.argumentText ?? event.message?.text ?? "").trim();
  if (!text) {
    return NextResponse.json({ text: "What can I do for you?" });
  }

  // Conversation continuity: one ops session per space+user, keyed by title.
  const db = getOpsDb();
  const sessionKey = `gchat:${event.space?.name ?? "dm"}:${email}`;
  let sessionId: string | null = null;
  const { data: existing } = await db
    .from("ops_sessions")
    .select("id")
    .eq("title", sessionKey)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) {
    sessionId = existing.id;
  } else {
    const { data: created } = await db.from("ops_sessions").insert({ title: sessionKey }).select("id").single();
    sessionId = created?.id ?? null;
  }

  let reply = "";
  try {
    for await (const ev of runOpsAgentStream(text, sessionId, { source: "google-chat", user: { name, email } })) {
      if (ev.type === "delta") reply += ev.text;
    }
  } catch (err) {
    console.error("[chat-events]", err instanceof Error ? err.message : err);
    reply = "Something went wrong on my end - try again in a moment.";
  }
  if (!reply.trim()) reply = "(Done - no further details.)";

  // Chat text messages cap at 4096 chars
  return NextResponse.json({ text: toChatFormat(reply).slice(0, 4000) });
}
