// Google Chat user directory (ops_chat_directory, migration 00071).
// Real @mentions in Chat need the member's numeric user resource ("users/123..."),
// which our OAuth scopes can't look up (no chat.memberships). Instead, every
// verified inbound Chat event carries the sender's id + email, so the directory
// self-populates as teammates talk to Jarvis - zero new scopes, zero re-consent.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import { getOpsDb } from "../supabase/ops-service";

export type ChatSender = { name?: string; email?: string; displayName?: string };

/** Fire-and-forget upsert of a verified event sender. Never throws. */
export async function captureChatUser(sender: ChatSender | undefined): Promise<void> {
  try {
    if (!sender?.email || !sender.name?.startsWith("users/")) return;
    await getOpsDb()
      .from("ops_chat_directory")
      .upsert(
        {
          email: sender.email.toLowerCase(),
          chat_user_id: sender.name,
          display_name: sender.displayName ?? null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "email" }
      );
  } catch {
    /* directory capture must never break the webhook */
  }
}

export type MentionResolution = {
  /** "<users/123...> <users/456...>" - prepend to the message text. */
  prefix: string;
  resolved: string[];
  /** Emails with no captured Chat id yet - they need to message Jarvis once. */
  unresolved: string[];
};

/** Resolve teammate emails to Chat mention tokens. Fails soft to all-unresolved. */
export async function resolveMentions(emails: string[]): Promise<MentionResolution> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return { prefix: "", resolved: [], unresolved: [] };
  try {
    const { data } = await getOpsDb()
      .from("ops_chat_directory")
      .select("email, chat_user_id")
      .in("email", wanted);
    const byEmail = new Map((data ?? []).map((r: { email: string; chat_user_id: string }) => [r.email, r.chat_user_id]));
    const resolved = wanted.filter((e) => byEmail.has(e));
    return {
      prefix: resolved.map((e) => `<${byEmail.get(e)}>`).join(" "),
      resolved,
      unresolved: wanted.filter((e) => !byEmail.has(e)),
    };
  } catch {
    return { prefix: "", resolved: [], unresolved: wanted };
  }
}
