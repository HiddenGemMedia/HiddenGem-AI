"use client";

import { useEffect, useRef, useState } from "react";
import s from "@/app/capacity/capacity.module.css";
import type { TaskActivity as Activity } from "@/lib/capacity/asana-comments";

// One task's Asana conversation, opened on demand.
//
// ── WHY A HOOK PLUS THREE PARTS, RATHER THAN ONE COMPONENT ────────────────
// The stylesheet places the pieces at three different points of the .task grid:
// .tpre at (column 2, row 3), .thread at (column 2 / -1, row 4), and the button
// inside .tacts at column 3. A single component returning all three would have
// to sit in one of those slots and break the other two, so the row places the
// parts and this file owns the state and the fetch.
//
// ── WHY IT IS FETCHED ON EXPAND AND NOT WITH THE PAGE ─────────────────────
// Asana has no bulk stories endpoint, so comments cost one request per task.
// Loading them with the page would put 1,556 requests behind a screen built on
// the promise that it never waits on Asana, to show something measured on
// 26 Aug 2026 at 7% coverage (4 of 60 sampled tasks, six comments in total).
// Opening a row costs one request, for the row somebody asked about. That is
// also what the approved mockup does: .tpre is a collapsed line and .thread
// does not exist until it is expanded.
//
// ── NO COMPOSER ───────────────────────────────────────────────────────────
// The mockup has a textarea and a Post button. Posting writes into a client's
// Asana, and every capacity path has been one-way since the sweep was written.
// Showing what is already there is a read; adding to it is a decision somebody
// should make on purpose.

export type ActivityState = {
  open: boolean;
  loading: boolean;
  loaded: boolean;
  activity: Activity | null;
  toggle: () => void;
};

const UNREADABLE: Activity = {
  comments: [],
  dueDateChanges: [],
  fault: "This task's activity could not be read.",
};

export function useTaskActivity(taskGid: string): ActivityState {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [activity, setActivity] = useState<Activity | null>(null);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || loaded || loading) return;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/v1/capacity/task-activity?task=${encodeURIComponent(taskGid)}`, {
          headers: { Accept: "application/json" },
        });
        // 404 is what the route returns for "not yours" as well as "no such
        // task", deliberately. Neither is worth alarming about on a row.
        setActivity(res.ok ? ((await res.json()) as Activity) : UNREADABLE);
      } catch {
        setActivity(UNREADABLE);
      }
      setLoading(false);
      setLoaded(true);
    })();
  };

  return { open, loading, loaded, activity, toggle };
}

/** "3 days ago". Absolute date past a fortnight, because "37 days ago" is
 *  arithmetic the reader has to undo to place it in a month. */
function ago(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days <= 14) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function initial(name: string): string {
  const c = name.trim()[0];
  return c ? c.toUpperCase() : "?";
}

function Person({ name, at, tag }: { name: string; at: string; tag?: string }) {
  return (
    <>
      <span className={s.ini} aria-hidden="true">
        {initial(name)}
      </span>
      <div className={s.bd}>
        <div className={s.au}>
          {name}
          {tag ? <em className={s.role}>{tag}</em> : null}
          <span>{ago(at)}</span>
        </div>
      </div>
    </>
  );
}

/** True once the row's conversation has been read and holds at least one
 *  comment. Shared by the two parts below so they cannot disagree about which
 *  of them is on screen. */
function hasComments(state: ActivityState): boolean {
  return (state.activity?.comments.length ?? 0) > 0;
}

/**
 * The preview line. Only rendered once a conversation is known to exist.
 *
 * The mockup draws .tpre with the last comment already in it because its data
 * was a fixture; ours is the very thing the request goes to find. So the closed
 * state is the mockup's OTHER affordance for the same job - the .iconbtn it
 * draws on rows with no thread - and .tpre appears once there is something to
 * preview. Same classes, same grammar, no invented chrome.
 *
 * EITHER THE PREVIEW OR THE BUTTON, NEVER BOTH. That is the mockup's rule
 * (`thread ? '' : '<button class="iconbtn cbtn">'`): once a row has a
 * conversation, the preview carries the count and opens the thread, and a second
 * control doing the same job beside it is clutter. ActivityButton steps aside on
 * the same test.
 */
export function ActivityPreview({ state }: { state: ActivityState }) {
  const comments = state.activity?.comments ?? [];
  const last = comments[comments.length - 1];
  const has = last !== undefined;
  const button = useRef<HTMLButtonElement>(null);
  // FOCUS FOLLOWS THE CONTROL. This button appears in the same commit that
  // removes ActivityButton, and the reader who asked for the thread is standing
  // on ActivityButton when it goes: the browser drops their focus to <body>, and
  // in a list of forty rows that is their place lost at the moment the thread
  // they opened arrives. SelfReport.tsx forbids the same failure for its own
  // buttons. The mockup does not have it, because its thread is known at render
  // time and the button never vanishes under anybody; ours is fetched, so the
  // swap has to carry focus with it. Only when focus was actually lost: a reader
  // who tabbed on to the Asana link while the fetch ran keeps it. This mounts
  // only after a press on the button it replaces, so it can never take focus on
  // page load.
  useEffect(() => {
    if (!has) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    button.current?.focus();
  }, [has]);
  if (!last) return null;
  return (
    <button
      ref={button}
      type="button"
      className={`${s.tpre} ${s.cbtn}`}
      aria-expanded={state.open}
      onClick={state.toggle}
    >
      <span className={s.pv}>
        <b>{last.author}</b> {last.text}
      </span>
      <span className={s.pn}>
        {comments.length} {comments.length === 1 ? "comment" : "comments"}
        <span className={s.chev} aria-hidden="true">
          &rsaquo;
        </span>
      </span>
    </button>
  );
}

export function ActivityThread({ state }: { state: ActivityState }) {
  const comments = state.activity?.comments ?? [];
  const changes = state.activity?.dueDateChanges ?? [];
  return (
    <div className={s.thread}>
      {state.loading ? <span className={s.attrib}>Reading Asana&hellip;</span> : null}
      {state.loaded && state.activity?.fault ? <span className={s.attrib}>{state.activity.fault}</span> : null}

      {comments.length > 0 ? (
        <div className={s.cmts}>
          {comments.map((c) => (
            <div className={s.cmt} key={c.gid}>
              <Person name={c.author} at={c.at} tag={c.edited ? "edited" : undefined} />
              <div className={s.tx}>{c.text}</div>
            </div>
          ))}
        </div>
      ) : null}

      {state.loaded && !state.activity?.fault && comments.length === 0 ? (
        <span className={s.attrib}>No comments on this task in Asana.</span>
      ) : null}

      {/* THE DUE-DATE TRAIL, shown because it is the one thing on this row that
          can move the number above it without any work being done. A task whose
          due date has been rewritten three times is not the same as one that was
          simply late, and until now the board could not tell them apart.
          Measured 26 Aug 2026: 22% of sampled tasks had one, 41 changes across
          60 tasks. */}
      {changes.length > 0 ? (
        <>
          <span className={s.attrib}>
            <b>
              {changes.length} due-date {changes.length === 1 ? "change" : "changes"}
            </b>{" "}
            on this task
          </span>
          <div className={s.cmts}>
            {changes.map((d) => (
              <div className={s.cmt} key={d.gid}>
                <Person name={d.author} at={d.at} />
                <div className={s.tx}>{d.text}</div>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The toolbar control. Present until the row is known to have comments, so a
 *  row with no conversation is still openable - which is how anybody learns
 *  there is none, and how the due-date trail is reachable on a task nobody has
 *  commented on. Once comments have loaded the preview line takes over as the
 *  toggle, per the mockup's either/or rule, and this returns nothing. */
export function ActivityButton({ state, taskName }: { state: ActivityState; taskName: string }) {
  if (hasComments(state)) return null;
  return (
    <button type="button" className={`${s.iconbtn} ${s.cbtn}`} aria-expanded={state.open} onClick={state.toggle}>
      Activity
      <span className={s.chev} aria-hidden="true">
        &rsaquo;
      </span>
      <span className={s.lbl}> on {taskName}</span>
    </button>
  );
}
