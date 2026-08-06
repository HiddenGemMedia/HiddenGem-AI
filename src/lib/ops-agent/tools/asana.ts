import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { OpsRunContext } from "../agent";
import {
  asanaConfigured,
  asanaFetch,
  asanaError,
  asanaGetAll,
  getWorkspaceGid,
  listActiveProjects,
  listDueTasks,
} from "../asana";

// Full Asana management for Jarvis. Reads run freely; every write follows the
// same discipline as send_email / send_chat_message: interactive runs draft
// first and execute only with confirmed=true, autonomous runs stage the write
// in ops_approvals for one-click human approval (executed by the approvals route).

const NOT_CONFIGURED = {
  configured: false,
  message:
    "Asana isn't connected yet. Add ASANA_ACCESS_TOKEN (a Personal Access Token from Asana → Settings → Apps) to enable Asana tools.",
};

const TASK_FIELDS = "name,notes,due_on,due_at,completed,assignee.name,assignee.email,permalink_url,projects.name";

// ── Browse: projects / sections / users ───────────────────────────────────────

export const asanaBrowseTool: Tool = {
  name: "asana_browse",
  description:
    "Browse the Asana workspace: list projects, the sections of a project, or workspace members. Call this to find the gids other asana tools need.",
  input_schema: {
    type: "object" as const,
    properties: {
      what: { type: "string", enum: ["projects", "sections", "users"] },
      project_id: { type: "string", description: "Project gid - required when what=sections" },
    },
    required: ["what"],
  },
};

export async function executeAsanaBrowse(input: Record<string, unknown>) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  try {
    const what = input.what as string;
    if (what === "projects") {
      const projects = await listActiveProjects();
      return { configured: true, projects, count: projects.length };
    }
    if (what === "sections") {
      if (!input.project_id) return { configured: true, error: "project_id is required for sections." };
      const sections = await asanaGetAll(`/projects/${input.project_id}/sections?opt_fields=name&limit=100`);
      return { configured: true, sections: sections.map((s) => ({ gid: s.gid, name: s.name })) };
    }
    if (what === "users") {
      const ws = await getWorkspaceGid();
      const users = await asanaGetAll(`/workspaces/${ws}/users?opt_fields=name,email&limit=100`);
      return { configured: true, users: users.map((u) => ({ gid: u.gid, name: u.name, email: u.email })) };
    }
    return { configured: true, error: `Unknown what: ${what}` };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}

// ── Read tasks ────────────────────────────────────────────────────────────────

export const asanaTasksTool: Tool = {
  name: "asana_tasks",
  description:
    "Read Asana tasks. Pass task_gid for one task with its comments; project_id for a project's open tasks; assignee (email or 'me') for a person's open tasks; or none of those for every task that is overdue, due today, or due within due_within_days (default 1) across all projects - the same sweep the automated due-ticket alerts use.",
  input_schema: {
    type: "object" as const,
    properties: {
      task_gid: { type: "string", description: "One task, returned with its latest comments" },
      project_id: { type: "string" },
      assignee: { type: "string", description: "Email, user gid, or 'me'" },
      include_completed: { type: "boolean", description: "Default false - open tasks only" },
      due_within_days: { type: "number", description: "For the no-filter due sweep: horizon in days (default 1 = through tomorrow)" },
    },
    required: [],
  },
};

export async function executeAsanaTasks(input: Record<string, unknown>) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  try {
    if (input.task_gid) {
      const task = await asanaFetch(`/tasks/${input.task_gid}?opt_fields=${TASK_FIELDS}`);
      if (!task.ok) return { configured: true, error: asanaError(task) };
      const stories = await asanaFetch(
        `/tasks/${input.task_gid}/stories?opt_fields=type,text,created_by.name,created_at&limit=100`
      );
      const comments = stories.ok
        ? (stories.body?.data ?? [])
            .filter((s: { type?: string }) => s.type === "comment")
            .slice(-10)
            .map((s: { text?: string; created_by?: { name?: string }; created_at?: string }) => ({
              by: s.created_by?.name,
              at: s.created_at,
              text: s.text,
            }))
        : [];
      return { configured: true, task: task.body?.data, comments };
    }

    const completedFilter = input.include_completed ? "" : "&completed_since=now";
    if (input.project_id) {
      const tasks = await asanaGetAll(
        `/projects/${input.project_id}/tasks?opt_fields=${TASK_FIELDS}&limit=100${completedFilter}`
      );
      return { configured: true, tasks, count: tasks.length };
    }
    if (input.assignee) {
      const ws = await getWorkspaceGid();
      const assignee = encodeURIComponent(String(input.assignee));
      const tasks = await asanaGetAll(
        `/tasks?assignee=${assignee}&workspace=${ws}&opt_fields=${TASK_FIELDS}&limit=100${completedFilter}`
      );
      return { configured: true, tasks, count: tasks.length };
    }

    // 0 is a legitimate horizon ("only overdue + due today"), so no falsy default.
    const n = Number(input.due_within_days);
    const daysAhead = Number.isFinite(n) ? Math.max(0, Math.min(30, n)) : 1;
    // The chat surface replies synchronously (~26s cap) - bound the sweep and
    // say so when the result is partial rather than timing out the reply.
    const { tasks: due, truncated } = await listDueTasks(daysAhead, { deadlineMs: 8000 });
    return {
      configured: true,
      truncated: truncated || undefined,
      note: truncated
        ? "Partial result: the sweep hit its time budget before covering every project. Narrow by project_id or assignee for a complete answer."
        : undefined,
      tasks: due.map((t) => ({
        gid: t.gid, name: t.name, kind: t.kind, due: t.dueDate,
        assignee: t.assignee?.name ?? null, assignee_email: t.assignee?.email ?? null,
        url: t.permalink_url,
      })),
      count: due.length,
    };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}

// ── Writes: create / update / comment ─────────────────────────────────────────

/** Stage an autonomous write for approval, or return a draft when unconfirmed. Null = proceed. */
async function gateWrite(
  ctx: OpsRunContext,
  input: Record<string, unknown>,
  actionType: string,
  summary: string
): Promise<Record<string, unknown> | null> {
  if (ctx.autonomous) {
    const { data, error } = await getOpsDb()
      .from("ops_approvals")
      .insert({ action_type: actionType, payload: input, summary, source: ctx.source ?? "autonomous" })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return {
      staged_for_approval: true,
      approval_id: data.id,
      note: "Asana write staged - it will run once a human approves it on the agents page.",
    };
  }
  if (!input.confirmed) {
    return { draft: true, action: actionType, details: { ...input, confirmed: undefined }, note: "Draft ready - confirm to apply." };
  }
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Approval summaries must say WHAT will change - approvers see only this line. */
function describeFields(input: Record<string, unknown>, keys: string[]): string {
  const parts: string[] = [];
  for (const k of keys) {
    const v = input[k];
    if (v === undefined) continue;
    if (v === "") parts.push(`clear ${k}`);
    else parts.push(`${k}: ${String(v).slice(0, 60)}`);
  }
  return parts.join("; ");
}

export const asanaCreateTaskTool: Tool = {
  name: "asana_create_task",
  description:
    "Create a task in Asana. Show the draft and get confirmation before setting confirmed=true. Use asana_browse to find project/section gids and assignee emails.",
  input_schema: {
    type: "object" as const,
    properties: {
      name: { type: "string" },
      notes: { type: "string" },
      project_id: { type: "string", description: "Project gid the task belongs to. Omitted = the task goes to the assignee's My Tasks (defaults to the connected account) instead of a project board" },
      section_id: { type: "string", description: "Optional section gid within the project" },
      assignee: { type: "string", description: "Email or user gid" },
      due_on: { type: "string", description: "YYYY-MM-DD" },
      confirmed: { type: "boolean", description: "Set true only after the user has confirmed" },
    },
    required: ["name"],
  },
};

export async function performAsanaCreate(p: Record<string, unknown>) {
  const data: Record<string, unknown> = { name: p.name, notes: (p.notes as string) ?? "" };
  if (p.project_id) {
    data.projects = [p.project_id];
  } else {
    // Asana requires workspace/parent/projects. A workspace-only task with no
    // assignee is invisible outside search, so default it to the token owner's
    // My Tasks rather than letting it vanish.
    data.workspace = await getWorkspaceGid();
    if (!p.assignee) data.assignee = "me";
  }
  if (p.assignee) data.assignee = p.assignee;
  if (p.due_on) {
    if (!DATE_RE.test(String(p.due_on))) throw new Error("due_on must be YYYY-MM-DD");
    data.due_on = p.due_on;
  }
  const res = await asanaFetch("/tasks", { method: "POST", body: JSON.stringify({ data }) });
  if (!res.ok) throw new Error(asanaError(res));
  const gid = res.body?.data?.gid;
  // The task creation is the atomic unit of success. A failed section move must
  // NOT throw: on the approval-retry path a throw leaves the approval pending,
  // and re-approving would create a duplicate task. Surface it as a warning.
  let sectionMoveError: string | undefined;
  if (p.section_id && gid) {
    const move = await asanaFetch(`/sections/${p.section_id}/addTask`, {
      method: "POST",
      body: JSON.stringify({ data: { task: gid } }),
    });
    if (!move.ok) sectionMoveError = `Task created, but moving it into the section failed: ${asanaError(move)}`;
  }
  return { gid, name: res.body?.data?.name, url: res.body?.data?.permalink_url, section_move_error: sectionMoveError };
}

export async function executeAsanaCreateTask(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.name) return { configured: true, error: "name is required." };
  const details = describeFields(input, ["assignee", "due_on", "project_id", "section_id"]);
  const gated = await gateWrite(
    ctx,
    input,
    "asana_create_task",
    `Asana: create task "${String(input.name).slice(0, 60)}"${details ? ` (${details})` : ""}`
  );
  if (gated) return gated;
  try {
    return { configured: true, created: await performAsanaCreate(input) };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}

export const asanaUpdateTaskTool: Tool = {
  name: "asana_update_task",
  description:
    "Update an Asana task: rename, edit notes, set/change due date, reassign, or mark complete/incomplete. Show what will change and get confirmation before setting confirmed=true.",
  input_schema: {
    type: "object" as const,
    properties: {
      task_gid: { type: "string" },
      name: { type: "string" },
      notes: { type: "string" },
      due_on: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
      assignee: { type: "string", description: "Email or user gid, or empty string to unassign" },
      completed: { type: "boolean" },
      confirmed: { type: "boolean", description: "Set true only after the user has confirmed" },
    },
    required: ["task_gid"],
  },
};

export async function performAsanaUpdate(p: Record<string, unknown>) {
  const data: Record<string, unknown> = {};
  if (p.name !== undefined) data.name = p.name;
  if (p.notes !== undefined) data.notes = p.notes;
  if (p.completed !== undefined) data.completed = p.completed;
  if (p.assignee !== undefined) data.assignee = p.assignee === "" ? null : p.assignee;
  if (p.due_on !== undefined) {
    if (p.due_on !== "" && !DATE_RE.test(String(p.due_on))) throw new Error("due_on must be YYYY-MM-DD");
    data.due_on = p.due_on === "" ? null : p.due_on;
  }
  if (Object.keys(data).length === 0) throw new Error("Nothing to update.");
  const res = await asanaFetch(`/tasks/${p.task_gid}`, { method: "PUT", body: JSON.stringify({ data }) });
  if (!res.ok) throw new Error(asanaError(res));
  const t = res.body?.data;
  return { gid: t?.gid, name: t?.name, completed: t?.completed, due_on: t?.due_on, url: t?.permalink_url };
}

export async function executeAsanaUpdateTask(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.task_gid) return { configured: true, error: "task_gid is required." };
  const changes = describeFields(input, ["name", "notes", "due_on", "assignee", "completed"]);
  const gated = await gateWrite(
    ctx,
    input,
    "asana_update_task",
    `Asana: update task ${input.task_gid}${changes ? ` - ${changes}` : ""}`
  );
  if (gated) return gated;
  try {
    return { configured: true, updated: await performAsanaUpdate(input) };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}

export const asanaCommentTool: Tool = {
  name: "asana_comment",
  description:
    "Add a comment to an Asana task. Show the draft and get confirmation before setting confirmed=true.",
  input_schema: {
    type: "object" as const,
    properties: {
      task_gid: { type: "string" },
      text: { type: "string" },
      confirmed: { type: "boolean", description: "Set true only after the user has confirmed" },
    },
    required: ["task_gid", "text"],
  },
};

export async function performAsanaComment(p: Record<string, unknown>) {
  const res = await asanaFetch(`/tasks/${p.task_gid}/stories`, {
    method: "POST",
    body: JSON.stringify({ data: { text: p.text } }),
  });
  if (!res.ok) throw new Error(asanaError(res));
  return { gid: res.body?.data?.gid };
}

export async function executeAsanaComment(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.task_gid || !input.text) return { configured: true, error: "task_gid and text are required." };
  const gated = await gateWrite(ctx, input, "asana_comment", `Asana: comment on ${input.task_gid}: ${String(input.text).slice(0, 60)}`);
  if (gated) return gated;
  try {
    return { configured: true, comment: await performAsanaComment(input) };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}
