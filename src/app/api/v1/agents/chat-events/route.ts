import { NextRequest, NextResponse } from "next/server";
import { OAuth2Client } from "google-auth-library";
import { canUseAgents } from "@/lib/agent-access";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { runOpsAgentStream } from "@/lib/ops-agent/agent";
import { captureChatUser } from "@/lib/ops-agent/chat-directory";
import { getOrCreateServiceSession, releaseServiceSession, chatSessionKey, chatSessionTitle } from "@/lib/ops-agent/session-schema";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";
import { thinkingBudgetMs, deadlineAt, lastResortAt } from "@/lib/ops-agent/chat-budget";
import { toChatFormat } from "@/lib/ops-agent/chat-format";
import { dmDeliveryConfigured } from "@/lib/ops-agent/chat-dm";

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

/** Diagnostics. ALWAYS called with `void`: a reply must never wait on a write,
 *  because a slow one used to push the whole invocation past Netlify's ceiling
 *  and turn a late answer into no answer at all. */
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
    void logDebug("no-bearer-token", { authHeader: authHeader?.slice(0, 24) ?? null });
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
    void logDebug("wrong-identity", { email: payload?.email ?? null, allowed: allowedIdentities });
    return false;
  } catch (err) {
    void logDebug("verify-failed", {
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
  thread?: { name?: string };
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
/**
 * Hand a slow turn to the background worker, which has fifteen minutes and
 * posts the answer into the same space as Jarvis.
 *
 * Returns whether the worker accepted it. Bounded tightly: this runs while
 * somebody is waiting, so a worker that does not answer quickly is treated as
 * absent rather than allowed to consume the reply's remaining time.
 */
async function handOff(job: {
  space: string;
  thread: string | null;
  sessionId: string | null;
  text: string;
  name?: string;
  email: string;
  alreadyPersisted: boolean;
}): Promise<boolean> {
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret || !job.sessionId) return false;
  // Do not promise an answer nothing can deliver. The worker posts as the Chat
  // app; with no app credential it would run, produce an answer and have
  // nowhere to put it, leaving the person with a holding line and silence. This
  // check costs nothing and makes the request fall back to answering itself.
  if (!dmDeliveryConfigured()) return false;
  try {
    const res = await fetch(
      `${baseUrl}/.netlify/functions/chat-answer-bg-background`,
      withDeadline(
        {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
          body: JSON.stringify(job),
        },
        2_500
      )
    );
    return res.ok || res.status === 202;
  } catch (err) {
    console.error("[chat-events] handoff failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

export async function POST(req: NextRequest) {
  // The clock starts HERE, before token verification, the access check and the
  // session lookup, because all three are on the path to the deadline.
  const enteredAt = Date.now();
  // THE OUTER GUARANTEE. Everything below is raced against the wall clock, so a
  // reply goes back even if something before the agent hangs: the Google certs
  // fetch has no deadline of its own, and the shared database client's is 30s,
  // longer than the platform allows this whole request. Without this, a single
  // stalled dependency is the silence the person reads as "Jarvis is not
  // responding". The losing work keeps running and is simply ignored.
  let settled = false;
  const lastResort = new Promise<NextResponse>((resolve) => {
    const t = setTimeout(() => {
      if (settled) return;
      void logDebug("last-resort-reply", { elapsed_s: Math.round((Date.now() - enteredAt) / 1000) });
      resolve(
        replyEitherShape(
          "That is taking longer than Google Chat gives me here. Ask me again and I will pick it up."
        )
      );
    }, Math.max(1_000, lastResortAt(enteredAt) - Date.now()));
    // Never hold the instance open on account of this timer.
    if (typeof t === "object" && t && "unref" in t) (t as unknown as { unref: () => void }).unref();
  });

  const work = (async (): Promise<NextResponse> => {
    if (!(await isFromGoogleChat(req.headers.get("authorization")))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return handleVerifiedEvent(req, enteredAt);
  })();

  try {
    const res = await Promise.race([work, lastResort]);
    settled = true;
    return res;
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error("[chat-events] handler threw:", detail);
    void logDebug("handler-threw", { error: detail.slice(0, 600) });
    return replyEitherShape(
      "Something broke on my end before I could answer - it has been logged. Try again, " +
        "and if it keeps happening tell Leshan it was a chat-events handler error."
    );
  }
}

async function handleVerifiedEvent(req: NextRequest, enteredAt: number): Promise<NextResponse> {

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
    void logDebug("unhandled-event", { type: event.type ?? null, keys: Object.keys(event), chatKeys: event.chat ? Object.keys(event.chat) : null });
    return NextResponse.json({});
  }

  // Only users granted agents access get a response - same gate as /agents.
  const sender = message.sender ?? event.chat?.user ?? event.user ?? {};
  const email = (sender.email ?? "").toLowerCase() || null;
  const name = sender.displayName ?? undefined;
  if (!email) {
    void logDebug("no-sender-email", { sender, chatUser: event.chat?.user ?? null });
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

  // ── ANSWERING IN TIME, ALWAYS ─────────────────────────────────────────
  // Google shows "Jarvis is not responding" when this endpoint returns nothing
  // in time, and Netlify kills the invocation at 26s. Measured across AnhTuan
  // Bui's 83 turns on 2026-08-24: mean 11.6s, worst 45.2s, nine turns over 26s.
  // A thinking budget alone could not fix that, because a long answer is
  // sometimes genuinely needed.
  //
  // So a slow turn is no longer truncated, and never runs to the ceiling. The
  // request answers inside its budget with a short line, hands the question to
  // a background worker that has fifteen minutes, and that worker posts the
  // full answer into this same conversation as Jarvis. The request-bound
  // attempt is ABORTED at handover so the two cannot both write an answer.
  const budgetMs = thinkingBudgetMs(Date.now() - enteredAt);
  // ONE deadline, shared by the loop below and the timer that gives up on it.
  // Two independently computed clocks would disagree, and the earlier one would
  // silently cut a turn short that the later one was still waiting to hand off.
  const mustReplyBy = deadlineAt(enteredAt);
  let answer = "";
  let ranOut = false;

  if (budgetMs === 0) {
    // The preamble alone ate the budget: a cold start, or a slow verification.
    // Say so and let the worker do all of it.
    ranOut = true;
  } else {
    const abort = new AbortController();
    const drain = (async () => {
      for await (const ev of runOpsAgentStream(text, sessionId, {
        source: "google-chat",
        user: { name, email },
        model: CHAT_MODEL,
        signal: abort.signal,
      })) {
        if (ev.type === "delta") answer += ev.text;
        // Out of time is a HANDOVER, not a truncation, so it has to be flagged.
        // Leaving this unflagged made the handoff dead code for exactly the
        // turns it was built for: the loop broke, the race resolved normally,
        // and the person got a sentence that stopped mid-air.
        if (Date.now() >= mustReplyBy) { ranOut = true; break; }
      }
    })();
    // Attached HERE, not awaited later: after the race resolves on the timer
    // this promise is still live, and an unhandled rejection from it can take
    // the whole instance down.
    drain.catch((err) => console.error("[chat-events]", err instanceof Error ? err.message : err));

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        drain,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => { ranOut = true; resolve(); }, Math.max(0, mustReplyBy - Date.now()));
        }),
      ]);
    } catch (err) {
      console.error("[chat-events]", err instanceof Error ? err.message : err);
      void logDebug("agent-threw", { email, error: (err instanceof Error ? err.message : String(err)).slice(0, 400) });
      answer = "Something went wrong on my end - try again in a moment.";
    } finally {
      if (timer) clearTimeout(timer);
    }
    // Whatever happens next, the request-bound run stops here. Aborting also
    // stops it persisting an answer the worker is about to write properly.
    if (ranOut || !answer.trim()) abort.abort();
  }

  if (ranOut) {
    const elapsed = Math.round((Date.now() - enteredAt) / 1000);
    void logDebug("agent-handed-off", { email, elapsed_s: elapsed, partial_chars: answer.length });
    const handed = spaceName.startsWith("spaces/")
      ? await handOff({
          space: spaceName,
          thread: message.thread?.name ?? null,
          sessionId,
          text,
          name,
          email,
          // True only when the run that recorded it actually started. On the
          // branch where the preamble ate the budget, nothing ran and nothing
          // was written, so the worker must record the question itself or
          // answer a conversation that does not contain it.
          alreadyPersisted: budgetMs > 0,
        })
      : false;
    if (handed) {
      return reply("Looking into that now. I will come back here with the answer in a moment.");
    }
    // The worker could not be reached, so this is the only message the person
    // will get. Give them whatever was thought so far rather than nothing.
    void logDebug("handoff-failed", { email });
    answer = answer.trim()
      ? `${answer.trim()}\n\n_(That is as far as I got inside the ${elapsed}s Google allows. Ask me to carry on.)_`
      : `That one needs longer than Google gives me here, and my background worker did not pick it up. ` +
        `Ask me again, or narrow it to one client or one week and I will be quicker.`;
  }
  if (!answer.trim()) {
    // An empty run is a failure, not a quiet success. Saying "done" to somebody
    // who asked a real question is worse than admitting it produced nothing.
    void logDebug("empty-answer", { email });
    answer = "I did not get anywhere with that one. Ask me again, or narrow it to one client or one week.";
  }

  // Chat text messages cap at 4096 chars
  return reply(toChatFormat(answer).slice(0, 4000));
}
