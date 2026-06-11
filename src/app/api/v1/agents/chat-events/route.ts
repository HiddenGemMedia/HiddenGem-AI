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

// Diagnostics: Netlify function logs aren't always at hand, so verification
// failures are also recorded under a fixed ops session readable from the DB.
async function logDebug(reason: string, extra: unknown) {
  try {
    const db = getOpsDb();
    const key = "debug:chat-events";
    let sid: string | undefined;
    const { data: s } = await db.from("ops_sessions").select("id").eq("title", key).limit(1).maybeSingle();
    if (s) sid = s.id;
    else {
      const { data: c } = await db.from("ops_sessions").insert({ title: key }).select("id").single();
      sid = c?.id;
    }
    if (!sid) return;
    await db.from("ops_messages").insert({
      session_id: sid,
      role: "user",
      content: `${new Date().toISOString()} ${reason} ${JSON.stringify(extra).slice(0, 1800)}`,
    });
  } catch { /* never let diagnostics break the webhook */ }
}

/** Decode (NOT verify) a JWT to see its claims - used only for failure logs. */
function decodeJwt(token: string): { header?: unknown; iss?: string; aud?: string; exp?: number } | null {
  try {
    const [h, p] = token.split(".");
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    return { header, iss: payload.iss, aud: payload.aud, exp: payload.exp };
  } catch {
    return null;
  }
}

async function isFromGoogleChat(authHeader: string | null): Promise<boolean> {
  const audiences = [
    process.env.GOOGLE_CHAT_PROJECT_NUMBER,
    `${process.env.URL ?? "https://hiddengem-ai.netlify.app"}/api/v1/agents/chat-events`,
  ].filter((a): a is string => !!a);
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) {
    await logDebug("no-bearer-token", { authHeader: authHeader?.slice(0, 24) ?? null });
    return false;
  }
  try {
    const claims = decodeJwt(token);

    // Legacy form: signed directly by the Chat service account.
    if (claims?.iss === CHAT_ISSUER) {
      const certs = await (await fetch(CERTS_URL)).json();
      await new OAuth2Client().verifySignedJwtWithCertsAsync(token, certs, audiences, [CHAT_ISSUER]);
      return true;
    }

    // Modern form: an OIDC ID token from accounts.google.com. verifyIdToken
    // checks signature, expiry, issuer, and audience; the identity check pins
    // it to Google Chat - without it, anyone could mint a Google ID token
    // with our URL as the audience. Chat apps on the Workspace Add-ons
    // infrastructure call as the project's own service agent
    // (service-<project number>@gcp-sa-gsuiteaddons...), so the project
    // number must match OURS - someone else's Chat app has a different one.
    const projectNumber = process.env.GOOGLE_CHAT_PROJECT_NUMBER;
    const allowedIdentities = [
      CHAT_ISSUER,
      projectNumber ? `service-${projectNumber}@gcp-sa-gsuiteaddons.iam.gserviceaccount.com` : null,
    ].filter((e): e is string => !!e);
    const ticket = await new OAuth2Client().verifyIdToken({ idToken: token, audience: audiences });
    const payload = ticket.getPayload();
    if (payload?.email && payload.email_verified && allowedIdentities.includes(payload.email)) return true;
    await logDebug("wrong-identity", { email: payload?.email ?? null, allowed: allowedIdentities });
    return false;
  } catch (err) {
    await logDebug("verify-failed", {
      error: err instanceof Error ? err.message : String(err),
      expected_audiences: audiences,
      token_claims: decodeJwt(token),
    });
    return false;
  }
}

// Version probe so a deploy can be confirmed from outside. No secrets.
export async function GET() {
  return NextResponse.json({ ok: true, v: 5 });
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
