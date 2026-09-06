import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { viewerDisplayName } from "@/components/capacity/viewer-name";
import { composeComment, normaliseComment } from "@/components/capacity/comment-text";
import { asanaConfigured, asanaFetch } from "@/lib/ops-agent/asana";
import { NET_TIMEOUT } from "@/lib/net/timeout";
import type { TaskComment } from "@/lib/capacity/asana-comments";

// Post one comment on one task into Asana, from the capacity board.
//
//   POST { task: <asana task gid>, text: string }
//   ->   { comment: TaskComment }
//
// ── THIS IS THE FIRST WRITE INTO ASANA FROM /capacity ─────────────────────
// Every capacity path was one-way, sweep to screen, until this file. PLAN 11
// says why a write path is wanted at all (a board where seeing the work and
// acting on it are two different tabs becomes a report nobody opens) and sets
// one condition on it: attribution. The platform talks to Asana through one
// shared Personal Access Token, and every call it makes is recorded against
// whoever owns that token. Shipped naively, Nicole's comment would enter
// Asana's history as somebody else's. Quietly, and for everyone.
//
// ── WHY IT SHIPS ON THE SHARED TOKEN ANYWAY, AND WHAT MAKES THAT ACCEPTABLE
// Leshan's decision, 6 Sep 2026: ship comments NOW, through the shared token,
// with the author's name written into the comment itself. composeComment
// (comment-text.ts) prefixes every comment with "<Display name>, via HiddenGem
// AI: " so a reader in Asana sees who wrote it and from where, whatever the
// author column says. That column showing the token's owner is accepted until
// PLAN 11's per-person Asana OAuth exists; when it does, that connection
// replaces this route's token and its prefix, and "via HiddenGem AI" is the
// search that finds every comment posted before it.
//
// Completing a task is NOT part of this. The status dot on the row stays a dot
// and there is no tick. Comments only, per the same decision.
//
// ── THE NAME COMES FROM THE SESSION, NEVER FROM THE REQUEST ───────────────
// The body carries a task and a text and nothing else. The author is the
// signed-in email, resolved to a display name through the staff registry
// (viewer-name.ts, PLAN 7: by identity, never by name). When the registry
// cannot name them the prefix carries the email address, not a guess: a wrong
// name in a client's Asana thread is permanent. So nothing a browser sends can
// make a comment appear to be from someone else.
//
// ── THIS ROUTE IS THE ACCESS BOUNDARY, in the task-activity route's words ─
// It is a URL anybody with a session can POST to, so it makes the whole
// decision itself, and it is the same decision /capacity/[person] makes:
//
//   management                       -> any task
//   an account manager               -> only tasks assigned to her
//   anyone else, or not signed in    -> 404
//
// The assignee is read from capacity_tasks, never from the caller and never
// from Asana, and a task the caller may not touch returns exactly what a task
// that does not exist returns. Not 403, which would confirm the id is real and
// let this endpoint enumerate the workspace one gid at a time. Same rule, same
// reason, as the task-activity route beside this one.
//
// ── ONE ATTEMPT, NEVER TWO ────────────────────────────────────────────────
// Nothing here retries. A comment that times out on the way back may still
// have landed, and a second attempt would post it twice, so on a timeout the
// caller is told to check the task before posting again rather than this route
// deciding for them. asanaFetch's own retry on 429 is the one exception and it
// is safe: Asana answers 429 BEFORE processing a request, so a retried 429
// cannot have posted anything.
//
// ── WHAT IS LOGGED ────────────────────────────────────────────────────────
// The task gid and the status, and nothing else. Never the comment text, which
// is a client conversation; never the token, which asanaFetch does not surface
// anyway; never the email, which the status line does not need.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The Asana call is bounded at NET_TIMEOUT.standard (15s) and the read before
// it is one indexed lookup, so the route gives up before the platform does and
// can say what failed. Same figure as its two siblings.
export const maxDuration = 25;

const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });
const BAD_REQUEST = () => NextResponse.json({ error: "Bad request" }, { status: 400 });
// Never cached at the edge: the answer is one person's comment on one client's
// task, and the response varies by who is asking.
const NO_STORE = { "Cache-Control": "no-store" };

/** A sentence the composer can show, at the status that explains it. */
function refuse(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

// ── A LIGHT RATE LIMIT, PER INSTANCE ───────────────────────────────────────
// The jarvis route's sliding window, and the same honesty about it: each
// serverless instance counts on its own, so the effective limit is this figure
// times the number of warm instances. Twenty comments a minute is more than
// anyone types and fewer than a stuck key or a script produces, which is the
// case it exists for: every request past the session check is a write into a
// client's Asana. Counted AFTER the ownership check, so a probe of tasks that
// are not the caller's is answered by the 404 above and never learns the
// limit exists.
const RATE = { limit: 20, windowMs: 60_000 } as const;
const posted = new Map<string, number[]>();
function overLimit(email: string, now = Date.now()): boolean {
  const recent = (posted.get(email) ?? []).filter((t) => now - t < RATE.windowMs);
  recent.push(now);
  posted.set(email, recent);
  return recent.length > RATE.limit;
}

type Body = { task: string; text: string };

/** The body, shape-checked. "bad" is a 400: the request is not a comment. Any
 *  question about the TASK is answered below, and with the route's one 404, so
 *  a probe cannot tell a malformed gid from a task it may not see. */
function parseBody(raw: unknown): Body | "bad" {
  if (!raw || typeof raw !== "object") return "bad";
  const task = (raw as { task?: unknown }).task;
  if (typeof task !== "string") return "bad";
  const text = normaliseComment((raw as { text?: unknown }).text);
  if (text === null) return "bad";
  return { task: task.trim(), text };
}

export async function POST(req: NextRequest) {
  // ── CROSS-SITE POSTS ARE REFUSED BEFORE ANYTHING IS SPENT ──────────────────
  // A cookie-authenticated POST that WRITES. A form on another site can submit
  // to it with the viewer's session cookie attached; it cannot read the answer,
  // but here the answer is not the point: the request would post a comment into
  // a client's Asana under the viewer's name. Browsers stamp Sec-Fetch-Site on
  // every request they make: the composer's own fetch is "same-origin", a
  // navigation typed into the bar is "none", and anything else ("cross-site",
  // "same-site") is a page that is not this one. A request with no header at
  // all is an old browser or a non-browser client and is let through to the
  // session check, which is the boundary that actually decides. Refused with
  // the route's one answer, so a probe learns nothing about which check it
  // failed.
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return NOT_FOUND();

  const viewer = await resolveCapacityViewer();
  if (!viewer) return NOT_FOUND();

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return BAD_REQUEST();
  }
  const parsed = parseBody(raw);
  if (parsed === "bad") return BAD_REQUEST();

  // Shape-checked before it reaches a query or Asana. Asana task ids are
  // decimal strings; anything else is not a task and is not worth a round trip.
  const gid = parsed.task;
  if (!/^\d{1,25}$/.test(gid)) return NOT_FOUND();

  // Who owns this task, per OUR record of the last sweep. The task-activity
  // route's check, unchanged, for its reasons: asking Asana would be a round
  // trip before the authorisation decision, and capacity_tasks is the row the
  // page rendered from, so the two cannot disagree about who owns what.
  const db = getOpsDb();
  const { data, error } = await db
    .from("capacity_tasks")
    .select("assignee_email")
    .eq("task_gid", gid)
    .maybeSingle();

  // A read failure is not "you may not touch this", but it is also not a
  // reason to write, so it fails closed like every other branch here.
  if (error || !data) return NOT_FOUND();

  const owner = String((data as { assignee_email: string | null }).assignee_email ?? "")
    .trim()
    .toLowerCase();
  if (!viewer.isManagement && owner !== viewer.email.trim().toLowerCase()) return NOT_FOUND();

  if (overLimit(viewer.email)) {
    return refuse("That is a lot of comments in one minute. Give it a moment and post again.", 429);
  }

  if (!asanaConfigured()) {
    return refuse("Asana is not connected on this platform, so the comment could not be posted.", 503);
  }

  // THE AUTHOR, from the session. See the header.
  const author = await viewerDisplayName(viewer.email);
  const text = composeComment(author, parsed.text);

  let res: Awaited<ReturnType<typeof asanaFetch>>;
  try {
    res = await asanaFetch(`/tasks/${gid}/stories`, {
      method: "POST",
      // Plain text, not html_text: nothing here needs formatting, and `text` is
      // the field asana-comments.ts reads back, so the comment reads on the
      // board exactly as it was posted.
      body: JSON.stringify({ data: { text } }),
      // ONE deadline and ONE attempt. asanaFetch takes a caller's signal in
      // place of its own 20s, and there is no loop around this call: a retry
      // could post the same comment twice.
      signal: AbortSignal.timeout(NET_TIMEOUT.standard),
    });
  } catch (err) {
    const timedOut = (err as { name?: unknown } | null)?.name === "TimeoutError";
    console.error(`[capacity/task-comment] task ${gid}: Asana ${timedOut ? "timed out" : "unreachable"}`);
    return refuse(
      timedOut
        ? "Asana did not answer in time. Check the task in Asana before posting again, in case the comment landed."
        : "Asana could not be reached, so the comment was not posted. Try again in a moment.",
      502
    );
  }
  if (!res.ok) {
    console.error(`[capacity/task-comment] task ${gid}: Asana ${res.status}`);
    // 403 and 404 here are a task the token cannot see, said plainly; anything
    // else is Asana refusing, and the number is what support will ask for.
    return refuse(
      res.status === 403 || res.status === 404
        ? "This task is not visible to the platform's Asana connection, so the comment could not be posted."
        : `Asana did not accept the comment (HTTP ${res.status}). Nothing was posted; try again in a moment.`,
      502
    );
  }

  // What Asana recorded, in the shape the thread already renders. The text is
  // the author's own words, not the composed string: the read side
  // (asana-comments.ts) lifts the "<name>, via HiddenGem AI: " prefix back off
  // every comment it reads, so a comment must look the same the moment it is
  // posted as it does after a reload. In Asana itself the prefix stays visible.
  const story = (res.body as { data?: { gid?: unknown; created_at?: unknown } } | null)?.data ?? {};
  const comment: TaskComment = {
    gid: typeof story.gid === "string" && story.gid ? story.gid : `posted-${Date.now()}`,
    author,
    at: typeof story.created_at === "string" && story.created_at ? story.created_at : new Date().toISOString(),
    text: parsed.text,
    edited: false,
  };
  return NextResponse.json({ comment }, { headers: NO_STORE });
}
