import type { Tool } from "@anthropic-ai/sdk/resources";

// ── Mailgun: email delivery health ────────────────────────────────────────────

export const checkEmailDeliveryTool: Tool = {
  name: "check_email_delivery",
  description:
    "Check email delivery health (delivered / failed / bounced / complained counts) for a sending domain via Mailgun over the last 7 days. Use to detect email delivery problems. Requires MAILGUN_API_KEY to be configured.",
  input_schema: {
    type: "object" as const,
    properties: { domain: { type: "string", description: "Sending domain, e.g. mg.client.com. Falls back to MAILGUN_DOMAIN." } },
  },
};

export async function executeCheckEmailDelivery(input: Record<string, unknown>) {
  const key = process.env.MAILGUN_API_KEY;
  if (!key) {
    return { configured: false, message: "Email-delivery monitoring isn't connected yet. Add MAILGUN_API_KEY (and optionally MAILGUN_DOMAIN, MAILGUN_REGION=us|eu) to enable it." };
  }
  const domain = (input.domain as string) || process.env.MAILGUN_DOMAIN;
  if (!domain) return { configured: true, error: "No domain given. Provide a domain or set MAILGUN_DOMAIN." };

  const host = process.env.MAILGUN_REGION === "eu" ? "api.eu.mailgun.net" : "api.mailgun.net";
  const auth = Buffer.from(`api:${key}`).toString("base64");
  const qs = "event=delivered&event=failed&event=bounced&event=complained&duration=7d";

  try {
    const res = await fetch(`https://${host}/v3/${domain}/stats/total?${qs}`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json();
    if (!res.ok) return { configured: true, error: `Mailgun API ${res.status}: ${JSON.stringify(data)}` };
    return { configured: true, domain, period: "7d", stats: data.stats ?? data };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Mailgun request failed" };
  }
}

// ── Fireflies: meeting transcripts & action items ─────────────────────────────

export const meetingActionsTool: Tool = {
  name: "meeting_actions",
  description:
    "Fetch recent meeting transcripts, summaries, and action items from Fireflies. Use to follow up on meetings - then create the action items as tasks (manage_tasks, or asana_create_task if Asana is connected). Requires FIREFLIES_API_KEY.",
  input_schema: {
    type: "object" as const,
    properties: { limit: { type: "number", description: "How many recent meetings to fetch (default 5, max 20)" } },
  },
};

export async function executeMeetingActions(input: Record<string, unknown>) {
  const key = process.env.FIREFLIES_API_KEY;
  if (!key) {
    return { configured: false, message: "Meeting follow-ups aren't connected yet. Add FIREFLIES_API_KEY (Fireflies → Settings → Integrations → API; requires a paid Fireflies plan) to enable pulling meeting action items." };
  }
  const limit = Math.min(Math.max(Number(input.limit) || 5, 1), 20);
  const query = `query($limit:Int){ transcripts(limit:$limit){ id title date duration summary { overview action_items keywords } } }`;

  try {
    const res = await fetch("https://api.fireflies.ai/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { limit } }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json();
    if (!res.ok || data.errors) return { configured: true, error: JSON.stringify(data.errors ?? data) };

    type FfTranscript = { id: string; title: string; date?: number | string; duration?: number; summary?: { overview?: string; action_items?: string } };
    const meetings = ((data.data?.transcripts ?? []) as FfTranscript[]).map((t) => {
      let iso: string | null = null;
      if (t.date != null) { const d = new Date(typeof t.date === "string" ? t.date : Number(t.date)); iso = isNaN(d.getTime()) ? null : d.toISOString(); }
      return {
        id: t.id,
        title: t.title,
        date: iso,
        duration_min: t.duration ? Math.round(Number(t.duration)) : null,
        overview: t.summary?.overview ?? null,
        action_items: t.summary?.action_items ?? null,
      };
    });
    return { configured: true, count: meetings.length, meetings };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Fireflies request failed" };
  }
}
