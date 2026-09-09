import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { composeComment } from "@/components/capacity/comment-text";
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

// ── Per-requester visibility ──────────────────────────────────────────────────
// The tools run on ONE access token, so the raw API shows everything that
// account can see - including private boards. Jarvis must instead honor Asana's
// own visibility model for WHOEVER is asking (ctx.user): public projects for
// everyone, team-private for that team's members, members-only ("private") for
// project members. Tasks living solely on invisible boards are filtered out,
// and writes to invisible boards are refused. No requester = most restrictive.

const VIS_CACHE_MS = 5 * 60 * 1000;
let _usersByEmail: { at: number; map: Map<string, string> } | null = null;
async function requesterGid(email?: string | null): Promise<string | null> {
  if (!email) return null;
  if (!_usersByEmail || Date.now() - _usersByEmail.at > VIS_CACHE_MS) {
    const ws = await getWorkspaceGid();
    const users = await asanaGetAll(`/workspaces/${ws}/users?opt_fields=email&limit=100`);
    _usersByEmail = {
      at: Date.now(),
      map: new Map(users.filter((u) => u.email).map((u) => [String(u.email).toLowerCase(), String(u.gid)])),
    };
  }
  return _usersByEmail.map.get(email.trim().toLowerCase()) ?? null;
}

const _memberCache = new Map<string, { at: number; gids: Set<string> }>();
/** null = the lookup FAILED (rate limit, timeout). Failures are never cached -
 *  caching an empty set once denied a legitimate board member for 5 minutes
 *  and told him the board was private. Unknown must stay unknown. */
async function memberGids(kind: "project" | "team", gid: string): Promise<Set<string> | null> {
  const key = `${kind}:${gid}`;
  const hit = _memberCache.get(key);
  if (hit && Date.now() - hit.at < VIS_CACHE_MS) return hit.gids;
  let gids: Set<string>;
  try {
    if (kind === "project") {
      const res = await asanaFetch(`/projects/${gid}?opt_fields=members.gid`);
      if (!res.ok) return null;
      gids = new Set(((res.body?.data?.members ?? []) as Array<{ gid: string }>).map((m) => String(m.gid)));
    } else {
      const rows = await asanaGetAll(`/teams/${gid}/users?opt_fields=name&limit=100`);
      gids = new Set(rows.map((u) => String(u.gid)));
    }
  } catch {
    return null;
  }
  _memberCache.set(key, { at: Date.now(), gids });
  return gids;
}

type ProjectVis = { gid: string; privacy: string; teamGid: string | null };

async function projectVisibleTo(p: ProjectVis, reqGid: string | null): Promise<boolean | "unknown"> {
  if (p.privacy === "public_to_workspace" || p.privacy === "public") return true;
  if (!reqGid) return false;
  const set = p.privacy === "private_to_team"
    ? (p.teamGid ? await memberGids("team", p.teamGid) : new Set<string>())
    : await memberGids("project", p.gid);
  if (set === null) return "unknown";
  return set.has(reqGid);
}

/** "forbidden" = the INTEGRATION ACCOUNT cannot reach this project at all
 *  (403/404) - permanent until someone adds that account to the board.
 *  null = transient failure (retry may help). */
async function projectVisById(projectGid: string): Promise<ProjectVis | "forbidden" | null> {
  const res = await asanaFetch(`/projects/${projectGid}?opt_fields=privacy_setting,team.gid`);
  if (res.status === 403 || res.status === 404) return "forbidden";
  if (!res.ok) return null;
  const d = res.body?.data;
  return { gid: projectGid, privacy: String(d?.privacy_setting ?? "public_to_workspace"), teamGid: d?.team?.gid ? String(d.team.gid) : null };
}

/** Whether the requester may see a task, given the projects it belongs to.
 *  Project-less tasks (My Tasks only) are visible ONLY to their assignee. */
async function taskVisibleTo(
  taskProjects: Array<{ gid: string }> | undefined,
  assigneeEmail: string | null | undefined,
  requesterEmail: string | null | undefined,
  visByGid: Map<string, ProjectVis>,
  reqGid: string | null
): Promise<boolean | "unknown"> {
  const projects = taskProjects ?? [];
  if (projects.length === 0) {
    return !!assigneeEmail && !!requesterEmail && assigneeEmail.toLowerCase() === requesterEmail.toLowerCase();
  }
  let sawUnknown = false;
  for (const p of projects) {
    const visRaw = visByGid.get(String(p.gid)) ?? (await projectVisById(String(p.gid)));
    if (visRaw === "forbidden") continue;
    const vis = visRaw;
    if (!vis) { sawUnknown = true; continue; }
    const v = await projectVisibleTo(vis, reqGid);
    if (v === true) return true;
    if (v === "unknown") sawUnknown = true;
  }
  return sawUnknown ? "unknown" : false;
}

const NOT_VISIBLE = { configured: true, error: "That board is private in Asana - only its members can view or change it through me." };
const VIS_UNKNOWN = { configured: true, error: "I could not verify your access to that board just now (Asana API hiccup) - try again in a moment." };
const TOKEN_UNREACHABLE = { configured: true, error: "That board is not shared with the account this integration connects through, so I cannot reach it for ANYONE - retrying will not help. A member of the board must add the integration account to it (ask Leshan which account that is)." };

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

export async function executeAsanaBrowse(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  try {
    const what = input.what as string;
    const reqGid = await requesterGid(ctx.user?.email);
    if (what === "projects") {
      const all = await listActiveProjects();
      const visible: Array<{ gid: string; name: string }> = [];
      let unverified = 0;
      for (const p of all) {
        const v = await projectVisibleTo(p, reqGid);
        if (v === true) visible.push({ gid: p.gid, name: p.name });
        else if (v === "unknown") unverified++;
      }
      return {
        configured: true, projects: visible, count: visible.length,
        note: unverified > 0 ? `${unverified} board(s) could not be verified right now and were hidden - if one you belong to is missing, retry in a moment.` : undefined,
      };
    }
    if (what === "sections") {
      if (!input.project_id) return { configured: true, error: "project_id is required for sections." };
      const vis = await projectVisById(String(input.project_id));
      const vres = vis === "forbidden" ? "forbidden" : vis ? await projectVisibleTo(vis, reqGid) : "unknown";
      if (vres === "forbidden") return TOKEN_UNREACHABLE;
      if (vres === "unknown") return VIS_UNKNOWN;
      if (!vres) return NOT_VISIBLE;
      const sections = await asanaGetAll(`/projects/${input.project_id}/sections?opt_fields=name&limit=100`);
      return { configured: true, sections: sections.map((s) => ({ gid: s.gid, name: s.name })) };
    }
    if (what === "users") {
      const ws = await getWorkspaceGid();
      const users = await asanaGetAll(`/workspaces/${ws}/users?opt_fields=name,email&limit=100`);
      const me = await asanaFetch("/users/me?opt_fields=name,email");
      return {
        configured: true,
        connected_as: me.ok ? { name: me.body?.data?.name, email: me.body?.data?.email, note: "The integration authenticates as this account, but every request is access-checked against the PERSON asking - their board visibility, not this account's." } : undefined,
        users: users.map((u) => ({ gid: u.gid, name: u.name, email: u.email })),
      };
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

export async function executeAsanaTasks(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  try {
    const reqGid = await requesterGid(ctx.user?.email);
    const visByGid = new Map((await listActiveProjects()).map((p) => [p.gid, p]));
    if (input.task_gid) {
      const task = await asanaFetch(`/tasks/${input.task_gid}?opt_fields=${TASK_FIELDS},projects.gid`);
      if (!task.ok) return { configured: true, error: asanaError(task) };
      {
        const tv = await taskVisibleTo(task.body?.data?.projects, task.body?.data?.assignee?.email, ctx.user?.email, visByGid, reqGid);
        if (tv === "unknown") return VIS_UNKNOWN;
        if (!tv) return NOT_VISIBLE;
      }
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
      const vis = visByGid.get(String(input.project_id)) ?? (await projectVisById(String(input.project_id)));
      const vres = vis === "forbidden" ? "forbidden" : vis ? await projectVisibleTo(vis, reqGid) : "unknown";
      if (vres === "forbidden") return TOKEN_UNREACHABLE;
      if (vres === "unknown") return VIS_UNKNOWN;
      if (!vres) return NOT_VISIBLE;
      const tasks = await asanaGetAll(
        `/projects/${input.project_id}/tasks?opt_fields=${TASK_FIELDS}&limit=100${completedFilter}`
      );
      return { configured: true, tasks, count: tasks.length };
    }
    if (input.assignee) {
      const ws = await getWorkspaceGid();
      const assignee = encodeURIComponent(String(input.assignee));
      const raw = await asanaGetAll(
        `/tasks?assignee=${assignee}&workspace=${ws}&opt_fields=${TASK_FIELDS},projects.gid&limit=100${completedFilter}`
      );
      const tasks = [];
      for (const t of raw) {
        if ((await taskVisibleTo(t.projects, t.assignee?.email, ctx.user?.email, visByGid, reqGid)) === true) tasks.push(t);
      }
      const hidden = raw.length - tasks.length;
      return {
        configured: true, tasks, count: tasks.length,
        note: hidden > 0
          ? `${hidden} of ${raw.length} tasks live on boards outside YOUR visibility and were omitted. This is about those tasks' boards only - it says NOTHING about your access to any board you ask about directly; check a specific board with project_id.`
          : undefined,
      };
    }

    // 0 is a legitimate horizon ("only overdue + due today"), so no falsy default.
    const n = Number(input.due_within_days);
    const daysAhead = Number.isFinite(n) ? Math.max(0, Math.min(30, n)) : 1;
    // The chat surface replies synchronously (~26s cap) - bound the sweep and
    // say so when the result is partial rather than timing out the reply.
    const { tasks: swept, truncated } = await listDueTasks(daysAhead, { deadlineMs: 8000 });
    const due = [];
    for (const t of swept) {
      if ((await taskVisibleTo(t.projectGids.map((gid) => ({ gid })), t.assignee?.email, ctx.user?.email, visByGid, reqGid)) === true) due.push(t);
    }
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
      executed: false,
      staged_for_approval: true,
      approval_id: data.id,
      warning: "NOTHING HAS BEEN WRITTEN TO ASANA YET. The action is staged for human approval on the agents page. Do not tell the user it was created or updated.",
    };
  }
  if (!input.confirmed) {
    return {
      executed: false,
      draft: true,
      action: actionType,
      details: { ...input, confirmed: undefined },
      warning: "NOTHING HAS BEEN WRITTEN TO ASANA YET. This is only a draft. Show it to the user, get their approval, then call again with confirmed=true. Never report a draft as created or updated.",
    };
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
  // Read-back verification: the caller gets PROOF the task persisted, fetched
  // fresh - a write that cannot be read back is reported as unverified.
  let verified: Record<string, unknown> | null = null;
  if (gid) {
    const back = await asanaFetch(`/tasks/${gid}?opt_fields=name,permalink_url,due_on,assignee.email,projects.name`);
    if (back.ok) {
      const d = back.body?.data;
      verified = { gid: d?.gid, name: d?.name, url: d?.permalink_url, due_on: d?.due_on, assignee: d?.assignee?.email, boards: (d?.projects ?? []).map((p: { name?: string }) => p.name) };
    }
  }
  return { gid, name: res.body?.data?.name, url: res.body?.data?.permalink_url, section_move_error: sectionMoveError, verified, verification_note: verified ? "Read back from Asana after writing - safe to report as created, quote the url from verified." : "WARNING: could not read the task back after creating - report as UNVERIFIED." };
}

export async function executeAsanaCreateTask(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.name) return { configured: true, error: "name is required." };
  if (input.project_id) {
    const vis = await projectVisById(String(input.project_id));
    const vres = vis === "forbidden" ? "forbidden" : vis ? await projectVisibleTo(vis, await requesterGid(ctx.user?.email)) : "unknown";
    if (vres === "forbidden") return TOKEN_UNREACHABLE;
    if (vres === "unknown") return VIS_UNKNOWN;
    if (!vres) return NOT_VISIBLE;
  } else if (!input.assignee && ctx.user?.email) {
    // No project = the task lands in someone's My Tasks. That someone is the
    // REQUESTER, not the token owner.
    input = { ...input, assignee: ctx.user.email };
  }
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
      add_to_project_id: { type: "string", description: "Move/add the task onto this project board (keeps its other board memberships)" },
      add_to_section_id: { type: "string", description: "Optional section gid within add_to_project_id" },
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
  const moving = !!p.add_to_project_id;
  if (Object.keys(data).length === 0 && !moving) throw new Error("Nothing to update.");
  let t: Record<string, unknown> | undefined;
  if (Object.keys(data).length > 0) {
    const res = await asanaFetch(`/tasks/${p.task_gid}`, { method: "PUT", body: JSON.stringify({ data }) });
    if (!res.ok) throw new Error(asanaError(res));
    t = res.body?.data;
  }
  let movedTo: string | undefined;
  if (moving) {
    const move = await asanaFetch(`/tasks/${p.task_gid}/addProject`, {
      method: "POST",
      body: JSON.stringify({ data: { project: p.add_to_project_id, ...(p.add_to_section_id ? { section: p.add_to_section_id } : {}) } }),
    });
    if (!move.ok) throw new Error(`Move to project failed: ${asanaError(move)}`);
    movedTo = String(p.add_to_project_id);
  }
  const back = await asanaFetch(`/tasks/${p.task_gid}?opt_fields=name,permalink_url,due_on,completed,assignee.email,projects.name`);
  const verified = back.ok ? {
    gid: back.body?.data?.gid, name: back.body?.data?.name, url: back.body?.data?.permalink_url,
    due_on: back.body?.data?.due_on, completed: back.body?.data?.completed,
    assignee: back.body?.data?.assignee?.email, boards: (back.body?.data?.projects ?? []).map((pr: { name?: string }) => pr.name),
  } : null;
  return { gid: (t?.gid as string) ?? p.task_gid, name: t?.name, completed: t?.completed, due_on: t?.due_on, url: t?.permalink_url, moved_to_project: movedTo, verified, verification_note: verified ? "Read back from Asana after writing - quote url/fields from verified." : "WARNING: could not read the task back after updating - report as UNVERIFIED." };
}

export async function executeAsanaUpdateTask(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.task_gid) return { configured: true, error: "task_gid is required." };
  {
    const t = await asanaFetch(`/tasks/${input.task_gid}?opt_fields=projects.gid,assignee.email`);
    {
      const tv = t.ok ? await taskVisibleTo(t.body?.data?.projects, t.body?.data?.assignee?.email, ctx.user?.email, new Map(), await requesterGid(ctx.user?.email)) : true;
      if (tv === "unknown") return VIS_UNKNOWN;
      if (!tv) return NOT_VISIBLE;
    }
  }
  if (input.add_to_project_id) {
    const vis = await projectVisById(String(input.add_to_project_id));
    const vres = vis === "forbidden" ? "forbidden" : vis ? await projectVisibleTo(vis, await requesterGid(ctx.user?.email)) : "unknown";
    if (vres === "forbidden") return TOKEN_UNREACHABLE;
    if (vres === "unknown") return VIS_UNKNOWN;
    if (!vres) return NOT_VISIBLE;
  }
  const changes = describeFields(input, ["name", "notes", "due_on", "assignee", "completed", "add_to_project_id"]);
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

/**
 * The comment as it will read in Asana: "<name>, via HiddenGem AI: <text>".
 *
 * Every Asana write in this platform goes through ONE shared token, so Asana's
 * own author column shows that token's owner whoever actually spoke. A status
 * dictated in Kyle's Jarvis DM would otherwise enter a client's history under
 * that person's name, unmarked. The capacity dashboard settled this on 6 Sep
 * 2026 by writing the author into the text; the chat path did not, and this
 * closes that gap with the SAME words from the same module, so one search for
 * "via HiddenGem AI" still finds every comment needing re-homing when per-person
 * Asana OAuth lands.
 *
 * Idempotent: a text that already carries an attribution is left alone, so a
 * confirmed second call cannot stack two prefixes.
 */
export function attributeComment(text: string, user?: { name?: string; email?: string }): string {
  if (/^[^\n:]{0,80}via HiddenGem AI: /.test(text)) return text;
  const author = (user?.name ?? user?.email ?? "").trim();
  return author ? composeComment(author, text) : `via HiddenGem AI: ${text}`;
}

export async function executeAsanaComment(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  if (!asanaConfigured()) return NOT_CONFIGURED;
  if (!input.task_gid || !input.text) return { configured: true, error: "task_gid and text are required." };
  {
    const t = await asanaFetch(`/tasks/${input.task_gid}?opt_fields=projects.gid,assignee.email`);
    {
      const tv = t.ok ? await taskVisibleTo(t.body?.data?.projects, t.body?.data?.assignee?.email, ctx.user?.email, new Map(), await requesterGid(ctx.user?.email)) : true;
      if (tv === "unknown") return VIS_UNKNOWN;
      if (!tv) return NOT_VISIBLE;
    }
  }
  // Attributed BEFORE the gate, so the draft the person approves and the row
  // staged in ops_approvals both carry exactly the text that will be posted.
  const text = attributeComment(String(input.text), ctx.user);
  const attributed: Record<string, unknown> = { ...input, text };
  const gated = await gateWrite(ctx, attributed, "asana_comment", `Asana: comment on ${input.task_gid}: ${text.slice(0, 60)}`);
  if (gated) return gated;
  try {
    return { configured: true, comment: await performAsanaComment(attributed) };
  } catch (err) {
    return { configured: true, error: err instanceof Error ? err.message : "Asana request failed" };
  }
}
