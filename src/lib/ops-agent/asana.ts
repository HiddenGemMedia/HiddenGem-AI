// Shared Asana API client: used by the ops-agent asana_* tools AND the
// asana-due-alerts cron. Auth is a Personal Access Token in ASANA_ACCESS_TOKEN.
// The token must never appear in logs or error messages - Asana error bodies
// don't echo credentials, and we never serialize our own request headers.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

const BASE = "https://app.asana.com/api/1.0";
const NY_TIMEZONE = "America/New_York";

export type AsanaTask = {
  gid: string;
  name: string;
  due_on: string | null;
  due_at: string | null;
  completed: boolean;
  assignee: { gid?: string; name?: string; email?: string } | null;
  permalink_url?: string;
  notes?: string;
};

export type DueKind = "overdue" | "due_today" | "due_soon";
export type DueTask = AsanaTask & { kind: DueKind; dueDate: string; projectGids: string[] };

export function asanaConfigured(): boolean {
  return !!process.env.ASANA_ACCESS_TOKEN;
}

type AsanaResponse = {
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function asanaFetch(path: string, init?: RequestInit): Promise<AsanaResponse> {
  const token = process.env.ASANA_ACCESS_TOKEN;
  if (!token) {
    return { ok: false, status: 0, body: { errors: [{ message: "ASANA_ACCESS_TOKEN not configured" }] } };
  }
  // 429 = the request was NOT processed, so retrying is safe even for writes.
  // Honor Retry-After (capped) for up to 3 attempts before giving up.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      // A caller's own deadline wins. The capacity board's task-comment route
      // passes NET_TIMEOUT.standard so it can answer before the platform kills
      // it; no other caller passes one, and those calls keep the 20s they had.
      signal: init?.signal ?? AbortSignal.timeout(20000),
    });
    // A caller that brought its own deadline gets the 429 back instead of a
    // sleep it cannot interrupt: Retry-After can be a minute, which is longer
    // than the route that asked has to live, and a 429 means Asana did not
    // process the request, so the caller can say "try again" truthfully.
    if (res.status === 429 && attempt < 3 && !init?.signal) {
      const retryAfter = Number(res.headers.get("Retry-After")) || 5;
      await sleep(Math.min(retryAfter, 60) * 1000);
      continue;
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // An unreadable SUCCESS body must not pass as an empty page - a sweep
      // would silently treat it as "no tasks". Unreadable error bodies are fine.
      if (res.ok) {
        return { ok: false, status: res.status, body: { errors: [{ message: "Asana returned an unreadable response body" }] } };
      }
    }
    return { ok: res.ok, status: res.status, body };
  }
}

/** Human-readable error out of an Asana response (never includes credentials). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function asanaError(res: AsanaResponse): string {
  const msgs = (res.body?.errors as Array<{ message?: string }> | undefined)
    ?.map((e) => e.message)
    .filter(Boolean);
  return msgs?.length ? msgs.join("; ") : `Asana request failed (HTTP ${res.status})`;
}

let _workspaceGid: string | null = null;
export async function getWorkspaceGid(): Promise<string> {
  if (process.env.ASANA_WORKSPACE_ID) return process.env.ASANA_WORKSPACE_ID;
  if (_workspaceGid) return _workspaceGid;
  const res = await asanaFetch("/users/me?opt_fields=workspaces.name");
  if (!res.ok) throw new Error(asanaError(res));
  const ws = res.body?.data?.workspaces?.[0]?.gid;
  if (!ws) throw new Error("No Asana workspace visible to this token");
  _workspaceGid = String(ws);
  return _workspaceGid;
}

/** GET a collection, following offset pagination. `path` must already contain a query string. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function asanaGetAll(path: string, maxPages = 20): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  let offset: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const url = offset ? `${path}&offset=${encodeURIComponent(offset)}` : path;
    const res = await asanaFetch(url);
    if (!res.ok) throw new Error(asanaError(res));
    out.push(...(res.body?.data ?? []));
    offset = res.body?.next_page?.offset;
    if (!offset) break;
  }
  if (offset) console.warn(`[asana] pagination truncated at ${maxPages} pages: ${path.split("?")[0]}`);
  return out;
}

export type AsanaProjectMeta = {
  gid: string;
  name: string;
  /** "public_to_workspace" | "public" | "private_to_team" | "private" */
  privacy: string;
  teamGid: string | null;
};

export async function listActiveProjects(): Promise<AsanaProjectMeta[]> {
  const ws = await getWorkspaceGid();
  const rows = await asanaGetAll(`/workspaces/${ws}/projects?archived=false&opt_fields=name,privacy_setting,team.gid&limit=100`);
  return rows.map((p) => ({
    gid: String(p.gid),
    name: String(p.name ?? ""),
    privacy: String(p.privacy_setting ?? "public_to_workspace"),
    teamGid: p.team?.gid ? String(p.team.gid) : null,
  }));
}

/** Today's date (YYYY-MM-DD) in America/New_York - due dates are compared in the team's timezone. */
export function nyToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: NY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** The NY calendar date of an ISO timestamp, or null if unparseable. */
export function nyDateOf(iso: string): string | null {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return nyToday(d);
}

/** Add days to a YYYY-MM-DD string (DST-safe: math happens at UTC noon). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Classify a due date against today. Pure - unit-testable.
 * horizon is the last date still considered "due_soon" (e.g. tomorrow).
 */
export function classifyDue(dueDate: string, today: string, horizon: string): DueKind | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "due_today";
  if (dueDate <= horizon) return "due_soon";
  return null;
}

export type QuietTask = AsanaTask & {
  /** Whole days since the task was last modified (comments bump modified_at). */
  quietDays: number;
  /** Carries a tag containing "waiting" (e.g. "Waiting on 3rd Party"). */
  waitingTag: boolean;
  dueDate: string | null;
  projectGids: string[];
};

/**
 * Sweep for tasks that have gone QUIET: incomplete, assigned to one of
 * `assigneeEmails`, relevant (overdue, due within `dueHorizonDays`, or tagged
 * waiting-on-3rd-party), and untouched for `quietDays`+ days. Feeds the
 * update-nudge system so AMs stop hand-chasing statuses. Private boards are
 * excluded (results post to a shared space).
 */
export async function listQuietTasks(opts: {
  assigneeEmails: string[];
  quietDays?: number;
  dueHorizonDays?: number;
  now?: Date;
}): Promise<{ tasks: QuietTask[]; truncated: boolean }> {
  const now = opts.now ?? new Date();
  const quietThreshold = opts.quietDays ?? 5;
  const today = nyToday(now);
  const horizon = addDays(today, opts.dueHorizonDays ?? 14);
  const emails = new Set(opts.assigneeEmails.map((e) => e.toLowerCase()));
  if (emails.size === 0) return { tasks: [], truncated: false };

  const projects = (await listActiveProjects()).filter((p) => p.privacy !== "private");
  const seen = new Map<string, QuietTask>();
  let truncated = false;
  const fields = "name,due_on,due_at,completed,assignee.name,assignee.email,permalink_url,modified_at,tags.name";
  const CONCURRENCY = 6;
  for (let i = 0; i < projects.length; i += CONCURRENCY) {
    const batchProjects = projects.slice(i, i + CONCURRENCY);
    let batches: unknown[][];
    try {
      batches = await Promise.all(
        batchProjects.map((p) => asanaGetAll(`/projects/${p.gid}/tasks?completed_since=now&opt_fields=${fields}&limit=100`))
      );
    } catch {
      truncated = true; // a failed page must read as "incomplete sweep", never "all caught up"
      continue;
    }
    batches.forEach((tasks, bi) => {
      const projectGid = batchProjects[bi].gid;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const t of tasks as any[]) {
        const existing = seen.get(String(t.gid));
        if (existing) { existing.projectGids.push(projectGid); continue; }
        if (t.completed) continue;
        const email = t.assignee?.email?.toLowerCase();
        if (!email || !emails.has(email)) continue;
        const waitingTag = ((t.tags ?? []) as Array<{ name?: string }>).some((tag) => /waiting/i.test(tag?.name ?? ""));
        const dueDate: string | null = t.due_on ?? (t.due_at ? nyDateOf(String(t.due_at)) : null);
        const relevant = waitingTag || (dueDate !== null && dueDate <= horizon);
        if (!relevant) continue;
        const modified = t.modified_at ? new Date(String(t.modified_at)).getTime() : NaN;
        const quietDays = Number.isFinite(modified) ? Math.floor((now.getTime() - modified) / 86400000) : 0;
        if (quietDays < quietThreshold) continue;
        seen.set(String(t.gid), { ...(t as AsanaTask), gid: String(t.gid), quietDays, waitingTag, dueDate, projectGids: [projectGid] });
      }
    });
  }
  // Most chase-worthy first: waiting-on-3rd-party, then quietest
  const tasks = [...seen.values()].sort((a, b) =>
    Number(b.waitingTag) - Number(a.waitingTag) || b.quietDays - a.quietDays
  );
  return { tasks, truncated };
}

/**
 * Sweep every active project for incomplete tasks that are overdue, due today,
 * or due within `daysAhead` days (NY time). Multi-homed tasks are deduped by gid.
 * Projects are fetched with bounded concurrency - the sequential version took
 * 76s on the real workspace, past any scheduled-function limit.
 *
 * overdueLookbackDays: ignore tasks that went overdue further back than this
 * (the alert cron passes 14 so months-old backlog doesn't page the team; the
 * asana_tasks tool omits it and sees everything).
 *
 * deadlineMs: stop fetching more projects after this many ms and return what
 * was collected with truncated=true - the interactive chat surface replies
 * synchronously and cannot wait for a full sweep.
 */
export async function listDueTasks(
  daysAhead = 1,
  opts: { overdueLookbackDays?: number; deadlineMs?: number; now?: Date } = {}
): Promise<{ tasks: DueTask[]; truncated: boolean }> {
  const startedAt = Date.now();
  const today = nyToday(opts.now ?? new Date());
  const horizon = addDays(today, daysAhead);
  const oldestOverdue =
    opts.overdueLookbackDays !== undefined ? addDays(today, -Math.abs(opts.overdueLookbackDays)) : null;
  // Members-only ("private") boards never enter the sweep: its results feed
  // alerts posted to a shared space and chat answers to any teammate.
  const projects = (await listActiveProjects()).filter((p) => p.privacy !== "private");

  let truncated = false;
  const seen = new Map<string, DueTask>();
  const fields = "name,due_on,due_at,completed,assignee.name,assignee.email,permalink_url";
  const CONCURRENCY = 6;
  for (let i = 0; i < projects.length; i += CONCURRENCY) {
    if (opts.deadlineMs !== undefined && Date.now() - startedAt > opts.deadlineMs) {
      truncated = true;
      break;
    }
    const batches = await Promise.all(
      projects.slice(i, i + CONCURRENCY).map((project) =>
        asanaGetAll(`/projects/${project.gid}/tasks?completed_since=now&opt_fields=${fields}&limit=100`)
      )
    );
    const batchProjects = projects.slice(i, i + CONCURRENCY);
    batches.forEach((tasks, bi) => {
      const projectGid = batchProjects[bi].gid;
      for (const t of tasks) {
        const existing = seen.get(String(t.gid));
        if (existing) { existing.projectGids.push(projectGid); continue; } // multi-homed
        if (t.completed) continue;
        const dueDate: string | null = t.due_on ?? (t.due_at ? nyDateOf(String(t.due_at)) : null);
        if (!dueDate) continue;
        const kind = classifyDue(dueDate, today, horizon);
        if (!kind) continue;
        if (kind === "overdue" && oldestOverdue && dueDate < oldestOverdue) continue;
        seen.set(String(t.gid), { ...(t as AsanaTask), gid: String(t.gid), kind, dueDate, projectGids: [projectGid] });
      }
    });
  }
  // Most urgent first: overdue (oldest first), then due today, then due soon
  const order: Record<DueKind, number> = { overdue: 0, due_today: 1, due_soon: 2 };
  const tasks = [...seen.values()].sort(
    (a, b) => order[a.kind] - order[b.kind] || a.dueDate.localeCompare(b.dueDate)
  );
  return { tasks, truncated };
}
