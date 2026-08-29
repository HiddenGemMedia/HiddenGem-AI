import type { Tool } from "@anthropic-ai/sdk/resources";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

export const searchWebTool: Tool = {
  name: "search_web",
  description: "Quick web search using DuckDuckGo. Good for factual lookups, definitions, or current reference info.",
  input_schema: {
    type: "object" as const,
    properties: {
      query: { type: "string" },
    },
    required: ["query"],
  },
};

export async function executeSearchWeb(input: Record<string, unknown>) {
  const q = encodeURIComponent(input.query as string);
  const res = await fetch(
    `https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1`,
    withDeadline({ headers: { "User-Agent": "HiddenGemOpsAgent/1.0" } }, NET_TIMEOUT.interactive)
  );
  if (!res.ok) throw new Error("Search request failed");
  const data = await res.json();

  const results: { type: string; text: string; url?: string }[] = [];
  if (data.AbstractText) results.push({ type: "abstract", text: data.AbstractText, url: data.AbstractURL });
  if (data.Answer) results.push({ type: "answer", text: data.Answer });
  for (const topic of (data.RelatedTopics ?? []).slice(0, 4)) {
    if (topic.Text) results.push({ type: "related", text: topic.Text, url: topic.FirstURL });
  }

  if (!results.length) return { query: input.query, results: [], note: "No instant answer - try rephrasing." };
  return { query: input.query, results };
}
