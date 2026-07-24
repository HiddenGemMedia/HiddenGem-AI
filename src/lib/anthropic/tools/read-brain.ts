import { runBrainQuery, type BrainQuery } from "@/lib/github/brain";

// Client-chat tool: read HiddenGem's shared team "brain" (doctrine/SOPs/strategy)
// live from GitHub. The brain is company-wide, not per-client, so tenantId is
// unused here.
export const readBrainTool = {
  name: "read_brain",
  description:
    "Read HiddenGem Media's internal team brain - the company's living doctrine, SOPs, playbooks, and strategy notes (kept in a frequently-updated GitHub repo). Use it for questions about how HiddenGem Media does things, internal best practices, processes, or strategy. Call with no arguments to list the available files, a `query` to keyword-search across them, or a `path` to read a specific file in full.",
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

export async function executeReadBrain(_tenantId: string, input: BrainQuery) {
  return runBrainQuery(input);
}
