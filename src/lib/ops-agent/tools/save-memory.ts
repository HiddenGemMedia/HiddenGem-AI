import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";

export const saveMemoryTool: Tool = {
  name: "save_memory",
  description: "Store a useful fact about a team member, project, preference, or process. These are loaded into every conversation automatically.",
  input_schema: {
    type: "object" as const,
    properties: {
      content: { type: "string", description: "The fact to remember" },
      category: {
        type: "string",
        enum: ["team_member", "project", "preference", "process", "general"],
      },
    },
    required: ["content"],
  },
};

export async function executeSaveMemory(input: Record<string, unknown>) {
  const db = getOpsDb();
  const { error } = await db.from("ops_memories").insert({
    content: input.content as string,
    category: (input.category as string) ?? "general",
  });
  if (error) throw new Error(error.message);
  return { success: true };
}
