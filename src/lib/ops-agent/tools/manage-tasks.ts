import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";

// Tasks are per-user. The owner comes from the verified session (chat) or the
// scheduled task's owner (autonomous runs); the platform owner is the fallback
// bucket for legacy callers with no user context.
const FALLBACK_OWNER = "leshan@hiddengem.media";

export const manageTasksTool: Tool = {
  name: "manage_tasks",
  description: "Create, update, complete, list, or delete tasks. Use this to track work assigned to team members or deadlines to manage.",
  input_schema: {
    type: "object" as const,
    properties: {
      action: { type: "string", enum: ["create", "update", "complete", "list", "delete"], description: "Action to perform" },
      id: { type: "string", description: "Task ID - required for update, complete, delete" },
      title: { type: "string", description: "Task title - required for create" },
      description: { type: "string" },
      status: { type: "string", enum: ["todo", "in_progress", "done", "cancelled"] },
      priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
      due_date: { type: "string", description: "YYYY-MM-DD" },
      assignee: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      filter_status: { type: "string", enum: ["todo", "in_progress", "done", "cancelled", "active"], description: "active = todo + in_progress" },
      filter_assignee: { type: "string" },
      filter_due_before: { type: "string", description: "YYYY-MM-DD - only tasks due on or before this date" },
    },
    required: ["action"],
  },
};

export async function executeManageTasks(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const db = getOpsDb();
  const action = input.action as string;
  const owner = (ctx.user?.email ?? FALLBACK_OWNER).toLowerCase();

  if (action === "create") {
    const { data, error } = await db.from("ops_tasks").insert({
      title: input.title as string,
      description: (input.description as string) ?? null,
      status: (input.status as string) ?? "todo",
      priority: (input.priority as string) ?? "medium",
      due_date: (input.due_date as string) ?? null,
      assignee: (input.assignee as string) ?? null,
      tags: (input.tags as string[]) ?? [],
      created_by: "Jarvis",
      owner_email: owner,
    }).select().single();
    if (error) throw new Error(error.message);
    return { success: true, task: data };
  }

  if (action === "update") {
    const updates: Record<string, unknown> = {};
    for (const key of ["title", "description", "status", "priority", "due_date", "assignee", "tags"]) {
      if (input[key] !== undefined) updates[key] = input[key];
    }
    const { data, error } = await db.from("ops_tasks").update(updates).eq("id", input.id as string).eq("owner_email", owner).select().single();
    if (error) throw new Error(error.message);
    return { success: true, task: data };
  }

  if (action === "complete") {
    const { data, error } = await db.from("ops_tasks").update({ status: "done" }).eq("id", input.id as string).eq("owner_email", owner).select().single();
    if (error) throw new Error(error.message);
    return { success: true, task: data };
  }

  if (action === "delete") {
    const { error } = await db.from("ops_tasks").delete().eq("id", input.id as string).eq("owner_email", owner);
    if (error) throw new Error(error.message);
    return { success: true };
  }

  if (action === "list") {
    let query = db.from("ops_tasks").select("*")
      .eq("owner_email", owner)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("priority", { ascending: false });

    const filterStatus = input.filter_status as string | undefined;
    if (filterStatus === "active") query = query.in("status", ["todo", "in_progress"]);
    else if (filterStatus) query = query.eq("status", filterStatus);

    if (input.filter_assignee) query = query.ilike("assignee", `%${input.filter_assignee}%`);
    if (input.filter_due_before) query = query.lte("due_date", input.filter_due_before as string);

    const { data, error } = await query.limit(50);
    if (error) throw new Error(error.message);
    return { tasks: data ?? [], count: data?.length ?? 0 };
  }

  throw new Error(`Unknown action: ${action}`);
}
