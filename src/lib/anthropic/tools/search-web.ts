import type { Tool } from "@anthropic-ai/sdk/resources";

// Secondary research source for the chat. The client's own data (via the other
// tools) is always primary; this is for external context only - benchmarks,
// seasonality, definitions, current best practices - never for client-specific
// numbers. Edge-safe: fetch only, no Node APIs.
export const searchWebTool: Tool = {
  name: "search_web",
  description:
    "Search the public web (DuckDuckGo) for EXTERNAL context only - industry benchmarks, seasonality, competitors, definitions, or current best practices. This is a SECONDARY source: never use it for this client's own numbers, bookings, spend, or contacts (use the client-data tools for those). Web results never override the client's actual data.",
  input_schema: {
    type: "object" as const,
    properties: {
      query: { type: "string", description: "What to look up on the public web." },
    },
    required: ["query"],
  },
};

export async function executeSearchWeb(
  _tenantId: string,
  input: { query: string }
): Promise<unknown> {
  const query = (input?.query ?? "").toString().trim();
  if (!query) return { query, results: [], note: "Empty query." };

  try {
    const res = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { headers: { "User-Agent": "HiddenGemAI/1.0" }, signal: AbortSignal.timeout(10_000) }
    );
    if (!res.ok) return { query, results: [], note: `Search request failed (${res.status}).` };
    const data = (await res.json()) as {
      AbstractText?: string;
      AbstractURL?: string;
      Answer?: string;
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
    };

    const results: { type: string; text: string; url?: string }[] = [];
    if (data.AbstractText) results.push({ type: "abstract", text: data.AbstractText, url: data.AbstractURL });
    if (data.Answer) results.push({ type: "answer", text: data.Answer });
    for (const topic of (data.RelatedTopics ?? []).slice(0, 4)) {
      if (topic.Text) results.push({ type: "related", text: topic.Text, url: topic.FirstURL });
    }

    if (!results.length)
      return { query, results: [], note: "No instant answer. This is external context only - do not invent client data." };
    return { query, results, note: "External context only - do not use these for client-specific numbers." };
  } catch (e) {
    return { query, results: [], note: `Search unavailable: ${e instanceof Error ? e.message : String(e)}` };
  }
}
