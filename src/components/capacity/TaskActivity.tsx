"use client";

import { useEffect, useId, useRef, useState } from "react";
import s from "@/app/capacity/capacity.module.css";
import type { TaskActivity as Activity, TaskComment } from "@/lib/capacity/asana-comments";
import { COMMENT_MAX, attribution, normaliseComment } from "./comment-text";
import { useViewer } from "./ViewerContext";
import { Toast, useToast } from "./Toast";

// One task's Asana conversation, opened on demand, and the box that adds to it.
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
// ── THE COMPOSER, 6 Sep 2026 ──────────────────────────────────────────────
// This file used to say "no composer": posting writes into a client's Asana,
// every capacity path had been one-way since the sweep was written, and adding
// to a thread was a decision somebody should make on purpose. Leshan made it on
// 6 Sep 2026: comments ship now, through the platform's shared Asana token, with
// the author's name written into the comment as "<Display name>, via HiddenGem
// AI: ..." until PLAN 11's per-person Asana connection exists. Completing a
// task stays read-only; the dot on the row is a dot, never a tick.
//
// So Composer below is the mockup's .composer, and it does what the mockup's
// post handler does: the comment appears in the thread at once under the
// viewer's name, the box clears, .tpre picks up the new count and last line,
// and the toast says "Comment posted to Asana". What the mockup could not do,
// this must: the write can FAIL, and when it does the comment comes back out of
// the thread, the words go back into the box, and a line under it says why.
// That is PLAN 8a's rule for the self-report ("optimistic, and honest when it
// fails"), applied to the one other control on this route that changes stored
// state. The composer must never leave a comment on screen that Asana refused.
//
// The route, /api/v1/capacity/task-comment, is the access boundary. The name
// this file prints and stamps on the optimistic entry comes from ViewerContext
// and is for display; the route resolves the author from the session and posts
// the same prefix whatever this component said.

export type ActivityState = {
  open: boolean;
  loading: boolean;
  loaded: boolean;
  activity: Activity | null;
  toggle: () => void;
  /** The task this state is about, so the composer posts against the row it
   *  sits in and no second prop can name a different one. */
  taskGid: string;
  /** Rewrite the comments in place: the composer's optimistic append, the swap
   *  for what Asana recorded, and the revert when it refused. Functional, so a
   *  read that lands mid-post cannot overwrite a comment being added. */
  patchComments: (fn: (comments: TaskComment[]) => TaskComment[]) => void;
  /** True while a comment is on its way to Asana. Held here rather than inside
   *  the composer so the thread keeps the composer mounted until the answer is
   *  back: a reader who collapses the row mid-post would otherwise lose both
   *  the failure sentence and the words to put back in the box. */
  posting: boolean;
  setPosting: (posting: boolean) => void;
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
  const [posting, setPosting] = useState(false);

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

  const patchComments = (fn: (comments: TaskComment[]) => TaskComment[]) => {
    setActivity((prev) => {
      // Unreachable while a read is in flight (Composer waits for `loading`),
      // so `prev` is the read's answer; the empty shape is for a thread that
      // was never read, which no live path produces and the proof may.
      const base = prev ?? { comments: [], dueDateChanges: [], fault: null };
      return { ...base, comments: fn(base.comments) };
    });
  };

  return { open, loading, loaded, activity, toggle, taskGid, patchComments, posting, setPosting };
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
 * the same test. A comment the composer adds counts: the mockup's post handler
 * builds .tpre on a row that had none and removes the plain button in the same
 * breath, and here both fall out of the one shared test.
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
  // who tabbed on to the Asana link while the fetch ran keeps it, and so does
  // the reader the Composer has already put in the comment box. This mounts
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

/** Which statuses carry a sentence written for the box under the composer.
 *  Everything else the route can answer (400, 404) is a request the composer
 *  cannot produce, and its body is a label, not a sentence. */
const SENTENCE_STATUSES = new Set([429, 502, 503]);

/**
 * The mockup's .composer: a labelled one-row box, Post, and the attribution
 * line. Exported on its own so the proof can render it inside a ViewerProvider
 * and pin the attribution the reader is promised.
 *
 * Mounted only while the thread is open (ActivityThread does that), which is
 * what lets the mount effect be the mockup's `if (open) textarea.focus()`.
 */
export function Composer({
  taskGid,
  taskName,
  busy,
  patch,
  pending: pendingProp,
  setPending: setPendingProp,
}: {
  taskGid: string;
  taskName: string;
  /** True while the thread is still being read. Post waits for it, because an
   *  optimistic comment appended under a read still in flight would be replaced
   *  by that read's answer, and the row would show the comment vanishing. */
  busy: boolean;
  patch: ActivityState["patchComments"];
  /** The row's own in-flight flag (ActivityState.posting). Optional so the
   *  proof can render the composer alone; a live row always supplies it. */
  pending?: boolean;
  setPending?: (posting: boolean) => void;
}) {
  const { name } = useViewer();
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [localPending, setLocalPending] = useState(false);
  const pending = pendingProp ?? localPending;
  const setPending = setPendingProp ?? setLocalPending;
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  // THE MOCKUP FOCUSES THE BOX WHEN THE THREAD OPENS (`if (open)
  // el.querySelector('textarea').focus()`). This mounts only when the thread
  // opens, so mounting IS the thread opening, and it can never run on page
  // load: the reader pressed Activity or the preview line a moment ago, and
  // whether they came to read or to write, the box is where the next keystroke
  // goes. ActivityPreview's own focus effect defers to an element that already
  // holds focus, so the two cannot fight over it.
  useEffect(() => {
    box.current?.focus();
  }, []);

  const ready = normaliseComment(text) !== null;

  async function post() {
    const body = normaliseComment(text);
    if (body === null || pending || busy) return;

    // The optimistic entry. The name is the viewer's and the time is now, both
    // computed here in the handler and never in render, so nothing about this
    // component differs between the server's render and the browser's.
    const tempGid = `pending-${Date.now()}`;
    const optimistic: TaskComment = { gid: tempGid, author: name, at: new Date().toISOString(), text: body, edited: false };
    setPending(true);
    setError(null);
    patch((cs) => [...cs, optimistic]);
    setText("");
    // Post is about to disable itself (the box is empty again), and a disabled
    // button drops focus to <body>. The box is where a second comment starts.
    box.current?.focus();

    let outcome: { ok: true; comment: TaskComment } | { ok: false; message: string };
    try {
      const res = await fetch("/api/v1/capacity/task-comment", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ task: taskGid, text: body }),
      });
      const json = (await res.json().catch(() => null)) as { comment?: TaskComment; error?: unknown } | null;
      if (res.ok && json?.comment) {
        outcome = { ok: true, comment: json.comment };
      } else {
        outcome = {
          ok: false,
          message:
            SENTENCE_STATUSES.has(res.status) && typeof json?.error === "string"
              ? json.error
              : "The comment could not be posted. Nothing was written to Asana.",
        };
      }
    } catch {
      outcome = { ok: false, message: "The comment could not be sent. Check your connection and try again." };
    }

    if (outcome.ok) {
      // What Asana recorded replaces what was guessed: its gid, its timestamp,
      // and the composed text with the prefix the reader was promised.
      const real = outcome.comment;
      patch((cs) => cs.map((c) => (c.gid === tempGid ? real : c)));
      toast.show("Comment posted to Asana");
    } else {
      patch((cs) => cs.filter((c) => c.gid !== tempGid));
      // The words come back, ahead of anything typed since, so nothing is lost
      // to a failed round trip.
      setText((current) => (current ? `${body}\n${current}` : body));
      setError(outcome.message);
    }
    setPending(false);
  }

  return (
    <>
      <div className={s.composer}>
        <label className={s.sr} htmlFor={id}>
          Comment on {taskName}
        </label>
        <textarea
          id={id}
          ref={box}
          rows={1}
          maxLength={COMMENT_MAX}
          placeholder="Add a comment"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className={s.post} disabled={!ready || pending || busy} onClick={() => void post()}>
          Post
        </button>
      </div>
      {/* The same words the route will stamp, from the same function, so the
          reader is never promised one attribution and given another. */}
      <span className={s.attrib}>
        Posts to Asana as <b>{attribution(name)}</b>
      </span>
      {/* aria-live so a refusal is announced, not just painted; it is the only
          way a keyboard or screen reader user learns the comment they watched
          appear has gone again. Always rendered, because the region has to
          exist before the sentence arrives or the announcement is lost. It
          wears .attrib (the thread's own fault-line styling above) only with
          the text, because the class carries a 7px top margin and an empty
          line wearing it would hold the thread open under the box for nothing. */}
      <span className={error ? s.attrib : undefined} role="status" aria-live="polite">
        {error ?? ""}
      </span>
      <Toast message={toast.message} />
    </>
  );
}

export function ActivityThread({ state, taskName }: { state: ActivityState; taskName: string }) {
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

      {/* THE COMPOSER, directly under the comments as the mockup places it,
          and only while the thread is open. .thread is display: none when the
          row is closed, so a box rendered there would be invisible but real:
          it would hold a draft nobody can see and its mount effect would run
          for every row on the page. Mounting on open is what makes the focus
          effect safe (see Composer) and what lets an abandoned draft go when
          the thread closes, which is the mockup's behaviour too. The one
          exception is a post still in flight: the composer stays until Asana
          has answered, so a failure can put the words back and say why. */}
      {state.open || state.posting ? (
        <Composer
          taskGid={state.taskGid}
          taskName={taskName}
          busy={state.loading}
          patch={state.patchComments}
          pending={state.posting}
          setPending={state.setPosting}
        />
      ) : null}

      {/* THE DUE-DATE TRAIL, shown because it is the one thing on this row that
          can move the number above it without any work being done. A task whose
          due date has been rewritten three times is not the same as one that was
          simply late, and until now the board could not tell them apart.
          Measured 26 Aug 2026: 22% of sampled tasks had one, 41 changes across
          60 tasks. Below the composer: it is a footnote about the dates, not part
          of the conversation the box adds to. */}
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
 *  commented on. Once comments have loaded, or the composer has added the first
 *  one, the preview line takes over as the toggle, per the mockup's either/or
 *  rule, and this returns nothing. */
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
