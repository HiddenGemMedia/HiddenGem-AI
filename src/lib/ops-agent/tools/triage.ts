import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";

export const triageTicketTool: Tool = {
  name: "triage_ticket",
  description:
    "Triage a support ticket or inbound client message. After you read the message and decide how to handle it, call this with your assessment to record the category and priority and (by default) create an internal follow-up task. Use for incoming issues like 'My Google Workspace emails stopped working' — categorize (e.g. DNS/Email), set priority, and create a task for technical review.",
  input_schema: {
    type: "object" as const,
    properties: {
      summary:  { type: "string", description: "One-line summary of the issue" },
      category: { type: "string", description: "e.g. DNS/Email, Billing, Website, Booking, Technical, Onboarding, General" },
      priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
      client:   { type: "string", description: "Client name, if known" },
      assignee: { type: "string", description: "Who should handle it, if known" },
      due_date: { type: "string", description: "YYYY-MM-DD, if there's a deadline" },
      create_task: { type: "boolean", description: "Create an internal ops task (default true)" },
    },
    required: ["summary", "category", "priority"],
  },
};

export async function executeTriageTicket(input: Record<string, unknown>) {
  const summary = String(input.summary ?? "").trim();
  const category = String(input.category ?? "General").trim();
  const priority = String(input.priority ?? "medium");
  const client = input.client ? String(input.client).trim() : null;
  const create = input.create_task !== false;

  const triage = { summary, category, priority, client };
  if (!create) return { triaged: true, task_created: false, ...triage };

  const db = getOpsDb();
  const tags = [category, ...(client ? [client] : []), "ticket"];
  const { data, error } = await db
    .from("ops_tasks")
    .insert({
      title: client ? `[${client}] ${summary}` : summary,
      description: `Triaged ticket\nCategory: ${category}\nPriority: ${priority}${client ? `\nClient: ${client}` : ""}`,
      status: "todo",
      priority,
      assignee: (input.assignee as string) ?? null,
      due_date: (input.due_date as string) ?? null,
      tags,
      created_by: "Jarvis",
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return { triaged: true, task_created: true, ...triage, task: data };
}
