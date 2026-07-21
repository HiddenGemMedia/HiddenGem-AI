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

/**
 * Whether an email may use the Operations Agent.
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 * Reads fresh every call (no cache): the table is tiny and a grant/revoke must
 * take effect on the next request, not up to 30s later on some other warm
 * serverless instance.
 */
export async function canUseAgents(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  const { data } = await getOpsDb().from("agent_access").select("email, allowed");
  const rows = (data ?? []) as { email: string; allowed: boolean }[];

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

export async function setAgentAccess(email: string, allowed: boolean): Promise<void> {
  await getOpsDb()
    .from("agent_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
}

export async function removeAgentAccess(email: string): Promise<void> {
  await getOpsDb().from("agent_access").delete().eq("email", email.trim().toLowerCase());
}
