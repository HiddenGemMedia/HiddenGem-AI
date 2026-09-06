import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import { clientSlug, fmt, freshness, type ClientRow } from "./model";
import { cardLink } from "./link-reset";
import BookHover from "./BookHover";
import { labelInk, type LabelInk } from "./compo-contrast";

/**
 * The CRM sheet's service codes, as a person would write them.
 *
 * The sheet stores three: `pms`, `ghl`, `meta`. They were being printed
 * verbatim, so every row of every book wore three lowercase database codes -
 * "pms ghl meta" - where the approved design shows "PMS", "GHL", "Meta ads".
 * Nobody outside this codebase calls it "meta".
 *
 * Anything not in the map is passed through UNCHANGED rather than guessed at.
 * A service added to the sheet tomorrow will read as whoever typed it wrote
 * it, which is the honest failure: a title-cased guess would silently rename
 * somebody's column.
 */
const SERVICE_LABEL: Record<string, string> = {
  pms: "PMS",
  ghl: "GHL",
  meta: "Meta ads",
  email: "Email",
  website: "Website",
  reporting: "Reporting",
};

function serviceLabel(code: string): string {
  return SERVICE_LABEL[code.trim().toLowerCase()] ?? code;
}

// ── THE RAMP, AS THE 5 SEP 2026 MOCKUP DRAWS IT ─────────────────────────────
// Rank is carried by how much ink is mixed into each fill: 88% for the heaviest
// client, stepping evenly down to 26% for the lightest (renderClients in
// capacity-dashboard.html). The step goes into the BACKGROUND with color-mix
// rather than onto the element as opacity, so the label inside keeps its own
// full ink. The mockup then colours the label with one rule, panel ink on a
// step at or above 65% and --ink below it; here that rule is the PREFERENCE,
// and the ink that ships is the one that measures 4.5:1 on that fill in that
// theme (see CONTRAST below). Each row's weight bar takes the same fill as its
// segment, so the strip and the table read as one scale.
//
// This replaces model.ts::compoAlpha, which ramped element opacity from 1.00
// down to a measured 0.62 floor. compoAlpha is left in model.ts unused rather
// than edited from here.
const COMPO_TOP = 0.88;
const COMPO_FLOOR = 0.26;
const LABEL_FLIP = 0.65;

/** The mockup's `0.88 - i * (0.62 / max(1, n - 1))`, for the i-th of n counted rows. */
function compoShare(index: number, count: number): number {
  return COMPO_TOP - index * ((COMPO_TOP - COMPO_FLOOR) / Math.max(1, count - 1));
}

/** The whole percentage the color-mix is written with. Rounded ONCE, here, so
 *  the fill that is painted and the fill the label is measured against are the
 *  same number. */
function compoPercent(share: number): number {
  return Math.round(share * 100);
}

function compoFill(percent: number): string {
  return `color-mix(in srgb, var(--ink) ${percent}%, var(--panel))`;
}

// The load number taken apart: one block per client, widest first, then the
// same order as a table underneath.
//
// ── CONTRAST, MEASURED, AND DECIDED PER STEP ───────────────────────────────
// The first port of this strip carried an inline OPACITY ramp (0.88 to 0.26),
// which faded each label with its segment and put six 12px/600 labels between
// 1.73:1 and 3.46:1. That is why this component then clamped the ramp at 0.62.
// The mockup's 5 Sep revision fixes the mechanism instead: the ramp is a fill,
// the label is opaque, and its colour flips at 65%.
//
// The mockup's comment says both labels "clear 4.5:1 in either theme". They do
// not. color-mix in srgb is a straight channel interpolation, so for --ink
// #17213c on --panel #fff (light) and #eef1f7 on #121a2b (dark), a seven-client
// book's steps round to 88 / 78 / 67 / 57 / 47 / 36 / 26 percent and measure:
//
//   panel label on 88 / 78 / 67     light 10.98 / 7.80 / 5.39   dark 12.07 / 9.73 / 7.46
//   ink label on 57 / 47 / 36 / 26  light 4.04 / 5.44 / 7.25 / 9.23
//                                   dark  2.66 / 3.55 / 5.02 / 6.94
//   at the flip itself: panel label on a 65% fill 5.03 light / 7.11 dark;
//   ink label on a 64% fill 3.27 light / 2.21 dark.
//
// So the 57% step in light and the 57% and 47% steps in dark fail 4.5:1 with
// the ink label the flip gives them. The panel label rescues dark 57% (5.77:1)
// and nothing else (3.94:1 and 4.32:1). There is a band of the ramp, roughly
// 52% to 60% in light and 40% to 49% in dark, where no label colour clears the
// floor on its own fill. Labels only render on segments at or above 12% of the
// book, which for a book this size is the first four or five, so the failing
// pairs were the fourth and fifth labels, on the steps a reader is most likely
// to be counting.
//
// WHAT SHIPS: the flip is kept as the preference and the measurement decides.
// compo-contrast.ts computes, for the step's rounded percentage and each
// theme's tokens, whether the preferred ink clears 4.5:1, then whether the
// other one does, and answers "panel", "ink" or "none". Both answers are
// stamped on the label as data-ink-light and data-ink-dark, because this is a
// server component and cannot know which theme will paint it; the stylesheet
// reads the light one in its base rules and the dark one in its dark-scoped
// rules. A step where neither ink passes has its label withheld (with
// visibility, so the 1040px rule that hides every label on a phone is not
// fought), and the segment's title and the table row beneath still carry the
// name. Every step that passed the mockup's own rule renders exactly as the
// mockup draws it; only the failing ones change, to the ink that passes or to
// no label. The stylesheet's CONTRAST note carries the same figures and the
// rules that read the two attributes.
//
// ── the rows are links, and the drill-down they point at exists ────────────
// The rows were once deliberately inert because /capacity/[person]/[client]
// was unbuilt, and a row that offers a press and 404s is worse than one that
// offers nothing. The route landed, so the rows are <Link>s and the .cligo
// chevron the module has been styling all along is rendered.
//
// EVERY row links, including a superseded one. A client that moved to another
// manager still has a real page: it lists what is open on that board for THIS
// person, which after a handover is usually nothing, and the drill-down's empty
// state says so in words. Hiding the link on those rows would make the one kind
// of row a lead most wants to check the one row that refuses to be opened.
//
// ── the hover link between strip and table ─────────────────────────────────
// Pointing at a segment lights its row and pointing at a row lights its
// segment (.hl on both). The pair is joined by a shared data-i, the index of
// the client among the COUNTED rows, and BookHover is the one client component
// that reads it. Rows outside the arithmetic carry no data-i: there is no
// segment for them to light.
export default function ClientBook({
  rows,
  ownWeek,
  personName,
  personSlug,
  load,
  ceiling,
}: {
  rows: ClientRow[];
  /** True when the signed-in person is looking at her own week. Changes the
   *  possessive only; no figure differs between the two audiences. */
  ownWeek: boolean;
  personName: string;
  /** Whose book this is, for the row hrefs. Taken from the person the page
   *  already resolved rather than derived here, so the link cannot name a slug
   *  the route would then fail to resolve. */
  personSlug: string;
  /** The person's load and ceiling, for the footer's reconciliation line
   *  ("N open tasks against a ceiling of M"). Both come off PersonWeek, which
   *  this component does not otherwise see. Load is assigned open tasks, NOT
   *  the sum of the rows' open counts: a task can sit on a board the book does
   *  not list, and a footer that summed the rows could disagree with the bar
   *  two panels to the left. So there is no fallback: when either is missing
   *  the line prints its left half only, rather than a number the page would
   *  contradict. */
  load?: number;
  ceiling?: number;
}) {
  if (rows.length === 0) {
    return (
      <div className={s.clear}>
        <span className={s.mk} aria-hidden="true">
          &#10003;
        </span>
        <span className={s.bd}>
          <b>{ownWeek ? "No clients assigned to you yet" : "No clients assigned yet"}</b>
          <span>
            The ceiling on this page is a seeded estimate until there is a book to measure against.
          </span>
        </span>
      </div>
    );
  }

  // ── A ROW NOTHING DELETES HAS TO SAY WHAT IT IS ────────────────────────────
  // capacity_client_weeks is append-and-confirm now: a sweep that stops seeing a
  // client leaves its row standing rather than deleting it, because a deleted row
  // understates load permanently and PLAN 8c forbids that direction. So two rows
  // can be on this list that are not ordinary.
  //
  //   superseded  the client moved to another manager and her row carries a newer
  //               confirmation. NOT in the weight arithmetic here, for the same
  //               reason read.ts leaves it out of the load: counting it counts one
  //               client twice. Still listed, labelled, because "this left your
  //               book" is the useful sentence.
  //   stale       the last complete sweep did not re-confirm it. Counted in full -
  //               err toward showing more load, never less - and dated on its own
  //               line so nobody reads it as this morning's figure.
  //   remapped    the same client under the key it had before the client map named
  //               its board. A duplicate of a row in this very book, NOT counted,
  //               and the reason every "Over" on the board was wrong until 13 Aug.
  const counted = rows.filter((r) => !r.superseded && !r.remapped);
  const superseded = rows.filter((r) => r.superseded).length;
  const remapped = rows.filter((r) => r.remapped).length;
  const stale = counted.filter((r) => r.stale).length;

  const total = counted.reduce((a, r) => a + r.weight, 0);
  const heaviest = counted.reduce((a, r) => Math.max(a, r.weight), 1);
  const topThree = counted.slice(0, 3).reduce((a, r) => a + r.weight, 0);
  const share = total > 0 ? Math.round((topThree / total) * 100) : 0;
  const offSheet = counted.filter((r) => !r.onSheet).length;

  // Which segment each row belongs to. Keyed on the row's id rather than its
  // position in `rows`, because `rows` also holds the superseded and remapped
  // rows that have no segment, and a positional index would point a row at the
  // wrong block as soon as one of those sat above it.
  const segmentOf = new Map(counted.map((r, i) => [r.id, i] as const));

  return (
    <BookHover>
      <span className={s.compoCap}>
        {ownWeek ? "Your book" : `${personName}'s book`}: one block per client, widest first
      </span>
      <div
        className={s.compo}
        role="img"
        aria-label={`Weight split across ${counted.length} clients, heaviest first: ${counted
          .map((r) => `${r.name} ${fmt(r.weight)}${r.stale ? " (not confirmed by the last complete read)" : ""}`)
          .join(", ")}`}
      >
        {counted.map((r, i) => {
          const step = compoShare(i, counted.length);
          const percent = compoPercent(step);
          // The label only appears where the block is wide enough to hold it.
          // Below 12% of the total it would be clipped to an ellipsis, which is
          // noise rather than a name.
          const wideEnough = total > 0 && r.weight / total >= 0.12;
          // The mockup's flip, as the preference labelInk starts from. Both
          // themes are answered because this renders before the theme is
          // known; the stylesheet reads the one that applies.
          const preferred: LabelInk = step >= LABEL_FLIP ? "panel" : "ink";
          return (
            <i
              key={r.id}
              data-i={i}
              title={`${r.name}, weight ${fmt(r.weight)}`}
              style={{ flex: r.weight, background: compoFill(percent), animationDelay: `${i * 35}ms` }}
            >
              {wideEnough ? (
                <span
                  data-ink-light={labelInk(percent, "light", preferred)}
                  data-ink-dark={labelInk(percent, "dark", preferred)}
                >
                  {r.name}
                </span>
              ) : null}
            </i>
          );
        })}
      </div>

      <div className={s.compolab}>
        <span>
          Heaviest three carry <b>{share}%</b> of {ownWeek ? "your" : "the"} load
        </span>
        <span>
          <b>{fmt(total)}</b> weight across <b>{counted.length}</b> clients
          {/* Plan 8c: the count follows the sheet, the load counts everything,
              and where they differ the board shows it rather than letting one
              number quietly stand for both. */}
          {offSheet > 0 ? `, ${offSheet} not on the management tab` : ""}
        </span>
      </div>

      {/* The one sentence that stops "nothing is ever deleted" from becoming
          "some of this is quietly old". Stated above the table, in the totals'
          own voice, rather than left to a reader to notice a chip. */}
      {stale > 0 || superseded > 0 || remapped > 0 ? (
        <div className={s.compolab}>
          <span>
            {stale > 0
              ? `${stale} of these ${stale === 1 ? "figures was" : "figures were"} not re-confirmed by the last complete read, and ${
                  stale === 1 ? "is" : "are"
                } counted at ${stale === 1 ? "its" : "their"} last known value`
              : ""}
          </span>
          <span>
            {superseded > 0
              ? `${superseded} ${superseded === 1 ? "client has" : "clients have"} moved to another manager and ${
                  superseded === 1 ? "is" : "are"
                } listed below without counting`
              : ""}
            {/* Said separately from supersession, because they are not the same
                event and a reader who sees "moved to another manager" about a
                client still on her book will not believe the next number. */}
            {remapped > 0
              ? `${superseded > 0 ? "; " : ""}${remapped} older ${
                  remapped === 1 ? "row is a duplicate" : "rows are duplicates"
                } of ${remapped === 1 ? "a client" : "clients"} already listed here, kept for the record and not counted`
              : ""}
          </span>
        </div>
      ) : null}

      <div className={s.clihead} aria-hidden="true">
        <span />
        <span>Client</span>
        <span>Weight</span>
        <span className={s.r}>Open</span>
        <span className={s.r}>Late</span>
        <span />
      </div>

      {rows.map((r, i) => {
        const services = r.services.slice(0, 3);
        const more = r.services.length - services.length;
        const segment = segmentOf.get(r.id);
        // A row outside the arithmetic has no segment and no rank in the ramp,
        // so its bar takes the palest step: it carries no load here, and the
        // fill says so the same way the chip does.
        const step = segment === undefined ? COMPO_FLOOR : compoShare(segment, counted.length);
        return (
          <Link
            href={`/capacity/${personSlug}/${clientSlug(r.id)}`}
            className={s.cli}
            key={r.id}
            style={cardLink}
            data-i={segment}
            aria-label={
              `${r.name}: ${fmt(r.open)} open, ${fmt(r.overdue)} past due, weight ${fmt(r.weight)}. ` +
              `Open ${ownWeek ? "your" : `${personName}'s`} work on this client.`
            }
          >
            <span className={s.rk}>{i + 1}</span>
            <span className={s.nm}>{r.name}</span>
            <span className={s.svc}>
              {services.map((x) => (
                <span key={x}>{serviceLabel(x)}</span>
              ))}
              {more > 0 ? <span className={s.more}>+{more}</span> : null}
              {!r.onSheet ? <span className={s.more}>not on sheet</span> : null}
              {/* The row says what it is, on the row. `.more` is the dashed chip
                  the module already styles for a qualifier rather than a fact,
                  which is exactly what these two are. The title carries the date
                  so the chip stays short and the age is still recoverable. */}
              {r.superseded ? (
                <span className={s.more} title={r.confirmedAt ? `Last confirmed here: ${freshness(r.confirmedAt)}` : undefined}>
                  moved to another manager
                </span>
              ) : r.remapped ? (
                // Its own words, ahead of the stale chip it would otherwise wear.
                // "not re-confirmed" was true of these rows and was the wrong
                // thing to say: it reads as a client whose figures went quiet,
                // when it is a second copy of a client three lines up.
                <span
                  className={s.more}
                  title={r.confirmedAt ? `Superseded by the mapped client, last written ${freshness(r.confirmedAt).toLowerCase()}` : undefined}
                >
                  duplicate, not counted
                </span>
              ) : r.stale ? (
                <span className={s.more} title={r.confirmedAt ? freshness(r.confirmedAt) : undefined}>
                  {r.confirmedAt ? `not re-confirmed, ${freshness(r.confirmedAt).toLowerCase()}` : "not re-confirmed"}
                </span>
              ) : null}
            </span>
            <span className={s.wcell}>
              <span className={s.wbar}>
                <i
                  style={{
                    // Clamped, because `heaviest` is measured over the COUNTED rows and
                    // this list also renders superseded ones. A client that moved to
                    // another manager can outweigh everything still in her book, and an
                    // unclamped ratio would draw a bar wider than its own track.
                    width: `${Math.min(100, Math.round((r.weight / heaviest) * 100))}%`,
                    background: compoFill(compoPercent(step)),
                    animationDelay: `${i * 35}ms`,
                  }}
                />
              </span>
              <span className={s.wt}>{fmt(r.weight)}</span>
            </span>
            <span className={s.open}>{fmt(r.open)}</span>
            <span className={`${s.late} ${r.overdue > 0 ? s.some : s.none}`}>{fmt(r.overdue)}</span>
            {/* THE SIXTH CHILD. The module gives .cli six columns and names
                five; this is the sixth. The arrow is aria-hidden and .lbl is
                clipped text, because the row's own aria-label above already
                says where it goes; announcing a bare chevron after it would be
                the second reading of the same fact. */}
            <span className={s.cligo}>
              <span className={s.lbl}>Open this client</span>
              <span className={s.arw} aria-hidden="true">
                &rsaquo;
              </span>
            </span>
          </Link>
        );
      })}

      {/* The book's footer, from the mockup's renderClients, reworded for the
          live board: weight is the proxy that RANKS the rows, and the number
          the bar two panels over is measuring is assigned open tasks. The right
          half needs the person's load and ceiling, which arrive as props; see
          the prop note for why it prints nothing rather than a sum of the rows. */}
      <div className={s.clitot}>
        <span>Weight orders the book; load is open tasks assigned in Asana</span>
        {load !== undefined && ceiling !== undefined ? (
          <span>
            <b>{fmt(load)}</b> open tasks against a ceiling of <b>{fmt(ceiling)}</b>
          </span>
        ) : null}
      </div>
    </BookHover>
  );
}
