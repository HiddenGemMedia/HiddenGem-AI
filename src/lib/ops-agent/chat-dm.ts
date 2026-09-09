// Jarvis posting into a person's OWN Google Chat DM, as Jarvis.
//
// ── WHY THIS EXISTS ALONGSIDE chat-webhooks.ts ────────────────────────────
// Incoming webhooks are a property of a ROOM. A direct message has no webhook
// and cannot be given one, so nothing that posts through chat-webhooks.ts can
// ever reach somebody's DM. That is a Google Chat limit, not a configuration
// we have got wrong.
//
// Reaching a DM means being the Chat APP rather than a webhook, which means
// app credentials: a service account, with the chat.bot scope, belonging to the
// same Google Cloud project as the Jarvis Chat app. That credential is the one
// thing here nobody can create from inside this repo.
//
// ── IT IS OFF UNTIL THAT CREDENTIAL EXISTS, AND SAYS SO ───────────────────
// With no credential this reports not_configured and sends nothing. It never
// silently falls back to a room: the whole point of moving these alerts is
// that they stop landing in a shared space, so quietly posting them to one
// would be the opposite of what was asked.
//
// ── HOW A PERSON'S DM IS FOUND ────────────────────────────────────────────
// ops_chat_directory already maps email -> Chat user id, populated as people
// talk to Jarvis. spaces.findDirectMessage turns that user id into the DM
// space between them and this app. Nothing is created: if a person has never
// installed or messaged Jarvis, there is no DM, and this says so rather than
// inventing a destination.
//
// NOTE: relative imports only - this is bundled into Netlify functions.
import { google } from "googleapis";
import { getOpsDb } from "../supabase/ops-service";

const SCOPE = "https://www.googleapis.com/auth/chat.bot";
const CRED_ENV = "GOOGLE_CHAT_APP_CREDENTIALS";

export type DmOutcome =
  | { ok: true; space: string }
  | { ok: false; reason: "not_configured" | "unknown_person" | "no_dm" | "send_failed"; detail?: string };

/** Service-account JSON from the environment. Accepts raw JSON or base64, since
 *  a multi-line key pasted into a dashboard is easy to mangle either way.
 *  Returns null when unset or unparseable - never throws, never logs content. */
function credentials(): { client_email: string; private_key: string } | null {
  const raw = process.env[CRED_ENV];
  if (!raw || !raw.trim()) return null;
  const text = raw.trim().startsWith("{")
    ? raw
    : (() => { try { return Buffer.from(raw, "base64").toString("utf8"); } catch { return ""; } })();
  try {
    const j = JSON.parse(text) as { client_email?: string; private_key?: string };
    if (!j.client_email || !j.private_key) return null;
    // A key pasted through a form often arrives with literal \n sequences.
    return { client_email: j.client_email, private_key: j.private_key.replace(/\\n/g, "\n") };
  } catch {
    return null;
  }
}

/** Whether DM delivery can run at all. Cheap - no network. */
export function dmDeliveryConfigured(): boolean {
  return credentials() !== null;
}

function chatAsApp() {
  const cred = credentials();
  if (!cred) return null;
  const auth = new google.auth.JWT({
    email: cred.client_email,
    key: cred.private_key,
    scopes: [SCOPE],
  });
  return google.chat({ version: "v1", auth });
}

/** email -> Chat user id, from the directory Jarvis fills in as people talk to it. */
async function chatUserId(email: string): Promise<string | null> {
  try {
    const { data } = await getOpsDb()
      .from("ops_chat_directory")
      .select("chat_user_id")
      .eq("email", email.trim().toLowerCase())
      .maybeSingle();
    const id = (data as { chat_user_id?: string } | null)?.chat_user_id;
    return typeof id === "string" && id.startsWith("users/") ? id : null;
  } catch {
    return null;
  }
}

/**
 * Send one message to one person's Jarvis DM. Never throws.
 *
 * Every failure is named rather than swallowed, because the caller uses the
 * outcome to decide whether that person's tickets may be marked as alerted.
 * Treating a failed send as delivered would retire those tickets from the
 * ledger and they would never be mentioned again.
 */
export async function postDirectMessage(email: string, text: string): Promise<DmOutcome> {
  const chat = chatAsApp();
  if (!chat) return { ok: false, reason: "not_configured" };

  const found = await resolveDirectMessage(email);
  if (!found.ok) return found;

  try {
    await chat.spaces.messages.create({ parent: found.space, requestBody: { text } });
    return { ok: true, space: found.space };
  } catch (e) {
    const status = (e as { code?: number })?.code;
    return { ok: false, reason: "send_failed", detail: `messages.create ${status ?? "error"}` };
  }
}

/**
 * Where one person's Jarvis DM is, without sending anything.
 *
 * Every reason a send can fail short of the send itself is answered here, so a
 * dry run can report exactly who a real run would reach: the update nudge's
 * dry run (scripts/update-nudges-dry.ts) resolves every recipient this way
 * before a real send. postDirectMessage uses it for the same steps.
 */
export async function resolveDirectMessage(email: string): Promise<DmOutcome> {
  const chat = chatAsApp();
  if (!chat) return { ok: false, reason: "not_configured" };

  const userId = await chatUserId(email);
  if (!userId) return { ok: false, reason: "unknown_person" };

  try {
    const dm = await chat.spaces.findDirectMessage({ name: userId });
    const name = dm.data.name;
    if (!name) return { ok: false, reason: "no_dm" };
    return { ok: true, space: name };
  } catch (e) {
    // 404 here is the ordinary "this person has never opened a DM with Jarvis",
    // which is a fact to report, not an error to alarm about.
    const status = (e as { code?: number })?.code;
    if (status === 404) return { ok: false, reason: "no_dm" };
    return { ok: false, reason: "send_failed", detail: `findDirectMessage ${status ?? "error"}` };
  }
}

/**
 * Post into a space this app is already a member of, addressed by name.
 *
 * postDirectMessage looks a person up and finds their DM. This is for the case
 * where the space is already known because a message arrived FROM it: the Chat
 * webhook answers within seconds and, when an answer needs longer than Google
 * will wait, a background worker finishes the thinking and posts it here. It
 * works for a DM and for a room alike, since membership is what matters, not
 * the kind of space.
 */
export async function postToSpace(space: string, text: string, thread?: string | null): Promise<DmOutcome> {
  const chat = chatAsApp();
  if (!chat) return { ok: false, reason: "not_configured" };
  if (!space.startsWith("spaces/")) return { ok: false, reason: "send_failed", detail: "not a space name" };
  try {
    // In a room, an answer that opens its own thread is detached from the
    // question and from the line that promised it. Replying into the original
    // thread keeps them together; a DM has no thread and is unaffected, and the
    // fallback covers a thread that has since gone.
    await chat.spaces.messages.create({
      parent: space,
      requestBody: thread ? { text, thread: { name: thread } } : { text },
      ...(thread ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {}),
    });
    return { ok: true, space };
  } catch (e) {
    const status = (e as { code?: number })?.code;
    return { ok: false, reason: "send_failed", detail: `messages.create ${status ?? "error"}` };
  }
}

/**
 * Split work by who owns it, so each person's DM contains their tickets ONLY.
 *
 * This is the privacy invariant of the whole delivery change. In a shared room
 * everybody saw everything and grouping was cosmetic; in a DM, putting one
 * person's ticket in another person's bundle is a disclosure. Extracted here
 * rather than left inline in a handler so it can be proved directly - see
 * scripts/asana-dm-routing-proof.ts.
 *
 * `fallbackEmail` catches work with no assignee. Null means there is nowhere to
 * put it, and the caller is expected to say so rather than drop it quietly.
 */
export function groupByAssignee<T extends { assignee?: { email?: string } | null }>(
  items: T[],
  fallbackEmail: string | null
): { byPerson: Map<string, T[]>; unowned: T[] } {
  const byPerson = new Map<string, T[]>();
  const unowned: T[] = [];
  for (const item of items) {
    const email = item.assignee?.email?.trim().toLowerCase();
    if (!email) { unowned.push(item); continue; }
    const bucket = byPerson.get(email);
    if (bucket) bucket.push(item);
    else byPerson.set(email, [item]);
  }
  const fb = fallbackEmail?.trim().toLowerCase() || null;
  if (unowned.length > 0 && fb) {
    byPerson.set(fb, [...(byPerson.get(fb) ?? []), ...unowned]);
  }
  return { byPerson, unowned };
}

/** One line per person, for a run's log. Emails only, never message bodies. */
export function summarise(results: Map<string, DmOutcome>): string {
  const ok = [...results].filter(([, r]) => r.ok).length;
  const bad = [...results].filter(([, r]) => !r.ok);
  const why = bad.map(([email, r]) => `${email}:${(r as { reason: string }).reason}`).join(", ");
  return `${ok} delivered${bad.length ? `, ${bad.length} not (${why})` : ""}`;
}
