import type { Tool } from "@anthropic-ai/sdk/resources";
import { runBrainQuery, type BrainQuery } from "@/lib/github/brain";

// Jarvis tool: read HiddenGem's shared team "brain" (doctrine/SOPs/strategy)
// live from GitHub. Same underlying lib as the client-chat read_brain tool.
export const readBrainTool: Tool = {
  name: "read_brain",
  description:
    "Read HiddenGem Media's internal team brain - the company's living doctrine, SOPs, playbooks, and strategy notes (kept in a frequently-updated GitHub repo). Use it for questions about how the team operates, internal processes, or strategy. Call with no arguments to list files, a `query` to keyword-search, or a `path` to read a specific file in full.",
  input_schema: {
    type: "object" as const,
    properties: {
      path: { type: "string", description: "Exact file path to read in full (from a prior list/search)." },
      query: { type: "string", description: "Keyword search across the brain's text files." },
      max_results: { type: "number", description: "Max search matches to return (default 8)." },
    },
    required: [],
  },
};

export async function executeReadBrain(input: Record<string, unknown>) {
  return runBrainQuery(input as BrainQuery);
}
