// One task's activity, read from Asana on demand. READ ONLY.
//
// ── WHY THIS IS NOT IN THE SWEEP ──────────────────────────────────────────
// Stories are a per-task endpoint: there is no way to ask Asana for the
// comments on 1,556 tasks in one call. Folding them into the 30-minute sweep
// would turn 223 requests into 1,779, forty-eight times a day, to populate
// something measured on 26 Aug 2026 as present on 7% of tasks (4 of a 60-task
// sample, six comments in total). So this is fetched when somebody actually
// opens a row, which is also what the approved mockup does: .tpre is a
// collapsed preview and .thread only exists once expanded.
//
// It also keeps the property the whole capacity route is built on - the page
// never waits on Asana. Nothing here runs during a page render; it is reached
// from a client component after the page is already on screen, so a slow or
// rate-limited Asana cannot make /capacity slow.
//
// ── DUE-DATE CHANGES COME FREE, AND THEY MATTER MORE THAN THE COMMENTS ────
// The same stories payload carries `due_date_changed`, which is the audit trail
// for the one problem this board cannot otherwise see: the overdue share every
// band is computed from can be reset by editing due dates, with no work done.
// In that same 60-task sample, 22% of tasks had a due date changed, 41 changes
// in total - and the single most recent comment found was "Removing the due
// dates - as there are issues with the PMS access". Reading it is free here, so
// it is read.
//
// THIS FILE STILL WRITES NOTHING. Comments are posted by the task-comment route
// (src/app/api/v1/capacity/task-comment/route.ts), through the shared token,
// with the author's name written into the text as "<name>, via HiddenGem AI: "
// (Leshan's decision of 6 Sep 2026, standing in for PLAN 11's per-user OAuth).
// Asana therefore records the token owner as the author of those comments, so
// the read side below lifts the name back out of the prefix: a comment Nicole
// posted reads as Nicole's here, which is the whole point of the prefix.
import { asanaFetch, asanaConfigured } from "../ops-agent/asana";

export type TaskComment = {
  gid: string;
  author: string;
  /** ISO timestamp Asana recorded. */
  at: string;
  text: string;
  edited: boolean;
};

export type DueDateChange = {
  gid: string;
  author: string;
  at: string;
  /** Asana's own sentence for the change, e.g. "changed the due date to 12 Aug". */
  text: string;
};

export type TaskActivity = {
  comments: TaskComment[];
  dueDateChanges: DueDateChange[];
  /** Set when Asana could not be read. The view says so rather than rendering
   *  an empty thread, which would read as "nobody has commented". */
  fault: string | null;
};

const FIELDS = [
  "gid",
  "created_at",
  "created_by.name",
  "text",
  "resource_subtype",
  "is_edited",
].join(",");

/** Asana story authors are objects; a deleted or app user can arrive null. */
function authorOf(s: Record<string, unknown>): string {
  const by = s.created_by as { name?: unknown } | null | undefined;
  const name = by && typeof by.name === "string" ? by.name.trim() : "";
  return name || "Asana";
}

function textOf(s: Record<string, unknown>): string {
  // `text` is the plain-text rendering Asana produces for every story, comment
  // or system event alike. html_text is deliberately NOT used: it would have to
  // be sanitised before it reached a page, and nothing here needs formatting.
  return typeof s.text === "string" ? s.text.trim() : "";
}

/**
 * Comments and due-date changes on one task, newest last.
 *
 * Never throws. Every failure returns a fault string, because a drill-down that
 * cannot read Asana must say so; rendering "no comments" over a failed read is
 * the same lie the empty states elsewhere on this route exist to avoid.
 */
export async function taskActivity(taskGid: string): Promise<TaskActivity> {
  const gid = taskGid.trim();
  if (!/^\d+$/.test(gid)) {
    return { comments: [], dueDateChanges: [], fault: "That is not an Asana task id." };
  }
  if (!asanaConfigured()) {
    return { comments: [], dueDateChanges: [], fault: "Asana is not connected, so activity cannot be read." };
  }

  let res;
  try {
    res = await asanaFetch(`/tasks/${gid}/stories?opt_fields=${encodeURIComponent(FIELDS)}&limit=100`);
  } catch {
    return { comments: [], dueDateChanges: [], fault: "Asana could not be reached." };
  }
  if (!res.ok) {
    // 403/404 here is the ordinary case for a task the token cannot see, and it
    // is not an error worth alarming about - it is said plainly instead.
    const detail = res.status === 403 || res.status === 404
      ? "This task is not visible to the workspace token."
      : `Asana returned ${res.status}.`;
    return { comments: [], dueDateChanges: [], fault: detail };
  }

  const data = (res.body as { data?: Array<Record<string, unknown>> }).data ?? [];
  const comments: TaskComment[] = [];
  const dueDateChanges: DueDateChange[] = [];
  for (const s of data) {
    const kind = String(s.resource_subtype ?? "");
    const at = typeof s.created_at === "string" ? s.created_at : "";
    if (kind === "comment_added") {
      const raw = textOf(s);
      if (!raw) continue;
      // A comment the platform posted on somebody's behalf carries their name in
      // the text (see the header). Show it as theirs, without the prefix.
      const via = /^(.{1,80}?), via HiddenGem AI: ([\s\S]+)$/.exec(raw);
      const author = via ? via[1].trim() : authorOf(s);
      const text = via ? via[2].trim() : raw;
      if (!text) continue;
      comments.push({
        gid: String(s.gid ?? ""),
        author,
        at,
        text: text.slice(0, 4000),
        edited: s.is_edited === true,
      });
    } else if (kind === "due_date_changed") {
      dueDateChanges.push({
        gid: String(s.gid ?? ""),
        author: authorOf(s),
        at,
        text: textOf(s).slice(0, 300),
      });
    }
  }

  // Asana returns stories oldest first and that is the order a thread reads in.
  // Sorted explicitly rather than trusted, because "newest last" is the whole
  // contract the preview line depends on.
  const byTime = (a: { at: string }, b: { at: string }) => a.at.localeCompare(b.at);
  comments.sort(byTime);
  dueDateChanges.sort(byTime);

  return { comments, dueDateChanges, fault: null };
}
