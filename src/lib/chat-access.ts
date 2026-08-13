import { getOpsDb } from "@/lib/supabase/ops-service";

// Who may use the per-client AI chat at the root page (/). Mirrors
// agent-access.ts (Jarvis) but on its own table - being allowed on one
// product says nothing about the other. The error handling is deliberately
// identical to agent-access.ts, function for function: two allowlists that
// disagree about what a failed read means is how one of them ends up wrong.
export type ChatAccessRow = { email: string; allowed: boolean; updated_at: string };

/**
 * Full allowlist, for the admin UI.
 *
 * Throws on a failed read instead of answering `[]`. An empty allowlist is not
 * a neutral display value on this screen: empty MEANS "open to every
 * @hiddengem.media address" (see canUseChat), so rendering it after a failed
 * query tells the one person managing access the opposite of the truth about
 * who has it.
 *
 * This function used to drop `error` and return `[]`. Measured: with chat_access
 * answering 502 text/html, GET /api/v1/admin/chat-access returned a well-formed
 * `200 {"access":[]}`, which every client-side guard in
 * src/components/admin/ApiAdminView.tsx is right to trust, so AccessListSection
 * rendered "No one added yet - all @hiddengem.media users currently have
 * access" - the exact false sentence the agent-access side was hardened to
 * eliminate, delivered here by a 200 no client could catch.
 */
export async function listChatAccess(): Promise<ChatAccessRow[]> {
  const { data, error } = await getOpsDb()
    .from("chat_access")
    .select("email, allowed, updated_at")
    .order("email", { ascending: true });
  if (error) throw new Error(`Could not read chat_access: ${error.message}`);
  return (data ?? []) as ChatAccessRow[];
}

/**
 * Whether an email may use the client chat.
 *  - read failed → DENIED (see below)
 *  - allowlist empty → open to any @hiddengem.media email (bootstrap)
 *  - allowlist non-empty → only emails explicitly allowed
 *
 * A FAILED READ IS NOT AN EMPTY ALLOWLIST. `const { data } = await ...` used to
 * drop `error` here, so any fault on this query - a 502 with an HTML body from
 * the gateway, a socket reset, a timeout; postgrest-js retries only 503 and 520,
 * so everything else arrives as `{ error }` - produced `data === null`, which
 * the bootstrap branch below read as "the allowlist is empty" and answered
 * `e.endsWith("@hiddengem.media")`. Measured against this file: with the table
 * holding blocked@hiddengem.media allowed=false, one 502 on THIS query turned
 * canUseChat("blocked@hiddengem.media") from false into true, and that is the
 * gate /api/v1/chat, /api/v1/chat/continue, /api/v1/conversations/[id] and
 * /api/v1/clients/[id]/conversations all call first.
 *
 * The old comment here claimed failing open was deliberate ("a DB blip must
 * never lock the whole team out"). It is the wrong trade and it is now reversed,
 * for the same reason agent-access.ts states: no error on this table has "let
 * them in" as its right answer, and 00066 creates chat_access AND seeds rows, so
 * a genuinely empty allowlist cannot happen in a database this app has been
 * migrated against - the bootstrap branch survives only for a fresh local
 * database. The cost is stated plainly: while chat_access is unreadable nobody
 * can use the client chat, including people who are allowed. That is an outage,
 * not a disclosure.
 *
 * Returning false rather than throwing keeps every call site's behavior: the API
 * routes treat false as 403, and src/app/page.tsx's `canUseChat(email).catch(()
 * => true)` (which only decides whether the Chat tab renders, never whether a
 * request is served) no longer sees a rejection from a DB fault at all.
 *
 * Reads fresh every call (no cache). The chat_access table is tiny, and an
 * admin turning their own access on/off must take effect on the very next page
 * load - a per-instance cache made the toggle appear to do nothing for up to
 * 30s (the admin write and the page render run in different processes).
 */
export async function canUseChat(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const e = email.trim().toLowerCase();

  const { data, error } = await getOpsDb().from("chat_access").select("email, allowed");
  if (error) {
    console.error(
      `[chat-access] chat_access read failed (${JSON.stringify(error.code ?? null)}: ${error.message}) - ` +
        `denying chat access for ${e}. An unreadable allowlist is unknown, never empty.`
    );
    return false;
  }
  const rows = (data ?? []) as { email: string; allowed: boolean }[];

  if (rows.length === 0) return e.endsWith("@hiddengem.media");
  const row = rows.find((r) => String(r.email).toLowerCase() === e);
  return !!row?.allowed;
}

// Both writes throw on failure, in the direction that matters most: a revoke
// that quietly fails and is reported as done leaves the person using the chat
// while the admin believes they were cut off. The admin route answers with the
// (unchanged) list either way, so a swallowed error was indistinguishable from
// a completed revoke - and the route's `written` marker, which tells the screen
// whether the mutation committed, is only as honest as these two.
export async function setChatAccess(email: string, allowed: boolean): Promise<void> {
  const { error } = await getOpsDb()
    .from("chat_access")
    .upsert({ email: email.trim().toLowerCase(), allowed }, { onConflict: "email" });
  if (error) throw new Error(`Could not update chat_access: ${error.message}`);
}

export async function removeChatAccess(email: string): Promise<void> {
  const { error } = await getOpsDb()
    .from("chat_access")
    .delete()
    .eq("email", email.trim().toLowerCase());
  if (error) throw new Error(`Could not remove from chat_access: ${error.message}`);
}
