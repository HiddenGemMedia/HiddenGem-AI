import type { Tool } from "@anthropic-ai/sdk/resources";
import { sendOpsEmail, searchOpsEmails } from "@/lib/google-ops/gmail";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";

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

export async function executeSendEmail(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  // Autonomous runs never send directly - the email is staged for one-click
  // human approval on the /agents page.
  if (ctx.autonomous) {
    const { data, error } = await getOpsDb()
      .from("ops_approvals")
      .insert({
        action_type: "send_email",
        payload: { to: input.to, subject: input.subject, body: input.body },
        summary: `Email to ${input.to}: ${input.subject}`,
        source: ctx.source ?? "autonomous",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return {
      staged_for_approval: true,
      approval_id: data.id,
      note: "Email staged - it will send once a human approves it on the agents page.",
    };
  }

  if (!input.confirmed) {
    return {
      draft: true,
      to: input.to,
      subject: input.subject,
      body: input.body,
      note: "Draft ready - confirm by saying 'yes, send it'",
    };
  }
  await sendOpsEmail(input.to as string, input.subject as string, input.body as string, ctx.user?.email);
  return { success: true, sent_to: input.to };
}

export async function executeSearchEmails(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const emails = await searchOpsEmails(input.query as string, (input.max_results as number) ?? 10, ctx.user?.email);
  return { emails, count: emails.length };
}
