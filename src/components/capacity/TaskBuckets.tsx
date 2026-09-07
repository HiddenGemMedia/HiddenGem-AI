"use client";

import { useId, useRef, useState } from "react";
import s from "@/app/capacity/capacity.module.css";
import type { ClientTask, TaskBucket } from "./read";
import { dueLabel, estimateLabel, movedLabel, staleDays, touchedLabel } from "./model";
import { effectiveDueDate } from "@/lib/capacity/lateness";
import { useTaskActivity, ActivityPreview, ActivityThread, ActivityButton } from "./TaskActivity";

// The task list, bucketed by urgency, for BOTH surfaces that show tasks: one
// client's work and one person's whole week. The mockup says why there is only
// one of these - "One task renderer for both surfaces: a person's whole week and
// a single client's work. Two implementations would drift the moment either
// changed" (capacity-dashboard.html, above renderTaskList) - and that reasoning
// is why this is a component rather than two copies.
//
// ── WHY THIS EXISTS AT ALL ────────────────────────────────────────────────
// capacity.module.css has carried .tabs, .tab, .tab .tn, .tab.urgent .tn and
// .tlist since the port, complete with the sticky header, the selected-tab
// underline and the red count pill, and NOTHING in the codebase ever rendered
// one. The client page shipped as a single flat <ul class="worklist"> instead.
// So a client with forty open tasks was forty rows in one scroll, with no
// count per urgency and no way to look at just what is late - the largest
// single difference between the approved design and the live page.
//
// ── FIVE BUCKETS, NOT THE MOCKUP'S FOUR, AND THAT IS DELIBERATE ───────────
// The mockup's bucket() returns 0-3 and its list is DATED WORK ONLY: undated
// tasks never enter it, and its zero-item message says so out loud ("Undated
// work still exists and is not counted here"). Our reader applies no such
// filter - loadClientTasks selects on assignee and boards, nothing else - and
// ClientTask.kind carries a fifth value, no_due_date, for the 934 open tasks in
// this workspace that have none. Dropping those rows to match the mockup's
// bucket count would hide real work behind a design detail, so they get their
// own tab. It is last because undated work is the least urgent thing on the
// page, not because it matters least.
//
// ── IT OPENS ON THE MOST URGENT BUCKET THAT HAS ANYTHING IN IT ────────────
// Same rule as the mockup's `byBucket.findIndex(x => x.length)`. Opening on
// Overdue when Overdue is empty would show the all-clear sentence to somebody
// whose actual work is one tab away, and opening on the first tab regardless
// would bury a late task behind a tab nobody pressed.
//
// ── THE WORDS ON A ROW ARE THE MOCKUP'S, COMPUTED IN model.ts ─────────────
// The meta line reads, in order: the client (person surface only), the due
// line, the touch line, the estimate. The due line is dueLabel's, "Due 3 Sep,
// 2 days ago" / "Due today, 5 Sep" / "Due Thu 11 Sep", so the relative phrase
// carries the urgency and the date answers "when exactly". The touch line is
// touchedLabel's "touched N days ago", turning amber and reading "untouched for
// N days" only when staleDays says the task is late AND nobody has been near it
// for a week - the one signal on the row that is not already said by its tab.
// It is omitted entirely when the sweep stored no timestamp, because "touched
// at an unknown time" is not a fact about the task. The estimate is printed in
// Asana's own shape and only when there is one; the row does not say "no
// estimate", because an absent figure is not a finding.
//
// ── THE CLOCK IS A PROP, AND THIS FILE NEVER READS ITS OWN ────────────────
// This is a client component, and the due line, the touch line and the stale
// reading are all words computed against "now". With the helpers left to their
// default clock, the server rendered them at one instant and the browser
// re-rendered them at another: across midnight, or for a browser whose clock
// runs behind, "Due today" on the server was "Due yesterday" on the client, and
// React reported a hydration mismatch on the one line the row exists to print.
// So the instant arrives from the server as a string (`now`), computed once by
// the server component that renders this list, and both renders count from it.
// Nothing in this file may call new Date() with no argument.

export type TaskSurface = "client" | "person";

/** The client (or board) a task belongs to, for the person-level list. Null on
 *  the client surface, where every row is the same client and printing it on
 *  each one is forty repetitions of the page's own title. */
export type BucketTask = ClientTask & { sub?: string | null };

type Bucket = {
  key: TaskBucket;
  label: string;
  /** The mockup's own per-bucket sentence, verbatim for the four it defines. */
  empty: string;
};

// ── THE FIRST TAB IS "LATE", AND LATE IS THE BOARD'S RULE, NOT THE CALENDAR'S ──
// Since 6 Sep 2026 a task is late when it is still open and due before the Monday
// of the current week, judged against the earlier of the first due date the
// platform saw on it and the one it carries now (src/lib/capacity/lateness.ts has
// the measurements). The sweep computes that flag per task and the week's late
// count from the same flag, and read.ts turns flag plus calendar kind into
// ClientTask.bucket. So a task due last Friday and still open on Sunday sits under
// "This week", not "Late", and the count above the tabs agrees. Nothing in this
// file compares a date to a clock to decide a tab.
const BUCKETS: Bucket[] = [
  { key: "late", label: "Late", empty: "Nothing here is late." },
  { key: "today", label: "Today", empty: "Nothing is due today." },
  { key: "this_week", label: "This week", empty: "Nothing else is due this week." },
  { key: "later", label: "Later", empty: "Nothing scheduled beyond this week." },
  { key: "undated", label: "Undated", empty: "Everything here carries a due date." },
];

function TaskRow({ t, surface, now }: { t: BucketTask; surface: TaskSurface; now: Date }) {
  // `late` is the sweep's own flag, the same one the tab this row sits under and
  // the count on the board are derived from. The words on the due line are
  // computed from the date against the clock, in the sweep's own New York
  // calendar (see model.ts), and the amber "untouched" reading is gated on BOTH:
  // the sweep has to call it late and the calendar has to agree that the judged
  // date has passed. The two can still part for up to a sweep interval after
  // midnight, when the calendar has moved and the stored flag has not, and the
  // gate keeps the one row that reads as stale from sitting under the wrong tab
  // in that window.
  const late = t.late;
  const judged = effectiveDueDate(t.firstDue, t.due);
  const stale = late ? staleDays(judged, t.modifiedAt, now) : null;
  // A moved or removed date is said on the row, once, in words: the date it is
  // judged by, beside the date it carries now (or "No due date"). Only when they
  // differ, so an unmoved task says nothing extra. This is the one place a reader
  // can see that a task's current due date is not the date it was given.
  const moved = judged !== null && judged !== t.due ? movedLabel(judged, t.due) : null;
  const touched = touchedLabel(t.modifiedAt, now);
  const est = estimateLabel(t.estimatedMinutes);
  // `open` on the <li> is what the whole expanded state keys off in the sheet
  // (.task.open .thread, .task.open .chev, .task.open .tpre), so the row owns
  // the state and places the three parts into the grid slots they are styled
  // for. See TaskActivity.tsx for why it is not one component.
  const activity = useTaskActivity(t.gid);
  return (
    <li className={activity.open ? `${s.task} ${s.open}` : s.task}>
      {/* Decorative: the due line says the same thing in words ("2 days ago",
          "today", "No due date"), and so does the tab the row sits under, so a
          screen reader announcing the dot too would say it three times. */}
      <span className={s.tkind} data-kind={t.bucket} aria-hidden="true" />
      <span className={s.ttl}>{t.name}</span>
      <span className={s.tmeta}>
        {/* The client, on a person's whole-week list only, as a PLAIN span: the
            mockup's taskRow prints its sub the same way (`sub: function (t) {
            return t.c; }`, then `'<span>' + sub + '</span>'`). Not .who, which
            this module defines as the identity panel's header - flex, 14px of
            padding and a hairline underneath - so every row wearing it grew a
            rule under the client name and 14px of height that the mockup's
            compact grey rows do not have. `.tmeta .who` restyles weight and
            colour only and does not take those away. */}
        {surface === "person" && t.sub ? <span>{t.sub}</span> : null}
        <span className={late ? `${s.due} ${s.late}` : s.due}>{dueLabel(t.due, now)}</span>
        {moved !== null ? <span className={s.touch}>{moved}</span> : null}
        {stale !== null ? (
          <span className={`${s.touch} ${s.stale}`}>untouched for {stale} days</span>
        ) : touched !== null ? (
          <span className={s.touch}>{touched}</span>
        ) : null}
        {est !== null ? <span>{est}</span> : null}
      </span>
      <ActivityPreview state={activity} />
      <ActivityThread state={activity} taskName={t.name} />
      <span className={s.tacts}>
        <ActivityButton state={activity} taskName={t.name} />
        {/* rel travels with target=_blank as the reverse-tabnabbing guard. */}
        {t.url ? (
          <a
            className={`${s.iconbtn} ${s.asana}`}
            href={t.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Asana
            <span className={s.ext} aria-hidden="true">
              &#8599;
            </span>
            {/* Each link's accessible name carries its own task, or a screen
                reader hears "Asana" forty times with nothing to tell them
                apart. */}
            <span className={s.lbl}> {t.name} (opens in a new tab)</span>
          </a>
        ) : null}
      </span>
    </li>
  );
}

export default function TaskBuckets({
  tasks,
  surface,
  now,
  showAllClear = true,
}: {
  tasks: BucketTask[];
  surface: TaskSurface;
  /** The instant the server rendered with, as an ISO string, so the server and
   *  the browser count "today" from the same clock. See the header note. */
  now: string;
  /**
   * Whether a list with nothing late may say so. The all-clear is a claim about
   * the whole list, and a caller whose read degraded knows the list may be short
   * when this component does not - so the caller that owns the fault passes
   * false, and the tick never sits over a read that failed. PLAN 8a.
   */
  showAllClear?: boolean;
}) {
  const uid = useId();
  // The one Date in this file, and it is made FROM the prop, never from the
  // browser's clock.
  const clock = new Date(now);
  const byBucket = BUCKETS.map((b) => tasks.filter((t) => t.bucket === b.key));
  const firstFull = byBucket.findIndex((x) => x.length > 0);
  const [active, setActive] = useState(firstFull === -1 ? 0 : firstFull);
  const barRef = useRef<HTMLDivElement>(null);

  // Roving tabindex, per the tablist pattern: one tab in the tab order, arrows
  // move between them. The mockup wires the same four keys.
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const last = BUCKETS.length - 1;
    const next =
      e.key === "ArrowRight"
        ? active + 1
        : e.key === "ArrowLeft"
          ? active - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0 || next > last) return;
    e.preventDefault();
    setActive(next);
    barRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  }

  const rows = byBucket[active];
  // The mockup's rule: a list with work in it and none of it late gets the tick
  // above the tabs. Keyed on the sweep's late flag, the same one the Late tab's
  // count comes from, so the tick and a red pill can never show together.
  const nothingLate = showAllClear && tasks.length > 0 && byBucket[0].length === 0;

  // NO SCROLL BOX OF ITS OWN. .worklist - `flex: 1 1 0; overflow: auto;
  // min-height: 0` - is the caller's, because the two callers put it in
  // different places: the client page has one pane and the person page has two,
  // only one of them showing. Rendering it here as well nested one scroll box
  // inside another on the person page, and the inner one, being `flex: 1 1 0`
  // inside a parent that was not a flex column, never got a bounded height at
  // all - so the task list grew straight through the bottom of the panel and
  // out over the page footer. .tabs is `position: sticky; top: 0`, so it sticks
  // to whichever .worklist the caller wrapped this in.
  return (
    <>
      {/* THE ALL-CLEAR OVER A LIST THAT IS NOT EMPTY. The mockup prints this
          above the tabs whenever nothing in the list is late, so the most
          common good state on this board - a dozen tasks and none of them
          overdue - reads as a result rather than a blank. The empty list is the
          caller's to describe, because only the caller knows whether "nothing
          here" means up to date, unmapped, or unreadable. */}
      {nothingLate ? (
        <div className={s.clear}>
          <span className={s.mk} aria-hidden="true">
            ✓
          </span>
          <span className={s.bd}>
            <b>Nothing is late</b>
            <span>Nothing here was carried past the week it was due.</span>
          </span>
        </div>
      ) : null}

      <div
        className={s.tabs}
        role="tablist"
        aria-label="Filter work by when it is due"
        ref={barRef}
        onKeyDown={onKeyDown}
      >
        {BUCKETS.map((b, i) => {
          const n = byBucket[i].length;
          return (
            <button
              type="button"
              key={b.key}
              // .urgent is the red count pill, and it is the mockup's condition
              // unchanged: the FIRST bucket, and only when it has something in
              // it. An empty Overdue tab wearing a red zero would be the page
              // raising an alarm about good news.
              className={i === 0 && n > 0 ? `${s.tab} ${s.urgent}` : s.tab}
              role="tab"
              id={`${uid}-t${i}`}
              aria-controls={`${uid}-p`}
              aria-selected={i === active}
              tabIndex={i === active ? 0 : -1}
              onClick={() => setActive(i)}
            >
              {b.label}
              <span className={s.tn}>{n}</span>
            </button>
          );
        })}
      </div>

      {/* tabIndex 0 on the panel, per the tablist pattern: the rows inside hold
          controls, but the panel itself is where focus lands after the tabs,
          and without a tab stop a keyboard reader goes from the tab straight
          into the first row's buttons with nothing announcing the region. */}
      <div role="tabpanel" id={`${uid}-p`} aria-labelledby={`${uid}-t${active}`} tabIndex={0}>
        {rows.length === 0 ? (
          <div className={s.clear}>
            <span className={s.mk} aria-hidden="true">
              ✓
            </span>
            <span className={s.bd}>
              <b>{BUCKETS[active].empty}</b>
            </span>
          </div>
        ) : (
          <ul className={s.tlist}>
            {rows.map((t) => (
              <TaskRow t={t} surface={surface} now={clock} key={t.gid} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
