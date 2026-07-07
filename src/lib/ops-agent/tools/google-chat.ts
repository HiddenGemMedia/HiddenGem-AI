import type { Tool } from "@anthropic-ai/sdk/resources";
import { listChatSpaces, listChatMessages, sendChatMessage } from "@/lib/google-ops/chat";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";

export const listChatSpacesTool: Tool = {
  name: "list_chat_spaces",
  description: "List the Google Chat spaces (rooms and DMs) the user belongs to. Call this first to get a space ID before reading or sending messages.",
  input_schema: {
    type: "object" as const,
    properties: {
      max_results: { type: "number", description: "Default 50" },
    },
    required: [],
  },
};

export const readChatMessagesTool: Tool = {
  name: "read_chat_messages",
  description: "Read recent messages from a Google Chat space (newest first). Use list_chat_spaces to find the space ID.",
  input_schema: {
    type: "object" as const,
    properties: {
      space: { type: "string", description: "Space ID, e.g. spaces/AAAA1234" },
      max_results: { type: "number", description: "Default 25" },
    },
    required: ["space"],
  },
};

export const sendChatMessageTool: Tool = {
  name: "send_chat_message",
  description: "Send a message to a Google Chat space as the user. Show the draft first and ask for confirmation unless they explicitly say to send immediately.",
  input_schema: {
    type: "object" as const,
    properties: {
      space: { type: "string", description: "Space ID, e.g. spaces/AAAA1234" },
      space_name: { type: "string", description: "Human-readable space name, for the approval summary" },
      text: { type: "string", description: "Plain text message" },
      confirmed: { type: "boolean", description: "Set true only after the user has confirmed sending" },
    },
    required: ["space", "text"],
  },
};

export async function executeListChatSpaces(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const spaces = await listChatSpaces((input.max_results as number) ?? 50, ctx.user?.email);
  return { spaces, count: spaces.length };
}

export async function executeReadChatMessages(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const messages = await listChatMessages(input.space as string, (input.max_results as number) ?? 25, ctx.user?.email);
  return { messages, count: messages.length };
}

export async function executeSendChatMessage(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  // Autonomous runs stage the message for one-click human approval, same as email.
  if (ctx.autonomous) {
    const { data, error } = await getOpsDb()
      .from("ops_approvals")
      .insert({
        action_type: "send_chat_message",
        payload: { space: input.space, text: input.text },
        summary: `Chat to ${input.space_name ?? input.space}: ${(input.text as string).slice(0, 80)}`,
        source: ctx.source ?? "autonomous",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return {
      staged_for_approval: true,
      approval_id: data.id,
      note: "Message staged - it will send once a human approves it on the agents page.",
    };
  }

  if (!input.confirmed) {
    return {
      draft: true,
      space: input.space,
      text: input.text,
      note: "Draft ready - confirm by saying 'yes, send it'",
    };
  }
  await sendChatMessage(input.space as string, input.text as string, ctx.user?.email);
  return { success: true, sent_to: input.space_name ?? input.space };
}
