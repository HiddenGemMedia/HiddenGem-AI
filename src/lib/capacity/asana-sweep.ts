// Capacity: the 30-minute Asana sweep (PLAN 8a).
//
// Nothing the capacity page renders may wait on Asana. This module is the only
// thing that talks to Asana for capacity, and it runs on a schedule in a
// background function.
//
// WHO ACTUALLY READS WHAT THIS WRITES, because the answer is not "the page" and
// saying so was hiding a live gap (re-grepped 13 Aug, after the entry for
// capacity_tasks below went stale and was briefly WRONG in this comment):
//
//   capacity_person_weeks, capacity_client_weeks - /capacity, via
//     src/components/capacity/read.ts. The weekly history. This is the page.
//   capacity_sweeps - read.ts too, for the truncation banner.
//   capacity_person_load - ONE reader, listUnregisteredAssignees at
//     people.ts:556, the admin registry screen, and its select list does not
//     include the `truncated` column this file works to keep honest.
//   capacity_tasks - A LIVE READER, and this comment used to say there was none.
//     loadBoards at client-map.ts:321 selects project_gids and project_names off
//     it; buildReview calls that at client-map.ts:681; the admin API at
//     src/app/api/v1/admin/capacity-client-map/route.ts:37 and :82 calls
//     buildReview; CapacityClientMapSection renders the result. Three figures on
//     that screen move when these rows move - `boardsSeen`, `unresolvedOpenTasks`
//     and the order of `needsAHuman`, which is sorted by the open work riding on
//     each unmapped board - and client-map.ts:690 warns in words that a partial
//     mirror understates the load on every board.
//
// SO THE TABLE STAYS. The earlier version of this comment reasoned from "no
// reader" to "the honest move is to delete capacity_tasks and its writer", and
// acting on that would have removed the input to the client-to-board mapping
// screen, which is what decides whose book a board's work lands in - so it would
// have understated load on the page as well, which is the one direction PLAN 8c
// forbids. A reader inventory in a comment is a measurement with a date on it,
// not a standing fact: re-grep before reasoning from it.
//
// The retention and deletion rules below therefore protect BOTH a rendered
// figure (the mapping screen's queue and its open-task counts) and the mirror
// the per-person drill-down in PLAN 8d will read.
//
// NOTE: relative imports only - this file is bundled into a Netlify background
// function by esbuild, which has no tsconfig path alias config. An "@/" import
// here resolves at typecheck time and fails at runtime IN PRODUCTION ONLY.
//
// Two invariants, both from the plan, both load-bearing:
//
//  1. A partial sweep must NEVER render as a healthy team (8a). Every failure
//     mode - a failed project fetch, a truncated pagination, a blown deadline,
//     a missing token - sets `truncated` and that flag is stored on every row
//     the page reads, so the UI cannot miss it.
//  2. When two sources disagree, err toward showing MORE load, never less (8c).
//     That is why a truncated sweep does not delete the task rows it failed to
//     re-confirm: dropping them would quietly shrink somebody's late count.

import type { SupabaseClient } from "@supabase/supabase-js";
import { asanaFetch, asanaError, asanaConfigured, listActiveProjects, nyToday, nyDateOf, addDays } from "../ops-agent/asana";
import { effectiveDueDate, isLate } from "./lateness";
import { buildPeopleResolver, isResolved, type CapacityPerson } from "./people";
import type {
  BuildSnapshotInput,
  SweptClient as SnapshotClient,
  SweptPerson as SnapshotPerson,
  SweptTask as SnapshotTask,
} from "./snapshot";

/**
 * "Estimated time", a workspace-global native Asana custom field (PLAN 8b).
 * Verified live against this workspace: name "Estimated time", type number,
 * precision 0, is_global_to_workspace true. Values are plain integer MINUTES.
 */
export const ESTIMATED_TIME_FIELD_GID = "1208718077621889";

/** The "Team" enum already on these tasks (carries "AM"); stored for the web-team rollout in PLAN 9. */
const TEAM_FIELD_NAME = "team";

/**
 * Task fields the sweep reads. Everything the fleet view, the person view and
 * the client drill-down need, fetched once. Adding a field here costs response
 * size, never extra requests, so the sweep reads slightly wide on purpose: a
 * field we forgot costs a whole re-sweep of the workspace.
 */
export const TASK_OPT_FIELDS = [
  "name",
  "completed",
  "due_on",
  "due_at",
  "created_at",
  "modified_at",
  "assignee.gid",
  "assignee.name",
  "assignee.email",
  "permalink_url",
  "custom_fields.gid",
  "custom_fields.name",
  "custom_fields.number_value",
  "custom_fields.enum_value.name",
].join(",");

/** Asana requests in flight at once. 6 matches the existing ops-agent sweeps. */
const CONCURRENCY = 6;

/**
 * Requests per minute the sweep will not exceed.
 *
 * Asana's ceiling is per MINUTE per token. The plan's cost note reasons from a
 * DAILY average of 7.4 calls a minute, which is not the thing a per-minute
 * limiter measures: a sweep fires its whole burst inside 15 seconds, so the
 * instantaneous rate is what counts and it is ~130x the daily average. On the
 * plan's own numbers that burst would breach a 150/min ceiling.
 *
 * MEASURED on this workspace, 13 Aug: a full sweep issued 229 requests in
 * 14.2s - an instantaneous 965/min - with no 429 backoff (had one fired, the
 * shared client's Retry-After sleep would have added 5s+ and the wall time
 * would show it). A 150/min ceiling would have throttled at request 151, about
 * 9s in. So the free-tier ceiling is ruled out for this token by measurement.
 *
 * 600 is therefore a guard rail rather than a brake: at 222 projects the pacer
 * never engages, and it only starts shaping traffic if the workspace roughly
 * triples, which is exactly when an unpaced burst would become a real risk.
 * The shared client's 429 handling (Retry-After, capped 60s, 3 attempts) stays
 * the backstop underneath it. Override with CAPACITY_SWEEP_RPM; 0 disables.
 */
export const FALLBACK_RPM = 600;

/**
 * Read CAPACITY_SWEEP_RPM into a rate the pacer can actually use.
 *
 * The docstring above invites an operator to set this variable, so a typo is a
 * reachable input, and the unguarded `Number(...)` it replaces turned one into
 * the worst failure this cron has: `CAPACITY_SWEEP_RPM=6oo` gave NaN, `NaN <= 0`
 * is false so pacing was not disabled, `0 < NaN` is false so the bucket never
 * granted, and the FIRST take() - which happens before the first Asana call -
 * span for ever on a 1ms timer. Zero requests, no ledger row at all because
 * persistSweep is downstream, no throw for the handler's catch to record, and
 * the run killed silently at the 900s cap. The previous ledger row stays
 * 'succeeded', so nothing anywhere says the sweep stopped running.
 *
 * A bad value therefore falls back to the default and says so, rather than
 * throwing: a typo in an optional tuning variable must not take the sweep down,
 * and 600 is a guard rail the workspace does not reach anyway. Only a value that
 * parses is honoured, and `0` (or any non-positive number) still disables.
 */
export function resolveRpm(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return FALLBACK_RPM;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    console.error(
      `[capacity-sweep] CAPACITY_SWEEP_RPM="${raw}" is not a number - pacing at ${FALLBACK_RPM}/min instead`
    );
    return FALLBACK_RPM;
  }
  return n > 0 ? n : 0;
}

const DEFAULT_RPM = resolveRpm(process.env.CAPACITY_SWEEP_RPM);

/** Stop fetching projects after this long and return what we have, truncated. */
const DEFAULT_DEADLINE_MS = 240_000;

/** Pages of 100 tasks per project before we call the project truncated. */
const MAX_PAGES_PER_PROJECT = 20;

/**
 * How far the active-project count may fall between two runs before the sweep
 * calls the drop suspect instead of accepting it.
 *
 * The failure this exists for is silent by construction: remove the sweep's PAT
 * from 40 boards and `listActiveProjects` simply returns 182 instead of 222,
 * with zero failures, zero truncation reasons and `truncated` false. Nothing in
 * the run is an error, so nothing in the run says anything.
 *
 * The line is drawn at the larger of 3 boards and 2% of the previous count,
 * because the two ways a board leaves the list have different shapes. A human
 * archiving finished client work does it one board at a time, and doing six of
 * them inside one 30-minute window is not a working day. A permission change, a
 * team move, or `asanaGetAll` hitting its page cap removes them in a block. At
 * this workspace's 222 the tolerance is 5, so archiving five boards between two
 * runs is silent and losing sight of six is not.
 */
const PROJECT_SHRINK_FLOOR = 3;
const PROJECT_SHRINK_SHARE = 0.02;

/**
 * A stored task nobody has re-confirmed in this long is dropped even when the
 * board it sits on was never re-read.
 *
 * This is the backstop for the retention rule below, which is otherwise
 * unbounded: a board that is archived in Asana never appears in another sweep,
 * so its tasks would be retained for ever and every person who worked it would
 * carry that load permanently. Seven days is 336 sweeps, each one of which
 * records the retention in the ledger in words, so an access loss has been
 * visible for a week before this fires - and an archived board's leftovers
 * clear themselves without anybody being asked to run a DELETE by hand.
 */
const TASK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type SweptTask = {
  gid: string;
  name: string;
  assigneeGid: string | null;
  assigneeEmail: string | null;
  assigneeName: string | null;
  /** YYYY-MM-DD in America/New_York, or null when the task carries no due date. */
  dueDate: string | null;
  kind: "overdue" | "due_today" | "due_soon" | "due_later" | "no_due_date";
  /**
   * The first due date the platform ever saw on this task, from the ledger
   * capacity_task_due_dates (migration 00097), or null until rememberDueDates has
   * asked it. mapAsanaTask cannot know it: it has no database.
   */
  firstDueDate: string | null;
  /**
   * The board's lateness, per src/lib/capacity/lateness.ts: due before the Monday of
   * the capture week, by the earlier of firstDueDate and dueDate, and still open.
   * Distinct from kind === "overdue", which is the calendar bucket against the
   * capture day. mapAsanaTask sets it from dueDate alone; rememberDueDates refines
   * it once the ledger has answered.
   */
  late: boolean;
  createdAt: string | null;
  modifiedAt: string | null;
  permalinkUrl: string | null;
  projectGids: string[];
  projectNames: string[];
  /** Every project this task sits on is private to its members. Drives display policy downstream. */
  privateOnly: boolean;
  /** "Estimated time" in minutes, or null when nobody has filled it in. */
  estimatedMinutes: number | null;
  /** The "Team" enum value ("AM", ...), or null. */
  team: string | null;
};

export type PersonLoad = {
  /** Lowercased Asana account email. The join key. NEVER the display name (PLAN 7). */
  assigneeEmail: string | null;
  assigneeName: string | null;
  assigneeGid: string | null;
  openTasks: number;
  overdue: number;
  dueToday: number;
  dueSoon: number;
  dueLater: number;
  noDueDate: number;
  /** overdue / openTasks, 0 when there is no open work. */
  overdueShare: number;
  /** share of open tasks carrying a due date at all */
  dueDateCoverage: number;
  withEstimate: number;
  /** share of open tasks whose "Estimated time" is not null - the PLAN 8b gate input. */
  estimateCoverage: number;
  estimatedMinutes: number;
  oldestOverdueDate: string | null;
  projectGids: string[];
};

export type SweepResult = {
  sweepId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** True if ANY part of the picture is incomplete. Never rendered as healthy. */
  truncated: boolean;
  /** Human-readable reasons, for the UI and the logs. Empty when complete. */
  truncationReasons: string[];
  projectsTotal: number;
  projectsSwept: number;
  projectsFailed: number;
  /** Projects whose task list hit MAX_PAGES_PER_PROJECT. */
  projectsPaginationTruncated: number;
  /**
   * The gids of the projects this run read IN FULL - fetched without error and
   * without hitting the page cap. Not a statistic: it is the pruning authority.
   *
   * `projectsSwept` is a count and a count cannot answer the only question the
   * writer has to ask, which is "did we re-read the board this stored task sits
   * on". Without the identities, the writer's alternative is to prune everything
   * the run did not return, and a board that quietly leaves the token's view -
   * an access change, a page cap in listActiveProjects, a workspace move - is
   * indistinguishable from a board whose work got finished. That is the
   * understate-load direction PLAN 8c forbids, and no count can tell them apart.
   */
  sweptProjectGids: string[];
  asanaCalls: number;
  tasks: SweptTask[];
  people: PersonLoad[];
  /** Open tasks with no assignee. Counted, never silently dropped. */
  unassignedTasks: number;
  openTasks: number;
  tasksWithEstimate: number;
  /** Workspace-wide estimate coverage over ALL open tasks. */
  estimateCoverage: number;
  /**
   * The same coverage over ASSIGNED open tasks only, and the number the PLAN 8b
   * 95% gate should almost certainly watch.
   *
   * Measured on this workspace 13 Aug: 917 of 1565 open tasks carry no
   * assignee, and 659 of those sit in one recurring board ("Daily Check-Ins").
   * Unassigned work is nobody's week, but leaving it in the denominator drags
   * coverage from 23.3% to 11.3% and makes a 95% gate unreachable by
   * construction. Both figures are stored; the gate's owner picks. Whichever is
   * chosen, it is a real measurement rather than a manufactured one, which is
   * what 8b requires.
   */
  assignedOpenTasks: number;
  assignedWithEstimate: number;
  assignedEstimateCoverage: number;
  /** When "Estimated time" was READ. Estimates go stale, not missing (PLAN 8b). */
  estimateReadAt: string;
  today: string;
  /** The last day still "due soon" (today + soonDays), so a re-judged task can be
   *  re-bucketed by the same horizon the sweep used. See rememberDueDates. */
  soonHorizon: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Token bucket over a rolling 60s window. Keeps the sweep's burst under a
 * per-minute API ceiling instead of relying on 429s to discover it.
 */
export class Pacer {
  private stamps: number[] = [];
  constructor(private readonly rpm: number) {}
  async take(): Promise<void> {
    // NOT `this.rpm <= 0`. Every comparison against NaN is false, so that form
    // declined to disable pacing AND declined to grant a token, and the loop
    // below spun on sleep(NaN) for ever. Written as `not greater than zero`, a
    // rate that is not a usable positive number disables pacing, which is the
    // only reading that cannot hang the sweep before its first request.
    if (!(this.rpm > 0)) return;
    for (;;) {
      const cutoff = Date.now() - 60_000;
      this.stamps = this.stamps.filter((t) => t > cutoff);
      if (this.stamps.length < this.rpm) {
        this.stamps.push(Date.now());
        return;
      }
      // stamps[0] is always defined here: reaching this line means
      // `length < rpm` was false with rpm > 0, so length >= 1. That is what
      // keeps the sleep finite, and it is why the guard above has to be the
      // NaN-safe form rather than a second clause in this condition. A first
      // attempt at this fix added "an empty window always grants" here instead,
      // which looked safer and was worse: a NaN rate then took its first token
      // immediately and slept 60s for every one after it, so the sweep did not
      // hang, it crawled - 229 requests at one a minute, killed at the 900s cap,
      // still silent. The mutation test caught that; the shape of the code did
      // not.
      await sleep(Math.max(50, this.stamps[0] - cutoff));
    }
  }
}

/** Classify a due date into the buckets the fleet view renders. */
export function classifyTaskDue(
  dueDate: string | null,
  today: string,
  soonHorizon: string
): SweptTask["kind"] {
  if (!dueDate) return "no_due_date";
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "due_today";
  if (dueDate <= soonHorizon) return "due_soon";
  return "due_later";
}

/** Pull "Estimated time" (minutes) off a task's custom fields. */
export function readEstimatedMinutes(customFields: unknown): number | null {
  if (!Array.isArray(customFields)) return null;
  for (const f of customFields) {
    if (f && String((f as { gid?: unknown }).gid) === ESTIMATED_TIME_FIELD_GID) {
      const v = (f as { number_value?: unknown }).number_value;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    }
  }
  return null;
}

function readTeam(customFields: unknown): string | null {
  if (!Array.isArray(customFields)) return null;
  for (const f of customFields) {
    const name = String((f as { name?: unknown })?.name ?? "").toLowerCase();
    if (name === TEAM_FIELD_NAME) {
      const v = (f as { enum_value?: { name?: unknown } }).enum_value?.name;
      return v ? String(v) : null;
    }
  }
  return null;
}

/**
 * One project's open tasks, paginated. Unlike the shared asanaGetAll, this
 * REPORTS pagination truncation instead of warning to a log nobody reads: a
 * project we only half-read has to reach the UI as an incomplete picture.
 */
async function fetchProjectTasks(
  projectGid: string,
  pacer: Pacer,
  onCall: () => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ tasks: any[]; truncated: boolean }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  let offset: string | undefined;
  const base = `/projects/${projectGid}/tasks?completed_since=now&opt_fields=${TASK_OPT_FIELDS}&limit=100`;
  for (let page = 0; page < MAX_PAGES_PER_PROJECT; page++) {
    await pacer.take();
    onCall();
    const res = await asanaFetch(offset ? `${base}&offset=${encodeURIComponent(offset)}` : base);
    if (!res.ok) throw new Error(asanaError(res));
    out.push(...(res.body?.data ?? []));
    offset = res.body?.next_page?.offset;
    if (!offset) break;
  }
  return { tasks: out, truncated: !!offset };
}

/**
 * One raw Asana task object into the shape the rest of this file uses. Returns null
 * for a completed task, which is not load.
 *
 * EXTRACTED FROM THE SWEEP LOOP SO IT CAN BE TESTED WITHOUT A NETWORK. It used to be
 * inline, which meant the only way to exercise the parse - the `due_at` fallback, the
 * email lowercasing, the custom-field reads - was to run a live sweep against 222
 * boards. scripts/capacity-e2e.ts now drives this with fixture Asana JSON, so the
 * end-to-end proof runs the real parser rather than a second copy of it that agrees
 * with itself.
 */
export function mapAsanaTask(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  project: { gid: string; name?: string | null; privacy?: string | null },
  today: string,
  soonHorizon: string
): SweptTask | null {
  if (t?.completed) return null;
  const dueDate: string | null = t.due_on ?? (t.due_at ? nyDateOf(String(t.due_at)) : null);
  const email = t.assignee?.email ? String(t.assignee.email).toLowerCase() : null;
  return {
    gid: String(t.gid),
    name: String(t.name ?? ""),
    assigneeGid: t.assignee?.gid ? String(t.assignee.gid) : null,
    assigneeEmail: email,
    assigneeName: t.assignee?.name ? String(t.assignee.name) : null,
    dueDate,
    kind: classifyTaskDue(dueDate, today, soonHorizon),
    // Judged by the current date alone here; rememberDueDates re-judges against the
    // first date seen once the ledger has answered. Same rule either way.
    firstDueDate: null,
    late: isLate(dueDate, today),
    createdAt: t.created_at ? String(t.created_at) : null,
    modifiedAt: t.modified_at ? String(t.modified_at) : null,
    permalinkUrl: t.permalink_url ? String(t.permalink_url) : null,
    projectGids: [project.gid],
    projectNames: [String(project.name ?? "")],
    privateOnly: project.privacy === "private",
    estimatedMinutes: readEstimatedMinutes(t.custom_fields),
    team: readTeam(t.custom_fields),
  };
}

export type SweepOptions = {
  /** Wall-clock budget before the sweep gives up and reports truncated. */
  deadlineMs?: number;
  /** Requests per minute ceiling; 0 disables pacing. */
  rpm?: number;
  /** Days ahead still counted as "due soon". */
  soonDays?: number;
  now?: Date;
  /** Only sweep these project gids. Used by tests, never by the cron. */
  onlyProjectGids?: string[];
  /**
   * Identity of this run. The caller supplies it so that a run which dies
   * mid-write updates the SAME ledger row to "failed" instead of inserting a
   * second row: two rows per run makes "what is the latest sweep" ambiguous,
   * and the ambiguous answer is the one that renders stale data as current.
   */
  sweepId?: string;
};

/**
 * Sweep every active Asana project and aggregate open work per person.
 *
 * Private boards ARE included, unlike the alert crons. Their results post to a
 * shared Chat space so they exclude private work; this feeds a load figure, and
 * per 8c omitting real work understates a person's week, which is the one error
 * the plan says never to make. Each task carries `privateOnly` so the read
 * layer can still decide whether to show its TITLE to a colleague.
 */
export async function sweepAsanaCapacity(opts: SweepOptions = {}): Promise<SweepResult> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const now = opts.now ?? new Date();
  const today = nyToday(now);
  const soonHorizon = addDays(today, opts.soonDays ?? 7);
  const deadlineMs = opts.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const pacer = new Pacer(opts.rpm ?? DEFAULT_RPM);
  const truncationReasons: string[] = [];
  let asanaCalls = 0;
  const onCall = () => { asanaCalls++; };

  const finish = (partial: Partial<SweepResult>): SweepResult => {
    const finished = Date.now();
    const tasks = partial.tasks ?? [];
    const withEstimate = tasks.filter((t) => t.estimatedMinutes !== null).length;
    const assigned = tasks.filter((t) => t.assigneeEmail);
    const assignedWithEstimate = assigned.filter((t) => t.estimatedMinutes !== null).length;
    return {
      sweepId: opts.sweepId ?? startedAt,
      startedAt,
      finishedAt: new Date(finished).toISOString(),
      durationMs: finished - started,
      truncated: truncationReasons.length > 0,
      truncationReasons,
      projectsTotal: 0,
      projectsSwept: 0,
      projectsFailed: 0,
      projectsPaginationTruncated: 0,
      // Empty is the correct default on every early return: a run that never
      // listed the workspace read NO board in full, so it may prune nothing.
      sweptProjectGids: [],
      asanaCalls,
      tasks,
      people: [],
      unassignedTasks: 0,
      openTasks: tasks.length,
      tasksWithEstimate: withEstimate,
      estimateCoverage: tasks.length ? withEstimate / tasks.length : 0,
      assignedOpenTasks: assigned.length,
      assignedWithEstimate,
      assignedEstimateCoverage: assigned.length ? assignedWithEstimate / assigned.length : 0,
      estimateReadAt: startedAt,
      today,
      soonHorizon,
      ...partial,
    };
  };

  if (!asanaConfigured()) {
    // No token is not "no work". It is an unknown picture, and it says so.
    truncationReasons.push("ASANA_ACCESS_TOKEN is not configured - no Asana data was read");
    return finish({});
  }

  let projects: Awaited<ReturnType<typeof listActiveProjects>>;
  try {
    await pacer.take();
    onCall();
    projects = await listActiveProjects();
  } catch (e) {
    truncationReasons.push(`could not list Asana projects: ${e instanceof Error ? e.message : String(e)}`);
    return finish({});
  }
  if (opts.onlyProjectGids?.length) {
    const wanted = new Set(opts.onlyProjectGids);
    projects = projects.filter((p) => wanted.has(p.gid));
  }

  const byGid = new Map<string, SweptTask>();
  const sweptProjectGids: string[] = [];
  let projectsSwept = 0;
  let projectsFailed = 0;
  let projectsPaginationTruncated = 0;

  for (let i = 0; i < projects.length; i += CONCURRENCY) {
    if (Date.now() - started > deadlineMs) {
      truncationReasons.push(
        `sweep hit its ${Math.round(deadlineMs / 1000)}s deadline after ${projectsSwept} of ${projects.length} projects`
      );
      break;
    }
    const batch = projects.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((p) => fetchProjectTasks(p.gid, pacer, onCall)));

    settled.forEach((outcome, bi) => {
      const project = batch[bi];
      if (outcome.status === "rejected") {
        // A failed project is not an empty project. Count it and say so.
        projectsFailed++;
        console.error(`[capacity-sweep] project ${project.gid} (${project.name}) failed: ${outcome.reason}`);
        return;
      }
      projectsSwept++;
      if (outcome.value.truncated) {
        projectsPaginationTruncated++;
        console.warn(`[capacity-sweep] project ${project.gid} (${project.name}) exceeded ${MAX_PAGES_PER_PROJECT} pages`);
      } else {
        // Only a board read to its LAST page counts as read. A half-read board
        // has open tasks we never saw, and treating it as authoritative would
        // let the writer delete them as finished.
        sweptProjectGids.push(project.gid);
      }
      const isPrivate = project.privacy === "private";
      for (const t of outcome.value.tasks) {
        const gid = String(t.gid);
        const existing = byGid.get(gid);
        if (existing) {
          // Multi-homed: one task, many projects. Counted once per person,
          // once per client, which is what each view wants.
          existing.projectGids.push(project.gid);
          existing.projectNames.push(String(project.name ?? ""));
          existing.privateOnly = existing.privateOnly && isPrivate;
          continue;
        }
        const mapped = mapAsanaTask(t, project, today, soonHorizon);
        if (mapped) byGid.set(gid, mapped);
      }
    });
  }

  if (projectsFailed > 0) {
    truncationReasons.push(`${projectsFailed} of ${projects.length} Asana projects could not be read`);
  }
  if (projectsPaginationTruncated > 0) {
    truncationReasons.push(`${projectsPaginationTruncated} project(s) had more open tasks than the sweep reads in one pass`);
  }

  // Every count except these is derived from `tasks` inside finish(), so the
  // arithmetic exists once and cannot drift between the two return paths.
  const tasks = [...byGid.values()];
  return finish({
    projectsTotal: projects.length,
    projectsSwept,
    projectsFailed,
    projectsPaginationTruncated,
    sweptProjectGids,
    tasks,
    people: aggregatePeople(tasks),
    unassignedTasks: tasks.filter((t) => !t.assigneeEmail).length,
  });
}

/** Fold swept tasks into per-person load. Pure, so the arithmetic is testable. */
export function aggregatePeople(tasks: SweptTask[]): PersonLoad[] {
  const byPerson = new Map<string, PersonLoad & { _projects: Set<string> }>();
  for (const t of tasks) {
    // Unassigned work is aggregated under a null key rather than dropped: it is
    // real load that nobody owns, and hiding it makes the team look lighter.
    //
    // `t.assigneeEmail` is null for BOTH an unassigned task and a task whose
    // assignee is a real Asana account with no email (a bot, a guest, a
    // deactivated user), so this one bucket is two things - see CAPACITY_SCHEMA.md
    // on capacity_person_load. persistSweep writes it as the row with
    // `assignee_email = ''`, and listUnregisteredAssignees renders that row as
    // UNATTRIBUTED LOAD on /admin/capacity-people: 917 open tasks on this
    // workspace. Dropping the bucket here does not fail anything downstream, it
    // just makes that screen show nothing, which is PLAN 8c's forbidden
    // direction with no error attached. Pinned by "aggregatePeople keeps the
    // unassigned bucket" and the two capacity_person_load assertions beside it in
    // scripts/capacity-e2e.ts.
    const key = t.assigneeEmail ?? "\0unassigned";
    let p = byPerson.get(key);
    if (!p) {
      p = {
        assigneeEmail: t.assigneeEmail,
        assigneeName: t.assigneeName,
        assigneeGid: t.assigneeGid,
        openTasks: 0, overdue: 0, dueToday: 0, dueSoon: 0, dueLater: 0, noDueDate: 0,
        overdueShare: 0, dueDateCoverage: 0,
        withEstimate: 0, estimateCoverage: 0, estimatedMinutes: 0,
        oldestOverdueDate: null,
        projectGids: [],
        _projects: new Set<string>(),
      };
      byPerson.set(key, p);
    }
    p.openTasks++;
    // `overdue` here is the board's LATE count (lateness.ts), not the calendar
    // bucket: a task due last Friday and still open on Sunday is not in it, a task
    // whose date was pushed past today is. A task due earlier this week and not
    // yet late is filed with this week's work, which is where a reader looks for
    // it; a late task with no current date is dated by the date it had, so it is
    // not in noDueDate and dueDateCoverage counts it as dated.
    if (t.late) {
      p.overdue++;
      const judged = effectiveDueDate(t.firstDueDate, t.dueDate);
      if (judged && (!p.oldestOverdueDate || judged < p.oldestOverdueDate)) p.oldestOverdueDate = judged;
    } else if (t.kind === "due_today") p.dueToday++;
    else if (t.kind === "due_soon" || t.kind === "overdue") p.dueSoon++;
    else if (t.kind === "due_later") p.dueLater++;
    else p.noDueDate++;
    if (t.estimatedMinutes !== null) {
      p.withEstimate++;
      p.estimatedMinutes += t.estimatedMinutes;
    }
    for (const g of t.projectGids) p._projects.add(g);
  }
  return [...byPerson.values()]
    .map(({ _projects, ...p }) => ({
      ...p,
      overdueShare: p.openTasks ? p.overdue / p.openTasks : 0,
      dueDateCoverage: p.openTasks ? (p.openTasks - p.noDueDate) / p.openTasks : 0,
      estimateCoverage: p.openTasks ? p.withEstimate / p.openTasks : 0,
      projectGids: [..._projects],
    }))
    .sort((a, b) => b.openTasks - a.openTasks);
}

export type DueDateMemory = {
  /** Tasks the ledger answered for. Equal to the task count on a healthy run. */
  remembered: number;
  /** Why the ledger could not be used, or null. Logged, never thrown. */
  failed: string | null;
};

/**
 * Remember the first due date the platform saw on every open task, and re-judge
 * lateness against it. Migration 00097; src/lib/capacity/lateness.ts says why.
 *
 * Runs BETWEEN the sweep and persistSweep, and it MUTATES `result`: each task's
 * firstDueDate and late flag, and the per-person aggregates that depend on them.
 * The sweep itself stays free of the database, so mapAsanaTask judges by the
 * current date alone and this is the one place the ledger's answer is applied.
 *
 * ALL OR NOTHING. The ledger is asked in chunks, and the answers are applied only
 * when every chunk came back: a run where half the tasks were judged against
 * their first date and half against their current one is one sweep with two
 * definitions of late, which is exactly the disagreement the board must never
 * carry. On any failure the tasks keep the current-date judgement they arrived
 * with, which is the same week rule with less memory, and the failure is returned
 * in words for the log. It is not a truncation: every task was read, and the
 * counts are a floor rather than a total, which is PLAN 8c's safe direction.
 *
 * The rows sent carry every open task, assigned or not: a task assigned next
 * month is judged against the date it carried today, which is the point.
 */
export async function rememberDueDates(
  db: SupabaseClient,
  result: SweepResult,
  seenAt: string = result.startedAt
): Promise<DueDateMemory> {
  const rows = result.tasks.map((t) => ({ task_gid: t.gid, due_date: t.dueDate }));
  const first = new Map<string, string | null>();
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await db.rpc("capacity_remember_due_dates", {
      p_rows: rows.slice(i, i + 500),
      p_sweep_id: result.sweepId,
      p_seen_at: seenAt,
    });
    if (error) return { remembered: 0, failed: `capacity_remember_due_dates: ${error.message}` };
    for (const r of (data ?? []) as Array<{ task_gid?: unknown; first_due_date?: unknown }>) {
      const gid = typeof r.task_gid === "string" ? r.task_gid : null;
      if (!gid) continue;
      first.set(gid, typeof r.first_due_date === "string" ? r.first_due_date : null);
    }
  }
  for (const t of result.tasks) {
    if (!first.has(t.gid)) continue;
    t.firstDueDate = first.get(t.gid) ?? null;
    const judged = effectiveDueDate(t.firstDueDate, t.dueDate);
    t.late = isLate(judged, result.today);
    // THE CALENDAR BUCKET FOLLOWS THE JUDGED DATE TOO. A task whose date was removed
    // after being seen is judged by the date it had (lateness.ts), so the weekly row
    // counts it as dated; if its kind stayed "no_due_date" the load table and the
    // Undated tab would call the same task undated on the same page. One date, one
    // set of words: the tabs, the coverage figure and the weekly row all read this.
    t.kind = classifyTaskDue(judged, result.today, result.soonHorizon);
  }
  result.people = aggregatePeople(result.tasks);
  return { remembered: first.size, failed: null };
}

/**
 * Write the sweep to the current-state tables: capacity_sweeps, capacity_tasks
 * and capacity_person_load. Only the first of those three is read by /capacity;
 * see the reader inventory at the top of this file before believing otherwise.
 *
 * Ordering matters. The ledger row goes in as `running` and TRUNCATED, then the
 * task rows and person rows are written, then the ledger row is stamped with the
 * run's real verdict. A kill between the first and the last leaves a row that
 * reads as an incomplete picture, which is the safe direction.
 *
 * `truncated: true` on that first row is not a guess about the run and it is not
 * cosmetic. read.ts's latestSweepIncomplete treats a row as incomplete on
 * `truncated || status === "failed" || status === "partial"`, and `running` is in
 * neither list, so a row stranded at `running, truncated = false` renders the
 * page as a healthy, untruncated team. The bg handler's catch repairs the
 * exception path through recordSweepFailure, but a hard kill runs no catch - an
 * OOM, a redeploy, an instance recycle - and the row it leaves behind is the
 * newest one the reader sees until the next cron 30 minutes later. Writing the
 * flag TRUE up front is what makes the naive reading of a stranded row the safe
 * one, and it is the same rule the guards below keep: the flag has to be right at
 * the moment it is written, not corrected two statements later.
 *
 * THE COST, stated rather than discovered later: while a sweep is actually in
 * flight, the newest ledger row now says incomplete, so /capacity shows its
 * banner for the seconds the write takes (14.2s measured end to end on this
 * workspace, twice an hour). That is the correct reading - the picture IS in flux
 * while it is being rewritten - and it is the direction PLAN 8a names. The
 * alternative reading, healthy until proven otherwise, is the one that renders a
 * dead run as a live team. /api/v1/capacity/sweep already takes the same view
 * from the other side, ageing a `running` row into `failed` after
 * RUNNING_ROW_IS_DEAD_AFTER_MS and resolving every uncertain state to truncated.
 *
 * Deletion rule (PLAN 8a + 8c): a stored row is deleted only where THIS run
 * produced positive evidence it is gone - the run was complete AND it read every
 * board that task sits on, to the last page, and did not find it. A truncated
 * run deletes nothing; a complete run deletes nothing on a board it could not
 * see. A task we failed to re-read is not a task that got finished, and removing
 * it would shrink a late count that should have grown. See pruneConfirmedRows.
 *
 * `truncated` throughout this function means the EFFECTIVE truncation, which is
 * what the sweep reported about itself OR what detectSuspectSweep found. The two
 * are not the same and the difference is the whole of PLAN 8a: the dangerous
 * failures are the ones the sweep does not experience as failures.
 */
export async function persistSweep(
  db: SupabaseClient,
  result: SweepResult,
  opts: { now?: Date } = {}
): Promise<PersistSweepOutcome> {
  const sweptAt = result.startedAt;
  const now = opts.now ?? new Date();

  const ledger = {
    sweep_id: result.sweepId,
    started_at: result.startedAt,
    finished_at: result.finishedAt,
    duration_ms: result.durationMs,
    status: "running",
    // TRUE unconditionally, not result.truncated. See the docstring: this row is
    // what a hard kill strands, and the reader's incomplete test does not include
    // 'running'. The real verdict is stamped on the same row at the end of this
    // function, so an honest run is never left saying this.
    truncated: true,
    truncation_reasons: result.truncationReasons,
    projects_total: result.projectsTotal,
    projects_swept: result.projectsSwept,
    projects_failed: result.projectsFailed,
    projects_pagination_truncated: result.projectsPaginationTruncated,
    asana_calls: result.asanaCalls,
    open_tasks: result.openTasks,
    unassigned_tasks: result.unassignedTasks,
    tasks_with_estimate: result.tasksWithEstimate,
    estimate_coverage: result.estimateCoverage,
    assigned_open_tasks: result.assignedOpenTasks,
    assigned_with_estimate: result.assignedWithEstimate,
    assigned_estimate_coverage: result.assignedEstimateCoverage,
    estimate_read_at: result.estimateReadAt,
  };
  const { error: ledgerErr } = await db.from("capacity_sweeps").upsert(ledger, { onConflict: "sweep_id" });
  if (ledgerErr) throw new Error(`capacity_sweeps write failed: ${ledgerErr.message}`);

  // ── The integrity guards run BEFORE a single row is stamped ─────────────────
  //
  // They used to run after the person rows were written, which meant a run the
  // writer itself decided was suspect had already stamped `truncated = false`
  // onto every person row, and only the ledger disagreed. The flag exists so a
  // reader does not have to join the ledger; it has to be right at the moment it
  // is written, not corrected two statements later.
  const extraReasons = await detectSuspectSweep(db, result);
  // `truncated` is decided BELOW, after the task rows have been written: the write
  // itself can add a reason (a missing 00097 column), and a verdict taken before it
  // would stamp 'succeeded' over a run whose reasons array says otherwise. That is
  // what the first version of the 00097 fallback did, and the review caught it.

  const taskRows = result.tasks.map((t) => ({
    task_gid: t.gid,
    name: t.name,
    assignee_gid: t.assigneeGid,
    assignee_email: t.assigneeEmail,
    assignee_name: t.assigneeName,
    due_date: t.dueDate,
    kind: t.kind,
    // Migration 00097. The task list's Late tab and the board's late counts read
    // these, never `kind`. See lateness.ts.
    first_due_date: t.firstDueDate,
    late: t.late,
    // Named for their source. A bare created_at here would sooner or later
    // acquire a `default now()` and start reporting when we swept the task
    // rather than when Asana created it.
    task_created_at: t.createdAt,
    task_modified_at: t.modifiedAt,
    permalink_url: t.permalinkUrl,
    project_gids: t.projectGids,
    project_names: t.projectNames,
    private_only: t.privateOnly,
    estimated_minutes: t.estimatedMinutes,
    // Estimates go STALE rather than missing (PLAN 8b): an unstamped one
    // silently misprices a week, so every stored value carries its read time.
    estimate_read_at: result.estimateReadAt,
    team: t.team,
    swept_at: sweptAt,
    sweep_id: result.sweepId,
  }));
  // MIGRATION_RUNBOOK.md rule 2: new code degrades, it does not 500, when its
  // columns are missing. If 00097 has not been pasted, PostgREST answers PGRST204
  // for first_due_date / late; the rows are then written without the two columns,
  // the run is marked truncated with the reason in words, and the page shows its
  // banner instead of a task list that cannot say what is late. Nothing is lost:
  // the next sweep after the paste writes both columns for every row.
  let lateColumnsMissing = false;
  for (let i = 0; i < taskRows.length; i += 500) {
    const slice = taskRows.slice(i, i + 500);
    let { error } = await db.from("capacity_tasks").upsert(slice, { onConflict: "task_gid" });
    if (error && error.code === "PGRST204" && /first_due_date|'late'/.test(error.message)) {
      lateColumnsMissing = true;
      ({ error } = await db.from("capacity_tasks").upsert(
        slice.map(({ first_due_date: _f, late: _l, ...rest }) => rest),
        { onConflict: "task_gid" }
      ));
    }
    if (error) throw new Error(`capacity_tasks write failed: ${error.message}`);
  }
  if (lateColumnsMissing) {
    extraReasons.push(
      "capacity_tasks has no first_due_date/late columns yet (migration 00097 not applied), so the task lists cannot mark late work"
    );
  }
  // THE VERDICT, with every reason this function can add now in. Everything below
  // (person rows, the prune, the ledger's final status, the returned flag) reads
  // this one value.
  const truncated = result.truncated || extraReasons.length > 0;

  const personRows = result.people.map((p) => ({
    assignee_email: p.assigneeEmail ?? "",
    assignee_name: p.assigneeName,
    assignee_gid: p.assigneeGid,
    open_tasks: p.openTasks,
    overdue: p.overdue,
    due_today: p.dueToday,
    due_soon: p.dueSoon,
    due_later: p.dueLater,
    no_due_date: p.noDueDate,
    overdue_share: p.overdueShare,
    due_date_coverage: p.dueDateCoverage,
    with_estimate: p.withEstimate,
    estimate_coverage: p.estimateCoverage,
    estimated_minutes: p.estimatedMinutes,
    oldest_overdue_date: p.oldestOverdueDate,
    project_gids: p.projectGids,
    // Stamped on every person row so no read path can render a partial sweep
    // as a healthy team by forgetting to join the ledger. See markCarriedRows
    // below for the half of that promise this line does not keep on its own.
    truncated,
    swept_at: sweptAt,
    sweep_id: result.sweepId,
  }));
  for (let i = 0; i < personRows.length; i += 500) {
    const { error } = await db
      .from("capacity_person_load")
      .upsert(personRows.slice(i, i + 500), { onConflict: "assignee_email" });
    if (error) throw new Error(`capacity_person_load write failed: ${error.message}`);
  }

  const prune = await pruneConfirmedRows(db, result, sweptAt, truncated);
  const aged = await dropRowsPastMaxAge(db, result, now);

  // AFTER the prune, deliberately. See markCarriedRowsUnconfirmed.
  await markCarriedRowsUnconfirmed(db, sweptAt);
  const deletedStale = prune.deletedTasks + aged.deletedTasks;

  const reasons = [...result.truncationReasons, ...extraReasons];
  if (prune.retainedTasks > 0) {
    // Recorded on EVERY run for as long as the rows survive, not only on the run
    // the boards disappeared. The shrink guard above fires once, on the step
    // change; this is the standing explanation for why the numbers underneath it
    // still count work on boards the sweep can no longer see. It deliberately
    // does NOT set `truncated`: retention is the safe direction, and making it
    // truncate would suppress the next run's prune, retain more rows, and
    // ratchet the whole table into a partial state nothing could clear.
    reasons.push(
      `${prune.retainedTasks} stored task row(s) on ${prune.retainedProjects} board(s) this run did not read in full were kept rather than pruned`
    );
  }

  const { error: doneErr } = await db
    .from("capacity_sweeps")
    .update({
      status: truncated ? "partial" : "succeeded",
      truncated,
      truncation_reasons: reasons,
      stale_rows_deleted: deletedStale,
    })
    .eq("sweep_id", result.sweepId);
  if (doneErr) throw new Error(`capacity_sweeps finalize failed: ${doneErr.message}`);

  return {
    deletedStale,
    retainedStale: prune.retainedTasks,
    truncated,
    reasons,
  };
}

export type PersistSweepOutcome = {
  /** Task rows deleted: confirmed-finished plus anything past TASK_MAX_AGE_MS. */
  deletedStale: number;
  /** Stale task rows kept because their boards were not read in full this run. */
  retainedStale: number;
  /** The EFFECTIVE truncation, including the guards below. Not `result.truncated`. */
  truncated: boolean;
  reasons: string[];
};

/**
 * Reasons this run should not be trusted as a complete picture, beyond the ones
 * the sweep already reported about itself.
 *
 * Both guards look the same from inside the sweep - no error, no exception, no
 * failed project - and they are the two ways the workspace can shrink out from
 * under us without anything throwing.
 */
async function detectSuspectSweep(db: SupabaseClient, result: SweepResult): Promise<string[]> {
  const reasons: string[] = [];
  // A run that already knows it is incomplete has nothing to gain from either
  // check: it will not prune, and a second reason for the same state is noise.
  if (result.truncated) return reasons;

  // 1. Complete, and yet it found NOTHING where the board was not empty a moment
  //    ago. Far more likely a broken read than a team that finished all 1565 of
  //    its tasks in 30 minutes, and pruning on that reading would empty the
  //    dashboard and render every figure on it as a confident zero.
  if (result.tasks.length === 0) {
    const { count, error } = await db.from("capacity_tasks").select("task_gid", { count: "exact", head: true });
    if (error) throw new Error(`capacity_tasks count failed: ${error.message}`);
    if ((count ?? 0) > 0) {
      console.error(`[capacity-sweep] complete sweep returned 0 tasks while ${count} are stored - refusing to prune`);
      reasons.push("the sweep returned no open tasks at all, which does not match the stored board");
    }
  }

  // 2. Complete, tasks present, and yet the WORKSPACE got smaller. The empty
  //    guard above cannot see this: at 182 of 222 boards the run still returns
  //    about 1285 tasks, so `tasks.length === 0` is false and the only signal
  //    left is the project count itself.
  //
  //    The baseline is the most recent earlier run that listed any project at
  //    all, rather than the most recent SUCCEEDED one. Comparing against the
  //    last success would keep firing every 30 minutes for ever after a genuine
  //    permanent change, with no action available to a human that would clear
  //    it. Comparing against the previous run fires once, at the step, which is
  //    the moment worth an alarm - and the retention rule below, not this guard,
  //    is what keeps the numbers right for as long as the boards stay missing.
  const prev = await db
    .from("capacity_sweeps")
    .select("sweep_id, started_at, projects_total")
    .neq("sweep_id", result.sweepId)
    .gt("projects_total", 0)
    .order("started_at", { ascending: false })
    .limit(1);
  if (prev.error) throw new Error(`capacity_sweeps history read failed: ${prev.error.message}`);
  const before = (prev.data ?? [])[0] as { projects_total?: unknown } | undefined;
  const previousTotal = typeof before?.projects_total === "number" ? before.projects_total : null;
  if (previousTotal !== null && previousTotal > 0) {
    const lost = previousTotal - result.projectsTotal;
    const tolerance = Math.max(PROJECT_SHRINK_FLOOR, Math.ceil(previousTotal * PROJECT_SHRINK_SHARE));
    if (lost > tolerance) {
      console.error(`[capacity-sweep] active projects fell ${previousTotal} -> ${result.projectsTotal} - refusing to prune`);
      reasons.push(
        `${lost} of ${previousTotal} Asana projects stopped being listed for this token ` +
          `(${result.projectsTotal} seen, tolerated ${tolerance}); a board the sweep cannot see is not a board without work`
      );
    }
  }
  return reasons;
}

/**
 * Stamp `truncated` on every row this run neither rewrote nor deleted.
 *
 * The upsert above only touches people who had at least one open task on a board
 * this run managed to read. Everybody else keeps the row a previous, complete run
 * wrote - `truncated = false`, a healthy-looking week, built from counts that are
 * now half an hour old and known to be unconfirmed. A reader doing the natural
 * thing for /capacity/[person], a single-row lookup by assignee_email, would show
 * exactly the healthy-but-partial picture PLAN 8a says must never render. Only an
 * any-row-wins aggregate over the whole table happened to catch it, and nothing
 * obliged a reader to write one.
 *
 * IT RUNS AFTER THE PRUNE, AND ON EVERY RUN, INCLUDING A COMPLETE ONE. Both
 * details are load-bearing and the first version of this fix had neither:
 *
 *  - After the prune, "still here and older than this run" IS the definition of
 *    "this run did not confirm it". No second list to keep in step.
 *  - On every run, because retaining a board is not the same as the run being
 *    truncated. A complete run that could not see one board prunes nothing on it
 *    and keeps its people - and gating this on the run-level verdict would leave
 *    exactly those people reading as healthy and current. Defect 5's failure
 *    walks straight back in through defect 4's door.
 *
 * `swept_at` is deliberately left alone: it still says when that person's counts
 * were last actually observed, which is the true and useful fact. The flag is
 * about the picture, the timestamp is about the row.
 */
async function markCarriedRowsUnconfirmed(db: SupabaseClient, sweptAt: string): Promise<void> {
  const { error } = await db
    .from("capacity_person_load")
    .update({ truncated: true })
    .lt("swept_at", sweptAt);
  if (error) throw new Error(`capacity_person_load truncation stamp failed: ${error.message}`);
}

/**
 * Delete the stored rows this run positively confirmed are gone, and only those.
 *
 * The rule is per task rather than per run: a stored task may be deleted only if
 * this sweep read EVERY board that task sits on, to that board's last page, and
 * did not find it. Absence is then evidence. On any board the run did not fully
 * read, absence is evidence of nothing, so the row stays.
 *
 * The old rule was per run - complete sweep deletes everything older, truncated
 * sweep deletes nothing - and it was wrong in the direction PLAN 8c forbids for
 * the one case that never registers as a failure. Boards that merely stop being
 * listed produce no error, so `truncated` stays false, the sweep is recorded as
 * complete and healthy, and every task on those boards is deleted as finished.
 * Person rows follow their tasks, so anyone whose remaining count fell to zero
 * loses their row too, and the whole team reads lighter than it is.
 *
 * Person rows are pruned by the same evidence, not on their own timestamp: an
 * assignee with even one retained task still has load and still needs a row.
 */
async function pruneConfirmedRows(
  db: SupabaseClient,
  result: SweepResult,
  sweptAt: string,
  truncated: boolean
): Promise<{ deletedTasks: number; retainedTasks: number; retainedProjects: number }> {
  if (truncated) return { deletedTasks: 0, retainedTasks: 0, retainedProjects: 0 };

  // Defensive because the only way this is not an array is a caller that cast
  // its way past the type, and the safe reading of "no evidence" is "delete
  // nothing" rather than "delete everything". Loud, because a run that silently
  // stops pruning is a table that grows for ever.
  if (!Array.isArray(result.sweptProjectGids)) {
    console.error("[capacity-sweep] the sweep reported no project identities - pruning nothing this run");
  }
  const readInFull = new Set((result.sweptProjectGids ?? []).map(String));
  const stale = await db
    .from("capacity_tasks")
    .select("task_gid, assignee_email, project_gids")
    .lt("swept_at", sweptAt);
  if (stale.error) throw new Error(`capacity_tasks prune read failed: ${stale.error.message}`);

  const rows = (stale.data ?? []) as Array<Record<string, unknown>>;
  const confirmedGone: string[] = [];
  const retainedAssignees = new Set<string>();
  const retainedProjects = new Set<string>();
  for (const r of rows) {
    const gids = (Array.isArray(r.project_gids) ? r.project_gids : []).map(String);
    // A task with no board recorded can never be confirmed, so it is retained
    // and ages out. Rare, and the safe reading of a row we cannot check.
    const confirmed = gids.length > 0 && gids.every((g) => readInFull.has(g));
    if (confirmed) {
      confirmedGone.push(String(r.task_gid));
      continue;
    }
    retainedAssignees.add(String(r.assignee_email ?? ""));
    for (const g of gids) if (!readInFull.has(g)) retainedProjects.add(g);
  }

  // Every delete below keeps the `swept_at` bound alongside the id list. The
  // bound is what the statement means; the id list narrows it. A filter builder
  // that silently dropped the list would then still delete only stale rows
  // rather than the whole table, which is the difference between a regression
  // and an outage.
  let deletedTasks = 0;
  for (let i = 0; i < confirmedGone.length; i += 200) {
    const { data, error } = await db
      .from("capacity_tasks")
      .delete()
      .lt("swept_at", sweptAt)
      .in("task_gid", confirmedGone.slice(i, i + 200))
      .select("task_gid");
    if (error) throw new Error(`capacity_tasks prune failed: ${error.message}`);
    deletedTasks += (data ?? []).length;
  }

  const stalePeople = await db.from("capacity_person_load").select("assignee_email").lt("swept_at", sweptAt);
  if (stalePeople.error) throw new Error(`capacity_person_load prune read failed: ${stalePeople.error.message}`);
  const dropPeople = (stalePeople.data ?? [])
    .map((r) => String((r as Record<string, unknown>).assignee_email ?? ""))
    .filter((email) => !retainedAssignees.has(email));
  for (let i = 0; i < dropPeople.length; i += 200) {
    const { error } = await db
      .from("capacity_person_load")
      .delete()
      .lt("swept_at", sweptAt)
      .in("assignee_email", dropPeople.slice(i, i + 200));
    if (error) throw new Error(`capacity_person_load prune failed: ${error.message}`);
  }

  return { deletedTasks, retainedTasks: rows.length - confirmedGone.length, retainedProjects: retainedProjects.size };
}

/**
 * The bound on retention. Rows nobody has re-confirmed in TASK_MAX_AGE_MS go,
 * whatever the reason their board stopped being read.
 *
 * Gated on the run having read at least one board successfully, so a week of
 * failing sweeps - a revoked token, an Asana outage - cannot age the entire
 * mirror out while we are blind. It runs even on a truncated run, because a
 * permanently truncated sweep is exactly the case where retention would
 * otherwise grow without limit.
 *
 * THE GATE IS THE WHOLE FUNCTION'S SAFETY AND IT IS ONE LINE, so it is pinned by
 * name. Two ordinary events reach `projectsSwept === 0` with no exception
 * anywhere: ASANA_ACCESS_TOKEN unset, which returns early at the top of
 * sweepAsanaCapacity, and listActiveProjects throwing on a revoked token or an
 * Asana outage. Once either has been true for TASK_MAX_AGE_MS, every stored row
 * is past the cutoff, so without the gate one blind run deletes the entire
 * mirror - measured against a 12-day-old mirror with the gate replaced by
 * `if (false)`: deletedStale 3, capacity_tasks empty, capacity_person_load empty.
 * That is the total loss of the mapping screen's board list plus the registry
 * screen's unattributed load, from a run that read nothing at all. See
 * "a blind run deletes NOTHING" in scripts/capacity-e2e.ts.
 */
async function dropRowsPastMaxAge(
  db: SupabaseClient,
  result: SweepResult,
  now: Date
): Promise<{ deletedTasks: number }> {
  if (result.projectsSwept <= 0) return { deletedTasks: 0 };
  const cutoff = new Date(now.getTime() - TASK_MAX_AGE_MS).toISOString();

  const { data, error } = await db.from("capacity_tasks").delete().lt("swept_at", cutoff).select("task_gid");
  if (error) throw new Error(`capacity_tasks age-out failed: ${error.message}`);
  const { error: pErr } = await db.from("capacity_person_load").delete().lt("swept_at", cutoff);
  if (pErr) throw new Error(`capacity_person_load age-out failed: ${pErr.message}`);

  const deletedTasks = (data ?? []).length;
  if (deletedTasks > 0) {
    console.warn(`[capacity-sweep] dropped ${deletedTasks} task row(s) not re-confirmed since ${cutoff}`);
  }
  return { deletedTasks };
}

/**
 * Record a sweep that died before it could write anything, so the page shows stale rather than healthy.
 *
 * IT THROWS ON A WRITE ERROR, like every other write in this file. supabase-js
 * does not reject on a PostgREST fault; it resolves with `{ error }`. This
 * function and recordSnapshotFailure were the only two writes here that dropped
 * that field on the floor, and they are the two that run when everything else
 * has already failed. The caller in capacity-sweep-bg-background.mts wraps this
 * in its own try specifically to log "could not record the failure either" - and
 * that catch could not fire, because nothing was thrown. An unapplied migration
 * (PGRST205, the state capacity_sweeps is actually in today) therefore produced:
 * sweep throws, ledger write silently no-ops, nothing logged, no row written,
 * the previous 'succeeded' row stays newest, and latestSweepIncomplete reports a
 * healthy team for ever. Exactly the outcome this function exists to prevent.
 */
export async function recordSweepFailure(db: SupabaseClient, sweepId: string, startedAt: string, message: string): Promise<void> {
  const { error } = await db.from("capacity_sweeps").upsert(
    {
      sweep_id: sweepId,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      status: "failed",
      truncated: true,
      truncation_reasons: [message],
    },
    { onConflict: "sweep_id" }
  );
  if (error) throw new Error(`capacity_sweeps failure record failed: ${error.message}`);
}

/**
 * The live half of the run wrote fine and the WEEKLY half did not.
 *
 * Not recordSweepFailure, which would say the sweep failed when its rows are sitting
 * in the database and are correct. Not silence either, which is how a missing weekly
 * history stays invisible for eight weeks and then turns up as an uncalibratable
 * ceiling. 'partial' with the reason in words is the only reading that is true.
 *
 * Throws on a write error for the same reason recordSweepFailure does: the
 * handler's `catch (ledgerErr)` around this call is unreachable unless the error
 * field is checked, and a silently-lost 'partial' leaves the ledger saying the
 * run succeeded while a week of history is missing.
 *
 * A PATCH that matches no row is NOT an error here and is not treated as one:
 * this only ever runs after persistSweep wrote the row, so zero matches is not
 * reachable from the one caller.
 */
export async function recordSnapshotFailure(
  db: SupabaseClient,
  result: SweepResult,
  message: string
): Promise<void> {
  const { error } = await db
    .from("capacity_sweeps")
    .update({
      status: "partial",
      truncated: true,
      truncation_reasons: [...result.truncationReasons, `weekly snapshot not written: ${message}`],
    })
    .eq("sweep_id", result.sweepId);
  if (error) throw new Error(`capacity_sweeps snapshot-failure record failed: ${error.message}`);
}

// ══════════════════════════════════════════════════════════════════════════════════
// THE BRIDGE TO THE WEEKLY HISTORY
//
// Everything above writes CURRENT STATE, refreshed every thirty minutes and pruned.
// Everything below turns one sweep into the WEEKLY row shape that never gets pruned
// and that PLAN 4f's calibration will read in eight weeks.
//
// This did not exist. src/lib/capacity/snapshot.ts was imported by nothing except its
// own proof script, so pasting the migration and waiting a week would have left both
// weekly tables empty and the eight-week clock would never have started. PLAN 4f
// defers calibration on the explicit promise that "the snapshots start immediately
// regardless, storing the inputs per 8b, so the eight weeks of history accumulate from
// day one rather than from the day calibration ships". This is that promise, in code.
//
// Split into a loader that touches the database and a PURE function that does not, for
// the same reason snapshot.ts is split that way: the arithmetic has to be exercisable
// from a script with no environment and no network.
// ══════════════════════════════════════════════════════════════════════════════════

/** One client's attributes and its sheet owner, assembled from the platform tables. */
export type CapacityInputs = {
  /** The registry, filtered to the capacity board (PLAN 7 and 7a). */
  people: SnapshotPerson[];
  clients: SnapshotClient[];
  /**
   * Asana project gid to the client it belongs to. EMPTY until somebody fills in
   * capacity_client_map, and that is the honest state rather than a gap to paper
   * over: nothing in this database links an Asana project to a client, and matching
   * a project title against tenants.name is the same name join PLAN section 7
   * documents as having produced two rows that both looked fine and were both wrong.
   */
  projectToClient: Map<string, { clientKey: string; clientName: string | null }>;
  /** Anything the loader could not do. Surfaced, never swallowed. */
  warnings: string[];
  /**
   * The clients this loader SKIPPED, by reason, and the only record that they exist.
   *
   * A skipped tenant gets no capacity_client_weeks row, so its load is absent from
   * every figure /capacity prints and no reader can recover it afterwards: the row
   * that would prove the client exists is precisely the row that was not written.
   * That is PLAN 8c's forbidden direction on the write side, applied to whole
   * clients.
   *
   * The three are kept apart because the operator's next move differs for each -
   * fill in the cell, correct the spelling, turn Board on - and because two of them
   * used to be the silent ones while the exotic one got the warning. The cron writes
   * them onto the run's ledger row and `src/components/capacity/read.ts` renders the
   * total as the fleet view's "Clients not counted" tile.
   */
  unassigned: {
    /** No account manager on the client record at all. */
    blankOwner: number;
    /** An account manager the registry could not resolve to a person. */
    unresolvedOwner: number;
    /** A real person whose on_capacity_board is false. */
    ownerOffBoard: number;
  };
};

type TenantRow = {
  id: string;
  name: string | null;
  account_manager: string | null;
  business_tier?: unknown;
  business_tier_raw?: string | null;
  business_type?: string | null;
};

/** Service labels, in a fixed order so two loads of the same data produce the same array. */
const SERVICE_SOURCES: ReadonlyArray<{ table: string; label: string }> = [
  { table: "pms_connections", label: "pms" },
  { table: "ghl_connections", label: "ghl" },
  { table: "meta_client_assignments", label: "meta" },
];

/**
 * Read everything the weekly snapshot needs that is not in Asana.
 *
 * FAILS LOUDLY ON THE REGISTRY AND DEGRADES ON EVERYTHING ELSE, and the asymmetry is
 * the whole design. An empty registry means nobody is on the board, which produces a
 * perfectly valid, perfectly empty week that is indistinguishable from a quiet one and
 * that calibration would later read as real. Every other lookup only makes a client
 * lighter or less well labelled, which is visible on the page.
 */
export async function loadCapacityInputs(db: SupabaseClient): Promise<CapacityInputs> {
  const warnings: string[] = [];

  const registry = await db
    .from("capacity_people")
    .select("email, display_name, asana_gid, sheet_aliases, role_title, active, on_capacity_board");
  if (registry.error) {
    throw new Error(
      `capacity_people read failed: ${registry.error.message}. ` +
        `Paste supabase/migrations/00086_capacity_people.sql before the sweep can write a week.`
    );
  }
  const allPeople: CapacityPerson[] = ((registry.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    email: String(r.email ?? "").trim().toLowerCase(),
    displayName: String(r.display_name ?? ""),
    asanaGid: r.asana_gid == null ? null : String(r.asana_gid),
    sheetAliases: Array.isArray(r.sheet_aliases) ? (r.sheet_aliases as unknown[]).map(String) : [],
    roleTitle: r.role_title == null ? null : String(r.role_title),
    active: r.active !== false,
    onCapacityBoard: r.on_capacity_board === true,
  }));
  const resolver = buildPeopleResolver(allPeople);
  if (resolver.board.length === 0) {
    throw new Error(
      "capacity_people has no active person with on_capacity_board = true. " +
        "A week written against an empty registry records the whole team as having no work, " +
        "and PLAN 4f will calibrate against it in eight weeks as though that were true."
    );
  }
  for (const c of resolver.aliasCollisions) {
    warnings.push(`sheet alias "${c.alias}" is claimed by ${c.emails.join(" and ")}; it resolves to nobody`);
  }

  const people: SnapshotPerson[] = resolver.board.map((p) => ({
    email: p.email,
    name: p.displayName,
    asana_gid: p.asanaGid,
  }));

  // ── tenants ──────────────────────────────────────────────────────────────────
  // 00084 adds business_tier, business_tier_raw and business_type and is NOT applied
  // in production (probed 13 Aug 2026: `column tenants.business_tier does not exist`).
  // Naming them in the select would 42703 the WHOLE query and cost us every client,
  // so the wide read is attempted and the narrow one is the fallback. When 00084 is
  // pasted this starts picking the columns up with no deploy.
  const WIDE = "id, name, account_manager, business_tier, business_tier_raw, business_type";
  const NARROW = "id, name, account_manager";
  let tenantRows: TenantRow[] = [];
  const wide = await db.from("tenants").select(WIDE).eq("is_active", true);
  if (wide.error) {
    warnings.push(
      `tenants: tier and business type are unavailable (${wide.error.message}). ` +
        `Every client weighs as untiered until 00084_tenant_tier_business_type.sql is pasted.`
    );
    const narrow = await db.from("tenants").select(NARROW).eq("is_active", true);
    if (narrow.error) throw new Error(`tenants read failed: ${narrow.error.message}`);
    tenantRows = (narrow.data ?? []) as unknown as TenantRow[];
  } else {
    tenantRows = (wide.data ?? []) as unknown as TenantRow[];
  }

  // ── services and portfolio size ──────────────────────────────────────────────
  // Each of these degrades on its own to "unknown" rather than to zero. Both score
  // the same weight, but a stored null says nobody looked and a stored 0 says
  // somebody looked and found none, and only one of those is true when the read
  // failed.
  const serviceNames = new Map<string, string[]>();
  let servicesReadable = true;
  for (const src of SERVICE_SOURCES) {
    const res = await db.from(src.table).select("tenant_id").eq("is_active", true);
    if (res.error) {
      servicesReadable = false;
      warnings.push(`${src.table}: not counted toward any client's services (${res.error.message})`);
      continue;
    }
    for (const row of (res.data ?? []) as Array<{ tenant_id?: unknown }>) {
      const id = row.tenant_id == null ? null : String(row.tenant_id);
      if (!id) continue;
      const list = serviceNames.get(id) ?? [];
      if (!list.includes(src.label)) list.push(src.label);
      serviceNames.set(id, list);
    }
  }

  const properties = new Map<string, number>();
  let propertiesReadable = true;
  const props = await db.from("pms_properties").select("tenant_id").eq("is_active", true);
  if (props.error) {
    propertiesReadable = false;
    warnings.push(`pms_properties: portfolio size unknown for every client (${props.error.message})`);
  } else {
    for (const row of (props.data ?? []) as Array<{ tenant_id?: unknown }>) {
      const id = row.tenant_id == null ? null : String(row.tenant_id);
      if (!id) continue;
      properties.set(id, (properties.get(id) ?? 0) + 1);
    }
  }

  // ── the project to client map ────────────────────────────────────────────────
  const projectToClient = new Map<string, { clientKey: string; clientName: string | null }>();
  const map = await db
    .from("capacity_client_map")
    .select("asana_project_gid, tenant_id, client_key, client_name");
  if (map.error) {
    warnings.push(
      `capacity_client_map unreadable (${map.error.message}); every task maps to its own Asana ` +
        `project rather than to a client`
    );
  } else {
    for (const row of (map.data ?? []) as Array<Record<string, unknown>>) {
      const gid = row.asana_project_gid == null ? null : String(row.asana_project_gid);
      if (!gid) continue;
      const key =
        row.tenant_id != null
          ? String(row.tenant_id)
          : row.client_key != null && String(row.client_key) !== ""
            ? String(row.client_key)
            : null;
      if (!key) continue;
      projectToClient.set(gid, { clientKey: key, clientName: row.client_name == null ? null : String(row.client_name) });
    }
  }
  if (projectToClient.size === 0) {
    warnings.push(
      "capacity_client_map is empty, so no Asana project resolves to a client. Load is recorded " +
        "against project keys and the client book will read as project names until it is filled in."
    );
  }

  // ── the clients themselves ───────────────────────────────────────────────────
  const clients: SnapshotClient[] = [];
  // Sheet clients dropped because their account manager is registered but is OFF the
  // capacity board, counted per person rather than per client so the warning names a
  // cause once instead of a symptom forty times.
  const droppedOffBoard = new Map<string, { name: string; clients: string[] }>();
  // The same three skips as a count rather than as prose. The warnings say WHICH
  // client to a human reading a function log; these reach the ledger and the page,
  // which is the difference between a trace and a figure somebody can act on.
  const unassigned = { blankOwner: 0, unresolvedOwner: 0, ownerOffBoard: 0 };
  for (const t of tenantRows) {
    const id = String(t.id);
    // The sheet's owner column holds a NAME, and it resolves through the registry's
    // alias table rather than by string comparison. An unresolved name is recorded
    // and the client is skipped rather than being attached to a plausible person:
    // PLAN 7a counts six client-side contacts sitting in that column who are not our
    // staff at all.
    const lookup = resolver.bySheetName(t.account_manager);
    if (!isResolved(lookup)) {
      // THE SUPPRESSED WARNING WAS THE MOST ORDINARY CASE OF ALL. `blank_query` means
      // nobody filled the account-manager cell in, and it was the one reason
      // deliberately given no line at all, while the exotic reason - a name that
      // resolves to nobody - was the only one that got one. Both lose the client from
      // every capacity figure identically, so both are counted and both are warned.
      if (lookup.reason === "blank_query") {
        unassigned.blankOwner += 1;
        warnings.push(
          `tenant "${t.name ?? id}": no account manager on the client record, so it carries no load on the ` +
            `capacity board and is outside every figure there`
        );
      } else {
        unassigned.unresolvedOwner += 1;
        warnings.push(`tenant "${t.name ?? id}": account manager "${t.account_manager}" is ${lookup.reason}`);
      }
      continue;
    }
    // Off the board is a legitimate answer - PLAN section 7 keeps nine engineering
    // and management logins off it - but it is a DECISION somebody made on a screen
    // with a one-click toggle, and dropping her whole book on the strength of it in
    // silence is how a week goes light for a reason nobody can name afterwards. The
    // unresolved-name branch three lines above records its cause; this one recorded
    // nothing at all, which made "her clients vanished" and "her clients are gone
    // because she was taken off the board on Monday" the same observation.
    if (!lookup.person.onCapacityBoard) {
      const entry = droppedOffBoard.get(lookup.person.email) ?? {
        name: lookup.person.displayName || lookup.person.email,
        clients: [],
      };
      entry.clients.push(t.name ?? id);
      droppedOffBoard.set(lookup.person.email, entry);
      continue;
    }

    const names = serviceNames.get(id) ?? [];
    clients.push({
      client_key: id,
      tenant_id: id,
      client_name: t.name ?? null,
      person_email: lookup.person.email,
      active_services: servicesReadable ? names.length : null,
      service_names: names,
      properties: propertiesReadable ? (properties.get(id) ?? 0) : null,
      tier: t.business_tier ?? null,
      tier_raw: t.business_tier_raw ?? null,
      business_type: t.business_type ?? null,
    });
  }

  for (const [email, dropped] of droppedOffBoard) {
    // Counted here rather than in the loop so there is ONE definition of the figure:
    // the warning above and the tile on the fleet view are the same clients counted
    // the same way, and neither can drift from the other.
    unassigned.ownerOffBoard += dropped.clients.length;
    warnings.push(
      `${dropped.name} (${email}) is registered with on_capacity_board = false, so ${dropped.clients.length} ` +
        `sheet client(s) she owns were not swept and carry no weight this week: ` +
        `${dropped.clients.slice(0, 8).join(", ")}${dropped.clients.length > 8 ? ", ..." : ""}. ` +
        `Turn Board back on at /admin/capacity-people if that is not deliberate.`
    );
  }

  return { people, clients, projectToClient, warnings, unassigned };
}

/**
 * A sweep plus the platform inputs into the pure snapshot builder's argument. PURE:
 * no clock, no network, no database. The capture day comes off the sweep, which read
 * it in New York, so a backfill and a live run take the same path.
 */
export function buildSnapshotInputFromSweep(
  result: SweepResult,
  inputs: CapacityInputs,
  opts?: {
    weekStart?: string;
    capturedAt?: string;
    source?: string;
    /**
     * The EFFECTIVE truncation from persistSweep, which knows about the failures
     * the sweep did not experience as failures. Defaults to the sweep's own
     * self-report, which is the honest default for a caller with nothing better,
     * and is NOT good enough for the cron: read.ts derives the whole view's
     * truncation banner from `sweep_complete` on the weekly rows, so a shrunken
     * workspace stamped complete here writes a permanently healthy-looking week
     * that no later run can correct.
     */
    truncated?: boolean;
  }
): BuildSnapshotInput {
  const tasks: SnapshotTask[] = result.tasks.map((t) => ({
    gid: t.gid,
    assignee_email: t.assigneeEmail,
    client_key: resolveClientKey(t.projectGids, inputs.projectToClient),
    due_on: t.dueDate,
    // The ledger's first-seen date, so the week's late_tasks is judged the same way
    // the task rows were (lateness.ts). Null when rememberDueDates was not run or
    // could not reach the ledger, in which case the builder judges by due_on alone.
    first_due_on: t.firstDueDate,
    // Every task the sweep returns is open: completed ones are filtered at the API
    // (`completed_since=now`) and again by mapAsanaTask. Passing false is a statement
    // of that fact rather than a default.
    completed: false,
    // NULL ON PURPOSE, and it is the one input here that is worse than it looks.
    // There is no task-type mapper. PLAN 8b's target is a rollup of 15 to 30 types
    // and nothing produces one, so every task lands under "__unmapped__". Feeding the
    // task NAME would manufacture a type per task and blow past that target by two
    // orders of magnitude; feeding the workspace "Team" enum would file "AM" as a
    // task type, which it is not. The mix column still carries the estimate coverage
    // per week, which is what the 8b gate actually reads.
    task_type: null,
    estimated_minutes: t.estimatedMinutes,
  }));

  return {
    asOf: result.today,
    weekStart: opts?.weekStart,
    capturedAt: opts?.capturedAt ?? result.startedAt,
    people: inputs.people,
    clients: inputs.clients,
    tasks,
    sweep: {
      complete: !(opts?.truncated ?? result.truncated),
      projects_seen: result.projectsSwept,
      projects_total: result.projectsTotal,
      // Stamped from the sweep that read them. PLAN 8b as amended: estimates go stale
      // rather than missing, so an undated one misprices a week silently, and
      // buildSnapshot drops any estimate that arrives without this.
      estimates_read_at: result.estimateReadAt,
      estimates_field_gid: ESTIMATED_TIME_FIELD_GID,
      source: opts?.source ?? "asana+platform",
    },
  };
}

/**
 * Which client a task belongs to, given every project it sits on.
 *
 * DETERMINISTIC, because an arbitrary pick would move a task between clients from one
 * sweep to the next and show up as two clients each gaining and losing work every
 * thirty minutes. A mapped project always beats an unmapped one; ties break on the
 * lowest gid, which is stable because gids never change.
 *
 * The unmapped fallback is "asana:<project gid>", which is the middle rung of the
 * client_key convention in CAPACITY_SCHEMA.md. It is not a client and does not pretend
 * to be one; it keeps the work attached to something real until the map is filled in,
 * which is better than dropping it (PLAN 8c: work that exists is work she is doing).
 */
function resolveClientKey(
  projectGids: string[],
  map: Map<string, { clientKey: string; clientName: string | null }>
): string | null {
  if (!Array.isArray(projectGids) || projectGids.length === 0) return null;
  const sorted = [...new Set(projectGids)].sort();
  for (const gid of sorted) {
    const hit = map.get(gid);
    if (hit) return hit.clientKey;
  }
  return `asana:${sorted[0]}`;
}

/**
 * Client attribute rows for every project key the tasks landed on that the map did not
 * resolve. Without these the snapshot writer emits client rows with a key and NO
 * attributes, so the client book renders a bare gid.
 *
 * They carry null weight inputs rather than zeroes, which is the truth: nobody has said
 * how many services this thing has, because it is a project rather than a client.
 */
export function unmappedProjectClients(result: SweepResult, inputs: CapacityInputs): SnapshotClient[] {
  const names = new Map<string, string>();
  for (const t of result.tasks) {
    t.projectGids.forEach((gid, i) => {
      if (inputs.projectToClient.has(gid)) return;
      if (!names.has(gid)) names.set(gid, t.projectNames[i] ?? "");
    });
  }
  return [...names.entries()].map(([gid, name]) => ({
    client_key: `asana:${gid}`,
    tenant_id: null,
    client_name: name || `Asana project ${gid}`,
    // No sheet owner. buildSnapshot emits the row against whoever has live work on it,
    // flagged off the management tab, which is exactly PLAN 8c's rule: the client COUNT
    // follows the sheet and the LOAD counts everything.
    person_email: "",
    active_services: null,
    service_names: [],
    properties: null,
    tier: null,
    tier_raw: null,
    business_type: null,
  }));
}
