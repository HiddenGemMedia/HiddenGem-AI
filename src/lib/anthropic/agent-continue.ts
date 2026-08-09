import Anthropic from "@anthropic-ai/sdk";
import { getServiceClient } from "@/lib/supabase/service";
import { assembleSystemPrompt } from "./context-assembler";
import { ALL_TOOLS, executeTool } from "./tools";
import type { MessageParam } from "@anthropic-ai/sdk/resources";

// Finishes a chat whose streaming run died. The edge runtime hosting /api/v1/chat
// kills long multi-tool runs (observed: a 106s six-tool run dies every time,
// a 56s run survives), losing the reply entirely. This runner executes in a
// Netlify background function (15 min budget, no client connection to lose):
// it rebuilds the message list from the DB - the user message persists before
// streaming starts - and runs the same tool loop to completion.

const MAX_TOOL_ITERATIONS = 10;
const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5";

export type ContinueResult = "done" | "already_answered" | "nothing_to_continue";

/** Idempotent: if an assistant reply already follows the last user message
 *  (the original run survived after all, or a duplicate trigger), do nothing. */
export async function runAgentContinue(tenantId: string, conversationId: string): Promise<ContinueResult> {
  const db = getServiceClient();
  const { data: conv } = await db
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!conv) return "nothing_to_continue";

  const { data: history } = await db
    .from("messages")
    .select("role, content")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  const msgs = history ?? [];
  if (!msgs.length) return "nothing_to_continue";
  if (msgs[msgs.length - 1].role !== "user") return "already_answered";

  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const systemPrompt = await assembleSystemPrompt(tenantId, undefined);
  const system = [{ type: "text" as const, text: systemPrompt, cache_control: { type: "ephemeral" } as const }];
  const messages: MessageParam[] = msgs.map((m) => ({
    role: m.role as "user" | "assistant",
    content: m.content as MessageParam["content"],
  }));

  let fullContent = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let iterations = 0;

  while (iterations < MAX_TOOL_ITERATIONS) {
    iterations++;
    const res = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system,
      tools: ALL_TOOLS,
      messages,
    });
    inputTokens += res.usage.input_tokens;
    outputTokens += res.usage.output_tokens;
    for (const b of res.content) if (b.type === "text") fullContent += b.text;
    messages.push({ role: "assistant", content: res.content as MessageParam["content"] });

    if (res.stop_reason !== "tool_use") break;
    const toolBlocks = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (!toolBlocks.length) break;
    messages.push({
      role: "user",
      content: await Promise.all(
        toolBlocks.map(async (block) => {
          try {
            const result = await executeTool(tenantId, block.name, block.input as Record<string, unknown>);
            return { type: "tool_result" as const, tool_use_id: block.id, content: JSON.stringify(result) };
          } catch (err) {
            return {
              type: "tool_result" as const,
              tool_use_id: block.id,
              content: `Error: ${err instanceof Error ? err.message : "Unknown error"}`,
              is_error: true,
            };
          }
        })
      ),
    });
  }

  await db.from("messages").insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    role: "assistant",
    content: fullContent,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    model: MODEL,
  });
  await db.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", conversationId);
  return "done";
}
