"use client";

import { useId, useRef, useState } from "react";
import s from "@/app/capacity/capacity.module.css";
import type { ClientTask } from "./read";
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

export type TaskSurface = "client" | "person";

/** The client (or board) a task belongs to, for the person-level list. Null on
 *  the client surface, where every row is the same client and printing it on
 *  each one is forty repetitions of the page's own title. */
export type BucketTask = ClientTask & { sub?: string | null };

type Bucket = {
  key: ClientTask["kind"];
  label: string;
  /** The mockup's own per-bucket sentence, verbatim for the four it defines. */
  empty: string;
};

const BUCKETS: Bucket[] = [
  { key: "overdue", label: "Overdue", empty: "Nothing is overdue here." },
  { key: "due_today", label: "Today", empty: "Nothing is due today." },
  { key: "due_soon", label: "This week", empty: "Nothing else is due this week." },
  { key: "due_later", label: "Later", empty: "Nothing scheduled beyond this week." },
  { key: "no_due_date", label: "Undated", empty: "Everything here carries a due date." },
];

const KIND_WORD: Record<ClientTask["kind"], string> = {
  overdue: "past due",
  due_today: "due today",
  due_soon: "due soon",
  due_later: "later",
  no_due_date: "undated",
};

/** "14 Aug", or "14 Aug 2027" when it is not the year we are standing in. The
 *  year is dropped in the common case because forty due dates all reading 2026
 *  is forty repetitions of the one thing every row agrees about. */
function dueLabel(iso: string | null): string {
  if (!iso) return "No due date";
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const sameYear = d.getUTCFullYear() === new Date().getUTCFullYear();
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

/** Minutes as somebody entered them. Not folded into hours below 90, because
 *  "45 min" is the number that was typed and "0.8h" is arithmetic done to it. */
export function estimateLabel(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes < 90) return `${minutes} min`;
  const hours = minutes / 60;
  return `${hours % 1 === 0 ? hours : hours.toFixed(1)}h`;
}

/** THE SIGNAL THAT MATTERS, and it is the mockup's rule unchanged:
 *  `isStale(t) = t.d < 0 && t.touched >= 7`. Late AND nobody has been near it.
 *
 *  Late on its own is already said by the row's colour and by the tab it sits
 *  under, so repeating it adds nothing. A task that is late but was edited this
 *  morning is being worked; one that is late and has not been touched in a
 *  fortnight is the one to ask about, and until now the page could not tell
 *  them apart - capacity_tasks.task_modified_at was swept on every pass and
 *  never read.
 *
 *  Returns null rather than a "touched 2 days ago" line for the healthy case:
 *  .tmeta .touch.stale is styled amber precisely because it is meant to be
 *  rare, and printing a touch date on every row would spend that colour on
 *  noise. */
function staleDays(t: BucketTask): number | null {
  if (t.kind !== "overdue" || !t.modifiedAt) return null;
  const at = new Date(t.modifiedAt).getTime();
  if (Number.isNaN(at)) return null;
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days >= 7 ? days : null;
}

function TaskRow({ t, surface }: { t: BucketTask; surface: TaskSurface }) {
  const est = estimateLabel(t.estimatedMinutes);
  const stale = staleDays(t);
  // `open` on the <li> is what the whole expanded state keys off in the sheet
  // (.task.open .thread, .task.open .chev, .task.open .tpre), so the row owns
  // the state and places the three parts into the grid slots they are styled
  // for. See TaskActivity.tsx for why it is not one component.
  const activity = useTaskActivity(t.gid);
  return (
    <li className={activity.open ? `${s.task} ${s.open}` : s.task}>
      {/* Decorative: the kind is in the meta line as words, so a screen reader
          announcing the dot too says it twice. */}
      <span className={s.tkind} data-kind={t.kind} aria-hidden="true" />
      <span className={s.ttl}>{t.name}</span>
      <span className={s.tmeta}>
        {/* The client, on a person's whole-week list only. The mockup's
            `sub: function (t) { return t.c; }`. */}
        {surface === "person" && t.sub ? <span className={s.who}>{t.sub}</span> : null}
        <span className={t.kind === "overdue" ? `${s.due} ${s.late}` : s.due}>
          {dueLabel(t.due)}
        </span>
        <span className={s.touch}>{KIND_WORD[t.kind]}</span>
        {stale !== null ? (
          <span className={`${s.touch} ${s.stale}`}>untouched for {stale} days</span>
        ) : null}
        {est ? <span>{est}</span> : <span className={s.touch}>no estimate</span>}
      </span>
      <ActivityPreview state={activity} />
      <ActivityThread state={activity} />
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
}: {
  tasks: BucketTask[];
  surface: TaskSurface;
}) {
  const uid = useId();
  const byBucket = BUCKETS.map((b) => tasks.filter((t) => t.kind === b.key));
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

      <div role="tabpanel" id={`${uid}-p`} aria-labelledby={`${uid}-t${active}`}>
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
              <TaskRow t={t} surface={surface} key={t.gid} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
