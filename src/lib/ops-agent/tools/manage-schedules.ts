import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";

const SCHEDULES = ["hourly", "daily", "weekdays", "weekly", "manual"];

export const manageSchedulesTool: Tool = {
  name: "manage_schedules",
  description:
    "Create, list, update, enable/disable, or delete your own scheduled tasks (recurring automations you run on a cadence). Use this to set up ongoing monitoring or recurring work - e.g. 'check Client X's lead flow daily until it recovers'. The prompt is what you will be asked to do on each run; write it as a complete instruction to your future self. Set notify=true to email the manager each run's result.",
  input_schema: {
    type: "object" as const,
    properties: {
      action:   { type: "string", enum: ["create", "list", "update", "enable", "disable", "delete"] },
      id:       { type: "string", description: "Scheduled task id - required for update/enable/disable/delete" },
      title:    { type: "string", description: "Short name - required for create" },
      prompt:   { type: "string", description: "Full instruction to run on each execution - required for create" },
      schedule: { type: "string", enum: ["hourly", "daily", "weekdays", "weekly", "manual"], description: "Cadence (default daily)" },
      notify:   { type: "boolean", description: "Email the run result to the current user (default false)" },
      run_hour: { type: "number", description: "UTC hour 0-23 to anchor daily/weekdays runs (e.g. 12 = 8am ET). Omit for rolling." },
    },
    required: ["action"],
  },
};

function validRunHour(v: unknown): number | null {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23 ? (v as number) : null;
}

export async function executeManageSchedules(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const db = getOpsDb();
  const action = input.action as string;
  const userEmail = ctx.user?.email ?? null;
  // Per-user: schedules belong to whoever is talking to Jarvis (or the task
  // owner on autonomous runs); fallback bucket is the platform owner.
  const owner = (userEmail ?? "leshan@hiddengem.media").toLowerCase();

  if (action === "list") {
    const { data, error } = await db
      .from("ops_scheduled_tasks")
      .select("id, title, prompt, schedule, enabled, notify, notify_email, run_hour, last_run_at, last_status")
      .eq("owner_email", owner)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return { schedules: data ?? [], count: data?.length ?? 0 };
  }

  if (action === "create") {
    const title = String(input.title ?? "").trim();
    const prompt = String(input.prompt ?? "").trim();
    if (!title || !prompt) throw new Error("title and prompt are required to create a schedule");
    const schedule = SCHEDULES.includes(input.schedule as string) ? (input.schedule as string) : "daily";
    const { data, error } = await db
      .from("ops_scheduled_tasks")
      .insert({
        title, prompt, schedule,
        enabled: true,
        notify: input.notify === true,
        run_hour: validRunHour(input.run_hour),
        // Results go to whoever asked for the automation (their verified login)
        notify_email: userEmail,
        owner_email: owner,
        created_by: userEmail ?? "Jarvis",
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return { success: true, schedule: data };
  }

  const id = String(input.id ?? "").trim();
  if (!id) throw new Error(`id is required for ${action}`);

  if (action === "update") {
    const patch: Record<string, unknown> = {};
    if (input.title) patch.title = String(input.title).trim();
    if (input.prompt) patch.prompt = String(input.prompt).trim();
    if (SCHEDULES.includes(input.schedule as string)) patch.schedule = input.schedule;
    if (typeof input.notify === "boolean") {
      patch.notify = input.notify;
      if (input.notify && userEmail) patch.notify_email = userEmail;
    }
    if (input.run_hour !== undefined) patch.run_hour = validRunHour(input.run_hour);
    if (!Object.keys(patch).length) throw new Error("nothing to update");
    const { data, error } = await db.from("ops_scheduled_tasks").update(patch).eq("id", id).eq("owner_email", owner).select().single();
    if (error) throw new Error(error.message);
    return { success: true, schedule: data };
  }

  if (action === "enable" || action === "disable") {
    const { data, error } = await db
      .from("ops_scheduled_tasks")
      .update({ enabled: action === "enable" })
      .eq("id", id)
      .eq("owner_email", owner)
      .select()
      .single();
    if (error) throw new Error(error.message);
    return { success: true, schedule: data };
  }

  if (action === "delete") {
    const { error } = await db.from("ops_scheduled_tasks").delete().eq("id", id).eq("owner_email", owner);
    if (error) throw new Error(error.message);
    return { success: true };
  }

  throw new Error(`Unknown action: ${action}`);
}
