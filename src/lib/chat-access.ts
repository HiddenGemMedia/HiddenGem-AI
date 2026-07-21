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

/**
 * Whether an email may use the client chat.
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 * A DB error (e.g. migration 00066 not applied yet) reads as an empty list,
 * so the gate fails OPEN for @hiddengem.media - never locks the team out.
 *
 * Reads fresh every call (no cache). The chat_access table is tiny, and an
 * admin turning their own access on/off must take effect on the very next page
 * load - a per-instance cache made the toggle appear to do nothing for up to
 * 30s (the admin write and the page render run in different processes).
 */
export async function canUseChat(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  const { data } = await getOpsDb().from("chat_access").select("email, allowed");
  const rows = (data ?? []) as { email: string; allowed: boolean }[];

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

export async function setChatAccess(email: string, allowed: boolean): Promise<void> {
  await getOpsDb()
    .from("chat_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
}

export async function removeChatAccess(email: string): Promise<void> {
  await getOpsDb().from("chat_access").delete().eq("email", email.trim().toLowerCase());
}
