import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import { bandColour, bandLabel, noActionsReason, type Headroom, type RankedAction } from "./model";
import { cardLink } from "./link-reset";

// "What I would do", in priority order.
//
// EVERY CARD IS GENERATED FROM THE ROWS THE CHART RENDERED. The mockup hardcoded
// three actions with three hand-written reasons, which is fine for a mockup and
// fatal here: the moment a hardcoded card says "room for 13" beside a column
// that says 9, the whole board stops being believable. model.ts::rankedActions
// derives them from the same PersonWeek array, so a card cannot contradict a
// bar. If a precondition does not hold, the card is absent rather than wrong,
// which is why this list can come back with one card or none.
//
// The number is decoration and is aria-hidden: the cards are in a list, and a
// screen reader already gets "1 of 3" from the list itself. What it must not do
// is read "1" as though it were part of the instruction.
//
// ── AN EMPTY LIST IS NOT AN ALL CLEAR ──────────────────────────────────────
// The empty state used to be one hardcoded sentence with a green check mark
// beside it: "Nothing to act on this week - Nobody is past their ceiling and
// nobody is sitting on obvious room." That is a claim about every row on the
// board, and an empty list does not establish it. MEASURED: on a board where
// roomFor could not be computed for anybody, rankedActions returned [] and this
// panel printed the all clear, in green, over people nothing had measured.
//
// The words now come from model.ts::noActionsReason, derived from the same
// Headroom the KPI tile is derived from, so the two cannot disagree, and the
// check mark only appears when the reason says the board really is clear.
//
// ── THE PER-CARD ESTIMATE CAVEAT IS NOT PRINTED, AND IS NOT GENERATED ─────
// The approved mockup's cards carry the reason and nothing else: the estimate
// caveat is said once, in the "Where these numbers come from" notes beside this
// list, and a card that repeats it buries the one sentence the card is for.
// model.ts::rankedActions used to close the placement card with "Both figures
// rest on each person's ceiling estimate, so treat them as estimates." and this
// file cut it back off by string surgery. The sentence is no longer generated,
// so `why` is printed as the model wrote it and there is nothing here to strip.

export default function RankedActions({
  actions,
  headroom,
}: {
  actions: RankedAction[];
  headroom: Headroom;
}) {
  if (actions.length === 0) {
    const reason = noActionsReason(headroom);
    return (
      <div className={s.clear}>
        {reason.clear ? (
          <span className={s.mk} aria-hidden="true">
            &#10003;
          </span>
        ) : (
          /* The marker slot is a filled disc the sheet paints --good on --good-w,
             which is the green tick's own colour pair. An unmeasured board must
             not borrow it, so both tokens are overridden rather than only the
             glyph: a question mark on a green disc is still a green disc, and
             colour is what people read first. */
          <span
            className={s.mk}
            aria-hidden="true"
            style={{ color: "var(--ink-3)", background: "var(--track)" }}
          >
            ?
          </span>
        )}
        <span className={s.bd}>
          <b>{reason.headline}</b>
          <span>{reason.body}</span>
        </span>
      </div>
    );
  }

  return (
    <div className={s.actions}>
      {headroom.unmeasured > 0 ? (
        // The list ranks the people who HAVE a room figure. Saying so is the
        // difference between "these are the actions" and "these are the actions
        // among the rows this page could measure".
        <p className={s.psub} style={{ color: "var(--ink-3)" }}>
          Room could not be computed for {headroom.unmeasured} of{" "}
          {headroom.measured + headroom.unmeasured} account managers, so they are neither ranked
          here nor cleared by this list.
        </p>
      ) : null}
      {actions.map((a, i) => {
        return (
          <Link
            key={a.slug + a.act}
            href={`/capacity/${a.slug}`}
            className={s.act}
            style={cardLink}
            aria-label={`${a.act}. ${a.why} Opens ${a.name}'s week.`}
          >
            <span className={s.num} aria-hidden="true">
              {i + 1}
            </span>
            <h3>
              {a.act}
              <span className={s.tag} style={{ color: bandColour(a.band) }}>
                <i aria-hidden="true" />
                {bandLabel(a.band)}
              </span>
            </h3>
            <span className={s.why}>{a.why}</span>
            <span className={s.actgo}>
              Open {a.name}&rsquo;s week{" "}
              <span className={s.arw}>&rsaquo;</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
