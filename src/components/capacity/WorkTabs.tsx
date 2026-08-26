"use client";

import { useId, useState, type ReactNode } from "react";
import s from "@/app/capacity/capacity.module.css";

// The person page's work panel: its header, its "By client" / "Tasks"
// segmented control, and the two views the control switches between.
//
// ── WHY THIS WAS MISSING ──────────────────────────────────────────────────
// capacity.module.css has carried .seg and .seg.tiny since the port. In the
// approved design this pair of pills is the most prominent control on the
// person page: the panel holds two views of the same week - the client book
// ("Where the load number comes from") and the actual task list ("Live from
// Asana") - and this switches between them. The port built the book, never
// built the task list, and so had nothing to put the control over. The result
// was an account manager who could see how her load split across eleven clients
// and could not see a single task she owed anyone without first pressing into a
// client and coming back out again.
//
// ── BOTH PANES ARE RENDERED ON THE SERVER AND PASSED IN ───────────────────
// `book` and `tasks` arrive as already-rendered children, so ClientBook and the
// task list stay server components and nothing about how they are built moves
// into the browser. This file owns one boolean and the caption that depends on
// it. That is also why the inactive pane is kept mounted and hidden with
// [hidden] rather than unmounted: switching back is instant, and the panel does
// not resize under the pointer while React rebuilds a list of forty rows.
//
// [hidden] is honoured here rather than assumed: the sheet's own
// `:where(.root) [hidden] { display: none !important }` is the rescoped form of
// the mockup's `[hidden]` rule, and it is what makes the hidden pane take no
// space. Without it the attribute would still hide the content but a
// `display: flex` on .worklist would keep the box.
//
// aria-pressed rather than a tablist, because that is what the stylesheet
// styles - `.seg button[aria-pressed="true"]` is the filled accent pill - and
// because these are two views of one panel rather than a set of tab panels.

export default function WorkTabs({
  title,
  bookCaption,
  tasksCaption,
  book,
  tasks,
}: {
  title: string;
  /** The caption beside the title. The mockup rewrites it on every press
   *  (setTab's `wSub`), because "Where the load number comes from" describes
   *  the book and says nothing true about a task list. */
  bookCaption: string;
  tasksCaption: string;
  book: ReactNode;
  tasks: ReactNode;
}) {
  const [showing, setShowing] = useState<"clients" | "tasks">("clients");
  const onClients = showing === "clients";
  const uid = useId();
  const bookId = `${uid}-book`;
  const tasksId = `${uid}-tasks`;

  return (
    <>
      <div className={s.ph}>
        <h2>{title}</h2>
        <span className={s.n}>{onClients ? bookCaption : tasksCaption}</span>
        <span className={s.spacer} />
        {/* aria-controls names the pane each pill reveals. aria-pressed already
            announces WHICH is active; without aria-controls nothing connects the
            press to the region that changed, so a screen-reader user is told the
            button toggled and left to find the consequence. */}
        <span className={`${s.seg} ${s.tiny}`} role="group" aria-label="How to read this workload">
          <button
            type="button"
            aria-pressed={onClients}
            aria-controls={bookId}
            onClick={() => setShowing("clients")}
          >
            By client
          </button>
          <button
            type="button"
            aria-pressed={!onClients}
            aria-controls={tasksId}
            onClick={() => setShowing("tasks")}
          >
            Tasks
          </button>
        </span>
      </div>
      {/* BOTH panes carry .worklist, the sheet's scroll box - `flex: 1 1 0;
          overflow: auto; min-height: 0`. Giving it to only one of them left the
          other unbounded inside .work's flex column, and a long task list ran
          straight out of the panel and over the page footer. */}
      <div className={s.worklist} id={bookId} hidden={!onClients}>
        {book}
      </div>
      <div className={s.worklist} id={tasksId} hidden={onClients}>
        {tasks}
      </div>
    </>
  );
}
