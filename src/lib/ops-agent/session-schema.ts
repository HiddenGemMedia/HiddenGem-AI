import { getOpsDb } from "../supabase/ops-service";

/**
 * ops_sessions carries two populations of rows that must never resolve to each
 * other:
 *
 *  1. HUMAN sessions - one per dashboard chat. `title` is the first 80 chars of
 *     whatever the person typed, so it is entirely attacker-controlled text.
 *  2. SERVICE sessions - the Google Chat bridge, the webhook debug log, the
 *     nightly accuracy report. Each is get-or-created under a fixed key.
 *
 * Until this module existed both lived in `title`, and the service key format
 * is derivable by anyone: `gchat:<space>:<email>`, built from a space id that
 * is visible in the Google Chat URL plus a colleague's email address. So a
 * user could type the key of a colleague's FUTURE Chat session as their own
 * message, have it stored as their own owned session title, and have the
 * bridge resolve that row the next time the colleague messaged Jarvis - which
 * would write the colleague's whole transcript into a session the attacker
 * owns and can read. Filtering the string cannot fix it: the format is
 * derivable and the key space is unbounded, so a denylist is a guess.
 *
 * The two populations are therefore separated by COLUMN, not by string shape.
 * Service sessions are resolved ONLY by `session_key`, and no user-facing path
 * writes that column at all, so no message text can land in it whatever it
 * says. `title` is free-form again and resolves nothing.
 *
 * Migrations in this project are applied BY HAND (see MIGRATION_RUNBOOK.md
 * "Schema migration ordering"), so this code can be live before 00083 is.
 * Probe for the columns and degrade instead of failing every request:
 *
 *   owner_email missing -> sessions are created unowned and NOTHING can be
 *     read back (list is empty, transcripts 404, a resumed id starts a fresh
 *     session). Jarvis keeps answering; continuity is lost until the SQL is
 *     applied. It never falls back to serving unowned rows, because that is
 *     the leak 00083 exists to close.
 *   session_key missing AND owner_email missing -> service callers fall back
 *     to resolving by title, exactly as they did before 00083. Safe ONLY in
 *     that window, because with no owner_email column an attacker cannot own
 *     anything, so squatting a title gains nothing.
 *   session_key missing but owner_email present (a half-applied 00083) -> the
 *     title fallback is REFUSED. That combination is precisely the pre-claim
 *     attack: the attacker can own a row whose title is a colleague's future
 *     Chat key, and a title-keyed bridge would then pour the colleague's
 *     transcript into it. Service callers get null and each Chat message
 *     starts a fresh session owned by its own verified sender - continuity is
 *     lost, nothing leaks. See the coupling guard in
 *     getOrCreateServiceSession / releaseServiceSession, which ENFORCES the
 *     pairing rather than merely asserting it in a comment.
 *
 * The probe is also careful about what counts as "missing". PostgREST answers
 * a select on a column that does not exist with a specific code, and answers a
 * transport failure (500/502/504, socket reset, timeout) with a generic error
 * object; postgrest-js 2.106.0 retries only 503 and 520, so every other
 * failure arrives as `{ error }` just like a missing column. Treating any
 * error as "column missing" made one bad gateway response indistinguishable
 * from an unapplied migration for a full cache TTL, which silently opened the
 * title fallback and silently orphaned every session created in that window.
 * So the verdict is taken from the error CODE, and anything inconclusive falls
 * back to the last verdict we actually established (assume-present at boot),
 * never to "missing".
 *
 * This is the ONLY copy of that rule, and it has to stay the only copy. The
 * Netlify cron netlify/functions/jarvis-accuracy.mts used to carry its own
 * inlined probe - `const keyed = !error` - because esbuild cannot follow the
 * "@/" path alias out of netlify/functions. When the rule was corrected here,
 * that copy was not, and it kept the whole bug: a 502 with an HTML body has no
 * error.code, so the cron read a bad gateway as "session_key does not exist"
 * and resolved the accuracy report by title, into whatever row a user had
 * created by sending the literal string "jarvis:accuracy-report" to Jarvis. The
 * cron now imports this module by RELATIVE path (../../src/lib/...), which
 * esbuild does follow, as six other functions in that directory already do.
 * Anything that needs to know whether 00083 is live calls opsSessionSchema();
 * nothing re-derives it.
 */

/**
 * The key of one person's Google Chat conversation with Jarvis, and its title.
 *
 * THIS MUST BE THE ONLY COPY. Two places resolve this conversation: the Chat
 * webhook, when the person types something, and the quiet-ticket nudge, when it
 * records the message it just sent them so Jarvis remembers asking. If those
 * two built the key differently by one character, the nudge would be filed in a
 * session the webhook never reads, and Jarvis would answer "I have not asked
 * you about any tickets" to a person replying to its own message. That is
 * exactly the bug this pair of functions exists to make impossible.
 *
 * The email is lower-cased here so a Chat payload that capitalises it cannot
 * open a second conversation for the same person.
 */
export function chatSessionKey(space: string, email: string): string {
  return `gchat:${space}:${email.trim().toLowerCase()}`;
}

/** The title shown in the dashboard for that conversation. A DM has no display
 *  name, so it falls back to the space id, which is what the webhook has always
 *  written. */
export function chatSessionTitle(space: string, displayName?: string | null): string {
  return `Google Chat - ${displayName || space}`;
}

export type OpsSessionSchema = {
  /** ops_sessions.owner_email exists (migration 00083). */
  owner: boolean;
  /** ops_sessions.session_key exists (migration 00083). */
  key: boolean;
};

// Observed against the live database (both codes reproduced, not assumed):
//   select on an absent column -> 400 {"code":"42703","message":"column
//     ops_sessions.owner_email does not exist"}
//   insert naming an absent column -> 400 {"code":"PGRST204","message":"Could
//     not find the '...' column of 'ops_sessions' in the schema cache"}
// Nothing else means "this column is not there". A missing TABLE (42P01 /
// PGRST205) is deliberately NOT in this set: that is a broken deployment, not
// a half-applied 00083, and must not be answered by loosening anything.
const COLUMN_MISSING_CODES = new Set(["42703", "PGRST204"]);

type Verdict = "present" | "missing" | "unknown";

function classify(error: { code?: string | null; message?: string } | null): Verdict {
  if (!error) return "present";
  const code = error.code ?? "";
  return COLUMN_MISSING_CODES.has(code) ? "missing" : "unknown";
}

/**
 * The service keys that must never have an owner.
 *
 * Both aggregate other people's content: debug:chat-events holds decoded token
 * claims from unverified callers, jarvis:accuracy-report holds flagged excerpts
 * from EVERY user's transcripts. Handing either to one dashboard account is the
 * cross-user leak 00083 exists to close, in miniature. Exported because the
 * invariant has to be ENFORCED in more than one place: the writers below null
 * the owner out, and the read routes refuse to serve these rows even if a row
 * somehow carries an owner (a half-applied 00083 could stamp one - see the
 * matching backfill guard in migration 00083).
 */
export const UNOWNED_SYSTEM_KEYS: readonly string[] = ["debug:chat-events", "jarvis:accuracy-report"];

/** True when `key` is a service key that no human may own or read via the UI. */
export function isUnownedSystemKey(key: string | null | undefined): boolean {
  return !!key && UNOWNED_SYSTEM_KEYS.includes(key);
}

/**
 * The title a session gets when the message text cannot be used as one.
 * Deliberately a fixed, boring string: it must carry no trace of why it was
 * substituted.
 */
export const NEUTRAL_SESSION_TITLE = "New chat";

// Migration 00055 put a PARTIAL UNIQUE index on ops_sessions (title):
//
//   create unique index ops_sessions_title_keyed_unique on ops_sessions (title)
//     where title like 'gchat:%' or title = 'debug:chat-events';
//
// mirrored here exactly, case-sensitively, because Postgres LIKE is
// case-sensitive ('GCHAT:x' is outside the index, so it cannot collide and does
// not need substituting). 'jarvis:accuracy-report' is deliberately absent: 00055
// never covered it, so it collides with nothing either. 00083 drops this index -
// in its LAST statement - so this only bites before 00083 is fully applied,
// which in this project is the shipping state (migrations are pasted by hand
// after the deploy; see the header of 00083 and MIGRATION_RUNBOOK.md).
const LEGACY_KEYED_TITLE = /^gchat:|^debug:chat-events$/;

/**
 * The title to store for a session created from a person's message.
 *
 * Titles are free-form user text and resolve nothing (that is the whole point of
 * session_key). But while 00055's index stands, a title inside its predicate is
 * UNIQUE, so writing one collides with whatever row already holds it - and that
 * row belongs to somebody else. A collision is a database error, the error makes
 * the request fail, and a request that fails only when a colleague's row exists
 * IS an existence oracle: the space id is visible in any Google Chat URL and the
 * email is a colleague's, so `gchat:<space>:<email>` is fully enumerable, and one
 * message per guess reveals who has a live Chat session in which space.
 * Suppressing the error TEXT does not close that - the HTTP status alone carries
 * the signal (measured: 500 for a taken key, 200 for a free one).
 *
 * So the collision is not handled, it is prevented, and prevented
 * UNCONDITIONALLY: the substitution depends only on the caller's own message,
 * never on which rows exist, so what a caller observes is identical whether or
 * not the colleague they named has a session - status, body, and the title that
 * ends up in their own sessions list. Prevention is why this is not merely a
 * retry-after-collision in the route: a retry closes the status oracle but
 * leaves a slower one, since the caller would see their session titled
 * "New chat" instead of their own text exactly when the collision happened, and
 * the sessions list shows titles. The route keeps a retry anyway, purely as a
 * backstop for a unique constraint that is not in this repo's migrations (the
 * live database could not be inspected from here); against the index that IS
 * known, this function means it never fires.
 *
 * This is the ONLY copy of that rule. Both places that create a session from
 * human text call it: the chat route and runOpsAgentStream's own create branch.
 */
export function sessionTitleFromMessage(message: string): string {
  const title = message.slice(0, 80);
  return LEGACY_KEYED_TITLE.test(title) ? NEUTRAL_SESSION_TITLE : title;
}

// Cached briefly so a hot function does not re-probe on every message, and
// re-checked often enough that applying the SQL takes effect on its own. Any
// answer that is not "both columns confirmed present" is held for seconds, not
// a minute: those are the states where continuity or ownership is being lost,
// so the cost of re-probing is worth paying to shorten them.
const PROBE_TTL_MS = 60_000;
const DEGRADED_PROBE_TTL_MS = 5_000;

let cached: { at: number; ttl: number; value: OpsSessionSchema } | null = null;

// The last verdict we actually established for each column, used when a probe
// comes back inconclusive. It starts as "both present" because that is the
// fail-CLOSED assumption: if the columns really are absent, every owner-scoped
// query errors and the routes return an error, whereas wrongly believing them
// absent hands out the title fallback (a leak) and writes unowned rows that no
// code path can ever repair (permanent data loss).
let lastKnown: OpsSessionSchema = { owner: true, key: true };

export async function opsSessionSchema(): Promise<OpsSessionSchema> {
  if (cached && Date.now() - cached.at < cached.ttl) return cached.value;

  const db = getOpsDb();
  const [ownerProbe, keyProbe] = await Promise.all([
    db.from("ops_sessions").select("owner_email").limit(1),
    db.from("ops_sessions").select("session_key").limit(1),
  ]);

  const ownerVerdict = classify(ownerProbe.error);
  const keyVerdict = classify(keyProbe.error);

  if (ownerVerdict === "missing") {
    console.warn(
      `[ops-sessions] ops_sessions.owner_email is not live (${ownerProbe.error?.message}) - apply migration 00083. ` +
        "Until then every session is created unowned and no session can be listed, opened or resumed."
    );
  } else if (ownerVerdict === "unknown") {
    console.warn(
      `[ops-sessions] owner_email probe was inconclusive (${ownerProbe.error?.message}) - transport or gateway fault, ` +
        `NOT a missing column (code ${JSON.stringify(ownerProbe.error?.code ?? null)}, a missing column is 42703). ` +
        `Schema left as last established (owner=${lastKnown.owner}); nothing here says anything about the migration.`
    );
  }
  if (keyVerdict === "missing") {
    console.warn(
      `[ops-sessions] ops_sessions.session_key is not live (${keyProbe.error?.message}) - apply migration 00083. ` +
        "Service sessions fall back to title-keyed resolution only while owner_email is also absent."
    );
  } else if (keyVerdict === "unknown") {
    console.warn(
      `[ops-sessions] session_key probe was inconclusive (${keyProbe.error?.message}) - transport or gateway fault, ` +
        `NOT a missing column (code ${JSON.stringify(keyProbe.error?.code ?? null)}, a missing column is 42703). ` +
        `Schema left as last established (key=${lastKnown.key}); nothing here says anything about the migration.`
    );
  }

  const value: OpsSessionSchema = {
    owner: ownerVerdict === "unknown" ? lastKnown.owner : ownerVerdict === "present",
    key: keyVerdict === "unknown" ? lastKnown.key : keyVerdict === "present",
  };
  if (ownerVerdict !== "unknown") lastKnown = { ...lastKnown, owner: value.owner };
  if (keyVerdict !== "unknown") lastKnown = { ...lastKnown, key: value.key };

  const settled = ownerVerdict !== "unknown" && keyVerdict !== "unknown";
  const ttl = settled && value.owner && value.key ? PROBE_TTL_MS : DEGRADED_PROBE_TTL_MS;
  cached = { at: Date.now(), ttl, value };
  return value;
}

/** Test seam: forget the probe result so the next call re-reads the schema. */
export function resetOpsSessionSchemaCache(): void {
  cached = null;
  lastKnown = { owner: true, key: true };
}

/**
 * True when service callers may resolve a session by `title`.
 *
 * The pre-00083 title fallback is not a general-purpose degrade. It is only
 * survivable while ownership does not exist at all, because the whole point of
 * 00083 is that a title is attacker-controlled text: the moment a user can own
 * the row they created by typing `gchat:<space>:<colleague>` as a message, a
 * title-keyed bridge writes the colleague's transcript into it. Coupling the
 * two columns is the invariant; this function is where it is enforced.
 */
function titleFallbackAllowed(schema: OpsSessionSchema, key: string): boolean {
  if (schema.key) return false; // not a fallback situation at all
  if (schema.owner) {
    console.error(
      `[ops-sessions] REFUSING title-keyed resolution for "${key}": ops_sessions.owner_email is live but ` +
        "session_key is not, so 00083 is half applied. Resolving service sessions by title in this state is the " +
        "exact session-hijack 00083 closes (a user can own a row whose title is a colleague's Chat key). " +
        "Apply the REST of migration 00083 (the session_key statements). Chat keeps working, without continuity."
    );
    return false;
  }
  return true;
}

/**
 * Get-or-create the single service session for `key`.
 *
 * `title` is the human label shown to whoever owns the row; it is never used
 * to find it. `ownerEmail` is the verified person the session belongs to, or
 * null for a system session with no human behind it (see migration 00083).
 * It is REQUIRED rather than optional: null has to be a decision the caller
 * states, because it is also the instruction to strip an owner off the row
 * (see the repair branch below), and a caller that simply forgot the field
 * would otherwise silently disown a real person's session.
 * Returns null only if the row could not be resolved or created.
 */
export async function getOrCreateServiceSession(
  key: string,
  opts: { title: string; ownerEmail: string | null }
): Promise<string | null> {
  const db = getOpsDb();
  const schema = await opsSessionSchema();

  let column: "session_key" | "title";
  if (schema.key) column = "session_key";
  else if (titleFallbackAllowed(schema, key)) column = "title";
  else return null;

  const wantOwner = opts.ownerEmail ? opts.ownerEmail.toLowerCase() : null;

  const find = async (): Promise<{ id: string; owner: string | null } | null> => {
    const { data } = await db
      .from("ops_sessions")
      .select(schema.owner ? "id, owner_email" : "id")
      .eq(column, key)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const id = (data as { id?: string } | null)?.id;
    if (!id) return null;
    return { id, owner: (data as { owner_email?: string | null }).owner_email ?? null };
  };

  const existing = await find();
  if (existing) {
    // Stamping the owner used to happen ONLY on insert, which meant every Chat
    // session that already existed when 00083 was applied kept owner_email
    // null forever: the backfill gives those rows a session_key, so this
    // lookup finds them on the sender's very next message and the insert
    // branch below is never reached again. Their own transcript then 404s for
    // them and never appears in their list. The owner is not a guess here -
    // the row was found by a key no user-facing path can write, and
    // `ownerEmail` is the identity the caller verified (the Google Chat sender
    // whose address IS the tail of that key). Writing it is also the repair
    // for a row claimed during a half-applied 00083, so it overwrites a
    // disagreeing owner rather than only filling a null.
    //
    // The repair runs for wantOwner === null too, and that direction is the
    // load-bearing one. 00083's owner backfill only rewrites `gchat:%` rows, so
    // debug:chat-events and jarvis:accuracy-report keep whatever owner they had
    // when the key was moved onto them - and in a half-applied 00083 a user can
    // acquire one by sending the literal key as a Jarvis message, since the
    // chat route stamps owner_email on a row whose title is user text. Gating
    // this branch on `wantOwner` being truthy made the repair unreachable for
    // exactly the two keys that must stay unowned, so the leak survived until
    // someone re-ran SQL. Now the next webhook or cron run heals it: the row is
    // found by a key no user-facing path can write, so null here is a fact
    // about the row, not a guess.
    if (schema.owner && existing.owner !== wantOwner) {
      const { error: claimError } = await db
        .from("ops_sessions")
        .update({ owner_email: wantOwner })
        .eq("id", existing.id);
      if (claimError) {
        console.warn(
          `[ops-sessions] could not ${wantOwner ? "stamp owner on" : "clear owner from"} "${key}": ${claimError.message}`
        );
      } else if (!wantOwner) {
        console.warn(
          `[ops-sessions] cleared owner "${existing.owner}" from system session "${key}" - ` +
            "this key aggregates other people's content and must belong to nobody (migration 00083)."
        );
      }
    }
    return existing.id;
  }

  const row: Record<string, unknown> = schema.key
    ? { session_key: key, title: opts.title }
    : { title: key };
  if (schema.owner && wantOwner) row.owner_email = wantOwner;

  const { data: created, error } = await db.from("ops_sessions").insert(row).select("id").single();
  if (created?.id) return created.id as string;

  // A concurrent caller won the unique index race - re-read the winner.
  if (error) console.warn(`[ops-sessions] create failed for key "${key}": ${error.message}`);
  const winner = await find();
  return winner?.id ?? null;
}

/**
 * Hand a service key back so the next message starts a fresh session (the
 * Google Chat "fresh start" command). The transcript is kept and stays with
 * its owner; only the key is released.
 */
export async function releaseServiceSession(key: string): Promise<void> {
  const db = getOpsDb();
  const schema = await opsSessionSchema();
  if (schema.key) {
    await db.from("ops_sessions").update({ session_key: null }).eq("session_key", key);
    return;
  }
  if (!titleFallbackAllowed(schema, key)) return;
  // Pre-00083 fallback: the key IS the title, so renaming is the only way to
  // release it.
  await db.from("ops_sessions").update({ title: `${key}:archived:${Date.now()}` }).eq("title", key);
}
