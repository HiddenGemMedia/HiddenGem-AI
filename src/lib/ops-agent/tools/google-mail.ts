import type { Tool } from "@anthropic-ai/sdk/resources";
import { sendOpsEmail, searchOpsEmails } from "@/lib/google-ops/gmail";

export const sendEmailTool: Tool = {
  name: "send_email",
  description: "Draft and send an email via Gmail. Show the draft first and ask for user confirmation unless they explicitly say to send immediately.",
  input_schema: {
    type: "object" as const,
    properties: {
      to: { type: "string", description: "Recipient email address" },
      subject: { type: "string" },
      body: { type: "string", description: "Plain text email body" },
      confirmed: { type: "boolean", description: "Set true only after user has confirmed sending" },
    },
    required: ["to", "subject", "body"],
  },
};

export const searchEmailsTool: Tool = {
  name: "search_emails",
  description: "Search Gmail inbox. Use Gmail search syntax, e.g. 'from:john@example.com subject:invoice'.",
  input_schema: {
    type: "object" as const,
    properties: {
      query: { type: "string" },
      max_results: { type: "number", description: "Default 10" },
    },
    required: ["query"],
  },
};

export async function executeSendEmail(input: Record<string, unknown>) {
  if (!input.confirmed) {
    return {
      draft: true,
      to: input.to,
      subject: input.subject,
      body: input.body,
      note: "Draft ready - confirm by saying 'yes, send it'",
    };
  }
  await sendOpsEmail(input.to as string, input.subject as string, input.body as string);
  return { success: true, sent_to: input.to };
}

export async function executeSearchEmails(input: Record<string, unknown>) {
  const emails = await searchOpsEmails(input.query as string, (input.max_results as number) ?? 10);
  return { emails, count: emails.length };
}
