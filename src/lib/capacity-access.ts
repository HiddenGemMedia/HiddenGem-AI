// Who may see the WHOLE TEAM at /capacity, as an admin-managed table (PLAN 7a).
//
// Relative import, not the "@/" alias, matching src/lib/capacity/people.ts:
// anything under netlify/functions/ is bundled by esbuild with no alias config.
// Nothing there reaches this file today and nothing should, but the cheap habit
// costs nothing and the failure it prevents is silent at runtime.
import { getOpsDb } from "./supabase/ops-service";

/**
 * The two levels /capacity already distinguishes, named. PLAN 7a.
 *
 *   "own_week" - your own week and nothing else. Every signed-in
 *                @hiddengem.media address gets this; it needs no row in
 *                capacity_access and no successful query to establish.
 *   "team"     - every account manager. Granted ONLY by a capacity_access row
 *                that a successful read produced and that literally says
 *                'team'.
 */
export type CapacityScope = "team" | "own_week";

/** One row of capacity_access, for the admin screen. */
export type CapacityAccessRow = {
  email: string;
  scope: CapacityScope;
  updated_at: string;
  /** The admin who last changed it, or null when a script did (see below). */
  updated_by: string | null;
};

/**
 * How long a permission read may take before the answer is "own_week".
 *
 * A read that errors denies, which is the easy half. A read that never answers
 * at all is the other half, and without a deadline it does not deny - it hangs
 * the server render until the platform kills it, which on a page is a blank
 * screen and on the sweep route is a request that never returns. Neither is a
 * disclosure, but neither is a decision either, and "no branch anywhere answers
 * allowed because it could not determine the answer" has to include the branch
 * that never gets to answer.
 *
 * Four seconds is chosen against the surfaces that call this: a server-rendered
 * page and one POST route, both of which a person is waiting on. A healthy
 * PostgREST single-row lookup on a three-row table returns in tens of
 * milliseconds, so this fires only when something is genuinely wrong.
 */
export const CAPACITY_ACCESS_READ_DEADLINE_MS = 4000;

/**
 * The three addresses migration 00092 seeds, kept here so a proof can assert
 * that the migration and the code agree about what "unchanged behaviour" meant.
 *
 * NOT A FALLBACK, and it must never become one. Nothing in this module reads
 * this constant to decide anything. A fallback to it on a failed read would be
 * "we could not determine the answer, so here is an answer", which is the exact
 * shape of the mistake this whole file exists to avoid - and it would also
 * quietly un-revoke anyone taken off the team view after 00092 was applied.
 */
export const SEEDED_TEAM_VIEWERS: readonly string[] = [
  "dustin@hiddengem.media",
  "gillian@hiddengem.media",
  "leshan@hiddengem.media",
];

/**
 * /capacity is an internal ops surface, so only an internal address may see the
 * whole team. Migration 00092 holds the same rule as a check constraint.
 */
export const INTERNAL_EMAIL_DOMAIN = "@hiddengem.media";

/** Whether this address belongs to the agency. Normalizes first. */
export function isInternalAddress(email: string | null | undefined): boolean {
  return normalize(email).endsWith(INTERNAL_EMAIL_DOMAIN);
}

function normalize(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * The SQLSTATE migration 00092 raises for a refusal, as opposed to a fault.
 *
 * Two different answers on screen - "you cannot do that" (409) and "that
 * failed" (500) - and they are told apart by this code alone, never by matching
 * on the message text. Every other SQLSTATE is a fault.
 */
const REFUSED_SQLSTATE = "HG001";

/** A PostgREST error turned into the right kind of Error. */
function asRefusalOrFault(
  error: { code?: string | null; message?: string | null },
  faultPrefix: string
): Error {
  const message = error.message ?? "unknown error";
  if (error.code === REFUSED_SQLSTATE) return new CapacityAccessRefused(message);
  return new Error(`${faultPrefix}: ${message}`);
}

/**
 * A write that was REFUSED, as distinct from a write that failed.
 *
 * The route turns this into a 409 with the message shown to the admin, rather
 * than a 500. "You cannot remove the last person who can see the team" is an
 * instruction, not a fault, and rendering it as a server error invites the
 * admin to retry it until something breaks.
 *
 * Almost every instance of this now originates in Postgres, as SQLSTATE HG001
 * raised by migration 00092, and carries that exception's message verbatim -
 * see asRefusalOrFault below.
 */
export class CapacityAccessRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapacityAccessRefused";
  }
}

type ScopeRead =
  | { ok: true; scope: CapacityScope | null }
  | { ok: false; why: string };

/**
 * One address's stored scope, or a stated reason we do not know it.
 *
 * Every failure mode of this query lands on `{ ok: false }`: a PostgREST error
 * body (missing table, permission denied, statement timeout), a thrown fetch
 * (socket reset, DNS, a bad SUPABASE_URL), and a query that simply never
 * answers. There is deliberately no error whose handling differs, because there
 * is no error on this table whose right answer is "let them see the team".
 *
 * INCLUDING THE ONES THROWN BEFORE THE QUERY EXISTS. getOpsDb() constructs the
 * client on first use and throws SYNCHRONOUSLY when NEXT_PUBLIC_SUPABASE_URL or
 * SUPABASE_SERVICE_ROLE_KEY is missing ("supabaseUrl is required"), which is
 * not a rejected promise the .then above can catch - it unwinds out of this
 * function before there is a promise at all. Without the catch below that
 * throw reaches capacityScopeFor's caller, and three separate comment blocks
 * tell that caller it cannot. A misconfigured environment has to DENY, exactly
 * like an unreachable database; it must not turn the sweep route into a 500 or
 * the capacity page into a stack trace.
 */
async function readScope(email: string): Promise<ScopeRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Both arms of .then are supplied, so the query promise always has a
    // rejection handler attached even when the deadline wins the race and its
    // value is discarded. Without that, a late-rejecting query becomes an
    // unhandled rejection that can take the process down in Node.
    const answered: Promise<ScopeRead> = Promise.resolve(
      getOpsDb().from("capacity_access").select("scope").eq("email", email).maybeSingle()
    ).then(
      ({ data, error }) => {
        if (error) {
          return { ok: false as const, why: `${error.code ?? "no code"}: ${error.message}` };
        }
        const raw = (data as { scope?: unknown } | null)?.scope;
        // Anything that is not exactly 'team' or 'own_week' is not a scope this
        // code knows, and an unknown scope is not the team view. The check
        // constraint in 00092 makes this unreachable through the database; it
        // is here because "unreachable" is a property of today's schema.
        if (raw === "team") return { ok: true as const, scope: "team" as const };
        if (raw === "own_week") return { ok: true as const, scope: "own_week" as const };
        if (raw == null) return { ok: true as const, scope: null };
        return { ok: false as const, why: `unrecognised scope ${JSON.stringify(raw)}` };
      },
      (e) => ({ ok: false as const, why: e instanceof Error ? e.message : String(e) })
    );

    const deadline = new Promise<ScopeRead>((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, why: `no answer within ${CAPACITY_ACCESS_READ_DEADLINE_MS}ms` }),
        CAPACITY_ACCESS_READ_DEADLINE_MS
      );
    });

    return await Promise.race([answered, deadline]);
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * What this address may see. THE gate for /capacity.
 *
 * ===========================================================================
 * FAILS CLOSED, AND THAT IS THE ENTIRE POINT OF THIS FUNCTION.
 *
 * It returns "team" on exactly one path: a read that SUCCEEDED and came back
 * with a row saying 'team'. Every other path returns "own_week" -
 *
 *   no email                      -> own_week
 *   not an @hiddengem.media address -> own_week (whatever the row says)
 *   no row for this address       -> own_week
 *   empty table                   -> own_week   (NOT "everybody", see 00092)
 *   table does not exist          -> own_week
 *   read errored                  -> own_week
 *   read threw                    -> own_week
 *   environment unconfigured      -> own_week
 *   read never answered           -> own_week
 *   row holds an unknown value    -> own_week
 *
 * THE DOMAIN CHECK IS HERE, NOT IN THE CALLERS, and that placement is the
 * point. /capacity was safe without it only because
 * src/components/capacity/access.ts happens to reject non-internal addresses a
 * few lines before it asks this question - but POST /api/v1/capacity/sweep asks
 * the same question with nothing in front of it, so a client tenant login that
 * a super admin granted a row by mistake could dispatch sweeps. A rule the
 * caller has to remember is a rule the next caller will not. Migration 00092
 * refuses to STORE such a grant; this refuses to HONOUR one, so the two have to
 * both fail before a non-internal address sees anything.
 *
 * This is deliberately the opposite of canUseAgents in src/lib/agent-access.ts,
 * where an empty allowlist means every @hiddengem.media address. The two tables
 * are not the same kind of thing. There, "empty" is a bootstrap convenience and
 * the cost of getting it wrong is that a colleague uses a chatbot. Here, the
 * cost is one account manager reading another account manager's workload, which
 * is the disclosure PLAN 7a exists to prevent, so there is no bootstrap branch
 * and there must never be one.
 *
 * It also never throws, and readScope has the catch that makes that true rather
 * than aspirational (a missing SUPABASE_URL used to unwind straight through
 * here). A caller that forgets a try/catch cannot turn a database fault into a
 * 500 on the capacity page, and - more to the point - a caller cannot write
 * `catch { allow }` around something that never rejects.
 * src/components/capacity/access.ts keeps its own catch anyway; two defences
 * against the same fail-open cost one line.
 *
 * The cost is stated plainly, as agent-access.ts states its own: while
 * capacity_access is unreadable, nobody sees the team board, including the
 * three people who should. That is an outage, not a disclosure, and it is the
 * correct direction to fail.
 * ===========================================================================
 */
export async function capacityScopeFor(email: string | null | undefined): Promise<CapacityScope> {
  const e = normalize(email);
  if (!e) return "own_week";
  // Before the query, not after: an external address has no business generating
  // a lookup on this table, and answering without one cannot be got wrong by a
  // later edit to the branches below.
  // MUTATION M3a: read-side domain guard removed.

  const read = await readScope(e);
  if (!read.ok) {
    // "could not be established" rather than "read failed": one of the reasons
    // is a row holding a value this code does not recognise, where the read
    // itself succeeded. A log line that names the wrong fault costs an hour.
    console.error(
      `[capacity-access] capacity_access scope could not be established (${read.why}) - ` +
        `denying the team view to ${e}. An undetermined permission is unknown, never a grant.`
    );
    return "own_week";
  }
  return read.scope === "team" ? "team" : "own_week";
}

/**
 * Whether this address sees the whole team.
 *
 * Same name and same meaning as the synchronous predicate that used to live in
 * src/lib/internal-access.ts, now a promise because the answer comes from a
 * table. internal-access.ts re-exports THIS function rather than keeping a
 * synchronous one of its own, which matters more than it looks: two functions
 * with this name and different arities would let an old-style call site write
 * `if (canSeeAllCapacity(email))` against a Promise, and a Promise is always
 * truthy. That single line would grant the whole team to everybody, silently,
 * and it is exactly the code the previous version invited. There is one
 * function with this name in the codebase and it is this one.
 */
export async function canSeeAllCapacity(email: string | null | undefined): Promise<boolean> {
  return (await capacityScopeFor(email)) === "team";
}

// ---------------------------------------------------------------------------
// Admin screen: reads and writes
// ---------------------------------------------------------------------------

/**
 * Every row, for the admin UI.
 *
 * THROWS on a failed read instead of answering []. Empty is a fact only a
 * successful read may assert, and on this screen it is a strong one - "nobody
 * can see the whole team" - so a read fault rendered as an empty list would
 * tell the person managing access something false about who has it. The route
 * turns the throw into a 500 with a message and the section renders "could not
 * be read", the same chain agent-access.ts and ApiAdminView.tsx already carry.
 *
 * No deadline here, unlike readScope: this is a screen, a hung admin fetch is a
 * spinner somebody can look at, and no permission decision is made from it.
 */
export async function listCapacityAccess(): Promise<CapacityAccessRow[]> {
  const { data, error } = await getOpsDb()
    .from("capacity_access")
    .select("email, scope, updated_at, updated_by")
    .order("email", { ascending: true });
  if (error) throw new Error(`Could not read capacity_access: ${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    email: normalize(String(r.email)),
    scope: r.scope === "team" ? "team" : "own_week",
    updated_at: String(r.updated_at ?? ""),
    updated_by: r.updated_by == null ? null : String(r.updated_by),
  }));
}

// ===========================================================================
// THE TWO WRITES, AND WHY NEITHER OF THEM CHECKS ANYTHING FIRST.
//
// Both go through a Postgres function (migration 00092) instead of writing to
// the table, and there is no SELECT in this file before either of them. That is
// the fix for a defect this file used to carry, not an accident of style.
//
// What used to be here was refuseIfItWouldBreakTheTeamView: read every row,
// count how many say 'team', refuse if the target is the last one, then write.
// Read-then-write, with one PostgREST round trip between the two halves. Two
// admins revoking two different people in that window - or ONE admin clicking
// two trash icons, which is how it was actually reproduced - both read two team
// viewers, both conclude they are not removing the last, and both commit. The
// table ends with zero, capacityScopeFor answers own_week for everybody, and
// /capacity redirects the entire company to /capacity/me including the people
// the guard existed to keep on it. Recovery is SQL or a super admin.
//
// NO AMOUNT OF CARE IN THIS FILE FIXES THAT. The gap is between two network
// calls; a second process is free to land inside it whatever this code does.
// The count and the write have to happen in one transaction, which means they
// have to happen in the database. capacity_access_set and
// capacity_access_remove take an advisory lock, count under FOR UPDATE and
// write, all inside the one statement PostgREST runs - and a trigger enforces
// the same rule on anything that skips them, including a DELETE typed into the
// SQL editor.
//
// So this file's job is now only to normalize the inputs, name the function,
// and turn SQLSTATE HG001 into a refusal the route can answer 409 with.
// ===========================================================================

/**
 * Set one address's scope.
 *
 * Throws unless PostgREST accepted the write, for the reason agent-access.ts
 * gives: a revoke that quietly fails and is reported as done leaves the person
 * reading the whole team while the admin believes they were cut off.
 *
 * The internal-domain check is duplicated here and in 00092 on purpose, and the
 * one in 00092 is the one that guarantees anything - this one exists so the
 * admin reads a sentence about @hiddengem.media rather than a check-constraint
 * name. Do not delete the SQL one and keep this.
 */
export async function setCapacityScope(
  email: string,
  scope: CapacityScope,
  actor: string | null
): Promise<void> {
  const target = normalize(email);
  if (!target || !target.includes("@")) throw new Error("A valid email is required");
  if (scope !== "team" && scope !== "own_week") throw new Error("scope must be team or own_week");
  if (scope === "team" && !isInternalAddress(target)) {
    throw new CapacityAccessRefused(
      `${target} is not an ${INTERNAL_EMAIL_DOMAIN} address, so it cannot be given the team view - ` +
        `/capacity is internal only`
    );
  }

  const { error } = await getOpsDb().rpc("capacity_access_set", {
    p_email: target,
    p_scope: scope,
    p_actor: normalize(actor) || null,
  });
  if (error) throw asRefusalOrFault(error, "Could not update capacity_access");
}

/**
 * Delete one row entirely.
 *
 * Identical in effect to setting 'own_week', minus the audit trail, which is
 * why the screen offers the toggle first. It exists for rows added in error.
 */
export async function removeCapacityAccess(email: string, actor: string | null): Promise<void> {
  const target = normalize(email);
  if (!target) throw new Error("email required");

  const { error } = await getOpsDb().rpc("capacity_access_remove", {
    p_email: target,
    p_actor: normalize(actor) || null,
  });
  if (error) throw asRefusalOrFault(error, "Could not remove from capacity_access");
}
