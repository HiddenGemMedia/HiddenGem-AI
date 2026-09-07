import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import type { ClientTasksRead } from "./read";
import { estimateLabel, fmt, freshness, type ClientRow } from "./model";
import TaskBuckets from "./TaskBuckets";

// One client's open work, on one person's book. PLAN subsystem 9.
//
// ── IT IS THE WORK PANEL'S CONTENT, NOT A PAGE OF ITS OWN ──────────────────
// The approved design never leaves the person page to show a client. Its
// openClient() fills the work panel's book pane with a client bar and the task
// list, and everything else on the person page - the identity panel, the rail,
// the trend - stays exactly where the reader left it. This file used to own an
// .app, a .chrome and a single-column .frame of its own, which put the same
// client on a different page with a different outline from the one the reader
// had just pressed into it from. So it now renders only what goes INSIDE the
// pane. PersonView takes it as `drill` and hands it to WorkTabs in place of
// ClientBook, which is why the client's name is an h3 here: the h1 is still the
// person and the h2 is still the work panel, both of them above this.
//
// ── IT IS READ-ONLY, AND THE FIRST COLUMN SAYS SO ──────────────────────────
// The mockup's task list reserves a 32px first column for .tickBtn, a control
// that completes a task. Nothing here can: completing one means WRITING to
// Asana and the sweep is a one-way read. So TaskBuckets puts a status dot in
// that column (.tkind) rather than a tick that does nothing, which is the rule
// the chrome header already follows when it refuses to draw a refresh button
// for a sweep the page cannot trigger.
//
// ── THIS LIST MAY DISAGREE WITH THE ROW THAT LINKED HERE, AND MUST ─────────
// capacity_client_weeks is the WEEK. capacity_tasks is NOW, overwritten every
// thirty minutes. A task ticked since the week's row was written is gone from
// here and still inside that count. The facts in the bar print the LIVE counts,
// because they sit directly over the tabs and have to agree with the numbers
// on those tabs; the row's own open and late figures are printed in the footer,
// and only when they differ, so a reader who notices has the explanation on the
// same screen rather than a recount that invents agreement. The weight is the
// one figure the live list cannot supply, so it is the row's alone.

export default function ClientTasks({
  read,
  client,
  personName,
  personSlug,
  readAt,
  ownWeek,
}: {
  read: ClientTasksRead;
  /** The book row the reader pressed. It is the source of the weight, and of
   *  the open and late counts the footer reconciles the live list against. It
   *  came out of the book loadPerson already authorised, never out of the URL. */
  client: ClientRow;
  personName: string;
  personSlug: string;
  readAt: string;
  /** The same flag PersonView hands ClientBook, so the two panes this one swaps
   *  between speak with one voice: "Your book" for an account manager reading
   *  her own week, the name for management. No figure differs between the two. */
  ownWeek: boolean;
}) {
  const { tasks, boards, fault } = read;
  // The clock the task rows count "today" from, taken ONCE here, on the server,
  // and handed to TaskBuckets as a string: that component is a client component
  // and must not read its own clock, or the server and the browser print
  // different words for the same date (see the note at the head of
  // TaskBuckets). Not `readAt`, deliberately: readAt dates the DATA, and a
  // client row nobody has re-confirmed since Friday dates the whole board back
  // to Friday (read.ts, oldestCapture), which would make a task due today read
  // as due next week. "Today" is today.
  const now = new Date().toISOString();
  // The sweep's late flag (lateness.ts), the same one the week's row was counted
  // from, so the number here and the book's can only differ by freshness.
  const overdue = tasks.filter((t) => t.late).length;
  const estimated = tasks.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0);
  // Only said when the week's row and the live list disagree. Said whenever they
  // agree it is noise, and a reader learns to skip the line that matters.
  const bookDiffers = client.open !== tasks.length || client.overdue !== overdue;

  return (
    <>
      <div className={s.cbar}>
        {/* THE WAY BACK, IN THE PANEL. The mockup put it here rather than in
            the chrome because this pane scrolls, and on a long client the
            crumb at the top of the page is off screen by the time a reader
            wants it. A Link rather than a button: this navigates, and a button
            that navigates loses the middle click, the new tab and the status
            bar. */}
        <Link href={`/capacity/${personSlug}`} className={s.back}>
          {ownWeek ? "Your book" : `${personName}'s book`}
        </Link>
        <span className={s.sep} aria-hidden="true">
          &rsaquo;
        </span>
        {/* h3, under the work panel's h2 and the page's h1. This used to be an
            h2 when the drill-down was its own page and the client name was the
            first heading under the h1; inside the person frame the same h2
            would put two second-level headings in one panel. */}
        <h3>{client.name}</h3>
        <span className={s.facts}>
          <span>
            Weight <b>{fmt(client.weight)}</b>
          </span>
          <span>
            <b>{fmt(tasks.length)}</b> open
          </span>
          {overdue > 0 ? (
            <span className={s.late}>
              <b>{fmt(overdue)}</b> late
            </span>
          ) : (
            <span>none late</span>
          )}
          {/* Asana's own shape, "1h 15m", summed over the rows that carry an
              estimate. Omitted rather than printed as zero when none do,
              because an absent figure is not a finding. */}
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
          This list may be short. <b>{fault.table}</b> could not be read in full, so work may be
          missing from it. The counts on {ownWeek ? "your" : `${personName}'s`} week are the ones
          to trust until it reads clean.
        </p>
      ) : null}

      {tasks.length === 0 ? (
        <div className={s.clear}>
          {/* NO ALL-CLEAR TICK OVER A FAILED READ. The check mark is the glyph
              the client book uses for a genuinely empty book, and printing it
              above a fault is the same lie as the words. */}
          <span className={s.mk} aria-hidden="true">
            {fault ? "!" : "✓"}
          </span>
          <span className={s.bd}>
            {/* FAULT FIRST, AND THE ORDER IS THE WHOLE POINT. This branch first
                read `boards.length === 0 && !fault`, so with a fault set it fell
                through to "Nothing open for X" - a read that FAILED rendering as
                a client who is up to date, in the all-clear's own words, with a
                tick beside it. That is PLAN 8a's most expensive answer, written
                into the one component whose whole job is telling "no work"
                apart from "cannot see the work". capacity-views-proof caught it
                the day it was written and now asserts all three branches,
                because they are one typo apart. */}
            {fault ? (
              <>
                <b>This client&rsquo;s work could not be read</b>
                <span>
                  Nothing is being claimed here in either direction. The message above names the
                  table that failed; until it reads clean, use the counts on{" "}
                  {ownWeek ? "your" : `${personName}'s`} week.
                </span>
              </>
            ) : boards.length === 0 ? (
              <>
                {/* The client-map gap, named rather than rendered as "no work".
                    A client who is up to date and a client nobody has connected
                    to a board must never read the same. */}
                <b>No Asana board is mapped to {client.name}</b>
                <span>
                  Work here cannot be listed until somebody matches its board under Admin, Capacity
                  client map. The weight on the row you came from is still counted; it is only this
                  list that needs the mapping.
                </span>
              </>
            ) : (
              <>
                <b>
                  Nothing open for {client.name}
                  {ownWeek ? "" : ` on ${personName}'s book`}
                </b>
                <span>
                  Every task on this client&rsquo;s board is either done or assigned to somebody
                  else.
                </span>
              </>
            )}
          </span>
        </div>
      ) : (
        <>
          {/* The "Nothing is late" tick is TaskBuckets' to draw, above its tabs,
              and the one thing it cannot know is whether the read behind the
              list came back whole. A fault means the list may be short, and a
              tick over a short list is PLAN 8a's most expensive answer, so it is
              withheld here exactly as PersonTasks withholds its own. This file
              used to draw a second copy of the tick itself, above the one
              TaskBuckets draws, so a clean client read the good news twice. */}
          <TaskBuckets tasks={tasks} surface="client" now={now} showAllClear={fault === null} />

          <div className={s.clitot}>
            <span>
              {boards.length > 0
                ? `${boards.length === 1 ? "Board" : "Boards"}: ${boards.join(", ")}`
                : "From an Asana board the client map has not matched to a client yet"}
            </span>
            {/* The line that reconciles this list with the row that linked here,
                present only when there is something to reconcile. See the
                header note. */}
            {bookDiffers ? (
              <span>
                The book counted {fmt(client.open)} open and {fmt(client.overdue)} late when this
                week was written
              </span>
            ) : null}
            <span>Open right now, {freshness(readAt).toLowerCase()}</span>
          </div>
        </>
      )}
    </>
  );
}
