import s from "@/app/capacity/capacity.module.css";
import type { PersonTasksRead } from "./read";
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
        <TaskBuckets tasks={tasks} surface="person" />
      )}
    </>
  );
}
