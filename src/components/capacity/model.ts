// The shapes the capacity views render, and the derivations that turn stored
// observations into what the page says. Pure: no React, no database, no
// next/headers, so it can be exercised from a script.
//
// WHAT THIS FILE DELIBERATELY DOES NOT DO, per PLAN 4f.
// It never calibrates a ceiling and it never computes a team median. Phase 1
// ships SEEDED ceilings labelled as estimates, so there is no inference layer
// here at all: the ceiling arrives on the stored row with provenance "seed",
// and this file's job is to say so in words wherever the number appears.
// src/lib/capacity/band.ts is the calibration library and is NOT imported here,
// by any path. If you are adding an import of it to this file, you are
// un-deferring 4f, and 4f lists five gates that have to pass first.
//
// It does import CAPACITY_THRESHOLDS from src/lib/capacity/config.ts. Those are
// declared constants, not calibration: reusing them is what stops the view and
// the eventual sweep from disagreeing about what "stretched" means. Nothing is
// mutated and nothing is inferred.
// Relative, not "@/". Not required for correctness here, but it is what lets
// scripts/capacity-e2e.ts drive the real derivations with a plain `npx tsx` and no
// bundler and no alias config, and read.ts alongside it is relative for the same
// reason. A proof that has to import a second copy of the model is not a proof.
import { CAPACITY_THRESHOLDS } from "../../lib/capacity/config";

// ---------------------------------------------------------------------------
// Types. These mirror the columns this route reads. The DDL that has to exist
// for them is in read.ts, which is the one place that names a table.
// ---------------------------------------------------------------------------

/** The verdict, per plan 4e. The band is the measure; hours never outrank it. */
export type BandStatus = "healthy" | "stretched" | "over" | "unknown";

/**
 * Where the ceiling came from. In phase 1 every value is "seed". The other
 * members exist because the stored column will carry them once calibration
 * returns, and a view that cannot represent them would have to be rewritten to
 * read its own table. Anything that is not "seed" still renders as an estimate
 * here, because this route has not been told how to describe a calibrated one.
 */
export type CeilingProvenance =
  | "seed"
  | "own"
  | "blend"
  | "borrowed"
  | "clamped"
  | "uncalibrated";

/** Her weekly declaration, plan section 5. Stored as these three literals. */
export type SelfReportValue = "room" | "about_right" | "underwater";

export type WeightMode = "proxy" | "hours";

export type PersonWeek = {
  /** URL segment. /capacity/nicole. Lower-case, hyphenated, from the registry. */
  slug: string;
  /** The join key, per plan section 7. Never the display name: Anna is Ananya
   *  Arora in Asana, and a name join produced two rows that both looked fine. */
  email: string;
  name: string;
  /** From the CRM sheet, gated by the registry (7a). Null renders no title. */
  title: string | null;

  /** The managed book, from the sheet. */
  clients: number;
  /** Clients with live Asana work that the sheet does not list, per 8c. The
   *  count follows the sheet, the load counts everything, and the difference is
   *  shown rather than folded away. */
  clientsOffSheet: number;

  load: number;
  ceiling: number;
  ceilingProvenance: CeilingProvenance;
  /** band.ts's own grade of the calibrated ceiling, or null when the ceiling is
   *  the seed (nothing was calibrated, so there is nothing to grade). "high"
   *  requires eight readable weeks including at least one strained one - a
   *  limit nobody was ever seen to hit stays "medium" at best, on purpose. */
  ceilingConfidence: "high" | "medium" | "low" | null;
  /** Weeks of recorded history behind the ceiling, or null on the seed. The
   *  sentences print it so nobody has to guess how much record backs a number. */
  ceilingWeeks: number | null;

  open: number;
  dated: number;
  overdue: number;

  weightMode: WeightMode;
  selfReport: SelfReportValue | null;
};

// THERE IS NO storedBand FIELD, AND THAT IS THE POINT.
//
// It used to exist, and bandOf() consulted it before it consulted anything else,
// which made the overdue guard below optional: any stored value walked straight
// past it. Executed, before it was removed: a row with load 32, ceiling 38, 20
// dated and 13 overdue - 65% late - carrying storedBand "healthy" returned
// bandOf "healthy", roomFor 1 rather than 0, and rankedActions emitted "Give the
// next client to Nicole". The caption beside that card read "no room while she is
// behind", because roomLabel consults overdueShare directly. One screen, two
// opposite answers about the same person.
//
// It is deleted rather than defaulted because CAPACITY_SCHEMA.md lists the band
// as derived-and-never-stored (PLAN 8b), so there is no column for it and no
// writer of one. A nullable field for a value nothing can supply is an escape
// hatch waiting for somebody to wire it back up.

export type ClientRow = {
  id: string;
  name: string;
  weight: number;
  open: number;
  overdue: number;
  services: string[];
  /** False when the client has live Asana work but is not on the sheet (8c). */
  onSheet: boolean;
  /**
   * The most recent COMPLETE sweep did not re-confirm this row.
   *
   * Nothing is deleted from capacity_client_weeks any more (migration 00090 and the
   * no-deletion contract in CAPACITY_SCHEMA.md), so a row a sweep stops emitting stands
   * in the week with its old values until the week rolls. It IS still counted - PLAN 8c
   * says err toward showing more load, never less - and the page has to say that its
   * figures are not this morning's. Never silently current, never silently dropped.
   */
  stale: boolean;
  /**
   * Another person's row for this same client, in this same week, carries a newer
   * confirmation. The client changed hands: this row is the previous manager's copy.
   *
   * NOT counted toward her load or her client count, because that is the double count
   * the writer used to delete a whole client week to avoid. Rendered anyway, labelled,
   * because "this left your book on Tuesday" is the useful sentence and a row that
   * silently vanished is what this whole change is about.
   */
  superseded: boolean;
  /**
   * The same client, under the key it carried before the client map named its
   * Asana board. Not a client that stopped being swept and not one that changed
   * hands: a duplicate of a row that is in this very book under its tenant key.
   *
   * NOT counted toward her load or her client count, for the same reason a
   * superseded row is not - it is the double count in a different costume, and
   * on 13 Aug 2026 it was adding 7 to 9 points to every account manager's load
   * and producing every "Over" verdict on the board. Rendered anyway, labelled,
   * because a row that silently vanished is the failure this whole confirmation
   * mechanism exists to avoid.
   */
  remapped: boolean;
  /** last_confirmed_at, so a stale row can state its own age. Null only where migration
   *  00090's backfill has not run. */
  confirmedAt: string | null;
};

/**
 * The clients that carry load nobody on this board is counted for.
 *
 * Three separate events, kept separate because the operator's next move differs for
 * each one and a single total would name none of them:
 *
 *   blankOwner       the client record has nobody in its account-manager cell.
 *   unresolvedOwner  it names somebody the staff registry cannot resolve - a
 *                    misspelling, a client-side contact, somebody who left.
 *   ownerOffBoard    it resolves to a real person who is not on the capacity board,
 *                    which is what people.ts defaults every newly added person to.
 *
 * All three produce the same loss: the sweep writes no capacity_client_weeks row, so
 * the client is absent from every weight, every client count and every late figure on
 * the page. That is PLAN 8c's forbidden direction applied on the write side, and the
 * only place it can be counted is where it happens.
 */
export type UnassignedClients = {
  /** blankOwner + unresolvedOwner + ownerOffBoard. */
  total: number;
  blankOwner: number;
  unresolvedOwner: number;
  ownerOffBoard: number;
  /** started_at of the run that counted them, or null. A run-level count rendered on
   *  a weekly page has to say which run produced it. */
  countedAt: string | null;
};

/**
 * The weekly rows that did not reach the screen, and the work they took with them.
 *
 * A person dropped from this board takes her whole client book, her open work and her
 * overdue count out of every figure at once - the skyline, the headroom, the late
 * tile and the footer - and the page used to say nothing at all. PLAN 8c: when the
 * sources disagree, err toward showing more load, never less, because understating
 * load is what lands a new client on somebody already drowning.
 *
 * A row is NOT counted here when an operator deliberately took her off the board.
 * That is a decision the admin screen exists to make and the board is meant to
 * honour it silently; these two are accidents.
 */
export type WithheldRows = {
  /** Rows whose email capacity_people holds no row for, under any flag. */
  unknownToRegistry: number;
  /** Rows with no name in the registry and none stamped at capture time. */
  unnamed: number;
  /** Client rows stored under those people in this week. */
  clients: number;
  /** Open tasks on those rows. */
  open: number;
  /** Overdue tasks on those rows. */
  overdue: number;
};

export type FleetSnapshot = {
  /** ISO date of the Monday this snapshot describes. */
  weekStart: string;
  /** When the sweep read Asana. The header states the age in words. */
  readAt: string;
  /** Plan 8a, "the failure that matters": a partial sweep must never render as
   *  a healthy team. When this is true the page says so above the numbers. */
  truncated: boolean;
  /**
   * How long it has been since a sweep ran at all, as one sentence, or null when
   * the cron is keeping up.
   *
   * A THIRD DIFFERENT FAILURE, for the reason the field below spells out. A sweep
   * that ran and could not read every board is `truncated`. A sweep that has not
   * run AT ALL leaves the newest ledger row complete and healthy-looking, so
   * nothing on this page moved and every number on it silently aged. The board
   * shows "Read N ago" in the header, which is the truth and is also easy to read
   * past when the figure is what you came for.
   *
   * latestSweepIncomplete already SELECTed started_at and never looked at it, so
   * the check appeared to exist and did not. The cron runs at :09 and :39, so
   * anything past staleSweepHours means it stopped: a disabled scheduled function,
   * a rotated CRON_SECRET, or a deploy that dropped the function.
   */
  sweepStale: string | null;
  /**
   * Why capacity_people could not be read, or null when it was.
   *
   * THIS FIELD EXISTS BECAUSE ITS ABSENCE PRODUCED A FALSE SENTENCE ON SCREEN.
   * A registry read failure used to be folded into `truncated`, and `truncated`
   * has exactly one banner: "Asana did not return every board on the last read".
   * So a database with migration 00086 unapplied - production, today - rendered
   * every name from its capture-time stamp, dropped every title, and told the
   * operator to wait for a complete sweep. No sweep would ever fix it. A
   * separate failure needs a separate field or the view cannot tell the truth,
   * and a string rather than a CapacityFault only because that type lives in
   * read.ts, which imports this file.
   */
  registryFault: string | null;
  /** The clients that sit outside every figure on this page. Null when no run for
   *  this week recorded it, in which case the tile is omitted rather than showing a
   *  confident zero. */
  unassignedClients: UnassignedClients | null;
  /** The weekly rows this board could not draw, or null when it drew all of them. */
  withheld: WithheldRows | null;
  people: PersonWeek[];
  /** Each person's book, keyed by slug, heaviest first. The hover card on the
   *  skyline names a person's three heaviest clients, and the approved design
   *  puts that in the card rather than one click further in. One extra indexed
   *  select for the whole week, which is well inside plan 8a's budget. */
  books: Record<string, ClientRow[]>;
};

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

/**
 * The two sentences the withheld-rows banner prints, built here rather than in the
 * view.
 *
 * The view used to carry its own copy of a sentence model.ts also produced, and the
 * two drifted: the Headroom caption went on naming the sheet's management tab for a
 * read that had stopped consulting it. So the words live with the arithmetic and
 * FleetView prints them verbatim, which also means they can be asserted at both ends.
 */
export function withheldHeadline(w: WithheldRows): string {
  const n = w.unknownToRegistry + w.unnamed;
  return (
    `${fmt(n)} account manager${n === 1 ? "" : "s"} could not be drawn, and no figure here ` +
    `counts them`
  );
}

export function withheldDetail(w: WithheldRows): string {
  const reasons = [
    w.unknownToRegistry > 0
      ? `${fmt(w.unknownToRegistry)} whose email address is in no staff registry row at all`
      : null,
    w.unnamed > 0 ? `${fmt(w.unnamed)} with no name to draw the bar under` : null,
  ].filter((x): x is string => x !== null);
  const fix =
    w.unknownToRegistry > 0
      ? "Add them at /admin/capacity-people, or check that the address there matches the one Asana stamps."
      : "The sweep stored no name for the row, so the fix is in the sweep rather than in the registry.";
  return (
    `This week holds a row for ${reasons.join(", and ")}. Between them they carry ` +
    `${fmt(w.clients)} client${w.clients === 1 ? "" : "s"} and ${fmt(w.open)} open task${w.open === 1 ? "" : "s"}, ` +
    `${fmt(w.overdue)} of ${w.overdue === 1 ? "it" : "them"} late, and none of that is in the headroom, the ` +
    `skyline or the counts below. Every figure on this page is therefore lower than the team's real load. ` +
    `${fix} Somebody taken off the board on purpose is not counted here.`
  );
}

/**
 * The caption under the "Clients not counted" tile.
 *
 * The three reasons are named separately because the operator's next move differs
 * for each: fill in the cell, correct the spelling, or turn Board on. A single total
 * would name none of them. The run's own timestamp is stated because this is a
 * run-level count rendered on a weekly page, and the honest way to print one is to
 * say which run produced it.
 */
export function unassignedCaption(u: UnassignedClients): string {
  const parts = [
    u.blankOwner > 0 ? `${fmt(u.blankOwner)} with no account manager on the client record` : null,
    u.ownerOffBoard > 0 ? `${fmt(u.ownerOffBoard)} whose manager is not on this board` : null,
    u.unresolvedOwner > 0 ? `${fmt(u.unresolvedOwner)} whose manager could not be resolved` : null,
  ].filter((x): x is string => x !== null);
  const when = u.countedAt ? `. Counted by the sweep of ${new Date(u.countedAt).toUTCString()}` : "";
  return `outside every figure here: ${parts.length > 0 ? parts.join(", ") : "none this week"}${when}`;
}

export function overdueShare(p: PersonWeek): number {
  return p.dated > 0 ? p.overdue / p.dated : 0;
}

export function undated(p: PersonWeek): number {
  return Math.max(0, p.open - p.dated);
}

export function utilisation(p: PersonWeek): number | null {
  return p.ceiling > 0 ? p.load / p.ceiling : null;
}

/**
 * The band, which per plan 4e is the verdict.
 *
 * OVERDUE SHARE HAS TO ENTER THIS, and leaving it out is the failure mode that
 * matters most while ceilings are seeded. A seed is flat: it does not know that
 * Nicole is at 65% overdue. Judging on load against a seeded ceiling alone puts
 * a manager who is drowning in her own work under a ceiling she has not
 * technically reached and prints "Healthy" beside her. That is the exact
 * problem this dashboard exists to catch, certified as fine.
 *
 * So the band is the worse of the two readings. That is also the direction plan
 * 8c settles for the whole class of disagreements: err toward showing more
 * strain, never less, because understating it lands a new client on somebody
 * already underwater and overstating it costs a little caution in a sales
 * meeting.
 *
 * NOTHING OVERRIDES THIS. There is no stored band and no short circuit; see the
 * note under PersonWeek.
 *
 * WITHOUT A CEILING THE LOAD SAYS NOTHING, BUT THE DUE DATES STILL DO. If the
 * ceiling is missing or zero, utilisation is null and no load comparison is
 * possible - but overdue share is measured, not inferred, and it does not need a
 * ceiling. Returning a flat "unknown" there would hide a manager at 65% late
 * behind a missing constant, which is the same "absence reads as good news"
 * failure in a different costume.
 */
export function bandOf(p: PersonWeek): BandStatus {
  const share = overdueShare(p);
  const u = utilisation(p);
  if (u === null) {
    if (share >= CAPACITY_THRESHOLDS.strainedOverdueShare) return "over";
    if (share > CAPACITY_THRESHOLDS.healthyMaxOverdueShare) return "stretched";
    return "unknown";
  }
  if (u > CAPACITY_THRESHOLDS.overUtilisation) return "over";
  if (share >= CAPACITY_THRESHOLDS.strainedOverdueShare) return "over";
  if (u >= CAPACITY_THRESHOLDS.stretchedUtilisation) return "stretched";
  if (share > CAPACITY_THRESHOLDS.healthyMaxOverdueShare) return "stretched";
  return "healthy";
}

export function bandLabel(b: BandStatus): string {
  return b === "over"
    ? "Over"
    : b === "stretched"
      ? "Stretched"
      : b === "healthy"
        ? "Healthy"
        : "Not measured";
}

/**
 * ONE SIGNAL, ONE COLOUR, EVERYWHERE.
 *
 * The mockup coloured the bar from overdue share and the status chip from the
 * band, which reads as two verdicts whenever the two disagree, and they disagree
 * in exactly the case that matters most. bandOf already folds overdue share in,
 * so keying everything off the band says the same thing once.
 *
 * This started as two functions, a saturated one for fills and a readable one
 * for text, mirroring the module's --warn / --warn-ink pair. Measuring them
 * collapsed the pair: --warn is 2.58:1 as a bar fill on a light track, which is
 * below the 3:1 SC 1.4.11 asks of a graphic carrying data, so the saturated arm
 * could not be used for the one thing it existed for. --warn-ink-2 clears the
 * fill AND the text case in both themes, which left the two functions returning
 * identical values for all four bands, so there is one.
 *
 * Every value here is a token, never a literal, because the route themes and a
 * literal cannot. Ratios in the --warn-ink-2 note in capacity.module.css.
 *
 * ── "NOT MEASURED" IS NOT GOOD NEWS, SO IT IS NOT GREEN ───────────────────
 * This function used to fall through to --good for "unknown", so a person the
 * page could say nothing about was painted in the one colour that means
 * everything is fine - on the bar fill (.vf), the percentage (.colpct), the
 * status chip (.colsb b), the rail tag and the hover card, all four of which key
 * off this one value. It also flatly contradicted the provenance card FleetView
 * prints three panels away: "a manager who is behind never reads as healthy".
 *
 * --ink-3 is the module's secondary ink, which already means de-emphasised
 * everywhere else on the route, so "we have not measured this" arrives in the
 * colour the rest of the page uses for "this is not the headline".
 *
 * MEASURED, not assumed, by scratch/contrast.mjs, compositing the real stack
 * (.vf on --track on --tile on --panel) in both themes:
 *
 *                       fill on track   text on .col   text on --panel
 *   light  #556080          5.23:1         5.97:1          6.23:1
 *   dark   #9aa4bc          4.98:1         6.43:1          6.96:1
 *   floor                   3:1 (1.4.11)   4.5:1           4.5:1
 *
 * And it has to be tellable APART from green, which a contrast ratio does not
 * test: --ink-3 against --good is 1.17:1 in light, because they are close in
 * lightness and opposite in hue, and reading that as "too similar" would be
 * reading the wrong number. CIE76 dE*ab is the right one: 55.4 light, 67.9 dark,
 * against a just-noticeable difference of about 2.3. Colour is the second
 * channel regardless - bandLabel() prints "Not measured" as text beside it.
 */
export function bandColour(b: BandStatus): string {
  return b === "over"
    ? "var(--crit)"
    : b === "stretched"
      ? "var(--warn-ink-2)"
      : b === "unknown"
        ? "var(--ink-3)"
        : "var(--good)";
}

/** What is left under the ceiling. Negative when she is past it. */
export function spare(p: PersonWeek): number {
  return p.ceiling - p.load;
}

/** Her whole book, both counts. PLAN 8c: the sheet decides the client COUNT and
 *  the load counts everything, so this is the only denominator a load may be
 *  divided by. */
export function bookSize(p: PersonWeek): number {
  return p.clients + p.clientsOffSheet;
}

/**
 * Load per client, for one person.
 *
 * ONE IMPLEMENTATION, because three views were each dividing her load by a
 * different denominator. PersonView's tile and the skyline's hover card both
 * used p.clients, which is the sheet's management tab alone, while the load
 * above it counts every client with live Asana work - so a manager carrying 44
 * across seven clients, two of them on the tab, was labelled "2 clients at 22.0
 * weight each" on a card that then added ", plus 5 not on the management tab".
 * The ranked-action card one panel over now says 5.7. Two figures for one ratio
 * on one screen is the failure this whole round is about.
 *
 * NULL WHEN SHE HAS NO CLIENTS AT ALL. A ratio with no denominator is not zero,
 * and "0.0 weight per client" printed over a real load is a measurement nobody
 * took.
 */
export function weightPerClient(p: PersonWeek): number | null {
  const book = bookSize(p);
  return book > 0 ? p.load / book : null;
}

/**
 * The team's own average weight per client, not a constant. Observed, so a
 * seeded ceiling contributes nothing to it.
 *
 * ── THE NUMERATOR AND THE DENOMINATOR HAVE TO COUNT THE SAME CLIENTS ──────
 * This summed p.load over p.clients, and those are two different populations.
 * PLAN 8c is explicit about why: the client COUNT follows the sheet's
 * management tab, the LOAD counts every client with live Asana work whether the
 * sheet lists her or not. capacity_client_map ships EMPTY by design
 * (CAPACITY_SCHEMA.md, "the client mapping is the honest gap"), so today every
 * Asana project resolves to `asana:<gid>` with on_management_tab false: the load
 * counts those clients and p.clients does not. That is not an edge case, it is
 * the shipping state of the board.
 *
 * MEASURED, on the six-person board in scripts/capacity-views-proof.ts: a total
 * load of 168 over 12 sheet clients reads 14.0 weight per client, and over the
 * 42 clients that load actually came from it reads 4.0. roomFor treats that
 * number as the cost of one more client, so the Headroom tile - the top left
 * figure of the whole page - moved 5x on a denominator counting a different set
 * of clients from the numerator.
 *
 * p.clients + p.clientsOffSheet is EXACTLY the population the load is summed
 * over. computePersonLoad counts a client toward LOAD when it is on the
 * management tab OR has live Asana work, toward clientCount when it is on the
 * tab, and toward offSheetClientCount when it carries load and is not on the
 * tab. The two partitions reassemble the first set with nothing double counted.
 *
 * ONE RESIDUAL, STATED RATHER THAN HIDDEN. p.load also carries the unquantified
 * weight an account manager logged herself, which belongs to no client at all,
 * so the average runs slightly high for a team that logs some. PersonWeek does
 * not carry that figure separately and this file does not get to invent it. The
 * direction is the conservative one PLAN 8c asks for: a higher average per
 * client means LESS room, never more.
 *
 * NULL, NOT ZERO, WHEN THERE IS NOTHING TO DIVIDE BY. A zero here reached
 * roomFor as a measured "no room" for a person carrying 5.7 against a ceiling of
 * 38. See roomFor.
 */
export function avgWeightPerClient(people: PersonWeek[]): number | null {
  let load = 0;
  let clients = 0;
  for (const p of people) {
    load += p.load;
    clients += p.clients + p.clientsOffSheet;
  }
  if (clients <= 0) return null;
  const avg = load / clients;
  // A board of clients that all weigh nothing is not an average of zero, it is
  // an average that says nothing. Dividing by it produces Infinity room.
  return avg > 0 ? avg : null;
}

/**
 * How many more clients this person could take. Null when that cannot be
 * computed at all.
 *
 * A person who is not HEALTHY has no room, whatever the arithmetic says. Room
 * is a placement recommendation, and recommending a placement onto somebody at
 * 40% overdue because a seeded ceiling has not been reached is the same mistake
 * bandOf guards against, one step further downstream. That branch comes FIRST
 * because it needs no average: a band is a measurement, and "she is over, so
 * nothing goes to her" stays true whether or not the team has an average.
 *
 * ── NULL IS THE THIRD ANSWER, AND IT IS THE ONE THIS FUNCTION WAS MISSING ──
 * With no average there is no marginal cost of a client, so there is no room
 * figure. This used to return 0 for that case and every caller read the 0 as a
 * measurement. MEASURED, before the change, on a board where nothing resolved
 * onto the sheet's management tab: Nicole at load 5.7 of a ceiling of 38, low
 * overdue, band healthy, came back room 0, which rendered as "at their ceiling" on
 * her tile, as a Headroom KPI of 0, as "Nobody on the board has room for another
 * client right now", and as the ranked-actions all-clear card, "Nothing to act
 * on this week - Nobody is past their ceiling and nobody is sitting on obvious
 * room." Four separate all-clear claims generated from a quantity nothing had
 * measured, on a page whose stated doctrine is that an incomplete read must
 * never look like good news.
 *
 * bandOf was given exactly this channel for exactly this class of absence and it
 * is why "unknown" is not painted green. This is the same channel, and callers
 * must read null as "we cannot say", never as "no".
 */
export function roomFor(p: PersonWeek, avgWeight: number | null): number | null {
  if (bandOf(p) !== "healthy") return 0;
  if (avgWeight === null || !(avgWeight > 0)) return null;
  return Math.max(0, Math.floor(spare(p) / avgWeight));
}

export type WithRoom = {
  person: PersonWeek;
  room: number | null;
  band: BandStatus;
  /** The clients her spare would convert to if the band allowed a placement:
   *  floor(spare / team average), whatever her band. Null with no average. The
   *  sentences use it to say what a Stretched person's spare IS worth rather than
   *  calling 13 spare tasks "less than one client" because nothing may be placed. */
  roomIfHealthy: number | null;
};

export function rankPeople(people: PersonWeek[]): WithRoom[] {
  const avg = avgWeightPerClient(people);
  return people.map((person) => ({
    person,
    room: roomFor(person, avg),
    band: bandOf(person),
    roomIfHealthy: avg === null ? null : Math.max(0, Math.floor(spare(person) / avg)),
  }));
}

/**
 * The board's total headroom, and how much of the board it was measured over.
 *
 * A bare number could not tell "three" apart from "three, and four people we
 * could not compute at all", and the second is the one that must not print as a
 * confident figure. `total` is null when NOTHING could be measured, so the tile
 * renders words rather than a zero.
 */
/**
 * Somebody one or two ticked tasks away from counting. She is Stretched on late
 * share alone (load well inside her ceiling), so nothing is placed with her today,
 * but the tile says what would change that rather than hiding a cliff behind an
 * integer: "5 if Chiara clears 1 late task".
 */
export type NearRoom = {
  name: string;
  /** Late tasks she would have to clear to read Healthy again. */
  clearTasks: number;
  /** The clients of room she would then add, at the team's average. */
  room: number;
  /** Her spare tasks, the measured quantity behind that. */
  spareTasks: number;
};

export type Headroom = {
  /** Sum over the rows whose room could be computed. Null when none could. */
  total: number | null;
  /** Rows that produced a room figure, measured or a measured zero. */
  measured: number;
  /** Rows where room could not be computed at all. */
  unmeasured: number;
  /**
   * THE MEASURED UNIT. Spare tasks summed over the people who have room, which
   * is what `total` is a conversion of. Leshan, 7 Sep 2026: a figure that can
   * move by two thirds on one ticked task is not precise to the integer it
   * prints, and "clients" means average-sized clients. So the page leads with
   * tasks, states the conversion rate, and shows the cliff.
   */
  spareTasks: number;
  /** The team's tasks per client that `total` was divided by, or null. */
  avgWeight: number | null;
  /** `total` plus what the people in `near` would add. Equal to total when nobody is near. */
  upTo: number | null;
  near: NearRoom[];
  /**
   * Why NOTHING on the board could be measured, as one sentence. Null whenever
   * at least one row produced a figure, because then there is nothing to
   * explain. It rides on Headroom so that the KPI tile, the sublede and the
   * empty ranked-actions panel cannot give three different reasons.
   */
  cause: string | null;
};

/**
 * The reason no room figure exists anywhere on this board.
 *
 * ── THE OLD REASON WAS TRUE OF THE OLD DENOMINATOR AND IS FALSE OF THIS ONE ──
 * Three places on this route said "because no client on it resolves onto the
 * sheet's management tab". That was the correct diagnosis while
 * avgWeightPerClient divided by p.clients alone: with capacity_client_map
 * empty, every client landed off the tab and the denominator went to zero with
 * a full board of clients underneath it. The denominator is now the whole book,
 * p.clients + p.clientsOffSheet, so the tab has nothing to do with it: the
 * average can only be missing when the board has no client at all, on the tab
 * or off it, or when the clients it has weigh nothing.
 *
 * MEASURED, this session, on a two-person board with no client rows: the page
 * printed the management-tab sentence three times over a state in which there
 * was no client to be on or off the tab. That sends the operator to the client
 * map to fix a read that never returned a row. A specific stated reason that is
 * not the reason is the same defect as a specific stated reason that is missing,
 * and it costs more, because it is actionable in the wrong direction.
 *
 * Every branch below is a condition on what was actually read, and roomFor is
 * what makes them exhaustive: it returns null only when avgWeightPerClient
 * returned null, and that happens only for these two states.
 */
export function unmeasuredCause(people: PersonWeek[]): string {
  let book = 0;
  let load = 0;
  for (const p of people) {
    book += bookSize(p);
    load += p.load;
  }
  if (book === 0) {
    return (
      "No client row came back for this week, on the sheet's management tab or off it, so there is " +
      "no observed tasks per client to divide by. That is a missing read rather than a missing client map."
    );
  }
  if (!(load > 0)) {
    return (
      `The ${word(book)} client row${book === 1 ? "" : "s"} that came back carry no open work at all, so ` +
      "there is no observed tasks-per-client figure to divide by."
    );
  }
  // Unreachable through roomFor today, and stated rather than left blank: a
  // caller that computes room some other way must still get a sentence rather
  // than an empty string where a reason belongs.
  return "No observed tasks-per-client figure could be computed for this board.";
}

/**
 * Who is within a few ticked tasks of counting toward headroom.
 *
 * Only a person Stretched on LATE SHARE ALONE qualifies: her load is inside the
 * stretched line, so the spare is real, and the one thing between her and
 * Healthy is a handful of late tasks. Somebody Stretched on load has no spare to
 * speak of, and somebody Over is a firm no whatever she clears. The tasks to
 * clear is the count that takes her late share back to the healthy line; three
 * is the most this will call "near", because past that it is a week's work, not
 * a morning's. Nothing here places work with her: the band still decides that.
 */
export function nearRoom(rows: WithRoom[]): NearRoom[] {
  const avg = avgWeightPerClient(rows.map((r) => r.person));
  if (avg === null) return [];
  const out: NearRoom[] = [];
  for (const r of rows) {
    const p = r.person;
    if (r.band !== "stretched") continue;
    const u = utilisation(p);
    if (u === null || u >= CAPACITY_THRESHOLDS.stretchedUtilisation) continue;
    if (p.dated <= 0) continue;
    const allowed = Math.floor(CAPACITY_THRESHOLDS.healthyMaxOverdueShare * p.dated);
    const clearTasks = p.overdue - allowed;
    if (clearTasks <= 0 || clearTasks > 3) continue;
    const spareTasks = spare(p);
    const room = Math.max(0, Math.floor(spareTasks / avg));
    if (room <= 0) continue;
    out.push({ name: p.name, clearTasks, room, spareTasks });
  }
  return out.sort((a, b) => b.room - a.room || a.clearTasks - b.clearTasks);
}

export function totalHeadroom(rows: WithRoom[]): Headroom {
  let total = 0;
  let measured = 0;
  let unmeasured = 0;
  let spareTasks = 0;
  for (const r of rows) {
    if (r.room === null) {
      unmeasured += 1;
      continue;
    }
    total += r.room;
    if (r.room > 0) spareTasks += spare(r.person);
    measured += 1;
  }
  const near = measured > 0 ? nearRoom(rows) : [];
  return {
    total: measured > 0 ? total : null,
    measured,
    unmeasured,
    spareTasks,
    avgWeight: avgWeightPerClient(rows.map((r) => r.person)),
    upTo: measured > 0 ? total + near.reduce((a, n) => a + n.room, 0) : null,
    near,
    cause: measured === 0 && unmeasured > 0 ? unmeasuredCause(rows.map((r) => r.person)) : null,
  };
}

/** "3 clients at the team's average of 4.4 tasks each", the conversion said in full. */
export function clientsAtAverage(room: number, avg: number | null): string {
  const noun = room === 1 ? "client" : "clients";
  return avg === null ? `about ${fmt(room)} ${noun}` : `about ${fmt(room)} ${noun} at the team's average of ${avg.toFixed(1)} tasks each`;
}

/** "5 if Chiara clears 1 late task", or "" when nobody is near. Only the nearest
 *  is named; the rest ride in the total. */
export function nearClause(h: Headroom): string {
  if (h.total === null || h.upTo === null || h.upTo <= h.total || h.near.length === 0) return "";
  const n = h.near[0];
  const others = h.near.length - 1;
  return (
    `${fmt(h.upTo)} if ${n.name} clears ${plural(n.clearTasks, "late task")}` +
    (others > 0 ? ` and ${others === 1 ? "one other clears theirs" : `${fmt(others)} others clear theirs`}` : "")
  );
}

/**
 * The caption under a bar. Reads as a fact about her, not a score.
 *
 * The two non-healthy cases are NOT the same sentence, and collapsing them was
 * a real defect: Alicia at 1.00 utilisation and 11% late came out as "no room
 * while they are behind", which is a statement about her due dates that her due
 * dates do not support. Alicia is at her ceiling. Nicole, at 0.84 utilisation and
 * 65% late, is the one who is behind. Same band, two different findings, and
 * the fix an operations lead would take is different for each.
 */
export function roomLabel(r: WithRoom): string {
  // NO CEILING MEANS NO SENTENCE ABOUT A CEILING. With ceiling 0 the subtraction
  // below returns the whole load, and the label read "32 past their ceiling" -
  // quoting a limit that does not exist, and quoting it as if it had been
  // exceeded by exactly the amount she is carrying. Every caller of this reaches
  // it through rankPeople, so the guard belongs here rather than at each caller.
  if (r.person.ceiling <= 0) {
    return overdueShare(r.person) > CAPACITY_THRESHOLDS.healthyMaxOverdueShare
      ? "behind, and no ceiling to measure them against"
      : "no ceiling on record";
  }
  const over = -spare(r.person);
  if (over > 0) return `${fmt(over)} past their ceiling`;
  if (overdueShare(r.person) > CAPACITY_THRESHOLDS.healthyMaxOverdueShare) {
    return "no room while they are behind";
  }
  // "AT HER CEILING" HAS TO LOOK AT THE CEILING, and this branch did not.
  // `r.room === 0` fired for every reason roomFor could return 0, including the
  // two that are not about her ceiling at all: no team average to divide by, and
  // an average inflated by counting a load over the wrong client population.
  //
  // MEASURED, before the change: Alicia at load 32 against a ceiling of 38,
  // utilisation 0.84, band healthy, on a board whose average read 14.0 weight
  // per client. floor(6 / 14) is 0, so this returned "at their ceiling" while
  // PersonView printed "6 to spare" from the same two numbers, on the same
  // screen. One page, two opposite answers about one row.
  if (r.room === null) return "room not measured";
  const left = spare(r.person);
  if (r.band !== "healthy") return left > 0 ? `${fmt(left)} to spare, and stretched` : "at their ceiling";
  if (r.room === 0) {
    // Room for nobody is not the same fact as nothing left. She has headroom; it
    // is just less than one more client costs at the team's average.
    return left > 0 ? `${fmt(left)} to spare, under one client` : "at their ceiling";
  }
  // Tasks first, the measured unit; the client count is a conversion at the
  // team's average and says so by saying "about".
  return `room for ${fmt(left)} tasks, about ${fmt(r.room)} ${r.room === 1 ? "client" : "clients"}`;
}

// ---------------------------------------------------------------------------
// Ceiling provenance, stated in words. PLAN 4f, and it is not negotiable:
// "Provenance reads 'seed' and the page says so in words, not in a tooltip."
// Every one of these strings is rendered as visible body text somewhere.
// ---------------------------------------------------------------------------

// ceilingIsEstimate(p) USED TO SIT HERE AND NOTHING CALLED IT, in src, netlify or
// scripts. It returned `p.ceilingProvenance !== "own"`, which in phase 1 is always
// true, because read.ts stamps every ceiling "seed". The three sentences below are
// what actually put PLAN 4f's provenance on the page, and all three are rendered
// as visible body text - ceilingSentence and ceilingSentenceOwn by PersonView,
// ceilingShort by Skyline's hover card.
//
// Deleted rather than left for later, on this file's own doctrine from
// config.ts: dead code is a lie. A published helper for "is this ceiling an
// estimate" invites the next person to branch on it, and today it cannot be false.

/**
 * THESE THREE BRANCH ON PROVENANCE, and until now none of them did.
 *
 * All three stated "is a seeded estimate ... not calculated from her own history"
 * as literal prose, while PersonWeek has carried a `ceilingProvenance` field that
 * nothing ever read. Every one of them is true today, because read.ts hardcodes
 * the seed. Every one of them becomes a lie on the first render after calibration
 * is wired, and a page that describes a calibrated number as "not calibrated" is
 * worse than one that says nothing - it teaches the reader to discount a figure
 * that has just become worth trusting.
 *
 * "seeded" is the only wording the seed may use; anything derived from real weeks
 * says so and names how many. Keep the three in step: they are one claim in three
 * registers, and the next edit must land in all of them.
 */
/**
 * EXPORTED because the views kept re-deriving it and drifting. The note above
 * says "seeded is the only wording the seed may use" and names three registers
 * to keep in step; a sweep of the rendered pages on 26 Aug 2026 found SIX, and
 * three of them were saying "seeded" unconditionally while the footer on the
 * very same screen said the ceiling was calculated from three recorded weeks.
 * An inline `provenance === "seed" || provenance === "uncalibrated"` in a view
 * is how that happens, so there is one function and the views call it.
 */
export function calibratedFrom(p: PersonWeek): boolean {
  return p.ceilingProvenance !== "seed" && p.ceilingProvenance !== "uncalibrated";
}

/** Third person, for management reading somebody else's week. */
export function ceilingSentence(p: PersonWeek): string {
  if (!calibratedFrom(p)) {
    return (
      `${p.name}'s ceiling of ${fmt(p.ceiling)} is a seeded estimate. It was not calculated ` +
      `from ${p.name}'s own history, because there is no history yet: weekly snapshots started ` +
      `with this dashboard. Treat it as a starting point rather than a measured limit.`
    );
  }
  const weeks = p.ceilingWeeks !== null ? `${fmt(p.ceilingWeeks)} recorded week${p.ceilingWeeks === 1 ? "" : "s"}` : "recorded weeks";
  return (
    `${p.name}'s ceiling of ${fmt(p.ceiling)} is calculated from ${weeks} of ${p.name}'s own ` +
    `history - the load at which the overdue share starts to climb. Confidence is ` +
    `${p.ceilingConfidence ?? "low"}${p.ceilingConfidence === "high" ? "" : ": treat it as an estimate that tightens as weeks land"}.`
  );
}

/** Second person, for her own week. */
export function ceilingSentenceOwn(p: PersonWeek): string {
  if (!calibratedFrom(p)) {
    return (
      `Your ceiling of ${fmt(p.ceiling)} is a seeded estimate. Nobody measured it from your ` +
      `work, and it is not a target anyone set for you. It starts being calculated from your ` +
      `own weeks once enough of them have been recorded.`
    );
  }
  const weeks = p.ceilingWeeks !== null ? `${fmt(p.ceilingWeeks)} recorded week${p.ceilingWeeks === 1 ? "" : "s"}` : "your recorded weeks";
  return (
    `Your ceiling of ${fmt(p.ceiling)} is calculated from ${weeks} of your own history. It is ` +
    `the load at which your overdue share starts to climb, not a target anyone set for you. ` +
    `Confidence is ${p.ceilingConfidence ?? "low"}.`
  );
}

/** The short form that sits inside the hover card, under the load bar. */
export function ceilingShort(p?: PersonWeek): string {
  return p && calibratedFrom(p)
    ? `Ceiling is calculated from ${p.ceilingWeeks !== null ? `${fmt(p.ceilingWeeks)} recorded weeks` : "recorded weeks"}, confidence ${p.ceilingConfidence ?? "low"}.`
    : "Ceiling is a seeded estimate, not calibrated.";
}

// ---------------------------------------------------------------------------
// The self-report, plan section 5.
// ---------------------------------------------------------------------------

export const SELF_REPORT_OPTIONS: ReadonlyArray<{ value: SelfReportValue; label: string }> = [
  { value: "room", label: "I have room" },
  { value: "about_right", label: "About right" },
  { value: "underwater", label: "Underwater" },
];

/** What the band would say if she were answering it herself.
 *
 *  NULL WHEN THERE IS NO BAND TO ANSWER WITH. An unmeasured row used to fall
 *  through to "about_right", so an account manager who pressed Underwater was
 *  told she disagreed with a calculated band that had never been calculated.
 *  Callers must read null as "no expectation", not as a third answer.
 *
 *  AND NULL WHEN THERE IS NO ROOM FIGURE EITHER. "room" and "about_right" are
 *  separated by exactly one thing, whether she has space for another client, and
 *  that is what roomFor returns null for when the board has no average to
 *  compute it from. Reading that null as "about_right" manufactured the
 *  disagreement callout: MEASURED, before the change, Nicole at load 5.7 of 38,
 *  band healthy, answering "I have room" on a board with no computable average
 *  produced expectedSelfReport "about_right" and selfReportDisagrees true, so
 *  PersonView rendered "She and the numbers disagree ... Ask her before acting
 *  on the band" and the skyline card appended "That disagrees with the band."
 *  The numbers did not disagree with her. She does have room and the code could
 *  not compute how much. PLAN section 5 calls a real disagreement "the most
 *  useful thing on the page"; a manufactured one is the most expensive way to
 *  break that feature, because the fix it prompts is a conversation about a
 *  number nobody calculated. */
export function expectedSelfReport(r: WithRoom): SelfReportValue | null {
  if (r.band === "unknown") return null;
  if (r.band === "over") return "underwater";
  if (r.room === null) return null;
  return r.room > 0 ? "room" : "about_right";
}

/**
 * What the READER was able to tell the writer about the week the page shows.
 *
 * Structurally what read.ts's displayedWeekStart returns, declared here so the
 * decision below is a pure function this file's proof can drive without a
 * database. `ok: false` means the read FAILED. `ok: true, week: null` means the
 * read succeeded and the board is empty, which is a completely different thing.
 */
export type DisplayedWeekRead = { ok: true; week: string | null } | { ok: false };

/**
 * The week her self-report is filed against, or a refusal.
 *
 * ── WHY A READ FAILURE HAS TO REFUSE THE WRITE ────────────────────────────
 * saveSelfReport files against a week_start and loadSelfReports only ever looks
 * in the week latestWeekStart() returned. If the two disagree by one week her
 * answer is stored, accepted, and unjoinable in both directions: it renders
 * nowhere and it looks like she never answered. weekToFileAgainst exists
 * entirely to stop that, and it was reintroducing it through its own error path
 * - a failed read fell back to the current New York week while the page was
 * rendering an older swept week, and the action still returned { ok: true } and
 * the control still printed "Saved against this week."
 *
 * That failure is reachable without anything exotic: capacity_person_weeks
 * missing while capacity_self_reports exists is an ordinary intermediate state
 * in this project, because migrations are pasted into the SQL editor by hand,
 * one file at a time.
 *
 * An empty board is NOT that case and must still accept her answer: a week with
 * nothing swept is the week she is most likely to be telling us something the
 * data cannot see. The clamp is unchanged - a swept week ahead of the current
 * one is a data fault, not a week she can be answering about.
 */
export function weekForSelfReport(
  currentWeek: string,
  displayed: DisplayedWeekRead
): { ok: true; week: string } | { ok: false; message: string } {
  if (!displayed.ok) {
    return {
      ok: false,
      message:
        "Not saved. This page could not confirm which week it is showing, and filing your answer against " +
        "the wrong week would lose it silently. Reload and try again.",
    };
  }
  const swept = displayed.week;
  return { ok: true, week: swept !== null && swept <= currentWeek ? swept : currentWeek };
}

/** Pronoun form, because it is always read after the name: "Nicole says she
 *  has room". Taking a name here produced "Nicole says Nicole has room". */
export function selfReportPhrase(v: SelfReportValue): string {
  return v === "room"
    ? "they have room"
    : v === "about_right"
      ? "their week is about right"
      : "they are underwater";
}

export function selfReportShort(v: SelfReportValue): string {
  return v === "room" ? "has room" : v === "about_right" ? "about right" : "underwater";
}

/** Plan section 5: when the two disagree, that disagreement is the most useful
 *  thing on the page, so it is surfaced rather than averaged away. */
export function selfReportDisagrees(r: WithRoom): boolean {
  const expected = expectedSelfReport(r);
  // No expectation means nothing to disagree WITH. Her answer still renders; it
  // just is not contradicted by a band that does not exist.
  return expected !== null && r.person.selfReport !== null && r.person.selfReport !== expected;
}

// ---------------------------------------------------------------------------
// Ranked actions. Generated from the same rows the chart renders, so a card can
// never contradict the column beside it. Every one names a person, so every one
// is a link.
// ---------------------------------------------------------------------------

export type RankedAction = {
  slug: string;
  name: string;
  band: BandStatus;
  act: string;
  why: string;
};

export function rankedActions(rows: WithRoom[]): RankedAction[] {
  const out: RankedAction[] = [];
  const used = new Set<string>();

  // `r.room > 0` on a nullable number is a trap in both directions: null > 0 is
  // false, which is the right answer here by accident, and null would have
  // sorted as 0. The narrowing is explicit so the next edit cannot get the
  // accident wrong.
  const withRoom = rows
    .filter((r): r is WithRoom & { room: number } => r.room !== null && r.room > 0)
    // Equal client counts are ordered by the spare tasks behind them, so the
    // card never says "second with 30 tasks" under a first with 27.
    .sort((a, b) => b.room - a.room || spare(b.person) - spare(a.person));
  if (withRoom.length > 0) {
    const first = withRoom[0];
    const second = withRoom[1];
    out.push({
      slug: first.person.slug,
      name: first.person.name,
      band: first.band,
      act: `Give the next client to ${first.person.name}`,
      // NO ESTIMATE CAVEAT ON THE CARD. This used to close with "Both figures
      // rest on each person's ceiling estimate, so treat them as estimates." and
      // RankedActions.tsx cut the sentence back off with string surgery, because
      // the approved mockup's cards carry the reason and nothing else: the
      // caveat is said once, in the "Where these numbers come from" notes beside
      // the list. A sentence generated in one file to be deleted in another is
      // two places to get wrong, so it is not generated.
      // Tasks first, then the conversion with its rate, so a reader knows that
      // "3 clients" means three of average size and that a new client's first
      // weeks run heavier than that (Leshan, 7 Sep 2026).
      why:
        `Room for ${fmt(spare(first.person))} more tasks, ${clientsAtAverage(first.room, avgWeightPerClient(rows.map((r) => r.person)))}, the most on the team` +
        (second
          ? `. ${second.person.name} is second with ${fmt(spare(second.person))} tasks, about ${fmt(second.room)} ${second.room === 1 ? "client" : "clients"}.`
          : "."),
    });
    used.add(first.person.slug);
  }

  // The clearest "do not add": furthest past the ceiling, tie-broken on the
  // share of dated work that is late, which is the number Dustin acts on.
  const over = rows
    .filter((r) => r.band === "over" && !used.has(r.person.slug))
    .sort(
      (a, b) =>
        b.person.load - b.person.ceiling - (a.person.load - a.person.ceiling) ||
        overdueShare(b.person) - overdueShare(a.person)
    );
  if (over.length > 0) {
    const p = over[0].person;
    out.push({
      slug: p.slug,
      name: p.name,
      band: over[0].band,
      act: `Do not add to ${p.name}`,
      why:
        `${pct(overdueShare(p))} of their dated work is already late, ` +
        `${fmt(p.overdue)} of ${fmt(p.dated)}. They need support, not more work.`,
    });
    used.add(p.slug);
  }

  // The heavy book: same total load carried across fewer clients is a different
  // problem from a due-date problem, and it takes a different action.
  // THE DENOMINATOR IS THE WHOLE BOOK, both counts, because the numerator is the
  // whole load. Keyed on r.person.clients alone, this excluded every manager
  // whose clients are all off the sheet's management tab - which, while
  // capacity_client_map ships empty, is potentially everybody - and then called
  // the survivor's book "the densest book on the board" over a board it had
  // quietly filtered. A superlative computed over a subset is a false one.
  const bookOf = (r: WithRoom) => bookSize(r.person);
  const density = (r: WithRoom) => weightPerClient(r.person) ?? 0;
  const byDensity = rows.filter((r) => bookOf(r) > 0).sort((a, b) => density(b) - density(a));
  const densestOverall = byDensity[0];
  // "unknown" is NOT a candidate. It means no ceiling was on record, so nothing
  // compared her load to anything, and neither sentence below could be supported.
  const dense = byDensity.filter(
    (r) => (r.band === "over" || r.band === "stretched") && !used.has(r.person.slug)
  );
  if (dense.length > 0) {
    const r = dense[0];
    const p = r.person;
    // THE SUPERLATIVE HAS TO BE CHECKED, not assumed. This card picks the
    // densest book that no earlier card has already claimed, which is usually
    // NOT the densest book on the board: with Makenna at 6.1 taken by the "do
    // not add" card, this one landed on Nicole at 4.6 and called her book the
    // densest in the company. A card that contradicts the chart beside it is
    // exactly the failure that makes a dashboard stop being believed.
    const isDensest = densestOverall.person.slug === p.slug;
    const book =
      `${fmt(bookOf(r))} clients at ${density(r).toFixed(1)} open tasks each, ` +
      (isDensest
        ? "the densest book on the board."
        : `the densest book after ${densestOverall.person.name}.`);

    // ── WHY SHE IS NOT HEALTHY DECIDES WHICH CARD THIS IS ────────────────────
    // This branch fired on `band !== "healthy"` and then asserted, of whoever it
    // landed on, "That is a heavy book rather than a due-date problem". Nothing
    // in it looked at why she was not healthy, and bandOf has two independent
    // routes into the same band.
    //
    // MEASURED, before the change, on a three-person board (Nicole 44 of 38 at
    // 45% late, Dates 20 of 38 at 45% late, Calm 10 of 38 at 5%): card 2 was
    // "Do not add to Nicole", and card 3 was "Rebalance Dates before adding - 7
    // clients at 2.9 weight each, the densest book after Nicole. That is a heavy
    // book rather than a due-date problem." Dates sits at 0.53 utilisation with
    // eighteen points of ceiling unused; the ONLY thing banding her is the 45%
    // of their dated work that is late. The card printed the one sentence that is
    // false about her, denied the one problem she has, named an action that
    // would not touch it, and contradicted roomLabel's "no room while she is
    // behind" on the same screen.
    //
    // So the driver is measured rather than assumed. bandOf is the worse of two
    // readings and these are those two readings, in its own thresholds.
    const u = utilisation(p);
    const loadDriven = u !== null && u >= CAPACITY_THRESHOLDS.stretchedUtilisation;
    const behind = overdueShare(p) > CAPACITY_THRESHOLDS.healthyMaxOverdueShare;
    out.push(
      loadDriven
        ? {
            slug: p.slug,
            name: p.name,
            band: r.band,
            act: `Rebalance ${p.name} before adding`,
            why:
              book +
              (behind
                ? ` They are also behind on ${pct(overdueShare(p))} of their dated work, so moving a client is half of the fix rather than all of it.`
                : " That is a heavy book rather than a due-date problem."),
          }
        : {
            slug: p.slug,
            name: p.name,
            band: r.band,
            act: `Clear ${p.name}'s late work before adding`,
            why:
              book +
              ` Their load is ${fmt(p.load)} against a ceiling of ${fmt(p.ceiling)}, so what bands them is the ` +
              `${pct(overdueShare(p))} of their dated work that is late rather than the size of the book. ` +
              "Rebalancing it would not touch that.",
          }
    );
    used.add(p.slug);
  }

  return out;
}

/**
 * What the ranked-actions panel says when it has no cards, in words rather than
 * in a check mark.
 *
 * IT LIVES HERE BECAUSE IT IS A FINDING, NOT A LAYOUT. RankedActions.tsx used to
 * hold one hardcoded empty state, "Nothing to act on this week - Nobody is past
 * their ceiling and nobody is sitting on obvious room", and rendered it beside a
 * green check mark. That sentence is a claim about every row on the board, and
 * an empty action list does not establish it: MEASURED, on a board where room
 * could not be computed for anybody, rankedActions returned [] and the panel
 * printed the all clear over two people whose room nothing had measured.
 *
 * So the empty state is derived from the same Headroom the KPI tile is derived
 * from, and the two cannot say different things.
 */
export function noActionsReason(h: Headroom): { headline: string; body: string; clear: boolean } {
  // An empty board is not an unmeasured one. Without this the branch below
  // printed "Room could not be computed for zero account managers on the board".
  if (h.measured === 0 && h.unmeasured === 0) {
    return {
      clear: false,
      headline: "There is nobody on this board",
      body:
        "No account manager came back for this week, so there is nothing to rank here and nothing " +
        "cleared by the absence of a card.",
    };
  }
  if (h.measured === 0) {
    return {
      clear: false,
      headline: "No action can be ranked this week",
      body:
        `Room could not be computed for ${h.unmeasured === 1 ? "the one account manager" : `${word(h.unmeasured)} account managers`} on the board. ` +
        // ONE reason, carried on the Headroom this panel and the KPI tile are
        // both derived from, so the two cannot name different causes.
        `${h.cause ?? "There is no observed tasks-per-client figure to divide by."} ` +
        "This is not an all clear. The late counts on the chart are still measured.",
    };
  }
  if (h.unmeasured > 0) {
    return {
      clear: false,
      headline: "Nothing to act on among the people who could be measured",
      body:
        `${cap(word(h.measured))} of ${word(h.measured + h.unmeasured)} account managers came back with a room figure and none of them needs an action. ` +
        `Room could not be computed for the other ${word(h.unmeasured)}, so ${h.unmeasured === 1 ? "that person is" : "those people are"} neither in this list nor cleared by it.`,
    };
  }
  return {
    clear: true,
    headline: "Nothing to act on this week",
    body:
      "Nobody is past their ceiling and nobody is sitting on obvious room. This card comes back the moment either changes.",
  };
}

// ---------------------------------------------------------------------------
// A person's headline.
//
// PLAN 9 SPLITS THIS TWO WAYS AND THE SPLIT IS NOT COSMETIC. Management gets a
// verdict, because management is deciding where the next client goes. She gets
// an orientation, because she is reading about herself and a verdict delivered
// to its own subject is a performance review nobody scheduled. The figures are
// identical in both; only the sentence differs, and hers leads with what her
// week IS rather than with how far past a line it sits.
// ---------------------------------------------------------------------------

export function personLede(r: WithRoom, ownWeek: boolean): string {
  const p = r.person;
  const over = -spare(p);
  // Same guard as roomLabel, and for the same reason: with no ceiling the "over"
  // arm below fired on the raw load and announced that she was carrying 32 more
  // than a seeded estimate that had never been applied to her.
  if (p.ceiling <= 0) {
    return ownWeek
      ? "There is no ceiling on record for your week, so nothing here compares your load to a limit."
      : `${p.name} has no ceiling on record, so their load is not being compared to a limit.`;
  }
  // AN EMPTY BOOK IS BOTH COUNTS AT ZERO, NOT THE SHEET'S COUNT AT ZERO. p.clients
  // is the management tab alone (PLAN 8c) and capacity_client_map ships empty, so
  // a person carrying seven Asana clients and a load of 5.7 has p.clients === 0.
  // This branch announced "has no clients on the board yet" directly above the
  // line PersonView prints from the same row, "plus 7 not on the management tab".
  if (p.clients + p.clientsOffSheet === 0) {
    return ownWeek
      ? "You have no clients on the board yet, so this page starts from a starting-estimate ceiling."
      : `${p.name} has no clients on the board yet, so this page starts from a starting-estimate ceiling.`;
  }
  if (over > 0) {
    return ownWeek
      // The mockup's words when the ceiling is measured: a ceiling IS the load a
      // person has cleared cleanly before, so say that rather than the method.
      // "calibrated" never appears in body copy (PLAN 4f in words, not jargon).
      ? `You are holding more than ${calibratedFrom(p) ? "you have cleared cleanly before" : "the starting estimate expects"}.`
      : `${p.name} is carrying ${fmt(over)} more than ${calibratedFrom(p) ? "they have cleared cleanly before" : "the starting estimate expects"}.`;
  }
  if (r.band === "over") {
    // Under the ceiling but behind on the work. This is the case a seeded
    // ceiling cannot see and the case that matters most.
    return ownWeek
      ? "Your load sits under the estimate, but the work is running behind."
      : `${p.name} is under the estimate on load and behind on the work.`;
  }
  if (r.room !== null && r.room > 0) {
    const left = spare(p);
    return ownWeek
      ? `Your week is inside the estimate, with room for ${fmt(left)} more tasks.`
      : `${p.name} is inside their ceiling, with room for ${fmt(left)} more tasks, about ${fmt(r.room)} average ${r.room === 1 ? "client" : "clients"}.`;
  }
  // ── THE LAST BRANCH USED TO SAY "RIGHT AT THE ESTIMATE" FOR THREE DIFFERENT
  // FACTS, AND IT WAS ONLY TRUE FOR ONE OF THEM. Falling through here means
  // room is not a positive number, which happens when there is no room figure
  // at all, when there is real headroom worth less than one client, and when she
  // is genuinely at the line. MEASURED: Alicia at 32 of 38 read "Alicia is right
  // at the seeded estimate" on the same screen as the bar caption "6 to spare",
  // which PersonView renders four lines further down from the same two numbers.
  const left = spare(p);
  if (r.band === "stretched") {
    // STRETCHED IS TWO DIFFERENT FACTS and this function used to state a third,
    // false one below: "13 to spare, which is less than one more client" over
    // Chiara, whose 13 spare tasks are about three clients' worth (7 Sep 2026).
    // She has no room because 17% of her dated work is late, not because 13 is
    // small. Stretched on load: the spare is genuinely under a client, or close
    // to it. Stretched on late share: say the spare, what it would be worth, and
    // what clears it.
    const share = overdueShare(p);
    const u = utilisation(p);
    const byLoad = u !== null && u >= CAPACITY_THRESHOLDS.stretchedUtilisation;
    const roomIf = r.roomIfHealthy ?? 0;
    const worth =
      roomIf > 0
        ? `, about ${fmt(roomIf)} average ${roomIf === 1 ? "client" : "clients"}`
        : r.roomIfHealthy === null
          ? ""
          : ", which is less than one more client at the team's average";
    if (byLoad) {
      return ownWeek
        ? `Your week is inside the estimate, with ${fmt(left)} to spare.`
        : `${p.name} is inside their ceiling with ${fmt(left)} to spare${worth}.`;
    }
    const clear = p.dated > 0 ? p.overdue - Math.floor(CAPACITY_THRESHOLDS.healthyMaxOverdueShare * p.dated) : 0;
    const nearby = clear > 0 && clear <= 3;
    return ownWeek
      ? `Your week is inside the estimate with ${fmt(left)} to spare, but ${pct(share)} of your dated work is late.` +
          (nearby ? ` Clearing ${plural(clear, "late task")} would put you back inside the healthy line.` : "")
      : `${p.name} is inside their ceiling with ${fmt(left)} to spare${worth}, but ${pct(share)} of their dated work is late, so nothing new goes to them until that clears.` +
          (nearby ? ` Clearing ${plural(clear, "late task")} would ${roomIf > 0 ? "free that room" : "put them back inside the healthy line"}.` : "");
  }
  // NOT REACHABLE THROUGH rankPeople TODAY, AND KEPT DELIBERATELY. roomFor returns
  // null only when avgWeightPerClient did, which happens only when the whole
  // board's book is zero - and that means THIS person's book is zero, so the
  // empty-book guard above has already returned. The co-incidence is a property of
  // avgWeightPerClient, not of this function, and without this branch a null would
  // fall into the sentence below and claim she is a client short of her ceiling on
  // an average that does not exist. scripts/capacity-views-proof.ts drives it
  // directly for that reason, and the mutant driver deletes it to prove the
  // assertion bites.
  if (r.room === null) {
    return ownWeek
      ? `Your week is inside the estimate, with ${fmt(left)} to spare. Nothing on the board says what a client weighs yet, so nothing here says how many more that is.`
      : `${p.name} is inside their ceiling with ${fmt(left)} to spare. There is no observed tasks-per-client figure on this board, so that is not being turned into a number of clients.`;
  }
  if (left > 0) {
    return ownWeek
      ? `Your week is inside the estimate, with ${fmt(left)} to spare - less than one more client at the team's average.`
      : `${p.name} is inside their ceiling with ${fmt(left)} to spare, which is less than one more client at the team's average.`;
  }
  return ownWeek
    ? "Your week is right at the estimate."
    : `${p.name} is right at ${calibratedFrom(p) ? "the load they have cleared cleanly before" : "the starting estimate"}.`;
}

/** The verdict. Management only: this is the sentence somebody acts on. */
export function personVerdict(r: WithRoom): string {
  const p = r.person;
  const share = overdueShare(p);
  // The verdict is the sentence somebody acts on, so it refuses to give one it
  // cannot support. It used to reach the bottom line and print "Working, and it
  // stops working if we add to it." over a person with no ceiling at all.
  if (p.ceiling <= 0) {
    return r.band === "unknown"
      ? "No ceiling on record, so there is no capacity verdict here. Their counts below are still measured."
      : `No ceiling on record, so this is a due-date reading only: ${pct(share)} of their dated work is late.`;
  }
  // Both counts, per PLAN 8c. See the same guard in personLede.
  if (p.clients + p.clientsOffSheet === 0) {
    return "Nothing to measure yet. Their ceiling is a seed until they have a book.";
  }
  if (r.band === "over") {
    return p.load > p.ceiling
      ? `Do not add. They are over the estimate and ${pct(share)} of their dated work is late.`
      : `Do not add. ${pct(share)} of their dated work is late, whatever the estimate says.`;
  }
  if (r.band === "stretched") {
    // Same two facts as personLede: stretched on load wants work moved off;
    // stretched on late share wants the late work cleared, and moving a client
    // would not touch that.
    const u = utilisation(p);
    const byLoad = u !== null && u >= CAPACITY_THRESHOLDS.stretchedUtilisation;
    return byLoad
      ? "Nothing new without moving something off them first."
      : `Nothing new until the late work clears: ${pct(share)} of their dated work is late.`;
  }
  if (r.room !== null && r.room > 0) {
    // TWO DEFECTS IN ONE SENTENCE, both found by reading the rendered page
    // rather than the code.
    //
    // It said "seeded estimate" unconditionally. calibratedFrom's own note four
    // hundred lines up states the rule - "seeded is the only wording the seed
    // may use; anything derived from real weeks says so" - and names three
    // registers to keep in step. This was a fourth that nobody added to the
    // list, so Alicia's page carried "Clear room, on a seeded estimate" in the
    // rail while the card beside it and the footer beneath it both said her
    // ceiling was calculated from 3 recorded weeks. One screen, two answers, on
    // the one question this board exists to be honest about.
    //
    // And it repeated the lede. personLede has just printed "...is inside their
    // ceiling, with room for about N more"; restating "Room for about N more"
    // in the next sentence spends the verdict slot on an echo. The verdict is
    // the sentence somebody acts on, so it now carries the thing the lede does
    // not: what the ceiling rests on.
    return calibratedFrom(p)
      ? "Clear room, against a ceiling measured from their own weeks."
      : "Clear room, but against a seeded estimate rather than a measured ceiling.";
  }
  // THE VERDICT IS THE SENTENCE SOMEBODY ACTS ON, so it refuses to give one it
  // cannot support - the rule this function already applied to a missing ceiling
  // and did not apply to a missing average. "Working, and it stops working if we
  // add to it" was printed over a person with six points of headroom, and over a
  // person whose room had never been computed at all.
  const left = spare(p);
  // Same branch, same reason, same proof. See the note in personLede.
  if (r.room === null) {
    return (
      `No room verdict. They are inside the estimate with ${fmt(left)} to spare, and nothing on this board ` +
      "says what a client weighs, so there is no figure here to place work against."
    );
  }
  return left > 0
    ? `Inside the estimate with ${fmt(left)} to spare, which is under one more client at the team's average.`
    : "Working, and it stops working if we add to it.";
}

// ---------------------------------------------------------------------------
// The fleet headline. Two sentences, both of them findings.
// ---------------------------------------------------------------------------

export function fleetLede(rows: WithRoom[]): string {
  const n = rows.length;
  const over = rows.filter((r) => r.band === "over").length;
  const stretched = rows.filter((r) => r.band === "stretched").length;
  if (n === 0) return "No account manager is on the board yet.";
  // NOT "past their ceiling". The band is the worse of load-against-ceiling and
  // overdue share, so it catches people who are UNDER the ceiling and behind on
  // the work: Nicole at 32 of 38 is one of them. Saying "past their ceiling"
  // over a chart whose bars visibly stop short of the marks is a headline
  // arguing with the picture underneath it.
  if (over > 0) {
    return `${cap(word(over))} of ${word(n)} account manager${n === 1 ? "" : "s"} ${over === 1 ? "is" : "are"} over capacity.`;
  }
  if (stretched > 0) {
    return `${cap(word(stretched))} of ${word(n)} account manager${n === 1 ? "" : "s"} ${stretched === 1 ? "is" : "are"} close to capacity.`;
  }
  // "ALL CLEAR" IS A CLAIM, AND IT NEEDS EVERY ROW TO HAVE BEEN MEASURED.
  // Nobody over and nobody stretched used to fall straight through to "All three
  // account managers are inside capacity", including when all three had no
  // ceiling and every band was "unknown". That is the headline version of
  // painting "Not measured" green: the one sentence at the top of the screen
  // reporting an all-clear it never established.
  const unknown = rows.filter((r) => r.band === "unknown").length;
  if (unknown === n) {
    return `No ceiling on record for ${n === 1 ? "the one account manager" : `any of the ${word(n)} account managers`} on the board, so capacity is not measured here.`;
  }
  if (unknown > 0) {
    const measured = n - unknown;
    return (
      `The ${word(measured)} measured account manager${measured === 1 ? " is" : "s are"} inside capacity, ` +
      `and ${word(unknown)} ${unknown === 1 ? "has" : "have"} no ceiling on record.`
    );
  }
  return `All ${word(n)} account managers are inside capacity.`;
}

export function fleetSublede(rows: WithRoom[]): string {
  const withRoom = rows
    .filter((r): r is WithRoom & { room: number } => r.room !== null && r.room > 0)
    .sort((a, b) => b.room - a.room || spare(b.person) - spare(a.person));
  const unmeasured = rows.filter((r) => r.room === null).length;
  if (withRoom.length === 0) {
    // "NOBODY HAS ROOM" IS A MEASUREMENT AND IT NEEDS EVERY ROW TO HAVE BEEN
    // MEASURED. It used to print over a board where room could not be computed
    // for a single person, which reads as a full team and is the opposite of
    // what the page knows. Same failure as painting "Not measured" green, one
    // sentence higher up the screen.
    if (unmeasured === rows.length && rows.length > 0) {
      // The reason is unmeasuredCause's, not this function's. It used to be
      // spelled out here as well, in the management-tab words that stopped being
      // true when the denominator became the whole book. See unmeasuredCause.
      return (
        `Room could not be computed for anybody on this board. ${unmeasuredCause(rows.map((r) => r.person))} ` +
        "That is not the same as nobody having room."
      );
    }
    if (unmeasured > 0) {
      return (
        `Nobody the board could measure has room for another client right now, and room could not be ` +
        `computed at all for ${word(unmeasured)} of the ${word(rows.length)}.`
      );
    }
    return "Nobody on the board has room for another client right now.";
  }
  const total = withRoom.reduce((a, r) => a + r.room, 0);
  const avg = avgWeightPerClient(rows.map((r) => r.person));
  // Any figure below is a sum over the people who HAVE a room figure, so when
  // some do not, the sentence has to say so or it reads as the whole team.
  const caveat =
    unmeasured > 0
      ? ` Room could not be computed for ${word(unmeasured)} more, so this total is a floor.`
      : "";
  // The cliff, said once: who is a ticked task or two from adding to this.
  const near = nearClause(totalHeadroom(rows));
  const nearSentence = near ? ` That becomes ${near}.` : "";
  if (withRoom.length === 1) {
    const only = withRoom[0];
    return (
      `${only.person.name} has room for ${fmt(spare(only.person))} more tasks, ${clientsAtAverage(total, avg)}.` +
      nearSentence +
      caveat
    );
  }
  const [a, b] = withRoom;
  const rest = withRoom.length - 2;
  const twoSpare = spare(a.person) + spare(b.person);
  return (
    `${a.person.name} and ${b.person.name} have room for ${fmt(twoSpare)} more tasks between them, ${clientsAtAverage(a.room + b.room, avg)}` +
    (rest > 0 ? `, and ${rest} other${rest === 1 ? "" : "s"} carry the remaining ${total - a.room - b.room}.` : ".") +
    nearSentence +
    caveat
  );
}

// ---------------------------------------------------------------------------
// Small formatters. Kept here so the views never format the same figure twice.
// ---------------------------------------------------------------------------

/** Weights are numeric in the database and mostly whole. Never print 32.0. */
/**
 * A client's URL segment, for /capacity/[person]/[client].
 *
 * ONE DIRECTION ONLY, AND THAT IS THE POINT. Both the row that builds the href
 * and the route that matches it call this and compare the RESULT; nothing ever
 * parses a segment back into a client key. So a segment somebody typed can only
 * ever match a client that is really on the book the route already authorised -
 * there is no expression anywhere that turns arbitrary URL text into a key and
 * asks the database about it, which is the shape PLAN 8e's enumeration defence
 * wants for the person segment too.
 *
 * Two key shapes exist and both have to survive a URL. A tenant id is a UUID and
 * passes through untouched. An unmapped board is `asana:<gid>`, and the colon is
 * swapped for a hyphen so every segment on this route matches the same
 * `^[a-z0-9-]+$` shape check the person segment uses - which is what lets the
 * route reject anything carrying a dot before it touches a query, per the
 * middleware-matcher note in access.ts.
 */
export function clientSlug(clientKey: string): string {
  const k = clientKey.trim();
  return k.startsWith("asana:") ? `asana-${k.slice("asana:".length)}` : k.toLowerCase();
}

export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

/**
 * Small counts spelled out, as the mockup spells them ("Two of six account
 * managers", "Answering across all six account managers").
 *
 * EXPORTED, with cap() and lowerFirst() beside it, because FleetView kept a
 * private copy of this table while these were private here, and the two tables
 * were not the same length: a board of eleven would have been "eleven" in the
 * Jarvis opening and "11" in the lede on the same screen. One table, the
 * mockup's own twelve words, and the digits past it.
 */
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export function word(n: number): string {
  return n >= 0 && n < WORDS.length ? WORDS[n] : String(n);
}
export function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** "Week of 31 August" becomes "week of 31 August": only the first letter drops,
 *  because lower-casing the whole string printed the month as "august". */
export function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}
/** A figure and its noun, agreeing: "1 point", "2 points", "28.8 points". The
 *  test is on the printed figure rather than the number, so 1.0 reads "1 point"
 *  and 0 reads "0 points", which is what a reader expects of each. PersonView
 *  printed "1 points under their ceiling" before this existed. */
export function plural(n: number, noun: string): string {
  const f = fmt(n);
  return `${f} ${noun}${f === "1" ? "" : "s"}`;
}

/**
 * How stale the figures are, in words. Plan 8a is explicit that the honest
 * ceiling is 30 minutes and that the header states it rather than hiding it.
 */
export function freshness(readAt: string, now: Date = new Date()): string {
  const t = Date.parse(readAt);
  if (!Number.isFinite(t)) return "Last read at an unknown time";
  const mins = Math.floor((now.getTime() - t) / 60000);
  if (mins < 1) return "Read just now";
  if (mins === 1) return "Read 1 minute ago";
  if (mins < 60) return `Read ${mins} minutes ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs === 1) return "Read 1 hour ago";
  if (hrs < 24) return `Read ${hrs} hours ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? "Read 1 day ago" : `Read ${days} days ago`;
}

/** "Week of 10 August", from an ISO date, in UTC so a server timezone cannot
 *  shift the label onto the wrong Monday. */
export function weekOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "This week";
  return `Week of ${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })}`;
}

// ---------------------------------------------------------------------------
// The words on a task row, and the two stamps the chrome prints.
//
// Ported from the approved mockup's dueLabel, touchedLabel and isStale, which
// are anchored to the mock's own fixed week. Here they take a real clock,
// defaulting to now, and every comparison is made on calendar days IN NEW YORK.
//
// ── WHY NEW YORK, AND NOT UTC ──────────────────────────────────────────────
// A due date is a plain date, and the sweep decides which date "today" is in
// America/New_York: asana-sweep.ts takes it from nyToday() (the formatter in
// src/lib/ops-agent/asana.ts) and classifies every task's kind against it, so
// the Overdue and Today tabs are New York calendar days. The first port of
// these helpers compared the same dates against UTC days, which is a different
// calendar for four or five hours every evening: from 19:00 or 20:00 New York
// time a task due today was already "yesterday" here while the sweep still had
// it under Today, so the row read "Due 5 Sep, yesterday" on the Today tab. So
// "today" below is the New York date of the instant it is given, through the
// same Intl formatter and the same zone the sweep uses. Not imported from
// asana.ts: that module is the Asana API client and this file stays free of it,
// so the zone is named here and the two literals are kept in step by hand.
//
// The `now` parameter stays. The proof passes a fixed clock, and TaskBuckets
// passes the instant the server rendered with, so the browser prints the same
// word the server did rather than one from its own clock.
//
// Fixed month and day tables rather than toLocaleDateString: the mockup spells
// "Sep" and "Thu", and a locale table that happened to spell them differently
// would be a page that no longer looks like the design.
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

/** The zone the sweep classifies due dates in: the same literal as NY_TIMEZONE
 *  in src/lib/ops-agent/asana.ts, for the reason the block above gives. */
const TASK_ZONE = "America/New_York";
/** en-CA is the locale whose numeric date is YYYY-MM-DD, which is what
 *  nyToday() relies on as well. Built once: an Intl formatter is expensive to
 *  construct and a task list asks for forty rows' worth of dates. */
const TASK_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: TASK_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** A plain calendar date as a count of days since 1970-01-01, so two dates can
 *  be subtracted. Null when the string is not a date. The arithmetic is done at
 *  UTC midnight because a plain date has no zone of its own: this is a day
 *  count, not an instant. */
function dayIndexOfIso(iso: string): number | null {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null;
}

/** The New York calendar day an instant falls on, as the same day count, so it
 *  compares directly with a stored due date. Two instants on the same New York
 *  date give the same number, which is what makes "today" and "yesterday" below
 *  mean calendar days rather than 24-hour spans. Null for a clock that does not
 *  read (an invalid Date), because the formatter throws on one and a row is not
 *  the place to find that out. */
function nyDayIndex(ms: number): number | null {
  if (!Number.isFinite(ms)) return null;
  return dayIndexOfIso(TASK_DATE.format(new Date(ms)));
}

/** Whole New York calendar days a dated task is past its due date, or null when
 *  it is not overdue or either date cannot be read. The person page's Jarvis
 *  opening ("sitting for N days") uses this so it counts the same days as the
 *  due line beside it; a UTC subtraction disagreed with it by one for a few
 *  hours every evening. */
export function daysOverdue(dueIso: string | null, now: Date = new Date()): number | null {
  if (!dueIso) return null;
  const due = dayIndexOfIso(dueIso);
  const today = nyDayIndex(now.getTime());
  if (due === null || today === null) return null;
  const days = today - due;
  return days > 0 ? days : null;
}

/** "3 Sep", from a UTC day index. */
function dateWord(dayIndex: number): string {
  const d = new Date(dayIndex * DAY_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** The mockup's rule for the due line: the relative phrase carries the urgency,
 *  the date answers "when exactly", and overdue work needs both. */
export function dueLabel(dueIso: string | null, now: Date = new Date()): string {
  if (!dueIso) return "No due date";
  const due = dayIndexOfIso(dueIso);
  // Not a date we can read. Print what was stored rather than nothing, so the row
  // still says something and the bad value is visible where it can be fixed.
  if (due === null) return `Due ${dueIso}`;
  const absolute = `Due ${DAYS[new Date(due * DAY_MS).getUTCDay()]} ${dateWord(due)}`;
  // With no readable clock there is no "today" to count from, so the row gets
  // the date and none of the relative words rather than a wrong one.
  const today = nyDayIndex(now.getTime());
  if (today === null) return absolute;
  const d = due - today;
  if (d < -1) return `Due ${dateWord(due)}, ${-d} days ago`;
  if (d === -1) return `Due ${dateWord(due)}, yesterday`;
  if (d === 0) return `Due today, ${dateWord(due)}`;
  if (d === 1) return `Due tomorrow, ${dateWord(due)}`;
  return absolute;
}

/**
 * "was due 1 Aug": the date a task is judged by when it is not the date it carries.
 *
 * lateness.ts judges a task by the earlier of the first due date the platform saw
 * and the current one, so a date moved later leaves the task late by the earlier
 * day. The row and the Jarvis fact sheet say so in these words, once, only when
 * the two differ; an unmoved task prints nothing extra. `judged` is that earlier
 * date and `current` the one on the task; the caller has already checked they
 * differ. An unreadable judged date prints as stored rather than as nothing.
 */
export function movedLabel(judged: string, current: string | null): string {
  const j = dayIndexOfIso(judged);
  const c = current === null ? null : dayIndexOfIso(current);
  if (j === null) return `was due ${judged}`;
  // Same day in words twice would be a moved date that did not move; the caller
  // guards it, and this guards the caller. A null current date (removed in Asana
  // after it was seen) is the case the label exists for most: the row otherwise
  // reads "No due date" with nothing saying which date it is late by.
  if (c !== null && c === j) return "";
  return `was due ${dateWord(j)}`;
}

/** Whole New York calendar days since Asana last saw an edit, or null when there
 *  is no readable timestamp. Never negative: a stamp from later today, which a
 *  clock a few seconds ahead of ours can produce, is "today". */
function daysSinceTouched(modifiedIso: string | null, now: Date): number | null {
  if (!modifiedIso) return null;
  const t = Date.parse(modifiedIso);
  if (!Number.isFinite(t)) return null;
  const today = nyDayIndex(now.getTime());
  const then = nyDayIndex(t);
  if (today === null || then === null) return null;
  return Math.max(0, today - then);
}

/** "touched today" / "touched yesterday" / "touched N days ago", or null when
 *  the sweep stored no timestamp, in which case the row prints nothing rather
 *  than guessing. */
export function touchedLabel(modifiedIso: string | null, now: Date = new Date()): string | null {
  const days = daysSinceTouched(modifiedIso, now);
  if (days === null) return null;
  if (days === 0) return "touched today";
  if (days === 1) return "touched yesterday";
  return `touched ${days} days ago`;
}

/**
 * THE SIGNAL THAT MATTERS, and it is the mockup's isStale unchanged: late AND
 * nobody has been near it for a week. Returns the days untouched when both hold,
 * else null.
 *
 * Late on its own is already said by the row's colour and by the tab it sits
 * under. A task that is late but was edited this morning is being worked; one
 * that is late and has not been touched in a fortnight is the one to ask about.
 * .tmeta .touch.stale is amber precisely because this is meant to be rare.
 */
export function staleDays(dueIso: string | null, modifiedIso: string | null, now: Date = new Date()): number | null {
  if (!dueIso) return null;
  const due = dayIndexOfIso(dueIso);
  const today = nyDayIndex(now.getTime());
  if (due === null || today === null || due >= today) return null;
  const days = daysSinceTouched(modifiedIso, now);
  return days !== null && days >= 7 ? days : null;
}

/**
 * Minutes in Asana's own shape: "30m", "1h 15m", "2h". PLAN 8b. Null when there
 * is no estimate, so the row prints nothing rather than a zero that reads as a
 * measurement somebody took.
 */
export function estimateLabel(minutes: number | null): string | null {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return null;
  const whole = Math.round(minutes);
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** "5 Sep 2026, 19:06 UTC", the footer's colophon, from an ISO instant. */
export function readStamp(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "at an unknown time";
  const d = new Date(t);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/**
 * The trend panel's heading, decided by the series rather than typed in.
 *
 * The mockup's heading is the literal "Slipping is getting worse" over a line it
 * drew by hand. Here the line is read, so the heading has to be read from it too,
 * or the words argue with the picture the moment the share turns. Three points
 * of late share either way is the line between a movement and noise; inside it
 * the heading says so. With fewer than two points there is no line to describe,
 * and the heading falls back to naming the measure.
 *
 * Typed structurally rather than as read.ts's LateShareSeries, because read.ts
 * imports this file and this file stays free of it, even for a type. Same
 * reason FleetSnapshot.registryFault is a string rather than a CapacityFault.
 */
export function trendHeadline(series: { points: ReadonlyArray<{ share: number }> }): string {
  const pts = series.points;
  if (pts.length < 2) return "Share of work running late";
  // In percentage points, rounded so 0.17 - 0.14 cannot land a hair under 3.
  const delta = Number(((pts[pts.length - 1].share - pts[0].share) * 100).toFixed(6));
  if (delta >= 3) return "Slipping is getting worse";
  if (delta <= -3) return "Slipping is easing";
  return "Late share is steady";
}

/**
 * The opacity ramp for the composition strip.
 *
 * THIS IS THE VIEW'S DEFECT TO FIX, and capacity.module.css names it: the
 * mockup put an inline ramp of 0.88 down to 0.26 on every segment, which drove
 * six 12px/600 labels to between 1.73:1 and 3.46:1 and five fills to between
 * 1.70:1 and 2.92:1. Inline style beats any rule in the sheet, so the stylesheet
 * could not fix it and correctly refused to pretend the numbers were fine.
 *
 * 0.62 is the lowest alpha at which all four thresholds hold at once, measured
 * with scratch/compo-alpha.mjs over --ink composited on --panel in both themes:
 * fill against panel 4.55:1 light / 6.55:1 dark against a 3:1 non-text floor,
 * and the --panel label on that fill 4.55:1 / 6.55:1 against 4.5:1 for text.
 * At 0.61 the light label is 4.43:1 and fails. The rank-by-opacity idea the
 * design wants survives; it just stops below the floor instead of fading out.
 */
export const COMPO_MIN_ALPHA = 0.62;

export function compoAlpha(index: number, count: number): number {
  if (count <= 1) return 1;
  const step = (1 - COMPO_MIN_ALPHA) / (count - 1);
  return Number((1 - index * step).toFixed(3));
}
