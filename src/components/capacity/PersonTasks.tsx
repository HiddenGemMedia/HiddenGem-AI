import s from "@/app/capacity/capacity.module.css";
import type { PersonTasksRead } from "./read";
import { fmt } from "./model";
import TaskBuckets from "./TaskBuckets";

// One person's whole week of open work, the second of the two views the work
// panel's segmented control switches between. The list itself is TaskBuckets,
// the same renderer the client drill-down uses - the mockup makes the same
// choice for the same reason ("One task renderer for both surfaces: a person's
// whole week and a single client's work. Two implementations would drift the
// moment either changed").
//
// This file exists for the two states a bucket list cannot express: a read that
// failed, and a person with nothing open. They must not read the same, which is
// the rule ClientTasks already follows and the one PLAN 8a calls the most
// expensive answer to get wrong.
export default function PersonTasks({
  read,
  personName,
  ownWeek,
}: {
  read: PersonTasksRead;
  personName: string;
  ownWeek: boolean;
}) {
  const { tasks, fault } = read;
  // The clock the rows count "today" from, taken once here on the server and
  // handed down as a string, for the reason ClientTasks gives at the same line:
  // TaskBuckets is a client component and must not read its own clock.
  const now = new Date().toISOString();
  // Breadth, alongside volume. A Set of names is the whole computation: the
  // same title on two clients IS the same kind of work, which is the thing
  // being counted.
  const distinctKinds = new Set(tasks.map((t) => t.name)).size;

  return (
    <>
      {/* Said BEFORE the list, because after it the list has already been
          believed. Same order, same wording pattern, as the client page. */}
      {fault ? (
        <p className={s.selfq}>
          This list may be short. <b>{fault.table}</b> could not be read in full, so work may be
          missing from it. The counts on {ownWeek ? "your" : "this"} week are the ones to trust
          until it reads clean.
        </p>
      ) : null}

      {tasks.length === 0 ? (
        <div className={s.clear}>
          {/* NO ALL-CLEAR TICK OVER A FAILED READ. */}
          <span className={s.mk} aria-hidden="true">
            {fault ? "!" : "✓"}
          </span>
          <span className={s.bd}>
            {fault ? (
              <>
                <b>This week&rsquo;s work could not be read</b>
                <span>
                  Nothing is being claimed here in either direction. The message above names the
                  table that failed.
                </span>
              </>
            ) : (
              <>
                <b>
                  {ownWeek ? "You have" : `${personName} has`} nothing open in Asana
                </b>
                <span>
                  Every task assigned {ownWeek ? "to you" : "to them"} is done. Work that never
                  reached Asana is not counted here either way.
                </span>
              </>
            )}
          </span>
        </div>
      ) : (
        <>
          {/* WHAT THIS NUMBER IS ACTUALLY MADE OF.
              Measured 27 Aug 2026: between 34% and 90% of each account
              manager's task count is the same routine item repeated across
              their clients - "Send Monday Update" appears 32 times on the
              board, "Send Friday Update" 31. Alicia's 60 tasks are 16 distinct
              kinds of work; Charlotte's 75 are 44. Counting those the same way
              is why the Healthy/Stretched/Over labels have not matched anybody's
              read of who is actually stretched.

              This states the composition rather than reweighting the number.
              A discount for repeats would need a discount to be chosen, and
              nothing in the record says what it should be - inventing one would
              put a second unvalidated model on top of the first, which is the
              mistake the reconstructed ceilings already made once. Both figures
              are descriptive and neither is a verdict.

              Read from the live task list, the same grain as the rows beneath
              it, NOT from the week's stored count. Putting a live figure beside
              a weekly one is precisely the disagreement fixed in 89d6f1c. */}
          <span className={s.compoCap}>
            {fmt(tasks.length)} open {tasks.length === 1 ? "task" : "tasks"}, {fmt(distinctKinds)}{" "}
            distinct {distinctKinds === 1 ? "kind" : "kinds"} of work
          </span>
          {/* The "Nothing is late" tick is TaskBuckets' to draw, above its tabs,
              and this is the one thing it cannot know: whether the read behind
              the list came back whole. A fault means the list may be short, and
              a tick over a short list is PLAN 8a's most expensive answer, so it
              is withheld here exactly as the client page withholds its own. */}
          <TaskBuckets tasks={tasks} surface="person" now={now} showAllClear={fault === null} />
        </>
      )}
    </>
  );
}
