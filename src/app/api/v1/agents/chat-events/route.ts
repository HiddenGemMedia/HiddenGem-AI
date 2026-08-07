import { NextRequest, NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { canUseAgents } from "@/lib/agent-access";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";
import { captureChatUser } from "@/lib/ops-agent/chat-directory";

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
      const { data: c, error } = await db.from("ops_sessions").insert({ title: key }).select("id").single();
      sid = c?.id;
      if (!sid && error) {
        // A concurrent webhook won the insert race on the unique title index
        const { data: again } = await db.from("ops_sessions").select("id").eq("title", key).limit(1).maybeSingle();
        sid = again?.id;
      }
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

// Version probe so a deploy can be confirmed from outside. Reports whether
// server env vars are visible to the function runtime (booleans only, never
// the values) - used to debug why the ElevenLabs voice falls back in prod.
export async function GET() {
  return NextResponse.json({
    ok: true,
    v: 7,
    env: {
      elevenlabs: !!process.env.ELEVENLABS_API_KEY,
      elevenlabs_voice_id: !!process.env.ELEVENLABS_VOICE_ID,
    },
  });
}

type ChatMessage = {
  text?: string;
  argumentText?: string; // text minus the @Jarvis mention
  sender?: { name?: string; email?: string; displayName?: string };
};

// Google sends one of two shapes: the classic Chat event (type/message/space)
// or the Workspace Add-ons wrapper (chat.messagePayload), depending on which
// infrastructure the app runs on. Support both.
type ChatEvent = {
  type?: string; // MESSAGE | ADDED_TO_SPACE | REMOVED_FROM_SPACE (classic)
  message?: ChatMessage;
  user?: { name?: string; email?: string; displayName?: string };
  space?: { name?: string; displayName?: string };
  chat?: {
    user?: { name?: string; email?: string; displayName?: string };
    messagePayload?: { message?: ChatMessage; space?: { name?: string } };
    addedToSpacePayload?: { space?: { name?: string } };
    removedFromSpacePayload?: unknown;
  };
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

  // Normalize the two event shapes, and reply in the matching format - the
  // add-ons infrastructure ignores a bare { text } response.
  const isAddons = !!event.chat;
  const reply = (text: string) =>
    isAddons
      ? NextResponse.json({
          hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text } } } },
        })
      : NextResponse.json({ text });

  const WELCOME =
    "Jarvis at your service. Ask me about tasks, client health, your calendar, email, Drive, or anything operations.";
  if (event.type === "ADDED_TO_SPACE" || event.chat?.addedToSpacePayload) return reply(WELCOME);

  const message = event.chat?.messagePayload?.message ?? (event.type === "MESSAGE" ? event.message : undefined);

  // Every verified event carries the sender's Chat user id + email - capture it
  // so send_chat_message and the due-ticket alerts can @mention this person.
  // Fire-and-forget: the directory must never delay or break a reply.
  void captureChatUser(event.chat?.user ?? event.user ?? message?.sender);

  if (!message) {
    await logDebug("unhandled-event", { type: event.type ?? null, keys: Object.keys(event), chatKeys: event.chat ? Object.keys(event.chat) : null });
    return NextResponse.json({});
  }

  // Only users granted agents access get a response - same gate as /agents.
  const sender = message.sender ?? event.chat?.user ?? event.user ?? {};
  const email = (sender.email ?? "").toLowerCase() || null;
  const name = sender.displayName ?? undefined;
  if (!email) {
    await logDebug("no-sender-email", { sender, chatUser: event.chat?.user ?? null });
    return reply("I couldn't verify who you are - try again in a moment.");
  }
  if (!(await canUseAgents(email))) {
    return reply("Sorry - you don't have access to Jarvis. Ask an admin to enable agents for you in HiddenGem AI.");
  }

  const text = (message.argumentText ?? message.text ?? "").trim();
  if (!text) {
    return reply("What can I do for you?");
  }

  // Conversation continuity: one ops session per space+user, keyed by title.
  const db = getOpsDb();
  const spaceName = event.chat?.messagePayload?.space?.name ?? event.space?.name ?? "dm";
  const sessionKey = `gchat:${spaceName}:${email}`;

  // "fresh start" / "reset": archive the running session so the next message
  // begins with a clean context window - the user-controlled inertia killswitch.
  if (/^@?jarvis[,:]?\s*(fresh start|reset)\s*[.!]?$/i.test(text.trim()) || /^(fresh start|reset)\s*[.!]?$/i.test(text.trim())) {
    await db.from("ops_sessions")
      .update({ title: `${sessionKey}:archived:${Date.now()}` })
      .eq("title", sessionKey);
    return reply("Fresh start - I've cleared our conversation context. Everything I say next comes from live checks, not memory of this chat. What do you need?");
  }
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
    const { data: created, error: createError } = await db
      .from("ops_sessions")
      .insert({ title: sessionKey })
      .select("id")
      .single();
    sessionId = created?.id ?? null;
    if (!sessionId && createError) {
      // A concurrent webhook won the insert race on the unique title index
      const { data: winner } = await db
        .from("ops_sessions")
        .select("id")
        .eq("title", sessionKey)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      sessionId = winner?.id ?? null;
    }
  }

  let answer = "";
  try {
    for await (const ev of runOpsAgentStream(text, sessionId, { source: "google-chat", user: { name, email } })) {
      if (ev.type === "delta") answer += ev.text;
    }
  } catch (err) {
    console.error("[chat-events]", err instanceof Error ? err.message : err);
    answer = "Something went wrong on my end - try again in a moment.";
  }
  if (!answer.trim()) answer = "(Done - no further details.)";

  // Chat text messages cap at 4096 chars
  return reply(toChatFormat(answer).slice(0, 4000));
}
