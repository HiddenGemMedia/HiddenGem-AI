import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import type { ClientTask, ClientTasksRead } from "./read";
import { fmt, freshness, weekOf } from "./model";

// One client's open work, on one person's book. PLAN subsystem 9.
//
// It owns its own container, chrome and frame, because route files in this
// codebase stay thin - see the note in ../../app/capacity/layout.tsx, and
// PersonView, which this mirrors rule for rule.
//
// ── IT IS READ-ONLY, AND THE FIRST COLUMN SAYS SO ──────────────────────────
// The mockup's task list reserves a 32px first column for .tickBtn, a control
// that completes a task. Nothing here can: completing one means WRITING to
// Asana and the sweep is a one-way read. So this puts a status dot in that
// column (.tkind) rather than a tick that does nothing, which is the rule the
// chrome header already follows when it refuses to draw a refresh button for a
// sweep the page cannot trigger.
//
// ── THIS LIST MAY DISAGREE WITH THE ROW THAT LINKED HERE, AND MUST ─────────
// capacity_client_weeks is the WEEK. capacity_tasks is NOW, overwritten every
// thirty minutes. A task ticked since the week's row was written is gone from
// here and still inside that count. Papering over it by recounting one from the
// other would be inventing agreement; instead the footer prints when this list
// was read, so a reader who notices has the explanation on the same screen.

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
function estimateLabel(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes < 90) return `${fmt(minutes)} min`;
  const hours = minutes / 60;
  return `${hours % 1 === 0 ? hours : hours.toFixed(1)}h`;
}

const KIND_WORD: Record<ClientTask["kind"], string> = {
  overdue: "past due",
  due_today: "due today",
  due_soon: "due soon",
  due_later: "later",
  no_due_date: "undated",
};

export default function ClientTasks({
  read,
  clientName,
  personName,
  personSlug,
  weekStart,
  readAt,
  ownWeek,
  isManagement,
}: {
  read: ClientTasksRead;
  clientName: string;
  personName: string;
  personSlug: string;
  weekStart: string;
  readAt: string;
  /** True when the signed-in person is looking at her own book. Changes the
   *  possessive and softens the late colouring, exactly as the rest of this
   *  route does. No figure differs between the two audiences. */
  ownWeek: boolean;
  isManagement: boolean;
}) {
  const { tasks, boards, fault } = read;
  const overdue = tasks.filter((t) => t.kind === "overdue").length;
  const estimated = tasks.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0);

  return (
    <div className={s.app} data-view="client" data-role={ownWeek ? "am" : "lead"}>
      <header className={s.chrome}>
        <div>
          <div className={s.titleline}>
            <span className={s.crumbWrap}>
              {/* Only management has a fleet view to go back to, the same
                  condition PersonView applies to its own first crumb. */}
              {isManagement ? (
                <>
                  <Link href="/capacity" className={s.crumb}>
                    All account managers
                  </Link>
                  <span className={s.crumbSep} aria-hidden="true">
                    &rsaquo;
                  </span>
                </>
              ) : null}
              <Link href={`/capacity/${personSlug}`} className={s.crumb}>
                {ownWeek ? "My week" : personName}
              </Link>
              <span className={s.crumbSep} aria-hidden="true">
                &rsaquo;
              </span>
            </span>
            <h1>{clientName}</h1>
          </div>
          <div className={s.sub}>{weekOf(weekStart)}</div>
        </div>
        <div className={s.spacer} />
        <span className={s.live}>
          <i />
          <span>{freshness(readAt)}</span>
        </span>
      </header>

      <div className={s.views}>
        <div className={`${s.frame} ${s.client}`}>
          <section className={`${s.panel} ${s.work}`}>
            <div className={s.cbar}>
              <h3>{ownWeek ? "Your open work here" : `${personName}'s open work here`}</h3>
              <span className={s.facts}>
                <span>
                  <b>{fmt(tasks.length)}</b> open
                </span>
                <span className={overdue > 0 ? s.late : undefined}>
                  <b>{fmt(overdue)}</b> past due
                </span>
                {estimated > 0 ? (
                  <span>
                    <b>{estimateLabel(estimated)}</b> estimated
                  </span>
                ) : null}
              </span>
            </div>

            {/* A DEGRADED READ IS NOT AN EMPTY CLIENT, and it is said BEFORE the
                list, because after it the list has already been believed. */}
            {fault ? (
              <p className={s.selfq}>
                This list may be short. <b>{fault.table}</b> could not be read in full, so work
                may be missing from it. The counts on {ownWeek ? "your" : `${personName}'s`} week
                are the ones to trust until it reads clean.
              </p>
            ) : null}

            {tasks.length === 0 ? (
              <div className={s.clear}>
                {/* NO ALL-CLEAR TICK OVER A FAILED READ. The check mark is the
                    glyph the client book uses for a genuinely empty book, and
                    printing it above a fault is the same lie as the words. */}
                <span className={s.mk} aria-hidden="true">
                  {fault ? "!" : "✓"}
                </span>
                <span className={s.bd}>
                  {/* FAULT FIRST, AND THE ORDER IS THE WHOLE POINT. This branch
                      first read `boards.length === 0 && !fault`, so with a fault
                      set it fell through to "Nothing open for X" - a read that
                      FAILED rendering as a client who is up to date, in the
                      all-clear's own words, with a tick beside it. That is PLAN
                      8a's most expensive answer, written into the one component
                      whose whole job is telling "no work" apart from "cannot see
                      the work". capacity-views-proof caught it the day it was
                      written and now asserts all three branches, because they are
                      one typo apart. */}
                  {fault ? (
                    <>
                      <b>This client&rsquo;s work could not be read</b>
                      <span>
                        Nothing is being claimed here in either direction. The message above
                        names the table that failed; until it reads clean, use the counts on{" "}
                        {ownWeek ? "your" : `${personName}'s`} week.
                      </span>
                    </>
                  ) : boards.length === 0 ? (
                    <>
                      {/* The client-map gap, named rather than rendered as "no
                          work". A client who is up to date and a client nobody
                          has connected to a board must never read the same. */}
                      <b>No Asana board is mapped to {clientName}</b>
                      <span>
                        Work here cannot be listed until somebody matches its board under Admin,
                        Capacity client map. The weight on the row you came from is still counted;
                        it is only this list that needs the mapping.
                      </span>
                    </>
                  ) : (
                    <>
                      <b>
                        Nothing open for {clientName}
                        {ownWeek ? "" : ` on ${personName}'s book`}
                      </b>
                      <span>
                        Every task on this client&rsquo;s board is either done or assigned to
                        somebody else.
                      </span>
                    </>
                  )}
                </span>
              </div>
            ) : (
              <>
                <ul className={s.worklist}>
                  {tasks.map((t) => {
                    const est = estimateLabel(t.estimatedMinutes);
                    return (
                      <li className={s.task} key={t.gid}>
                        {/* Decorative: the kind is in the meta line as words, so
                            a screen reader announcing the dot too says it twice. */}
                        <span className={s.tkind} data-kind={t.kind} aria-hidden="true" />
                        <span className={s.ttl}>{t.name}</span>
                        <span className={s.tmeta}>
                          <span className={t.kind === "overdue" ? `${s.due} ${s.late}` : s.due}>
                            {dueLabel(t.due)}
                          </span>
                          <span className={s.touch}>{KIND_WORD[t.kind]}</span>
                          {est ? <span>{est}</span> : <span className={s.touch}>no estimate</span>}
                        </span>
                        {t.url ? (
                          <span className={s.tacts}>
                            {/* rel travels with target=_blank as the
                                reverse-tabnabbing guard. */}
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
                              <span className={s.lbl}> (opens in a new tab)</span>
                            </a>
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>

                <div className={s.clitot}>
                  <span>
                    {boards.length > 0
                      ? `${boards.length === 1 ? "Board" : "Boards"}: ${boards.join(", ")}`
                      : "From an Asana board the client map has not matched to a client yet"}
                  </span>
                  {/* The one line that reconciles this page with the book it came
                      from. See the header note. */}
                  <span>Open right now, {freshness(readAt).toLowerCase()}</span>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
