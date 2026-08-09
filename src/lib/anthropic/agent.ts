import Anthropic from "@anthropic-ai/sdk";
import { getServiceClient } from "@/lib/supabase/service";
import { assembleSystemPrompt } from "./context-assembler";
import { ALL_TOOLS, executeTool } from "./tools";
import type { MessageParam } from "@anthropic-ai/sdk/resources";
import type {
  BetaRequestMCPServerURLDefinition,
  BetaMessageParam,
  BetaToolUnion,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

let _anthropic: Anthropic | null = null;
function getAnthropic() {
  if (!_anthropic) _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _anthropic;
}

// True when Supabase is not configured - agent runs without DB persistence
function isSupabaseConfigured() {
  return !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function buildUserContent(text: string, attachments: AgentAttachment[] = []): MessageParam["content"] {
  if (!attachments.length) return text;
  const blocks: Anthropic.MessageParam["content"] = attachments.map((att) => {
    if (att.mediaType === "application/pdf") {
      return {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: att.data },
      } as unknown as Anthropic.ContentBlockParam;
    }
    return {
      type: "image",
      source: { type: "base64", media_type: att.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data: att.data },
    } as Anthropic.ImageBlockParam;
  });
  if (text) blocks.push({ type: "text", text });
  return blocks as MessageParam["content"];
}

const MAX_TOOL_ITERATIONS = 10;
// Opus 5 thinks internally by default and its thinking tokens count against
// max_tokens. 4096 let long reasoning starve the visible answer, truncating
// replies mid-sentence. 16k gives thinking + a full report room to coexist.
const MAX_OUTPUT_TOKENS = 16000;
const TRUNCATION_NOTE = "\n\n*[This answer hit its length limit - say \"continue\" for the rest.]*";
// Set CLAUDE_MODEL in Netlify environment variables to change the model without redeploying.
// e.g. claude-opus-4-8 | claude-sonnet-4-6
const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5";
const GHL_MCP_BETA = "mcp-client-2025-11-20" as const;

function isMcpConnectionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("Connection error while communicating with MCP server") ||
    msg.includes("mcp server") || msg.includes("MCP server");
}

// GHL data is served from the local database via the query_ghl_contacts tool.
// MCP disabled - caused 504 timeouts. DB tool is fast and always available.
async function getGhlMcpServer(_tenantId: string): Promise<BetaRequestMCPServerURLDefinition | null> {
  return null;
}

export type AgentAttachment = {
  name: string;
  mediaType: string;
  data: string; // base64
};

export type AgentRunOptions = {
  tenantId: string;
  conversationId: string | null;
  userMessage: string;
  attachments?: AgentAttachment[];
  source?: "api" | "dashboard" | "widget";
  userId?: string;
};

export type AgentRunResult = {
  conversationId: string;
  messageId: string;
  content: string;
  inputTokens: number;
  outputTokens: number;
};

export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  const db = getServiceClient();
  const { tenantId, userMessage, attachments = [], source = "api", userId } = opts;

  // Ensure conversation exists
  let conversationId = opts.conversationId;
  if (!conversationId) {
    const title = userMessage.slice(0, 80);
    const { data: conv, error } = await db
      .from("conversations")
      .insert({ tenant_id: tenantId, title, source, user_id: userId ?? null })
      .select("id")
      .single();
    if (error) throw new Error(`Failed to create conversation: ${error.message}`);
    conversationId = conv.id;
  }

  // Load conversation history
  const { data: history } = await db
    .from("messages")
    .select("role, content")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });

  const messages: MessageParam[] = (history ?? []).map((m) => ({
    role: m.role as "user" | "assistant",
    content: m.content as MessageParam["content"],
  }));

  // Append the new user message (with any attachments as content blocks)
  messages.push({ role: "user", content: buildUserContent(userMessage, attachments) });

  // Persist user message (text only - no base64 in DB)
  await db.from("messages").insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    role: "user",
    content: userMessage,
  });

  // Assemble system prompt (uses prompt caching for the static portion)
  const systemPrompt = await assembleSystemPrompt(tenantId, userId);

  // Check for active GHL connection → use beta MCP API (mutable: cleared on MCP failure)
  let ghlMcpServer = await getGhlMcpServer(tenantId);

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let finalContent = "";
  let iterations = 0;

  const systemBlocks = [{ type: "text" as const, text: systemPrompt, cache_control: { type: "ephemeral" } as const }];

  // Tool-use loop
  while (iterations < MAX_TOOL_ITERATIONS) {
    iterations++;

    let response;
    try {
      response = ghlMcpServer
        ? await getAnthropic().beta.messages.create({
            model: MODEL,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: systemBlocks,
            tools: [
              ...ALL_TOOLS as BetaToolUnion[],
              { type: "mcp_toolset", mcp_server_name: "gohighlevel" } as BetaToolUnion,
            ],
            mcp_servers: [ghlMcpServer],
            betas: [GHL_MCP_BETA],
            messages: messages as BetaMessageParam[],
          })
        : await getAnthropic().messages.stream({
            model: MODEL,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: systemBlocks,
            tools: ALL_TOOLS,
            messages,
          }).finalMessage();
    } catch (err) {
      if (ghlMcpServer && isMcpConnectionError(err)) {
        console.warn("[agent] GHL MCP unreachable, falling back to direct API");
        ghlMcpServer = null;
        iterations--; // don't count this as a real iteration
        continue;
      }
      throw err;
    }

    totalInputTokens += response.usage.input_tokens;
    totalOutputTokens += response.usage.output_tokens;
    // Accumulate visible text from EVERY iteration - intro lines emitted
    // before tool calls are part of the reply, not just the final message.
    for (const b of response.content) {
      if (b.type === "text") finalContent += (b as { text: string }).text;
    }
    messages.push({ role: "assistant", content: response.content as MessageParam["content"] });

    if (response.stop_reason === "end_turn") break;

    if (response.stop_reason === "max_tokens") {
      finalContent += TRUNCATION_NOTE;
      break;
    }

    if (response.stop_reason === "tool_use") {
      type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
      const localToolBlocks = (response.content as Array<{ type: string }>).filter(
        (b): b is ToolUseBlock => b.type === "tool_use"
      );
      if (!localToolBlocks.length) break; // only MCP tools - Anthropic handles them

      const toolResults: MessageParam = {
        role: "user",
        content: await Promise.all(
          localToolBlocks.map(async (block) => {
            try {
              const result = await executeTool(
                tenantId,
                block.name,
                block.input as Record<string, unknown>
              );
              return {
                type: "tool_result" as const,
                tool_use_id: block.id,
                content: JSON.stringify(result),
              };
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
      };

      messages.push(toolResults);
      continue;
    }

    // Unexpected stop reason
    break;
  }

  // Persist assistant response
  const { data: savedMsg } = await db
    .from("messages")
    .insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      role: "assistant",
      content: finalContent,
      input_tokens: totalInputTokens,
      output_tokens: totalOutputTokens,
      model: MODEL,
    })
    .select("id")
    .single();

  // Update conversation updated_at
  await db
    .from("conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", conversationId);

  return {
    conversationId,
    messageId: savedMsg?.id ?? "",
    content: finalContent,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
  };
}

// Streaming variant - returns an AsyncIterable of text deltas
export async function* runAgentStream(
  opts: AgentRunOptions
): AsyncGenerator<
  | { type: "start"; conversationId: string }
  | { type: "tool_start"; name: string }
  | { type: "delta"; text: string }
  | { type: "done"; conversationId: string; inputTokens: number; outputTokens: number }
> {
  const dbEnabled = isSupabaseConfigured();
  const db = dbEnabled ? getServiceClient() : null;
  const { tenantId, userMessage, attachments = [], source = "api", userId } = opts;

  let conversationId = opts.conversationId;

  if (dbEnabled && db) {
    if (!conversationId) {
      const title = userMessage.slice(0, 80);
      const { data: conv } = await db
        .from("conversations")
        .insert({ tenant_id: tenantId, title, source, user_id: userId ?? null })
        .select("id")
        .single();
      conversationId = conv?.id ?? crypto.randomUUID();
    }
  } else {
    conversationId = conversationId ?? crypto.randomUUID();
  }

  // Announce the conversation id BEFORE any slow work: if the stream dies
  // mid-run, the client uses this id to recover the persisted reply.
  yield { type: "start", conversationId: conversationId as string };

  // Load history before inserting the current message so it doesn't appear twice.
  // Mirrors the order in runAgent (non-streaming).
  const messages: MessageParam[] = [];
  if (dbEnabled && db && opts.conversationId) {
    const { data: history } = await db
      .from("messages")
      .select("role, content")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true });
    messages.push(
      ...(history ?? []).map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content as MessageParam["content"],
      }))
    );
  }
  messages.push({ role: "user", content: buildUserContent(userMessage, attachments) });

  // Persist user message (text only - no base64 in DB) after history is loaded
  if (dbEnabled && db) {
    await db.from("messages").insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      role: "user",
      content: userMessage,
    });
  }

  const systemPrompt = dbEnabled
    ? await assembleSystemPrompt(tenantId, userId)
    : "You are a helpful AI assistant for a hospitality marketing agency.";

  let ghlMcpServer = dbEnabled ? await getGhlMcpServer(tenantId) : null;

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let fullContent = "";
  let iterations = 0;

  const streamSystem = [{ type: "text" as const, text: systemPrompt, cache_control: { type: "ephemeral" } as const }];

  while (iterations < MAX_TOOL_ITERATIONS) {
    iterations++;

    try {
      const stream = ghlMcpServer
        ? getAnthropic().beta.messages.stream({
            model: MODEL,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: streamSystem,
            tools: dbEnabled
              ? [
                  ...ALL_TOOLS as BetaToolUnion[],
                  { type: "mcp_toolset", mcp_server_name: "gohighlevel" } as BetaToolUnion,
                ]
              : [{ type: "mcp_toolset", mcp_server_name: "gohighlevel" } as BetaToolUnion],
            mcp_servers: [ghlMcpServer],
            betas: [GHL_MCP_BETA],
            messages: messages as BetaMessageParam[],
          })
        : getAnthropic().messages.stream({
            model: MODEL,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: streamSystem,
            tools: dbEnabled ? ALL_TOOLS : [],
            messages,
          });

      const assistantContent: Anthropic.ContentBlock[] = [];

      for await (const event of stream) {
        if (event.type === "content_block_start") {
          const cb = event.content_block;
          if (cb.type === "tool_use") yield { type: "tool_start", name: cb.name };
          // Show MCP tool use as "GoHighLevel: toolname" in UI
          if ((cb as { type: string; name?: string }).type === "mcp_tool_use") {
            yield { type: "tool_start", name: `GoHighLevel: ${(cb as { name?: string }).name ?? "tool"}` };
          }
        }
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          fullContent += event.delta.text;
          yield { type: "delta", text: event.delta.text };
        }
      }

      const finalMessage = await stream.finalMessage();
      totalInputTokens += finalMessage.usage.input_tokens;
      totalOutputTokens += finalMessage.usage.output_tokens;
      assistantContent.push(...(finalMessage.content as Anthropic.ContentBlock[]));
      messages.push({ role: "assistant", content: assistantContent as MessageParam["content"] });

      if (finalMessage.stop_reason === "end_turn") break;

      if (finalMessage.stop_reason === "max_tokens") {
        fullContent += TRUNCATION_NOTE;
        yield { type: "delta", text: TRUNCATION_NOTE };
        break;
      }

      if (finalMessage.stop_reason === "tool_use" && dbEnabled) {
        type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
        const localToolBlocks = (finalMessage.content as Array<{ type: string }>).filter(
          (b): b is ToolUseBlock => b.type === "tool_use"
        );
        if (!localToolBlocks.length) break; // only MCP tools - handled by Anthropic

        const toolResults: MessageParam = {
          role: "user",
          content: await Promise.all(
            localToolBlocks.map(async (block) => {
              try {
                const result = await executeTool(tenantId, block.name, block.input as Record<string, unknown>);
                return { type: "tool_result" as const, tool_use_id: block.id, content: JSON.stringify(result) };
              } catch (err) {
                return { type: "tool_result" as const, tool_use_id: block.id, content: `Error: ${err instanceof Error ? err.message : "Unknown error"}`, is_error: true };
              }
            })
          ),
        };
        messages.push(toolResults);
        continue;
      }
    } catch (err) {
      // GHL MCP server unreachable - retry this iteration without it
      if (ghlMcpServer && isMcpConnectionError(err)) {
        console.warn("[agent/stream] GHL MCP unreachable, falling back to direct API");
        ghlMcpServer = null;
        iterations--;
        continue;
      }
      throw err;
    }
    break;
  }

  if (dbEnabled && db) {
    await db.from("messages").insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      role: "assistant",
      content: fullContent,
      input_tokens: totalInputTokens,
      output_tokens: totalOutputTokens,
      model: MODEL,
    });

    await db.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", conversationId);

    // Generate a brief summary of this conversation for future context (fire-and-forget)
    generateConversationSummary(db, conversationId, messages, fullContent).catch(() => {});
  }

  yield { type: "done", conversationId, inputTokens: totalInputTokens, outputTokens: totalOutputTokens };
}

async function generateConversationSummary(
  db: ReturnType<typeof import("@/lib/supabase/service").getServiceClient>,
  conversationId: string,
  messages: MessageParam[],
  lastAssistantMessage: string
) {
  // Build a compact transcript of the conversation (text only, no tool results)
  const transcript = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      const text =
        typeof m.content === "string"
          ? m.content
          : (m.content as Array<{ type: string; text?: string }>)
              .filter((b) => b.type === "text" && b.text)
              .map((b) => (b as { text: string }).text)
              .join(" ");
      return `${m.role === "user" ? "User" : "Assistant"}: ${text.slice(0, 400)}`;
    })
    .join("\n");

  if (!transcript.trim()) return;

  const response = await getAnthropic().messages.create({
    model: MODEL,
    max_tokens: 256,
    system: "You summarize conversations in 1-3 sentences, capturing the main topics discussed and any decisions or data points that would be useful context in a future conversation. Be specific and concise.",
    messages: [
      {
        role: "user",
        content: `Summarize this conversation:\n\n${transcript}\n\nAssistant final reply: ${lastAssistantMessage.slice(0, 600)}`,
      },
    ],
  });

  const summaryBlock = response.content.find((b) => b.type === "text");
  const summary = summaryBlock?.type === "text" ? summaryBlock.text : null;
  if (!summary) return;

  await db.from("conversations").update({ summary }).eq("id", conversationId);
}
