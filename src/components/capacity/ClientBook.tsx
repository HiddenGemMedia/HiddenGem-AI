import s from "@/app/capacity/capacity.module.css";
import { compoAlpha, fmt, freshness, type ClientRow } from "./model";

// The load number taken apart: one block per client, widest first, then the
// same order as a table underneath.
//
// ── THE CONTRAST DEFECT THIS COMPONENT EXISTS TO NOT REPEAT ────────────────
// capacity.module.css's header names this strip as one of exactly two things
// the sheet decides that do NOT pass, and it names the view as the only place
// it can be fixed. The mockup (capacity-dashboard.html:1512) sets an inline
// opacity ramp of 0.88 falling to 0.26 on every segment. Inline style beats any
// rule in a stylesheet short of !important, so the sheet could not reach it. The
// result measured six 12px/600 labels between 1.73:1 and 3.46:1 and five fills
// between 1.70:1 and 2.92:1, against floors of 4.5:1 and 3:1.
//
// The rank-by-opacity idea survives here. What changes is where it stops:
// model.ts::compoAlpha ramps 1.00 down to COMPO_MIN_ALPHA, which is 0.62,
// measured as the lowest alpha at which --ink over --panel clears both floors in
// both themes. The measurement is in the handover, produced by
// scratch/compo-alpha.mjs in this session: at 0.62 the fill and the label both
// compute 4.55:1 in light and 6.55:1 in dark; at 0.61 the light label is 4.43:1
// and fails. So every segment on this strip is legible and every segment is a
// step darker than the one after it.
//
// ── the rows are not links, and that is on purpose ─────────────────────────
// The mockup makes each row a button that opens /capacity/[person]/[client].
// That route does not exist on this branch (it is subsystem 9 in the build
// contract and nothing under src/app/capacity/ implements it), so a linked row
// would take an operations lead to a 404 from the middle of a working page. A
// row that does not offer to be pressed is a smaller failure than one that
// offers and breaks. When the drill-down lands: swap the outer <div> for a
// <Link href={`/capacity/${slug}/${clientSlug}`} style={cardLink}> and restore
// the .cligo chevron span, which the module still styles and this file leaves
// out. Nothing else in here moves.
export default function ClientBook({
  rows,
  ownWeek,
  personName,
}: {
  rows: ClientRow[];
  /** True when the signed-in person is looking at her own week. Changes the
   *  possessive only; no figure differs between the two audiences. */
  ownWeek: boolean;
  personName: string;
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
  const counted = rows.filter((r) => !r.superseded);
  const superseded = rows.length - counted.length;
  const stale = counted.filter((r) => r.stale).length;

  const total = counted.reduce((a, r) => a + r.weight, 0);
  const heaviest = counted.reduce((a, r) => Math.max(a, r.weight), 1);
  const topThree = counted.slice(0, 3).reduce((a, r) => a + r.weight, 0);
  const share = total > 0 ? Math.round((topThree / total) * 100) : 0;
  const offSheet = counted.filter((r) => !r.onSheet).length;

  return (
    <>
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
          const alpha = compoAlpha(i, counted.length);
          // The label only appears where the block is wide enough to hold it.
          // Below 12% of the total it would be clipped to an ellipsis, which is
          // noise rather than a name. Every alpha that reaches here is at or
          // above the measured floor, so a rendered label is always legible.
          const wideEnough = total > 0 && r.weight / total >= 0.12;
          return (
            <i
              key={r.id}
              style={{ flex: r.weight, opacity: alpha, animationDelay: `${i * 35}ms` }}
            >
              {wideEnough ? <span>{r.name}</span> : null}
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
      {stale > 0 || superseded > 0 ? (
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
        return (
          <div className={s.cli} key={r.id} style={{ cursor: "default" }}>
            <span className={s.rk}>{i + 1}</span>
            <span className={s.nm}>{r.name}</span>
            <span className={s.svc}>
              {services.map((x) => (
                <span key={x}>{x}</span>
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
                    opacity: compoAlpha(i, rows.length),
                    animationDelay: `${i * 35}ms`,
                  }}
                />
              </span>
              <span className={s.wt}>{fmt(r.weight)}</span>
            </span>
            <span className={s.open}>{fmt(r.open)}</span>
            {/* No sixth child. The module gives .cli six columns and assigns
                five of them by name; the sixth belongs to .cligo, which this
                build does not render because the client drill-down route does
                not exist. An unclassed spacer would auto-place into a track the
                mobile rule re-columns, so there is nothing there at all. */}
            <span className={`${s.late} ${r.overdue > 0 ? s.some : s.none}`}>{fmt(r.overdue)}</span>
          </div>
        );
      })}
    </>
  );
}
