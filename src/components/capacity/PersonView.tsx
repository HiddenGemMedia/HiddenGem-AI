import Link from "next/link";
import type { ReactNode } from "react";
import s from "@/app/capacity/capacity.module.css";
import ClientBook from "./ClientBook";
import PersonTasks from "./PersonTasks";
import WorkTabs from "./WorkTabs";
import SelfReport from "./SelfReport";
import TrendPanel from "./TrendPanel";
import JarvisPanel from "./JarvisPanel";
import {
  avgWeightPerClient,
  bandColour,
  calibratedFrom,
  daysOverdue,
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
  plural,
  rankPeople,
  readStamp,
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
import { LATE_RULE, effectiveDueDate } from "@/lib/capacity/lateness";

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
//
// ── THE CLIENT DRILL-DOWN IS THIS PAGE WITH ONE PANE SWAPPED ───────────────
// The approved design's openClient() never leaves the person page: it fills the
// work panel's book pane with one client's bar and task list, and the identity
// panel, the rail and the trend stay put. `drill` is that. When the client route
// passes it, WorkTabs shows it in place of ClientBook under the same caption,
// the Tasks pane stays the person's whole week, and the outline stays h1 person,
// h2 work panel, h3 client. The drill-down used to be a page of its own with a
// different chrome and a single centred column, which is not the design.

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
  drill,
  jarvis,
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
  /** One client's open work, rendered by the client route and shown in the
   *  work panel's book pane in place of the book. Absent on the person route. */
  drill?: { clientName: string; node: ReactNode };
  /** Whether the viewer may use Jarvis here. Decided by the route from the
   *  platform's agent-access model, never inferred on this side. */
  jarvis: boolean;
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
          {/* The week alone. The job title used to follow it here, and the
              identity panel two lines down prints the same title in its own
              slot, so the page said it twice within sight of itself. */}
          <div className={s.sub}>{weekOf(weekStart)}</div>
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
                  <div className={s.l}>late</div>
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
                title says "work" rather than "book" because it now heads both.
                With a drill the book pane holds one client instead of the book;
                the caption does not change, because where the load number comes
                from is still what that pane is showing, one client at a time. */}
            <WorkTabs
              title={am ? "Your work" : `${person.name}'s work`}
              bookCaption="Where the load number comes from"
              tasksCaption="Live from Asana"
              book={
                drill ? (
                  drill.node
                ) : (
                  <ClientBook
                    rows={clients}
                    ownWeek={am}
                    personName={person.name}
                    personSlug={person.slug}
                    // The footer's right half, the mockup's "N against a
                    // ceiling of M" (renderClients' .clitot). ClientBook prints
                    // it only when handed both figures, and these are the same
                    // two the bar above draws, so the book cannot reconcile to
                    // a number the bar disagrees with.
                    load={person.load}
                    ceiling={person.ceiling}
                  />
                )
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
                {/* Her card is titled for what it is, an account of the number,
                    and carries no band word: the band is a verdict and her page
                    does not deliver one to its own subject. Management keeps the
                    band and where it sits against the estimate. */}
                <h3>
                  {am
                    ? "Where this comes from"
                    : `${bandLabel(row.band)}${over > 0 ? ", past the estimate" : ", inside the estimate"}`}
                </h3>
                <p>
                  {/* Both counts: the open tasks in the numerator come from every
                      client she carries, not only the ones the sheet lists. */}
                  {fmt(person.open)} open tasks across {fmt(book)} clients.{" "}
                  <b>{fmt(person.dated)}</b> carry a due date and <b>{fmt(person.overdue)}</b> of
                  those are late.{" "}
                  {am ? "Nothing here is a score." : `That is ${pct(share)} of their dated work.`}{" "}
                  {LATE_RULE}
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
                  viewer so there is nothing here to hide. Both figures, because
                  they answer different questions: the points say how far under
                  the ceiling the colleague sits, the clients say what that is
                  worth at the team's average weight. */}
              {!am && mostRoom && mostRoom.room > 0 ? (
                <div className={`${s.att} ${s.leadonly}`}>
                  <h3>If you need to move work</h3>
                  <p>
                    {/* plural(), not a bare "points": this printed "1 points under
                        their ceiling" for a colleague one point under. */}
                    <b>{mostRoom.person.name}</b> has the most room right now,{" "}
                    {plural(mostRoom.person.ceiling - mostRoom.person.load, "point")} under their
                    ceiling, about {fmt(mostRoom.room)} more client{mostRoom.room === 1 ? "" : "s"}.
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

            {/* The mockup's person foot: "8 weeks ago" on the left, how far back
                the record goes, rather than the fleet's first share. */}
            <TrendPanel
              series={series}
              title={am ? "Your late share by week" : `${person.name}'s late share by week`}
              accent={am ? "quiet" : "crit"}
              leftFoot="weeksAgo"
            />

            {/* LAST in the right-hand column, which is where the mockup's
                dockJarvis() appends it: `#person > .side:last-child`. Only when
                the route has cleared the viewer for it; the panel is not drawn
                and then hidden. Second person for whoever is reading their own
                week, the name for everyone else, matching the lede above. */}
            {jarvis ? (
              <JarvisPanel
                scope={{ kind: "person", slug: person.slug, name: person.name, ownWeek }}
                opening={jarvisOpening(person, ownWeek, tasks)}
                chips={jarvisChips(person, ownWeek)}
              />
            ) : null}
          </div>
        </div>
      </div>

      <footer className={s.foot}>
        <span>Read {readStamp(readAt)}</span>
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
 *
 * The name, never a pronoun, in the disagreement line: the live board carries
 * marketing assistants as well as account managers and the mockup's "she" was
 * wrong for some of them on the first render.
 */
function ReadOnlySelfReport({ row }: { row: WithRoom }) {
  const p = row.person;
  if (!p.selfReport) {
    return (
      <>
        <span className={s.said}>Their own read</span>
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
      <span className={s.said}>Their own read</span>
      <span className={s.saidline}>
        {p.name} says <b>{selfReportPhrase(p.selfReport)}</b>.
        <span className={s.saidsub}>
          {/* The ceiling's provenance is not restated here. The rail's "How the
              ceiling is set" card and the footer both carry it on this same
              screen, and this line's job is the gap between her answer and the
              band, not the pedigree of the ceiling. */}
          The data has them <b>{bandLabel(row.band).toLowerCase()}</b>, at {fmt(p.load)} against a
          ceiling of {fmt(p.ceiling)}.
        </span>
      </span>
      {agrees ? null : (
        <span className={s.disagree}>
          {p.name} and the numbers disagree, and that gap is worth more than either on its own. Ask
          them before acting on the band.
        </span>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Jarvis's first line on a person's page, computed from the page's own data so
// the panel can never contradict the figures beside it. The shape is the
// mockup's finishPerson(): how far past or inside the ceiling, then the oldest
// overdue item or the late count. The mockup's offer to draft the reassignment
// is not carried, because nothing on this route writes to Asana.
// ---------------------------------------------------------------------------


/** How long the oldest late item on the live list has been past the date it is
 *  judged by, in whole New York days, or null when the list holds no late row the
 *  clock can read. Computed here rather than in model.ts because it is a fact about
 *  THIS page's task read, and this is the only place the read and the clock are
 *  both in hand. Keyed on the sweep's own late flag, the same one the Late tab
 *  counts, and measured from the judged date (the earlier of first seen and
 *  current, lateness.ts) so a pushed date does not shorten the sentence. */
function oldestOverdueDays(tasks: PersonTasksRead, now: Date = new Date()): number | null {
  // New York calendar days through the model's own helper, so this number and the
  // due line on the row ("11 days ago") can never disagree by one in the evening.
  let oldest: number | null = null;
  for (const t of tasks.tasks) {
    if (!t.late) continue;
    const days = daysOverdue(effectiveDueDate(t.firstDue, t.due), now);
    if (days !== null && (oldest === null || days > oldest)) oldest = days;
  }
  return oldest;
}

/** model.ts's plural(), with the noun this file always uses. It was a private
 *  copy of the same three lines; the move-work card above now needs the same
 *  agreement, so there is one implementation and this names it. */
function points(n: number): string {
  return plural(n, "point");
}

function lateItems(p: PersonWeek): string {
  return `${plural(p.overdue, "item")} late`;
}

function jarvisOpening(p: PersonWeek, ownWeek: boolean, tasks: PersonTasksRead): string {
  // Same guard as personLede, for the same reason: with no ceiling the
  // subtraction below is the whole load, and "N points past their ceiling"
  // would quote a limit that does not exist.
  if (p.ceiling <= 0) {
    return ownWeek
      ? `There is no ceiling on record for your week, so nothing here compares your load to a limit. You have ${lateItems(p)}.`
      : `${p.name} has no ceiling on record, so nothing here compares their load to a limit. They have ${lateItems(p)}.`;
  }
  const over = p.load - p.ceiling;
  if (over > 0) {
    const days = oldestOverdueDays(tasks);
    // Omitted rather than said as "zero days" when the live list has no overdue
    // row: the week's count and the live list can legitimately disagree, and
    // the sentence must not invent an item to describe.
    const sitting =
      days === null ? "" : ` The oldest late item has been sitting for ${days} day${days === 1 ? "" : "s"}.`;
    // The first clause is bold, as the mockup's is. <b> is the one tag
    // JarvisPanel's Rich renders as an element; everything else in this string
    // is text, and nothing in it came from anywhere but the row.
    return ownWeek
      ? `<b>You are ${points(over)} past your ceiling.</b>${sitting}`
      : `<b>${p.name} is ${points(over)} past their ceiling.</b>${sitting}`;
  }
  const spare = p.ceiling - p.load;
  return ownWeek
    ? `<b>You are inside your ceiling</b> with ${points(spare)} to spare, and ${lateItems(p)}.`
    : `<b>${p.name} is inside their ceiling</b> with ${points(spare)} to spare, and ${lateItems(p)}.`;
}

/** The mockup's chips, in the live vocabulary: the reader's own week gets the
 *  two questions about clearing it; a colleague's week gets the placement
 *  question when they are inside their ceiling and the reassignment one when
 *  they are past it. With no ceiling on record neither of those questions has an
 *  answer, so that page gets the two that do. */
function jarvisChips(p: PersonWeek, ownWeek: boolean): string[] {
  if (ownWeek) return ["What should I clear first?", "What is due this week?"];
  if (p.ceiling <= 0) return ["What slipped first?", "What is due this week?"];
  return p.load > p.ceiling
    ? ["Draft a reassignment", "What slipped first?"]
    : ["Could they take one more?", "What is due this week?"];
}
