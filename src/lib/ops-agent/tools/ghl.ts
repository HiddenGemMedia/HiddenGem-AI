import type { Tool } from "@anthropic-ai/sdk/resources";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { ghlFetch } from "@/lib/ghl/read-only";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_VERSION = "2021-07-28";

export const ghlConversationsTool: Tool = {
  name: "ghl_conversations",
  description:
    "Fetch recent GoHighLevel conversations (inbound client messages / support tickets) for a specific client. Use this to triage incoming messages: read the recent conversations, then call triage_ticket for any that need action. Requires the client name. Defaults to unread conversations.",
  input_schema: {
    type: "object" as const,
    properties: {
      client: { type: "string", description: "Client name (partial match) - required" },
      status: { type: "string", enum: ["unread", "all"], description: "Which conversations to fetch (default unread)" },
      limit:  { type: "number", description: "Max conversations to return (default 15, max 50)" },
    },
    required: ["client"],
  },
};

function toIso(v: unknown): string | null {
  if (v == null) return null;
  const d = new Date(typeof v === "number" ? v : String(v));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export async function executeGhlConversations(input: Record<string, unknown>) {
  const clientName = String(input.client ?? "").trim();
  if (!clientName) return { error: "client is required" };

  const db = getServiceClient();
  const { data: tenant } = await db
    .from("tenants").select("id, name")
    .ilike("name", `%${clientName}%`).eq("is_active", true).limit(1).maybeSingle();
  if (!tenant) return { error: `No active client matching "${clientName}".` };

  const { data: conn } = await db
    .from("ghl_connections").select("access_token, location_id")
    .eq("tenant_id", tenant.id).eq("is_active", true).maybeSingle();
  if (!conn) {
    return { connected: false, client: tenant.name, message: `${tenant.name} has no active GoHighLevel connection. Connect GHL for this client to read conversations.` };
  }

  const token = await decryptToken(conn.access_token);
  const limit = Math.min(Math.max(Number(input.limit) || 15, 1), 50);
  const status = input.status === "all" ? "all" : "unread";
  const url = `${GHL_BASE}/conversations/search?locationId=${conn.location_id}&limit=${limit}&status=${status}&sortBy=last_message_date&sort=desc`;

  try {
    const res = await ghlFetch(url, {
      headers: { Authorization: `Bearer ${token}`, Version: GHL_VERSION },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) return { connected: true, client: tenant.name, error: `GHL API ${res.status}: ${text.slice(0, 200)}` };

    const data = text.trim() ? JSON.parse(text) : {};
    type Convo = { id?: string; fullName?: string; contactName?: string; email?: string; phone?: string; lastMessageBody?: string; lastMessageType?: string; type?: string; lastMessageDate?: unknown; unreadCount?: number };
    const conversations = ((data.conversations ?? []) as Convo[]).map((c) => ({
      id: c.id,
      contact: c.fullName || c.contactName || c.email || c.phone || "Unknown",
      last_message: c.lastMessageBody ?? null,
      channel: c.lastMessageType ?? c.type ?? null,
      last_message_at: toIso(c.lastMessageDate),
      unread: c.unreadCount ?? 0,
    }));

    return { connected: true, client: tenant.name, status, count: conversations.length, conversations };
  } catch (err) {
    return { connected: true, client: tenant.name, error: err instanceof Error ? err.message : "GHL request failed" };
  }
}
