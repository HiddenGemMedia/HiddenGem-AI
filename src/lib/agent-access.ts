import { getOpsDb } from "@/lib/supabase/ops-service";

export type AgentAccessRow = { email: string; allowed: boolean; updated_at: string };

/**
 * Full allowlist, for the admin UI.
 *
 * Throws on a failed read instead of answering `[]`. An empty allowlist is not
 * a neutral display value on this screen: empty MEANS "open to every
 * @hiddengem.media address" (see canUseAgents), so rendering it after a failed
 * query tells the one person managing access the opposite of the truth about
 * who has it.
 *
 * Throwing here fixes nothing on its own, so the rest of the chain carries it.
 * A rejection used to escape api/v1/admin/agent-access uncaught (measured by
 * calling its GET directly: the handler threw rather than answering), and the
 * admin UI's load() had no catch and initialised rows to `[]`, so all three
 * bodies a broken route can emit ended at the same screen and the same
 * sentence this function exists to prevent: "No one added yet - all
 * @hiddengem.media users currently have access", printed in the very run in
 * which canUseAgents was denying everybody. Now the route catches and answers
 * `{error}` with a 500, and AccessListSection in
 * src/components/admin/ApiAdminView.tsx holds the list as `AccessRow[] | null`
 * and renders "the access list could not be read" for null. Empty is a fact
 * that only a successful read may assert; a failed read is unknown.
 */
export async function listAgentAccess(): Promise<AgentAccessRow[]> {
  const { data, error } = await getOpsDb()
    .from("agent_access")
    .select("email, allowed, updated_at")
    .order("email", { ascending: true });
  if (error) throw new Error(`Could not read agent_access: ${error.message}`);
  return (data ?? []) as AgentAccessRow[];
}

/**
 * Whether an email may use the Operations Agent.
 *  - read failed → DENIED (see below)
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 * Reads fresh every call (no cache): the table is tiny and a grant/revoke must
 * take effect on the next request, not up to 30s later on some other warm
 * serverless instance.
 *
 * A FAILED READ IS NOT AN EMPTY ALLOWLIST. `const { data } = await ...` used to
 * drop `error` here, so any fault on this query - a 502 with an HTML body from
 * the gateway, a socket reset, a timeout; postgrest-js 2.106.0 retries only 503
 * and 520, so everything else arrives as `{ error }` - produced `data === null`,
 * which the bootstrap branch below read as "the allowlist is empty" and answered
 * `e.endsWith("@hiddengem.media")`. Measured against the real handler: with the
 * table holding revoked@hiddengem.media allowed=false, one 502 on THIS query
 * turned canUseAgents(revoked@hiddengem.media) from false into true and
 * POST /api/v1/agents/chat from 403 into a full 200 Jarvis run with every tool
 * attached. That is the gate the hardened chat route calls first, and it is the
 * guarantee middleware.ts states in writing ("revoking a role or agent access
 * takes effect immediately regardless").
 *
 * It is also the exact rule src/lib/ops-agent/session-schema.ts spends its
 * classify() on: a transport or gateway fault must never be classified as a
 * permission-loosening verdict. Here no classification is needed at all,
 * because - unlike a schema probe, where "missing column" is a real verdict
 * worth telling apart - there is no error on this table whose right answer is
 * "let them in". Any error means the allowlist is unknown, and an unknown
 * allowlist denies. Not even a missing table is an exception: 00040 creates
 * agent_access AND seeds the owner row, so a genuinely empty allowlist cannot
 * happen in a database this app has ever been migrated against; the bootstrap
 * branch survives only for a fresh local database.
 *
 * The cost is stated plainly: while agent_access is unreadable, nobody can use
 * Jarvis, including people who are allowed. That is the correct direction to
 * fail - it is an outage, not a disclosure - and it matches
 * src/lib/internal-access.ts, which is a hardcoded Set for exactly this reason.
 * Callers already treat a rejection as "no access" (page.tsx catches to false,
 * agents/page.tsx allSettled to false), so returning false rather than throwing
 * changes no call site's behavior, only the verdict this one returns.
 */
export async function canUseAgents(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  const { data, error } = await getOpsDb().from("agent_access").select("email, allowed");
  if (error) {
    console.error(
      `[agent-access] agent_access read failed (${JSON.stringify(error.code ?? null)}: ${error.message}) - ` +
        `denying agent access for ${e}. An unreadable allowlist is unknown, never empty.`
    );
    return false;
  }
  const rows = (data ?? []) as { email: string; allowed: boolean }[];

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

// Both writes throw on failure for the same reason the read above does, in the
// direction that matters most: a revoke that quietly fails and is reported as
// done leaves the person using Jarvis while the admin believes they were cut
// off. The admin route answers with the (unchanged) list either way, so a
// swallowed error was indistinguishable from a completed revoke.
export async function setAgentAccess(email: string, allowed: boolean): Promise<void> {
  const { error } = await getOpsDb()
    .from("agent_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
  if (error) throw new Error(`Could not update agent_access: ${error.message}`);
}

export async function removeAgentAccess(email: string): Promise<void> {
  const { error } = await getOpsDb()
    .from("agent_access")
    .delete()
    .eq("email", email.trim().toLowerCase());
  if (error) throw new Error(`Could not remove from agent_access: ${error.message}`);
}
