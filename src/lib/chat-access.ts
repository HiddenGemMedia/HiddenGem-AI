import { getOpsDb } from "@/lib/supabase/ops-service";

// Who may use the per-client AI chat at the root page (/). Mirrors
// agent-access.ts (Jarvis) but on its own table - being allowed on one
// product says nothing about the other.
export type ChatAccessRow = { email: string; allowed: boolean; updated_at: string };

/** Full allowlist, for the admin UI. */
export async function listChatAccess(): Promise<ChatAccessRow[]> {
  const { data } = await getOpsDb()
    .from("chat_access")
    .select("email, allowed, updated_at")
    .order("email", { ascending: true });
  return (data ?? []) as ChatAccessRow[];
}

// Short-lived in-memory cache of the (small) allowlist that canUseChat()
// evaluates - saves a DB round-trip on every page load and chat call.
// Per server instance; writes in this instance invalidate immediately, other
// warm instances may be stale for up to TTL_MS (30s). DB errors are never
// cached. listChatAccess() (the admin UI) is intentionally NOT cached.
const ACCESS_CACHE_TTL_MS = 30_000;
let accessCache: { rows: { email: string; allowed: boolean }[]; cachedAt: number } | null = null;

function invalidateChatAccessCache(): void {
  accessCache = null;
}

/**
 * Whether an email may use the client chat.
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 * A DB error (e.g. migration 00066 not applied yet) reads as an empty list,
 * so the gate fails OPEN for @hiddengem.media - never locks the team out.
 */
export async function canUseChat(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  let rows: { email: string; allowed: boolean }[];
  if (accessCache && Date.now() - accessCache.cachedAt < ACCESS_CACHE_TTL_MS) {
    rows = accessCache.rows;
  } else {
    const { data, error } = await getOpsDb().from("chat_access").select("email, allowed");
    rows = (data ?? []) as { email: string; allowed: boolean }[];
    if (!error) accessCache = { rows, cachedAt: Date.now() };
  }

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

export async function setChatAccess(email: string, allowed: boolean): Promise<void> {
  await getOpsDb()
    .from("chat_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
  invalidateChatAccessCache();
}

export async function removeChatAccess(email: string): Promise<void> {
  await getOpsDb().from("chat_access").delete().eq("email", email.trim().toLowerCase());
  invalidateChatAccessCache();
}
