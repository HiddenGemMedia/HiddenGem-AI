import { NextRequest, NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { canUseAgents } from "@/lib/agent-access";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";
import { captureChatUser } from "@/lib/ops-agent/chat-directory";
import { getOrCreateServiceSession, releaseServiceSession, chatSessionKey, chatSessionTitle } from "@/lib/ops-agent/session-schema";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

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
// Deliberately unowned (owner_email stays null, see migration 00083): it holds
// decoded token claims from unverified callers, which belong to nobody's
// dashboard and are read straight from the table, not through the UI.
const DEBUG_SESSION_KEY = "debug:chat-events";

// Google Chat runs the latest Sonnet rather than the platform default (Leshan,
// 8 Sep 2026). This surface is the one with a hard clock: Google waits about
// 30s, the function is capped at 26, and the budget below is 21, against a
// measured worst case of 45.2s on the previous model. A faster model is worth
// more here than the last increment of depth, and the dashboard, which has no
// such limit, is unaffected. Override without a deploy by setting
// GOOGLE_CHAT_CLAUDE_MODEL.
const CHAT_MODEL = process.env.GOOGLE_CHAT_CLAUDE_MODEL ?? "claude-sonnet-5";

async function logDebug(reason: string, extra: unknown) {
  try {
    const sid = await getOrCreateServiceSession(DEBUG_SESSION_KEY, {
      title: "Jarvis webhook diagnostics",
      ownerEmail: null,
    });
    if (!sid) return;
    await getOpsDb().from("ops_messages").insert({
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
      const certs = await (await fetch(CERTS_URL, withDeadline(undefined, NET_TIMEOUT.interactive))).json();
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

/**
 * A reply that satisfies BOTH Chat infrastructures at once.
 *
 * `reply` below picks the right shape from the parsed event, which is only
 * possible once the body has been read. The catch-all in POST has to answer
 * without that, so it sends both keys: classic Chat reads `text`, the Workspace
 * Add-ons wrapper reads `hostAppDataAction`, and each ignores the other.
 */
function replyEitherShape(text: string) {
  return NextResponse.json({
    text,
    hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text } } } },
  });
}

/**
 * NOTHING BELOW MAY FAIL SILENTLY, and until now most of it could.
 *
 * Google Chat prints its own "Jarvis is unavailable" whenever this endpoint
 * fails to answer - a 500, a crash, or a timeout all look identical to the
 * person typing, and identical to us afterwards, because a throw left no row
 * anywhere. Between the JWT check and the agent there were three unprotected
 * awaits (req.json, canUseAgents, getOrCreateServiceSession); a throw in any of
 * them produced exactly the signature seen on 2026-08-24 while diagnosing
 * AnhTuan Bui's DM: no ops_messages row, no debug row, nothing but Google's
 * generic error.
 *
 * So the handler is wrapped. Every escape now records what happened and answers
 * the user in words. The 401 stays OUTSIDE the try: an unverified caller must
 * still get a bare 401 and must never be told anything about why.
 */
export async function POST(req: NextRequest) {
  if (!(await isFromGoogleChat(req.headers.get("authorization")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return await handleVerifiedEvent(req);
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error("[chat-events] handler threw:", detail);
    await logDebug("handler-threw", { error: detail.slice(0, 600) });
    return replyEitherShape(
      "Something broke on my end before I could answer - it has been logged. Try again, " +
        "and if it keeps happening tell Leshan it was a chat-events handler error."
    );
  }
}

async function handleVerifiedEvent(req: NextRequest): Promise<NextResponse> {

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
  const message = event.chat?.messagePayload?.message ?? (event.type === "MESSAGE" ? event.message : undefined);

  // Every verified event carries the sender's Chat user id + email - capture it
  // so send_chat_message and the due-ticket alerts can @mention this person.
  // Fire-and-forget: the directory must never delay or break a reply.
  //
  // CAPTURED BEFORE THE ADDED_TO_SPACE REPLY, since 8 Sep 2026. Opening a
  // conversation with Jarvis is what creates the DM that Jarvis's deliveries
  // (chat-dm.ts: the quiet-ticket update nudge and the due alerts) post into,
  // and this used to learn the person only once they typed something: the
  // directory knew five people, none of them an account manager, while the app
  // sat in several sidebars. Now opening the chat is enough.
  void captureChatUser(event.chat?.user ?? event.user ?? message?.sender);

  if (event.type === "ADDED_TO_SPACE" || event.chat?.addedToSpacePayload) return reply(WELCOME);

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

  // Conversation continuity: one ops session per space+user.
  //
  // The key lives in ops_sessions.session_key, NOT in the title. It used to be
  // the title, and the format below is public - the space id is in the Chat
  // URL and the email is a colleague's - so anyone with dashboard chat access
  // could send that string as a message, have it saved as their own session
  // title, and have this lookup then pour someone else's Chat transcript into
  // a session they own and can read. No user-facing path writes session_key,
  // so no message text can reach this namespace. See
  // src/lib/ops-agent/session-schema.ts.
  const spaceName = event.chat?.messagePayload?.space?.name ?? event.space?.name ?? "dm";
  // Built in session-schema, not here: the quiet-ticket nudge files the message
  // it sends into this same conversation, and the two must agree exactly.
  const sessionKey = chatSessionKey(spaceName, email);
  // The verified Chat sender IS the owner of this transcript, so it is theirs
  // in the dashboard too - no more permanently invisible sessions.
  const sessionTitle = chatSessionTitle(spaceName, event.space?.displayName);

  // "fresh start" / "reset": release the key so the next message begins with a
  // clean context window - the user-controlled inertia killswitch. The old
  // transcript is kept and stays with its owner; only the key moves on.
  if (/^@?jarvis[,:]?\s*(fresh start|reset)\s*[.!]?$/i.test(text.trim()) || /^(fresh start|reset)\s*[.!]?$/i.test(text.trim())) {
    await releaseServiceSession(sessionKey);
    return reply("Fresh start - I've cleared our conversation context. Everything I say next comes from live checks, not memory of this chat. What do you need?");
  }

  const sessionId = await getOrCreateServiceSession(sessionKey, { title: sessionTitle, ownerEmail: email });

  // A HARD TIME BUDGET, because overrunning it is the single measured way this
  // endpoint fails. Google Chat waits about 30s and this function is capped at
  // maxDuration 26; when the agent runs past that, Netlify kills the invocation,
  // Google gets nothing, and the person sees "Jarvis is unavailable" with no
  // clue why. Measured across AnhTuan Bui's 83 turns on 2026-08-24: mean 11.6s,
  // worst 45.2s, and NINE turns over 26s. Nobody else had more than one, because
  // nobody else uses it as heavily.
  //
  // 21s leaves room for the reply itself to travel inside the 26s cap. On
  // overrun we answer with whatever text the agent had produced by then rather
  // than dying: a partial answer plus an honest note beats Google's generic
  // error, and the turn is still recorded because the agent persists the user
  // message before the model runs.
  const BUDGET_MS = 21_000;
  const startedAt = Date.now();
  let answer = "";
  let overran = false;

  const drain = (async () => {
    for await (const ev of runOpsAgentStream(text, sessionId, { source: "google-chat", user: { name, email }, model: CHAT_MODEL })) {
      if (ev.type === "delta") answer += ev.text;
      if (Date.now() - startedAt > BUDGET_MS) { overran = true; break; }
    }
  })();
  // The rejection handler is attached HERE, not awaited later: once the race
  // below resolves on the timer, this promise is still running, and an
  // unhandled rejection from it can take the whole instance down.
  drain.catch((err) => {
    console.error("[chat-events]", err instanceof Error ? err.message : err);
  });

  try {
    await Promise.race([
      drain,
      new Promise<void>((resolve) => setTimeout(() => { overran = true; resolve(); }, BUDGET_MS)),
    ]);
  } catch (err) {
    console.error("[chat-events]", err instanceof Error ? err.message : err);
    await logDebug("agent-threw", {
      email,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 400),
    });
    answer = "Something went wrong on my end - try again in a moment.";
  }

  if (overran) {
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    await logDebug("agent-over-budget", { email, elapsed_s: elapsed, partial_chars: answer.length });
    answer = answer.trim()
      ? `${answer.trim()}\n\n_(Cut off at ${elapsed}s - Google Chat will not wait longer than that. ` +
        `Ask me for the rest, or narrow the question and I will be quicker.)_`
      : `That one is taking longer than Google Chat allows me (${elapsed}s and counting), so it got cut off ` +
        `rather than answered. Narrow it down - one client, or one week - and ask again.`;
  }
  if (!answer.trim()) answer = "(Done - no further details.)";

  // Chat text messages cap at 4096 chars
  return reply(toChatFormat(answer).slice(0, 4000));
}
