import { getOpsDb } from "@/lib/supabase/ops-service";

export type AgentAccessRow = { email: string; allowed: boolean; updated_at: string };

/** Full allowlist, for the admin UI. */
export async function listAgentAccess(): Promise<AgentAccessRow[]> {
  const { data } = await getOpsDb()
    .from("agent_access")
    .select("email, allowed, updated_at")
    .order("email", { ascending: true });
  return (data ?? []) as AgentAccessRow[];
}

// Short-lived in-memory cache of the (small) allowlist that canUseAgents()
// evaluates - saves a DB round-trip on every agents page load and chat call.
// Per server instance; writes in this instance invalidate immediately, other
// warm instances may be stale for up to TTL_MS (30s). DB errors are never
// cached. listAgentAccess() (the admin UI) is intentionally NOT cached.
const ACCESS_CACHE_TTL_MS = 30_000;
let accessCache: { rows: { email: string; allowed: boolean }[]; cachedAt: number } | null = null;

function invalidateAgentAccessCache(): void {
  accessCache = null;
}

/**
 * Whether an email may use the Operations Agent.
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 */
export async function canUseAgents(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  let rows: { email: string; allowed: boolean }[];
  if (accessCache && Date.now() - accessCache.cachedAt < ACCESS_CACHE_TTL_MS) {
    rows = accessCache.rows;
  } else {
    const { data, error } = await getOpsDb().from("agent_access").select("email, allowed");
    rows = (data ?? []) as { email: string; allowed: boolean }[];
    if (!error) accessCache = { rows, cachedAt: Date.now() };
  }

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

export async function setAgentAccess(email: string, allowed: boolean): Promise<void> {
  await getOpsDb()
    .from("agent_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
  invalidateAgentAccessCache();
}

export async function removeAgentAccess(email: string): Promise<void> {
  await getOpsDb().from("agent_access").delete().eq("email", email.trim().toLowerCase());
  invalidateAgentAccessCache();
}
