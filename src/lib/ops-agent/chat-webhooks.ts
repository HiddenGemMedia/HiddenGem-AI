// Google Chat incoming webhooks - how automated alerts post AS JARVIS without
// a user's OAuth. The space-name -> webhook-URL map lives in app_config under
// key "chat_space_webhooks" (a JSON object), so adding a space needs no deploy.
// Webhook URLs embed a key+token: NEVER log them, whole or partial.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import { getOpsDb } from "../supabase/ops-service";

const CONFIG_KEY = "chat_space_webhooks";

/** Webhook URL for a space label (e.g. "Client Websites"), or null if not configured. */
export async function getChatWebhook(spaceLabel: string): Promise<string | null> {
  try {
    const { data } = await getOpsDb()
      .from("app_config")
      .select("value")
      .eq("key", CONFIG_KEY)
      .maybeSingle();
    let map: unknown = data?.value ?? null;
    if (typeof map === "string") {
      try {
        map = JSON.parse(map);
      } catch {
        return null;
      }
    }
    const url = (map as Record<string, unknown> | null)?.[spaceLabel];
    return typeof url === "string" && url.startsWith("https://chat.googleapis.com/") ? url : null;
  } catch {
    return null;
  }
}

/** Post plain text to a Chat webhook. Returns success; never throws, never logs the URL. */
export async function postToChatWebhook(url: string, text: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
