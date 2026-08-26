import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import Skyline from "./Skyline";
import RankedActions from "./RankedActions";
import TrendPanel from "./TrendPanel";
import {
  fleetLede,
  fleetSublede,
  fmt,
  freshness,
  pct,
  rankPeople,
  rankedActions,
  totalHeadroom,
  unassignedCaption,
  undated,
  weekOf,
  withheldDetail,
  withheldHeadline,
  type FleetSnapshot,
} from "./model";
import type { LateShareSeries } from "./read";

// The whole team on one screen: who is past their ceiling, who has room, and
// what to do about it. Management only, per plan 7a.
//
// ── THE DOM HERE IS A CONTRACT, NOT A PREFERENCE ───────────────────────────
// capacity.module.css opens with a DOM CONTRACT block and this file honours it
// exactly: layout.tsx owns .root, the skip link and <main id="capacity-main">;
// this renders .app > (.chrome, .views > .frame.fleet, .foot) INSIDE that main.
// Three things it must not do, all of which the sheet spells out with the
// measurements from when they were got wrong:
//   - .views is a <div>, never a <main>. HTML forbids main inside main and it
//     hands assistive tech two landmarks.
//   - no second skip link. The layout has the only one.
//   - .frame is not optional. Hanging a .panel straight off .views loses
//     `flex: 1 1 0; min-height: 0` and collapses the frame to content height.
//
// ── what is NOT here, and why ──────────────────────────────────────────────
// The mockup puts a self-report control in the fleet view's right rail, asking
// the signed-in user whether the week matches how it feels. That is wrong for
// this audience and it is not a styling call: the three people who see this
// screen are Dustin, Gillian and me, none of us carries a client book, and none
// of us has a row on this board. The control has nothing to attach to. The slot
// keeps its panel and carries the provenance card instead, which is where plan
// 4f's "the page says the ceiling is an estimate in words" lands on this view.
// The self-report is a control on a person's own week, which is where plan
// section 5 puts it.
export default function FleetView({
  snapshot,
  series,
}: {
  snapshot: FleetSnapshot;
  series: LateShareSeries;
}) {
  const rows = rankPeople(snapshot.people);
  const headroom = totalHeadroom(rows);
  const actions = rankedActions(rows);

  const totals = snapshot.people.reduce(
    (a, p) => ({
      clients: a.clients + p.clients,
      open: a.open + p.open,
      dated: a.dated + p.dated,
      overdue: a.overdue + p.overdue,
      undated: a.undated + undated(p),
      offSheet: a.offSheet + p.clientsOffSheet,
    }),
    { clients: 0, open: 0, dated: 0, overdue: 0, undated: 0, offSheet: 0 }
  );

  // How many ceilings on this board are calculated from the person's own record
  // vs still the seeded default. The footer and the explainer both read it, so
  // the page describes whichever mixture is actually on screen.
  const calibrated = snapshot.people.filter(
    (p) => p.ceilingProvenance !== "seed" && p.ceilingProvenance !== "uncalibrated"
  ).length;
  // band.ts grades every ceiling it returns. Publishing six low-confidence
  // numbers without saying so is the same failure as publishing the seed and
  // calling it measured, so the page states the weakest grade on screen and how
  // many observed weeks stand behind it.
  const weakest: "high" | "medium" | "low" | null = snapshot.people.reduce<
    "high" | "medium" | "low" | null
  >((worst, p) => {
    const c = p.ceilingConfidence;
    if (c === null) return worst;
    if (worst === null) return c;
    const rank = { low: 0, medium: 1, high: 2 } as const;
    return rank[c] < rank[worst] ? c : worst;
  }, null);
  const weeksBehind = snapshot.people.reduce(
    (m, p) => (p.ceilingWeeks !== null ? Math.max(m, p.ceilingWeeks) : m),
    0
  );

  return (
    <div className={s.app} data-view="fleet" data-role="lead">
      <header className={s.chrome}>
        <div>
          {/* THE WAY OUT. /capacity is a standalone route - its layout is a token
              scope, a skip link and <main>, and it carries none of the platform's
              navigation - so until this link there was no way back to HiddenGem AI
              except editing the URL. It reuses .crumbWrap/.crumb from the person
              view's "All account managers" rather than a new control, so the two
              headers agree about what a way back looks like. */}
          <div className={s.titleline}>
            <span className={s.crumbWrap}>
              <Link href="/" className={s.crumb}>
                HiddenGem AI
              </Link>
              <span className={s.crumbSep} aria-hidden="true">
                &rsaquo;
              </span>
            </span>
            <h1>Capacity</h1>
          </div>
          {/* NOT "Account managers". Six of the ten people on this board are in
              the CRM sheet's Account Manager column; the other four (Vicky, Lily,
              Lucca, Kristal) are in its Marketing Assistant column. The sheet has
              said so all along - sync-sheet reads both columns into tenants - and
              this line called all ten account managers anyway. */}
          <div className={s.sub}>
            Account managers and marketing assistants,{" "}
            {weekOf(snapshot.weekStart).toLowerCase()}
          </div>
        </div>
        <div className={s.spacer} />
        {/* Not a button. There is nothing to press: the sweep is a scheduled
            background function per plan 8a and the page has no way to trigger
            it. A control that does nothing is worse than a status line. */}
        <span className={s.live}>
          <i />
          <span>{freshness(snapshot.readAt)}</span>
        </span>
      </header>

      <div className={s.views}>
        <div className={`${s.frame} ${s.fleet}`}>
          {/* PLAN 8a, "the failure that matters": a partial sweep must never
              render as a healthy team. It goes above everything, spans the whole
              grid, and orders ahead of the skyline at every width, including the
              mobile breakpoint where the module gives .sky order:-1. */}
          {/* A SECOND, DIFFERENT FAILURE, and it needs its own words. The staff
              registry being unreadable is not a truncated sweep: the load figures
              below are complete and correct, it is the NAMES that are degraded to
              whatever was stamped on each row at capture time, and the titles are
              gone. The fix is a migration paste, not patience. Sending the operator
              to Asana for this - which is what happened while `truncated` was the
              only banner there was - costs a day and fixes nothing. */}
          {snapshot.registryFault ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -3, borderColor: "var(--warn-ink-2)" }}
              aria-labelledby="registry-unavailable"
            >
              {/* --warn-ink-2, never --warn. The stylesheet's token block records
                  that --warn measures 2.58:1 on --track and is retired from view
                  use; --warn-ink-2 is the solved replacement at 5.80:1 on --panel. */}
              <span id="registry-unavailable" className={s.said} style={{ color: "var(--warn-ink-2)" }}>
                The staff registry could not be read
              </span>
              <p className={s.sublede}>
                The load figures below are complete. The NAMES are not: each one is the
                spelling stamped on that row when the sweep captured it, job titles are
                missing, and anybody taken off the board recently may still be shown. This
                is not an Asana problem and no sweep will clear it.{" "}
                {snapshot.registryFault}
              </p>
            </section>
          ) : null}

          {/* A THIRD FAILURE, AND IT IS THE ONE THAT UNDERSTATES LOAD. The two
              banners above both say the figures are incomplete in ways that make
              them a floor. This one says a whole PERSON is missing from them: her
              book, her open work and her late count left every number on this page
              together, and until this section existed the only trace was a smaller
              number in the footer. PLAN 8c is explicit that understating load is
              the expensive direction, so it is stated in words and the work she
              carries is stated with it. Not folded into `truncated`: waiting for a
              complete sweep fixes neither of these and the banner there says to do
              exactly that. */}
          {snapshot.withheld ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -2, borderColor: "var(--crit)" }}
              aria-labelledby="rows-withheld"
            >
              <span id="rows-withheld" className={s.said} style={{ color: "var(--crit)" }}>
                {withheldHeadline(snapshot.withheld)}
              </span>
              <p className={s.sublede}>{withheldDetail(snapshot.withheld)}</p>
            </section>
          ) : null}

          {/* A THIRD, DIFFERENT FAILURE, and it gets its own words for the reason
              the registry banner above already argues. "This sweep did not finish"
              is about a run that happened; this is about runs that did not. The
              fix is different too - the truncation banner says wait for a complete
              sweep, and waiting is exactly what does not help when the cron has
              stopped. */}
          {snapshot.sweepStale ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -2, borderColor: "var(--crit)" }}
              aria-labelledby="sweep-stale"
            >
              <span id="sweep-stale" className={s.said} style={{ color: "var(--crit)" }}>
                The sweep has stopped running
              </span>
              <p className={s.sublede}>{snapshot.sweepStale}</p>
            </section>
          ) : null}

          {snapshot.truncated ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -2, borderColor: "var(--crit)" }}
              aria-labelledby="sweep-truncated"
            >
              <span id="sweep-truncated" className={s.said} style={{ color: "var(--crit)" }}>
                This sweep did not finish
              </span>
              <p className={s.sublede}>
                Asana did not return every board on the last read, so the late counts below are a
                floor rather than a total. Somebody has fewer late tasks on this page than they have
                in reality. Do not make a placement decision on this screen until a complete sweep
                has landed.
              </p>
            </section>
          ) : null}

          <div className={s.side}>
            {/* ── A HEADROOM OF ZERO AND A HEADROOM NOBODY COULD COMPUTE ARE
                NOT THE SAME TILE. totalHeadroom used to return a bare number,
                and roomFor returned 0 whenever the board had no observed weight
                per client to divide by, so the single figure this page exists to
                produce printed a confident 0 over a team nothing had measured.
                It now carries how many rows it was measured over, and says so
                whenever that is not all of them. */}
            <div className={`${s.panel} ${s.kpi}`}>
              <div className={s.l}>Headroom</div>
              <div className={s.v} style={headroom.total === null ? { color: "var(--ink-3)" } : undefined}>
                {headroom.total === null ? "Not measured" : headroom.total}
              </div>
              {/* 4f in words, first of five places on this route. */}
              {/* THE REASON IS READ, NOT WRITTEN HERE. This caption carried its
                  own copy of the sublede's sentence, in the management-tab words
                  that were correct only while the average divided by the sheet's
                  client count; after that fix the same sentence pointed the
                  operator at the client map for a read that returned no client
                  row at all. It now prints Headroom.cause, which model.ts derives
                  from the rows this tile counted, so the tile, the sublede and
                  the ranked-actions panel cannot give three different reasons. */}
              <div className={s.d}>
                {headroom.total === null
                  ? // Null cause with a null total is the empty board: nothing was
                    // measured because nobody was there to measure.
                    (headroom.cause ??
                      "no account manager came back for this week, so there is nothing here to measure")
                  : headroom.unmeasured > 0
                    ? `more clients the team could take, estimated from each person's ceiling over the ${headroom.measured} of ${headroom.measured + headroom.unmeasured} account managers whose room could be computed`
                    : "more clients the team could take, estimated from each person's ceiling"}
              </div>
            </div>

            <div className={`${s.panel} ${s.kpi}`}>
              <div className={s.l}>Work running late</div>
              <div className={s.v}>
                {fmt(totals.overdue)}
                <span className={s.den}> of {fmt(totals.dated)}</span>
              </div>
              <div className={s.d}>
                {fmt(totals.undated)} more carry no due date and are counted nowhere above
              </div>
            </div>

            {/* ── THE TILE THAT COULD NOT RENDER. `unassignedClients` was the
                literal null in read.ts with no producer anywhere, so this branch
                was unreachable and the board had no way to say how many clients
                fall outside every number on it. The count was being LOOKED AT at
                sweep time and discarded: loadCapacityInputs skips a tenant whose
                account-manager cell is blank, whose owner resolves to nobody, or
                whose owner is not on the board, and writes no client row for any
                of them. It now counts each reason, the cron stamps them on the
                run's ledger row with the week it wrote, and this reads them back.
                The label is "not counted" rather than "unassigned" because only
                the first of the three reasons is a client with no manager. */}
            {snapshot.unassignedClients !== null ? (
              <div className={`${s.panel} ${s.kpi}`}>
                <div className={s.l}>Clients not counted</div>
                <div className={s.v}>{fmt(snapshot.unassignedClients.total)}</div>
                <div className={s.d}>{unassignedCaption(snapshot.unassignedClients)}</div>
              </div>
            ) : null}

            <TrendPanel series={series} title="Share of work running late" accent="crit" />
          </div>

          <section className={`${s.panel} ${s.sky}`}>
            <div className={s.skyhead}>
              <h2 className={s.lede}>{fleetLede(rows)}</h2>
              <p className={s.sublede}>
                {fleetSublede(rows)}{" "}
                {/* This said "which is a seeded estimate rather than a measured
                    limit" unconditionally, directly contradicting this view's
                    OWN footer, which counts how many ceilings are calibrated.
                    Both sentences describe the same marks. */}
                <span className={s.subledeKey}>
                  {calibrated === 0
                    ? "Paired marks on each bar are that person\u2019s ceiling, which is a seeded estimate rather than a measured limit."
                    : calibrated === snapshot.people.length
                      ? `Paired marks on each bar are that person\u2019s ceiling, measured from ${weeksBehind} observed week${weeksBehind === 1 ? "" : "s"} of their own history.`
                      : `Paired marks on each bar are that person\u2019s ceiling. ${calibrated} of ${snapshot.people.length} are measured from observed weeks; the rest are seeded estimates.`}
                </span>
              </p>
            </div>
            <Skyline rows={rows} books={snapshot.books} />
          </section>

          <div className={s.side}>
            <div className={`${s.panel} ${s.rail}`}>
              <div className={s.ph}>
                <h2>What I would do</h2>
                <span className={s.n}>in priority order</span>
              </div>
              <RankedActions actions={actions} headroom={headroom} />
            </div>

            {/* COLLAPSED BY DEFAULT. These three notes are fixed text that never
                shrinks, and open they ran about three times the height of the
                ranked actions beside them - which inverts the page: the thing to
                do is the product, the methodology qualifies it. <details> rather
                than a JS disclosure keeps every word in the DOM for find-in-page
                and for a screen reader, and keeps this component free of a client
                bundle. See .attbox in capacity.module.css. */}
            {/* NO s.panel. A card whose only visible row is a label and a
                right-hand chevron is a dropdown to anybody who has used a
                computer, and this one opens prose. See .attbox. */}
            <details className={s.attbox}>
              <summary>Where these numbers come from</summary>
              <div className={s.att}>
                <h3>Ceilings are estimates</h3>
                <p>
                  {calibrated === 0 ? (
                    <>
                      Every ceiling on this page is a <b>seeded</b> starting value - none has been
                      calculated from that person&rsquo;s own record yet.
                    </>
                  ) : (
                    <>
                      {calibrated} of {snapshot.people.length} ceilings are <b>calculated</b> from
                      that person&rsquo;s own <b>observed</b> weeks - the load at which their overdue
                      share starts to climb. Only weeks this dashboard actually swept are used.
                      Weeks reconstructed from Asana task history are shown in the trend line but
                      deliberately excluded from the calculation, because a rebuilt week can only
                      put a floor under how late things were, and a floor is the wrong input for a
                      limit somebody is then told they are over.
                      {weakest === "low" ? (
                        <>
                          {" "}
                          On {weeksBehind} observed week{weeksBehind === 1 ? "" : "s"} these are
                          <b> provisional</b>: enough to rank who needs looking at, not enough to
                          treat any single ceiling as settled.
                        </>
                      ) : null}
                    </>
                  )}{" "}
                  Headroom rests on the ceilings, so headroom is an estimate too.
                </p>
              </div>
              <div className={s.att}>
                <h3>What is observed</h3>
                <p>
                  Load is the count of open tasks assigned to that person in Asana - work actually
                  on their plate, not an abstraction of their client list. Open, dated and overdue
                  counts come from the same sweep; the client book comes from the sheet. The band on
                  each column is the worse of the two readings, load against ceiling and overdue
                  share, so a manager who is behind never reads as healthy.
                </p>
              </div>
              <div className={s.att}>
                <h3>What load counts</h3>
                <p>
                  One point of load is one open task assigned to that person in Asana, per
                  Leshan&rsquo;s call of 25 Aug 2026: the board measures work actually assigned to
                  the AM, nothing inferred. Tasks nobody is assigned to are counted in their own
                  tile and nowhere else. Client weights still order the books inside a
                  person&rsquo;s week, but they no longer set the bar heights.
                </p>
              </div>
            </details>
          </div>
        </div>
      </div>

      <footer className={s.foot}>
        <span>
          {snapshot.people.length} account manager{snapshot.people.length === 1 ? "" : "s"},{" "}
          {fmt(totals.clients)} clients
          {totals.offSheet > 0 ? `, plus ${fmt(totals.offSheet)} not on the management tab` : ""}
        </span>
        <span>
          {fmt(totals.open)} open tasks, {pct(totals.open > 0 ? totals.dated / totals.open : 0)}{" "}
          carry a due date
        </span>
        <span>Read {new Date(snapshot.readAt).toUTCString()}</span>
        <span>
          {calibrated === 0
            ? "Ceilings are seeded estimates. Calibration against recorded weekly history has not started"
            : `${calibrated} of ${snapshot.people.length} ceilings calibrated from ${weeksBehind} observed week${weeksBehind === 1 ? "" : "s"}` +
              `${weakest ? `, confidence ${weakest}` : ""}. Reconstructed weeks are excluded. Recalibrates as each week lands`}
        </span>
      </footer>
    </div>
  );
}
