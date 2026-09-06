import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import { CAPACITY_THRESHOLDS } from "@/lib/capacity/config";
import DismissOnEscape from "./DismissOnEscape";
import {
  bandColour,
  bandLabel,
  bookSize,
  ceilingShort,
  selfReportDisagrees,
  fmt,
  overdueShare,
  pct,
  roomLabel,
  selfReportShort,
  undated,
  weightPerClient,
  type ClientRow,
  type WithRoom,
} from "./model";

// The skyline: one pressable tile per account manager, all on one scale.
//
// ONE SCALE IS THE WHOLE POINT. Every bar is a percentage of the same MAX, so
// the heights are comparable by eye. Scaling each bar to its own ceiling would
// make a manager at 100% of a low ceiling look identical to one at 100% of a
// high one, which is the comparison the fleet view exists to make.
//
// The ceiling marks are paired arrowheads on the bar, not a line drawn over the
// data: the module's .vc draws them from --c, and the dotted rule behind them is
// .vt::after. Both read from the same custom property, so they cannot separate.
//
// Custom properties survive CSS Modules untouched (the module's own NAMES note
// says so), which is why --p and --c can be set inline here and consumed by
// both the desktop rule and the mobile rule that flips the bar horizontal.
//
// The hover card is aria-hidden, deliberately. Everything in it is either on the
// tile already or one click away on the person page, and the tile's own
// aria-label carries the numbers. A screen reader user gets the figures without
// a card that only exists because a pointer is hovering.
//
// The tiles are a LIST, as in the approved mockup: .cols is role="list" with the
// label "Account managers, load against ceiling" and every .col is a listitem,
// so a screen reader hears one list of six before the first tile rather than six
// unrelated links. .cols is the DismissOnEscape wrapper, which forwards both.

/** The shared vertical scale. Never less than 1, so a division cannot explode
 *  on an empty board, and never less than the largest ceiling, so a ceiling mark
 *  cannot fall off the top of its own bar. */
function scaleOf(rows: WithRoom[]): number {
  let max = 1;
  for (const r of rows) {
    max = Math.max(max, r.person.load, r.person.ceiling);
  }
  return max;
}

function heightPct(value: number, scale: number): string {
  return `${Math.max(0, Math.min(100, Math.round((value / scale) * 100)))}%`;
}

/** The room phrase the hover card prints under its bar, as plain words for the
 *  tile's accessible name: "6 over", "room for 3", or "room not measured". The
 *  card is aria-hidden, so without this a screen reader got the load and the
 *  ceiling and was left to do the subtraction, and never heard that room could
 *  not be computed at all. Same three branches, same order, as the card. */
function roomWords(row: WithRoom): string {
  const over = row.person.load - row.person.ceiling;
  if (over > 0) return `${fmt(over)} over`;
  if (row.room === null) return "room not measured";
  return `room for ${row.room}`;
}

export default function Skyline({
  rows,
  books,
}: {
  rows: WithRoom[];
  books: Record<string, ClientRow[]>;
}) {
  const scale = scaleOf(rows);
  return (
    // The wrapper is a client component and the chart inside it is not: it
    // renders this one element and passes the server-rendered tiles straight
    // through. It exists to close WCAG 1.4.13's dismissible arm, which the
    // stylesheet has claimed since the mockup and nothing implemented. See
    // DismissOnEscape.
    <DismissOnEscape
      className={s.cols}
      style={{ "--n": rows.length } as React.CSSProperties}
      role="list"
      aria-label="Account managers, load against ceiling"
    >
      {rows.map((r, i) => (
        <Column
          key={r.person.slug}
          row={r}
          index={i}
          count={rows.length}
          scale={scale}
          book={books[r.person.slug] ?? []}
        />
      ))}
    </DismissOnEscape>
  );
}

function Column({
  row,
  index,
  count,
  scale,
  book,
}: {
  row: WithRoom;
  index: number;
  count: number;
  scale: number;
  book: ClientRow[];
}) {
  const p = row.person;
  const share = overdueShare(p);
  const over = p.load - p.ceiling;
  const ink = bandColour(row.band);

  // The card flips to whichever side has room. Past the halfway point it opens
  // left, so the rightmost tile does not push a 296px card off the viewport.
  const side = index < count / 2 ? s.sideR : s.sideL;

  return (
    <div
      className={s.col}
      role="listitem"
      style={
        {
          "--p": heightPct(p.load, scale),
          "--c": heightPct(p.ceiling, scale),
        } as React.CSSProperties
      }
    >
      <Link
        href={`/capacity/${p.slug}`}
        className={s.colHit}
        aria-label={
          `${p.name}, ${bandLabel(row.band)}. ${pct(share)} of dated work is late, ` +
          `${fmt(p.overdue)} of ${fmt(p.dated)}. Load ${fmt(p.load)} open tasks against a ` +
          `ceiling estimate of ${fmt(p.ceiling)}, ${roomWords(row)}. Open their week.`
        }
      />
      <span className={s.colpct} style={{ color: ink }}>
        {pct(share)}
      </span>
      <span className={s.vt}>
        <span
          className={s.vf}
          style={{ background: bandColour(row.band), animationDelay: `${index * 60}ms` }}
        />
        <span className={s.vc} />
      </span>
      <span className={s.colnm}>{p.name}</span>
      <span className={s.colsb}>
        <b style={{ color: ink }}>{bandLabel(row.band)}</b>
        {" · "}
        {fmt(p.overdue)} late of {fmt(p.dated)} dated
      </span>
      <span className={s.colgo}>
        Open week{" "}
        <span className={s.arw} aria-hidden="true">
          &rsaquo;
        </span>
      </span>
      {/* mobile only: the module hides this above 1040px and the roster shows it */}
      <span className={s.colhr}>
        <span>
          {/* The mobile roster's own count, and it is the same count the hover
              card shows at desktop width. One person, two widths, one number. */}
          {fmt(bookSize(p))} clients, load {fmt(p.load)} of {fmt(p.ceiling)}
        </span>
        <span className={`${s.room}${over > 0 ? ` ${s.over}` : ""}`}>{roomLabel(row)}</span>
      </span>
      <HoverCard row={row} side={side} scale={scale} book={book} />
    </div>
  );
}

/**
 * The hover card's reading of the late share, in the mockup's two sentences.
 *
 * The mockup says "At 65% late she is not clearing what she holds, so her
 * ceiling sits below her current load" for anyone over their ceiling and "At 9%
 * late she is clearing what she holds, so her ceiling is at least her current
 * load" for everyone else, and on its six people the two halves of each sentence
 * always agree: the ones behind on their dates are the ones past their ceiling.
 * Live rows do not keep that promise. bandOf reaches "over" by two independent
 * routes, so a person can be behind on their dates at a load well under their
 * ceiling (Dates on board F of the proof) or past their ceiling with hardly
 * anything late. Each half of the sentence is therefore keyed on its own fact:
 * "clearing" on the share at which band.ts calls a week strained, "ceiling sits
 * below" on the load against the ceiling. When the two agree the sentence is the
 * mockup's word for word; when they do not, it says what is true instead.
 */
function howRead(p: WithRoom["person"], share: number): string {
  const behind = share >= CAPACITY_THRESHOLDS.strainedOverdueShare;
  const clearing = behind ? "they are not clearing what they hold" : "they are clearing what they hold";
  if (p.ceiling <= 0) {
    // The same guard roomLabel carries: with no ceiling there is no limit to set
    // the load against, and saying it sits below the load would quote one.
    return `${clearing}, and there is no ceiling on record to set the load against.`;
  }
  const overLoad = p.load > p.ceiling;
  if (behind && overLoad) return `${clearing}, so their ceiling sits below their current load.`;
  if (behind) return `${clearing}, even with their load under their ceiling.`;
  if (overLoad) return `${clearing}, and their load has still passed their ceiling.`;
  return `${clearing}, so their ceiling is at least their current load.`;
}

function HoverCard({
  row,
  side,
  scale,
  book,
}: {
  row: WithRoom;
  side: string;
  scale: number;
  book: ClientRow[];
}) {
  const top = book.slice(0, 3);
  // BY OPEN TASKS, not book weight. The line above this list says the person
  // carries N clients at X open tasks each; ranking the list underneath by a
  // proxy weight put two different units in one card, and the numbers could
  // not be reconciled by the reader. ClientRow already carries `open`.
  const heaviest = top.reduce((a, c) => Math.max(a, c.open), 1);
  const p = row.person;
  const over = p.load - p.ceiling;
  const ink = bandColour(row.band);
  const share = overdueShare(p);
  // ONE denominator for one ratio, from model.ts. This divided the whole load by
  // p.clients, which per PLAN 8c is the sheet's management tab alone, and then
  // appended the off-sheet count to the same sentence.
  const perClient = weightPerClient(p);
  // model.ts's selfReportDisagrees, which is PLAN section 5's rule and already
  // existed, with ZERO callers, while this line and PersonView each carried their
  // own copy of it. Three implementations of one rule is three places to fix the
  // next time it changes, and the null case (an unmeasured row cannot disagree
  // with a band that was never calculated) had to be got right in all three.
  const clash = selfReportDisagrees(row);

  return (
    <span className={`${s.colpop} ${side}`} aria-hidden="true">
      <span className={s.cpH}>
        <span className={s.nm}>{p.name}</span>
        <span className={s.st} style={{ color: ink }}>
          <i />
          {bandLabel(row.band)}
        </span>
      </span>
      {/* Both counts. "No clients assigned yet" was keyed on p.clients, which per
          PLAN 8c is the SHEET's count alone, so it printed immediately before
          ", plus 7 not on the management tab" from the same row, and the weight
          beside it divided the whole load by two of the seven. */}
      <span className={s.cpSub}>
        {perClient !== null
          ? `${fmt(bookSize(p))} clients at ${perClient.toFixed(1)} open tasks each`
          : "No clients assigned yet"}
        {p.clientsOffSheet > 0
          ? `, ${fmt(p.clientsOffSheet)} of them not on the management tab`
          : ""}
      </span>

      <span className={s.cpBar}>
        <span
          className={s.f}
          style={{
            width: `${Math.min(100, Math.round((p.load / scale) * 100))}%`,
            background: bandColour(row.band),
          }}
        />
        <span className={s.t} style={{ left: `${Math.round((p.ceiling / scale) * 100)}%` }} />
      </span>
      <span className={s.cpCap}>
        <span>
          Load <b>{fmt(p.load)}</b> of a ceiling of <b>{fmt(p.ceiling)}</b>
        </span>
        {over > 0 ? (
          <span className={s.over}>{fmt(over)} over</span>
        ) : row.room === null ? (
          // Null is roomFor saying it could not compute a figure at all. It used
          // to arrive here as 0 and render "room for 0", which is a measurement.
          <span style={{ color: "var(--ink-3)" }}>room not measured</span>
        ) : (
          <span>
            room for <b>{row.room}</b>
          </span>
        )}
      </span>

      {/* PLAN 4f: the ceiling is described as an estimate in words, here and in
          every other place the number appears. Not in a tooltip, and never with
          the word "calibrated", which is what the shipped placeholder said. The
          consequence clause is the mockup's; see howRead for why it is keyed on
          two facts rather than one. */}
      <span className={s.cpHow}>
        {bookSize(p) === 0 ? (
          "Nothing to measure yet."
        ) : (
          <>
            At <b>{pct(share)}</b> late {howRead(p, share)}
          </>
        )}{" "}
        {ceilingShort(p)}
      </span>

      {/* "Their", not "her": the board carries marketing assistants as well as
          account managers and the card should not guess. */}
      <span className={`${s.cpSaid}${clash ? ` ${s.clash}` : ""}`}>
        {p.selfReport ? (
          <>
            Their own read: <b>{selfReportShort(p.selfReport)}</b>
            {clash ? ". That disagrees with the band." : "."}
          </>
        ) : (
          "They have not reported this week."
        )}
      </span>

      <span className={s.cpGrid}>
        <span>
          <span className={s.v} style={{ color: ink }}>
            {pct(share)}
          </span>
          <span className={s.l}>of dated late</span>
        </span>
        <span>
          <span className={s.v}>{fmt(p.overdue)}</span>
          <span className={s.l}>late of {fmt(p.dated)} dated</span>
        </span>
        <span>
          <span className={s.v}>{fmt(undated(p))}</span>
          <span className={s.l}>open with no date</span>
        </span>
      </span>

      {top.length > 0 ? (
        <span className={s.cpCli}>
          <span className={s.hd}>Heaviest clients, open tasks</span>
          {top.map((c) => (
            <span className={s.cpRow} key={c.id}>
              <span className={s.n}>{c.name}</span>
              <span className={s.b}>
                <i style={{ width: `${Math.round((c.open / heaviest) * 100)}%` }} />
              </span>
              <span className={s.w}>{fmt(c.open)}</span>
            </span>
          ))}
        </span>
      ) : null}

      <span className={s.cpGo}>
        Open {p.name}&rsquo;s week{" "}
        <span className={s.arw} aria-hidden="true">
          &rsaquo;
        </span>
      </span>
    </span>
  );
}
