import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import ClientBook from "./ClientBook";
import PersonTasks from "./PersonTasks";
import WorkTabs from "./WorkTabs";
import SelfReport from "./SelfReport";
import TrendPanel from "./TrendPanel";
import {
  avgWeightPerClient,
  bandColour,
  calibratedFrom,
  bandLabel,
  bookSize,
  ceilingSentence,
  ceilingSentenceOwn,
  selfReportDisagrees,
  fmt,
  freshness,
  initial,
  overdueShare,
  pct,
  personLede,
  personVerdict,
  rankPeople,
  roomFor,
  selfReportPhrase,
  undated,
  weekOf,
  weightPerClient,
  type ClientRow,
  type PersonWeek,
  type WithRoom,
} from "./model";
import type { LateShareSeries, PersonTasksRead } from "./read";

// One person's week, for two audiences that are not shown the same page.
//
// PLAN 9 IS THE SPEC AND IT IS SHARPER THAN A STYLING NOTE. Management sees the
// verdict and the comparison, because management is deciding where the next
// client goes. She sees her own week with ONE status signal, no comparison with
// a colleague, and the self-report as a control she operates. The figures are
// byte-identical between the two: nothing is hidden from her and nothing is
// softened. What changes is that her page stops repeating the same bad news in
// three colours and stops ranking her against people she cannot help.
//
// data-role does most of that mechanically. The module carries a block of
// `.app[data-role="am"]` rules that widen the leading, slow the motion, drop
// --crit out of the late column, the tab badge, the staleness marker and the
// trend foot, and hide anything marked .leadonly outright. This file's job is to
// set the attribute correctly and to not fetch what she must not see: read.ts
// returns an empty `others` for a non-management viewer, so the comparison card
// has no data to render rather than being hidden with CSS. Both, because CSS
// alone is a display rule and a display rule is not an access control.

export default function PersonView({
  person,
  clients,
  others,
  weekStart,
  readAt,
  truncated,
  registryFault,
  series,
  tasks,
  isManagement,
  viewerEmail,
}: {
  person: PersonWeek;
  clients: ClientRow[];
  others: PersonWeek[];
  weekStart: string;
  readAt: string;
  truncated: boolean;
  /** Why capacity_people could not be read, or null. Separate from `truncated`
   *  because it is a separate failure with a separate fix. */
  registryFault: string | null;
  series: LateShareSeries;
  /** This person's whole week of open work, for the second of the work panel's
   *  two views. Read by the route alongside the book so both panes are on the
   *  page from the first paint and the toggle costs no round trip. */
  tasks: PersonTasksRead;
  isManagement: boolean;
  viewerEmail: string;
}) {
  const ownWeek = person.email === viewerEmail;
  // "am" is the calm, non-comparative treatment. It is keyed on NOT being
  // management rather than on owning the week, because the only reader who is
  // not management is by definition reading her own page (the route returns
  // notFound() for anyone else), and because a management reader who happens to
  // carry clients still needs the verdict on herself.
  const am = !isManagement;

  // The person's own row and everyone else's are ranked together so that "room"
  // uses the team's observed average weight per client rather than her own. For
  // an AM `others` is empty, so the average is hers alone, which is the correct
  // conservative answer when there is nothing to compare against.
  const rows = rankPeople([person, ...others]);
  const row = rows.find((r) => r.person.slug === person.slug) as WithRoom;
  const share = overdueShare(person);
  const over = person.load - person.ceiling;
  /** Her whole book, both counts. PLAN 8c: the sheet decides the client COUNT,
   *  the load counts everything, and every ratio between the two has to pick a
   *  denominator that matches its numerator. */
  const book = bookSize(person);
  /** One denominator for one ratio, shared with the skyline's hover card. */
  const perClient = weightPerClient(person);
  const ink = bandColour(row.band);
  // The bar scales to THIS person and nothing else. Folding the team's highest
  // ceiling into the scale made the same person's bar a different width for her
  // than for management, off the same two numbers, which is a figure disagreeing
  // with itself for no gain. Comparison is what the fleet view is for.
  const scale = Math.max(1, person.load, person.ceiling);

  // The colleague with the most room, for the "if you need to move work" card.
  // Never computed for an AM: `others` is empty for her by the time it gets here.
  // A colleague whose room could not be computed is NOT a rebalancing target -
  // roomFor returns null for that, and null must not sort as though it were 0 or
  // recommend work onto a person nothing measured.
  const avg = avgWeightPerClient([person, ...others]);
  const mostRoom = others
    .map((o) => ({ person: o, room: roomFor(o, avg) }))
    .filter((o): o is { person: PersonWeek; room: number } => o.room !== null)
    .sort((a, b) => b.room - a.room)[0];

  return (
    <div className={s.app} data-view="person" data-role={am ? "am" : "lead"}>
      <header className={s.chrome}>
        <div>
          <div className={s.titleline}>
            {/* The way back is navigation, not an action, and it only exists for
                someone who has a fleet view to go back to. */}
            {isManagement ? (
              <span className={s.crumbWrap}>
                <Link href="/capacity" className={s.crumb}>
                  All account managers
                </Link>
                <span className={s.crumbSep} aria-hidden="true">
                  &rsaquo;
                </span>
              </span>
            ) : null}
            <h1>{am ? "My week" : person.name}</h1>
          </div>
          <div className={s.sub}>
            {weekOf(weekStart)}
            {person.title ? ` · ${person.title}` : ""}
          </div>
        </div>
        <div className={s.spacer} />
        <span className={s.live}>
          <i />
          <span>{freshness(readAt)}</span>
        </span>
      </header>

      <div className={s.views}>
        <div className={`${s.frame} ${s.person}`}>
          {/* Not the same failure as a truncated sweep and not the same fix. See
              FleetView for the full note; here it matters because the name at the
              top of this page came from the weekly row's capture-time stamp rather
              than from the registry, so a person reading her own week is entitled
              to know why her title is missing. --warn-ink-2, never --warn: the
              stylesheet records --warn as retired from view use at 2.58:1. */}
          {registryFault ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -3, borderColor: "var(--warn-ink-2)" }}
              aria-labelledby="registry-unavailable"
            >
              <span id="registry-unavailable" className={s.said} style={{ color: "var(--warn-ink-2)" }}>
                The staff registry could not be read
              </span>
              <p className={s.psub}>
                The figures below are complete. The name and job title at the top of this
                page are not: the name is the spelling stamped when the sweep captured
                this week, and the title is missing. This is not an Asana problem and no
                sweep will clear it. {registryFault}
              </p>
            </section>
          ) : null}

          {truncated ? (
            <section
              className={s.panel}
              style={{ gridColumn: "1 / -1", order: -2, borderColor: "var(--crit)" }}
              aria-labelledby="sweep-truncated"
            >
              {/* A named region, not role="alert". The content is server
                  rendered and present on load; alert is for something that
                  arrives after the page, and browsers announce it
                  inconsistently when it does not. A <section> with a name is a
                  landmark somebody can jump to. .said stays a <span> because
                  this sheet has no margin reset, so a heading here would arrive
                  with a UA margin-block-start the rule does not clear. */}
              <span id="sweep-truncated" className={s.said} style={{ color: "var(--crit)" }}>
                This sweep did not finish
              </span>
              <p className={s.psub}>
                Asana did not return every board on the last read, so the late count below is a
                floor rather than a total. There is more here than the page can show.
              </p>
            </section>
          ) : null}

          <div className={s.side}>
            {/* NO inline flex on this panel. capacity.module.css records that the
                mockup's style="flex:1 1 0" here measured the card at 108px wide
                at 390 and broke the 19px lede to one word a line, and that the
                shipping fix is to not port the attribute. */}
            <div className={`${s.panel} ${s.scroll}`}>
              <div className={s.who}>
                <span className={s.avatar} aria-hidden="true">
                  {initial(person.name)}
                </span>
                <div>
                  <h2 className={s.nm}>{person.name}</h2>
                  <div className={s.rl}>
                    {am ? "Your week" : (person.title ?? "Account manager")}
                    {", "}
                    {fmt(person.clients)} client{person.clients === 1 ? "" : "s"}
                    {person.clientsOffSheet > 0
                      ? `, plus ${fmt(person.clientsOffSheet)} not on the management tab`
                      : ""}
                  </div>
                </div>
              </div>

              <p className={s.plede}>{personLede(row, ownWeek)}</p>
              <p className={s.psub}>
                {am
                  ? "Nothing here is a score. It is the load, and what it has cost."
                  : personVerdict(row)}
              </p>

              <div className={s.barwrap}>
                <div className={s.bar}>
                  <div
                    className={s.fill}
                    style={{
                      width: `${Math.min(100, Math.round((person.load / scale) * 100))}%`,
                      background: bandColour(row.band),
                    }}
                  />
                  <div
                    className={s.tick}
                    style={{ left: `${Math.round((person.ceiling / scale) * 100)}%` }}
                  />
                </div>
                <div className={s.barcap}>
                  <span>
                    Load {fmt(person.load)} of {fmt(person.ceiling)}
                  </span>
                  {/* One status signal on her page: the bar keeps the colour, the
                      caption gives it up. On the management page the caption is
                      allowed to be red because red is the finding. */}
                  <span style={{ color: over > 0 ? (am ? "var(--ink-2)" : "var(--crit)") : "var(--ink-3)" }}>
                    {over > 0 ? `${fmt(over)} over` : `${fmt(person.ceiling - person.load)} to spare`}
                  </span>
                </div>
              </div>

              <div className={s.minirow}>
                <div className={s.mini}>
                  <div className={s.l}>past their due date</div>
                  <div
                    className={s.v}
                    style={{ color: am ? "var(--ink)" : person.overdue > 0 ? "var(--crit)" : "var(--good)" }}
                  >
                    {fmt(person.overdue)}
                  </div>
                </div>
                <div className={s.mini}>
                  <div className={s.l}>of dated work late</div>
                  <div className={s.v} style={{ color: am ? "var(--ink)" : ink }}>
                    {pct(share)}
                  </div>
                </div>
                <div className={s.mini}>
                  <div className={s.l}>have a due date</div>
                  <div className={s.v}>
                    {fmt(person.dated)} of {fmt(person.open)}
                  </div>
                </div>
                {/* The denominator is her WHOLE book, both counts, because the
                    numerator is her whole load (PLAN 8c). Keyed on person.clients
                    alone this printed "0.0" weight per client for a manager
                    carrying a load of 5.7 across seven clients none of which is
                    on the sheet's management tab, which is the shipping state
                    while capacity_client_map is empty. */}
                <div className={s.mini}>
                  <div className={s.l}>tasks per client</div>
                  <div className={s.v}>
                    {perClient === null ? "n/a" : perClient.toFixed(1)}
                  </div>
                </div>
              </div>
            </div>

            <div className={s.panel}>
              {am ? (
                <SelfReport initial={person.selfReport} />
              ) : (
                <ReadOnlySelfReport row={row} />
              )}
            </div>
          </div>

          <section className={`${s.panel} ${s.work}`}>
            {/* TWO VIEWS OF ONE WEEK, which is the approved design and was
                half-built: the book shipped, the task list did not, so the
                segmented control had nothing to switch to and was dropped. The
                title says "work" rather than "book" because it now heads both. */}
            <WorkTabs
              title={am ? "Your work" : `${person.name}'s work`}
              bookCaption="Where the load number comes from"
              tasksCaption="Live from Asana"
              book={
                <ClientBook
                  rows={clients}
                  ownWeek={am}
                  personName={person.name}
                  personSlug={person.slug}
                />
              }
              tasks={<PersonTasks read={tasks} personName={person.name} ownWeek={am} />}
            />
          </section>

          <div className={s.side}>
            <div className={`${s.panel} ${s.rail}`}>
              <div className={s.ph}>
                <h2>{am ? "Your week" : "What this means"}</h2>
              </div>

              <div className={s.att}>
                <h3>
                  {bandLabel(row.band)}
                  {over > 0 ? ", past the estimate" : ", inside the estimate"}
                </h3>
                <p>
                  {/* Both counts: the open tasks in the numerator come from every
                      client she carries, not only the ones the sheet lists. */}
                  {fmt(person.open)} open tasks across {fmt(book)} clients.{" "}
                  <b>{fmt(person.dated)}</b> carry a due date and <b>{fmt(person.overdue)}</b> of
                  those have passed it.{" "}
                  {am ? "Nothing here is a score." : `That is ${pct(share)} of their dated work.`}
                </p>
              </div>

              <div className={s.att}>
                <h3>What this does not cover</h3>
                <p>
                  <b>
                    {fmt(undated(person))} of {am ? "your" : "their"} {fmt(person.open)} open tasks
                    carry no due date
                  </b>
                  , so nothing above can see them. Escalations, client calls and firefighting never
                  reach Asana at all.{" "}
                  {am
                    ? "If the week has been heavier than the number says, the number is wrong and you are not."
                    : "The number is a floor, not the whole picture."}
                </p>
              </div>

              {/* PLAN 4f in words, on every person page, for both audiences. Not
                  a tooltip, not a footnote, and never the word "calibrated". */}
              <div className={s.att}>
                <h3>How the ceiling is set</h3>
                <p>{am ? ceilingSentenceOwn(person) : ceilingSentence(person)}</p>
              </div>

              {/* Management only, twice over: .leadonly is hidden by the module
                  for data-role="am", AND `others` is empty for a non-management
                  viewer so there is nothing here to hide. */}
              {!am && mostRoom && mostRoom.room > 0 ? (
                <div className={`${s.att} ${s.leadonly}`}>
                  <h3>If you need to move work</h3>
                  <p>
                    <b>{mostRoom.person.name}</b> has the most room right now, about{" "}
                    {mostRoom.room} more clients on an estimated ceiling.
                  </p>
                  <Link href={`/capacity/${mostRoom.person.slug}`} className={s.link}>
                    <span>Open their week</span>{" "}
                    <span className={s.arw} aria-hidden="true">
                      &rsaquo;
                    </span>
                  </Link>
                </div>
              ) : null}
            </div>

            <TrendPanel
              series={series}
              title={am ? "Late share by week" : `${person.name}, late share by week`}
              accent={am ? "quiet" : "crit"}
            />
          </div>
        </div>
      </div>

      <footer className={s.foot}>
        <span>Read {new Date(readAt).toUTCString()}</span>
        <span>
          Load is open tasks assigned in Asana
        </span>
        <span>
          {!calibratedFrom(person)
            ? "The ceiling on this page is a seeded estimate, not a calibrated one"
            : `The ceiling on this page is calculated from ${person.ceilingWeeks ?? "recorded"} recorded week${person.ceilingWeeks === 1 ? "" : "s"} (confidence ${person.ceilingConfidence ?? "low"})`}
        </span>
      </footer>
    </div>
  );
}

/**
 * The self-report as management sees it: read-only, with the disagreement
 * called out rather than averaged away.
 *
 * Plan section 5 is explicit that when her answer and the calculated band
 * disagree, that disagreement is the most useful thing on the page. So it gets
 * its own block in --warn-ink rather than being reconciled into one verdict.
 */
function ReadOnlySelfReport({ row }: { row: WithRoom }) {
  const p = row.person;
  if (!p.selfReport) {
    return (
      <>
        <span className={s.said}>Own read</span>
        <span className={s.nosay}>{p.name} has not reported this week.</span>
        <span className={s.saidsub}>
          Without it there is only the calculated band, which cannot see anything that never
          reached Asana.
        </span>
      </>
    );
  }
  // One implementation, in model.ts. An unmeasured row cannot disagree with her,
  // so the callout below stays off rather than firing on a band that was never
  // calculated. See the note in Skyline.tsx.
  const agrees = !selfReportDisagrees(row);
  return (
    <>
      <span className={s.said}>Own read</span>
      <span className={s.saidline}>
        {p.name} says <b>{selfReportPhrase(p.selfReport)}</b>.
        <span className={s.saidsub}>
          {/* "seeded" only when it IS seeded. This line read "against a seeded
              ceiling of 67" on a page whose footer said that ceiling was
              calculated from 3 recorded weeks. */}
          The data has them <b>{bandLabel(row.band).toLowerCase()}</b>, at {fmt(p.load)} against{" "}
          {calibratedFrom(p) ? "a measured ceiling" : "a seeded ceiling"} of {fmt(p.ceiling)}.
        </span>
      </span>
      {agrees ? null : (
        <span className={s.disagree}>
          She and the numbers disagree, and that gap is worth more than either on its own. Ask her
          before acting on the band.
        </span>
      )}
    </>
  );
}
