// Mutation test for scripts/capacity-views-proof.ts.
//
//   npx tsx scripts/capacity-views-mutants.ts
//
// -- WHY THIS FILE EXISTS ----------------------------------------------------
// Nine rounds on this dashboard shipped assertions that could not fail: a scope
// that excluded the live blocker, an invariant that returned false in zero of
// 30000 histories, generators that could not express the bug, a live round trip
// that logged SKIP on every failure path, and a reconciliation predicate
// evaluated only against the one fixture where it was true by construction. A
// reviewer eventually built a MUTANT of the code with three fixes reverted and
// proved the surviving harness produced byte-identical output.
//
// So this reintroduces each defect the proof is meant to catch, one at a time,
// by literal source substitution, runs the proof as a child process, and REQUIRES
// a non-zero exit. A mutant that survives is a defect in the proof, not a
// curiosity: it means the assertion beside it is decoration.
//
// It restores every file from an in-memory snapshot in a finally block, and it
// re-runs the baseline afterwards to prove the tree it leaves behind is the tree
// it found. If this process is killed between the write and the restore, the
// mutation is left on disk - `git diff` is the recovery, and each mutation is a
// one-line change described in the table below.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(__dirname, "..");
const COMPONENTS = join(REPO, "src", "components", "capacity");
const MODEL = join(COMPONENTS, "model.ts");
const READ = join(COMPONENTS, "read.ts");
// The .tsx files and the server action. Until the proof rendered them, ten
// separate reverts of the JSX half of four shipped fixes all survived it, so a
// mutant list that stops at model.ts and read.ts is measuring the wrong half.
const FLEET = join(COMPONENTS, "FleetView.tsx");
const PERSON = join(COMPONENTS, "PersonView.tsx");
const RANKED = join(COMPONENTS, "RankedActions.tsx");
const TREND = join(COMPONENTS, "TrendPanel.tsx");
const SKYLINE = join(COMPONENTS, "Skyline.tsx");
const JARVIS = join(COMPONENTS, "JarvisPanel.tsx");
const ACTION = join(COMPONENTS, "self-report-action.ts");
// The comment composer's text rules. Pure, so the proof pins them directly.
const COMMENT_TEXT = join(COMPONENTS, "comment-text.ts");
const PROOF = join(REPO, "scripts", "capacity-views-proof.ts");

type Mutant = {
  /** Which reported defect this reintroduces. */
  defect: string;
  what: string;
  file: string;
  from: string;
  to: string;
};

const MUTANTS: Mutant[] = [
  {
    defect: "2",
    what: "avgWeightPerClient divides the whole load by the SHEET's clients again",
    file: MODEL,
    from: "    clients += p.clients + p.clientsOffSheet;",
    to: "    clients += p.clients;",
  },
  {
    defect: "3",
    what: "roomFor answers a measured 0 when there is no average to divide by",
    file: MODEL,
    from: "  if (avgWeight === null || !(avgWeight > 0)) return null;",
    to: "  if (avgWeight === null || !(avgWeight > 0)) return 0;",
  },
  {
    defect: "1",
    what: 'roomLabel calls any room of 0 "at her ceiling" again',
    file: MODEL,
    from: '  if (r.room === null) return "room not measured";\n  const left = spare(r.person);',
    to: '  if (r.band !== "healthy" || r.room === 0) return "at her ceiling";\n  const left = spare(r.person);',
  },
  {
    defect: "1",
    what: 'personLede falls back to "right at the seeded estimate" again',
    file: MODEL,
    from: "  if (left > 0) {\n    return ownWeek\n      ? `Your week is inside the estimate, with ${fmt(left)} to spare - less than one more client at the team's average.`",
    to: "  if (false) {\n    return ownWeek\n      ? `Your week is inside the estimate, with ${fmt(left)} to spare - less than one more client at the team's average.`",
  },
  {
    defect: "1",
    what: 'personVerdict falls back to "Working, and it stops working if we add to it." again',
    file: MODEL,
    from: "  return left > 0\n    ? `Inside the estimate with ${fmt(left)} to spare, which is under one more client at the team's average.`",
    to: "  return false\n    ? `Inside the estimate with ${fmt(left)} to spare, which is under one more client at the team's average.`",
  },
  {
    defect: "4",
    what: 'expectedSelfReport reads an uncomputable room as "about_right" again',
    file: MODEL,
    from: "  if (r.room === null) return null;\n  return r.room > 0 ? \"room\" : \"about_right\";",
    to: '  return r.room !== null && r.room > 0 ? "room" : "about_right";',
  },
  {
    defect: "3",
    what: "totalHeadroom prints a confident 0 over a board it measured nothing on",
    file: MODEL,
    from: "    total: measured > 0 ? total : null,",
    to: "    total,",
  },
  {
    // The FIRST version of this mutant disabled only the all-unmeasured branch
    // and SURVIVED, because control fell through to the partially-measured
    // branch, which is also honest. It was a mutant that did not reintroduce the
    // defect rather than a proof that failed to catch one, and the distinction is
    // the whole reason this driver prints the red output rather than a tick. This
    // is the real thing: the single sentence the function used to return.
    defect: "3",
    what: 'fleetSublede claims "Nobody on the board has room" over an unmeasured board',
    file: MODEL,
    from: "  if (withRoom.length === 0) {",
    to: '  if (withRoom.length === 0) {\n    return "Nobody on the board has room for another client right now.";',
  },
  {
    defect: "3",
    what: "fleetSublede drops the caveat on a board it could only half measure",
    file: MODEL,
    from: "    if (unmeasured > 0) {\n      return (\n        `Nobody the board could measure has room",
    to: "    if (false) {\n      return (\n        `Nobody the board could measure has room",
  },
  {
    defect: "3",
    what: "noActionsReason prints the green all-clear whatever the headroom says",
    file: MODEL,
    from: "  if (h.measured === 0) {",
    to: "  if (false) {",
  },
  {
    defect: "3",
    what: "noActionsReason calls a half-measured board clear",
    file: MODEL,
    from: "  if (h.unmeasured > 0) {\n    return {\n      clear: false,\n      headline: \"Nothing to act on among the people who could be measured\",",
    to: '  if (false) {\n    return {\n      clear: false,\n      headline: "Nothing to act on among the people who could be measured",',
  },
  {
    defect: "3",
    what: "roomFor checks the average before the band, so a person past her ceiling stops having a measured zero",
    file: MODEL,
    from: '  if (bandOf(p) !== "healthy") return 0;\n  if (avgWeight === null || !(avgWeight > 0)) return null;',
    to: '  if (avgWeight === null || !(avgWeight > 0)) return null;\n  if (bandOf(p) !== "healthy") return 0;',
  },
  {
    defect: "1",
    what: "personLede's no-average branch is deleted, so a null room claims she is a client short",
    file: MODEL,
    from: "  if (r.room === null) {\n    return ownWeek\n      ? `Your week is inside the estimate, with ${fmt(left)} to spare. Nothing on the board says what a client weighs yet",
    to: "  if (false) {\n    return ownWeek\n      ? `Your week is inside the estimate, with ${fmt(left)} to spare. Nothing on the board says what a client weighs yet",
  },
  {
    defect: "1",
    what: "personVerdict's no-average branch is deleted, so it gives a verdict it cannot support",
    file: MODEL,
    from: "  if (r.room === null) {\n    return (\n      `No room verdict.",
    to: "  if (false) {\n    return (\n      `No room verdict.",
  },
  {
    defect: "7",
    what: "weekForSelfReport files against the current week after a failed read",
    file: MODEL,
    from: "  if (!displayed.ok) {",
    to: "  if (false) {",
  },
  {
    defect: "8c",
    what: 'personLede calls an all-off-sheet book "no clients on the board yet"',
    file: MODEL,
    from: "  if (p.clients + p.clientsOffSheet === 0) {\n    return ownWeek\n      ? \"You have no clients on the board yet",
    to: '  if (p.clients === 0) {\n    return ownWeek\n      ? "You have no clients on the board yet',
  },
  {
    defect: "8c",
    what: "weightPerClient divides the whole load by the sheet's clients alone",
    file: MODEL,
    from: "export function weightPerClient(p: PersonWeek): number | null {\n  const book = bookSize(p);",
    to: "export function weightPerClient(p: PersonWeek): number | null {\n  const book = p.clients;",
  },
  {
    defect: "8c",
    what: "weightPerClient answers 0 rather than null for a person with no clients",
    file: MODEL,
    from: "  return book > 0 ? p.load / book : null;\n}",
    to: "  return book > 0 ? p.load / book : 0;\n}",
  },
  {
    defect: "8c",
    what: "bookSize forgets the off-sheet half of the book",
    file: MODEL,
    from: "export function bookSize(p: PersonWeek): number {\n  return p.clients + p.clientsOffSheet;",
    to: "export function bookSize(p: PersonWeek): number {\n  return p.clients;",
  },
  {
    defect: "5",
    what: "loadFleet lets a stamped person_name walk past the registry gate",
    file: READ,
    from: "      if (registryDecidesTheBoard && !registry.has(email)) {",
    to: "      if (false) {",
  },
  {
    defect: "5",
    what: "loadOthers offers a person taken off the board as a rebalancing target",
    file: READ,
    from: "  const gated = registry.size > 0 ? rows.filter((r) => registry.has(str(r.person_email)?.toLowerCase() ?? \"\")) : rows;",
    to: "  const gated = rows;",
  },
  {
    defect: "6",
    what: "loadLateShareSeries drops its faults on the floor again",
    file: READ,
    from: "  const said = (): string | null => faultLine(faults[0] ?? null);",
    to: "  const said = (): string | null => null;",
  },
  {
    defect: "7",
    what: "displayedWeekStart swallows every fault in every environment again",
    file: READ,
    from: "    return degradeOrThrow(e, (fault) => ({ ok: false, fault }) as const);\n  }\n}\n\n/** Self-reports for a week",
    to: "    void e;\n    return { ok: true, week: null };\n  }\n}\n\n/** Self-reports for a week",
  },
  {
    defect: "stale client row",
    what: "the board's freshness ignores the client rows every weight came from",
    file: READ,
    from: "        readAt: oldestCapture([...shownRows, ...shownClientRows]) ?? `${week}T00:00:00Z`,",
    to: "        readAt: oldestCapture(shownRows) ?? `${week}T00:00:00Z`,",
  },
  {
    defect: "partial client row",
    what: "a client row written by a partial run stops truncating the view",
    file: READ,
    from: "          shownClientRows.some((r) => !bool(r.sweep_complete)) ||\n",
    to: "",
  },
  {
    defect: "partial client row",
    what: "and stops truncating her own page",
    file: READ,
    from: "          clientRows.some((r) => !bool(r.sweep_complete)) ||\n",
    to: "",
  },

  // ==========================================================================
  // THE REBALANCE CARD'S DRIVER. The card asserted "that is a heavy book rather
  // than a due-date problem" of anybody not banded healthy, without ever asking
  // why she was not healthy.
  // ==========================================================================
  {
    defect: "rebalance card",
    what: "the card fires on any band again, so a due-date problem is called a heavy book",
    file: MODEL,
    from: "    const loadDriven = u !== null && u >= CAPACITY_THRESHOLDS.stretchedUtilisation;",
    to: "    const loadDriven = true;",
  },
  {
    defect: "rebalance card",
    what: "a person who is heavy AND late is told her dates are not the problem",
    file: MODEL,
    from: "    const behind = overdueShare(p) > CAPACITY_THRESHOLDS.healthyMaxOverdueShare;",
    to: "    const behind = false;",
  },
  {
    defect: "rebalance card",
    what: "an unbanded person, with no ceiling on record, is a candidate for it again",
    file: MODEL,
    from: '    (r) => (r.band === "over" || r.band === "stretched") && !used.has(r.person.slug)',
    to: '    (r) => r.band !== "healthy" && !used.has(r.person.slug)',
  },

  // ==========================================================================
  // THE REASON AN UNMEASURABLE BOARD GIVES.
  // ==========================================================================
  {
    defect: "stated reason",
    what: "the Headroom stops carrying a cause, so the panel and the tile explain nothing",
    file: MODEL,
    from: "    cause: measured === 0 && unmeasured > 0 ? unmeasuredCause(rows.map((r) => r.person)) : null,",
    to: "    cause: null,",
  },
  {
    defect: "stated reason",
    what: "the cause is the management-tab sentence again, which no state of this page can produce",
    file: MODEL,
    from:
      '      "No client row came back for this week, on the sheet\'s management tab or off it, so there is " +\n' +
      '      "no observed tasks per client to divide by. That is a missing read rather than a missing client map."',
    to:
      '      "because no client on it resolves onto the sheet\'s management tab, so there is " +\n' +
      '      "no observed tasks per client to divide by."',
  },
  {
    defect: "stated reason",
    what: "an empty board is counted as an unmeasured one again",
    file: MODEL,
    from: "  if (h.measured === 0 && h.unmeasured === 0) {",
    to: "  if (false) {",
  },

  // ==========================================================================
  // THE JSX. Every one of these survived the proof before it rendered anything.
  // ==========================================================================
  {
    defect: "R1",
    what: "the Headroom tile prints the raw total again, so an unmeasured board renders an empty tile",
    file: FLEET,
    from: '                {headroom.total === null ? "Not measured" : headroom.total}',
    to: "                {headroom.total}",
  },
  {
    defect: "R2a",
    what: "the tile's caption carries its own copy of the management-tab sentence again",
    file: FLEET,
    from:
      "      headroom.cause ??\n" +
      '      "no account manager came back for this week, so there is nothing here to measure"',
    to:
      '      "no client on this board is on the sheet\'s management tab, so there is no observed tasks per client to divide by"',
  },
  {
    defect: "R2b",
    what: "and the half-measured caption stops saying how much of the board it covers",
    file: FLEET,
    // Anchor moved 7 Sep 2026 when the caption grew its spare-tasks lead: the
    // coverage clause is now a const, and the mutant blanks the same words.
    from: '    headroom.unmeasured > 0 ? `, over the ${fmt(headroom.measured)} of ${fmt(whole)} whose room could be computed` : "";',
    to: '    "";',
  },
  {
    defect: "R3",
    what: "the green check mark goes back over any empty list, measured or not",
    file: RANKED,
    from: "        {reason.clear ? (",
    to: "        {true ? (",
  },
  {
    defect: "R4",
    what: "the ranked list stops saying who it could not measure",
    file: RANKED,
    from: "      {headroom.unmeasured > 0 ? (",
    to: "      {false ? (",
  },
  {
    defect: "R5",
    what: "a failed trend read is explained as an empty history again",
    file: TREND,
    from:
      "        {series.fault ? (\n" +
      "          <p className={s.psub}>\n" +
      "            <b>This trend could not be read.</b>",
    to:
      "        {false ? (\n" +
      "          <p className={s.psub}>\n" +
      "            <b>This trend could not be read.</b>",
  },
  {
    defect: "R6",
    what: "a line drawn from a partial read stops saying so above the picture",
    file: TREND,
    from:
      "      {series.fault ? (\n" +
      "        <p className={s.psub}>\n" +
      "          Some weeks could not be read",
    to:
      "      {false ? (\n" +
      "        <p className={s.psub}>\n" +
      "          Some weeks could not be read",
  },
  {
    defect: "R7",
    what: 'the hover card renders "room for" a null again',
    file: SKYLINE,
    from: "        ) : row.room === null ? (",
    to: "        ) : false ? (",
  },
  {
    defect: "R8",
    what: "her weight-per-client tile divides the whole load by the sheet's clients again",
    file: PERSON,
    from: "  const perClient = weightPerClient(person);",
    to: "  const perClient = person.clients > 0 ? person.load / person.clients : null;",
  },
  {
    defect: "R9",
    what: '"N open tasks across N clients" counts the sheet\'s clients again',
    file: PERSON,
    from: "  const book = bookSize(person);",
    to: "  const book = person.clients;",
  },

  // ==========================================================================
  // PLAN 8a'S BANNER. Rendered on both views since the loader hooks landed, and
  // asserted on neither: with either of the next two applied, a board whose sweep
  // did not finish rendered as a healthy team and capacity-views-proof.ts reported
  // 177 passed, 0 failed, as did capacity-registry-proof.ts at 220. Being rendered
  // and being asserted are different properties.
  // ==========================================================================
  {
    defect: "R12",
    what: "the fleet view stops raising the partial-sweep banner, so a truncated read prints as a healthy team",
    file: FLEET,
    from: "          {snapshot.truncated ? (",
    to: "          {false ? (",
  },
  {
    defect: "R13",
    what: "and her own page stops raising it, so she reads an unqualified late count off an incomplete sweep",
    file: PERSON,
    from: "          {truncated ? (",
    to: "          {false ? (",
  },

  // ==========================================================================
  // THE ROWS THE BOARD LEFT OUT, AND THE CLIENTS OUTSIDE EVERY FIGURE ON IT.
  // Both are PLAN 8c in the expensive direction: a figure quietly lower than the
  // team's real load.
  // ==========================================================================
  {
    defect: "R14",
    what: "the withheld-rows banner is not rendered, so a missing account manager is silent again",
    file: FLEET,
    from: "          {snapshot.withheld ? (",
    to: "          {false ? (",
  },
  {
    defect: "R15",
    what: "the unassigned-clients tile is not rendered, so the board cannot say what falls outside it",
    file: FLEET,
    from: "            {unassigned !== null ? (\n              <div className={`${s.panel} ${s.kpi}`}>",
    to: "            {false ? (\n              <div className={`${s.panel} ${s.kpi}`}>",
  },
  {
    defect: "W1",
    what: "an unregistered person is dropped in silence again, taking her book and her overdue count with her",
    file: READ,
    from:
      "        if (!reg.known.has(email)) {\n" +
      "          withheld.unknownToRegistry += 1;\n" +
      "          carriedBy(row, email);\n" +
      "        }",
    to: "        void reg;",
  },
  {
    defect: "W2",
    what: "a row with no resolvable name is dropped in silence again",
    file: READ,
    from: "      if (name === null) {\n        withheld.unnamed += 1;\n        carriedBy(row, email);\n        continue;\n      }",
    to: "      if (name === null) continue;",
  },
  {
    defect: "W3",
    what: "the snapshot stops carrying the count, so the banner has nothing to render",
    file: READ,
    from: "        withheld: withheld.unknownToRegistry + withheld.unnamed > 0 ? withheld : null,",
    to: "        withheld: null,",
  },
  {
    defect: "W4",
    what: "a manager somebody deliberately toggled off is reported as withheld, so the banner cries wolf every time the switch is used",
    file: READ,
    from: "    known.add(email);\n    const name = str(r.display_name);",
    to: "    const name = str(r.display_name);",
  },
  {
    defect: "U1",
    what: "unassignedClients goes back to the literal null it was, with no producer anywhere",
    file: READ,
    from: "        unassignedClients: unassigned,",
    to: "        unassignedClients: null,",
  },
  {
    defect: "U2",
    what: "the ledger read stops being scoped to the week, so Monday's newest run prints its count over last week's figures",
    file: READ,
    from: "        .eq(\"week_start\", week)\n        .order(\"started_at\", { ascending: false })",
    to: "        .order(\"started_at\", { ascending: false })",
  },
  {
    defect: "U3",
    what: "a run that recorded no count is read as a count of zero, so unknown becomes measured",
    file: READ,
    from: "    if (blankOwner === null || unresolvedOwner === null || ownerOffBoard === null) continue;",
    to: "    if (false) continue;",
  },
  {
    defect: "U4",
    what: "the tile's read takes the page down when migration 00091 is unapplied, instead of costing the tile",
    file: READ,
    from: "  const rows = await softSelect(\n    SWEEPS,\n    (db) =>\n      db\n        .from(SWEEPS)\n        .select(SWEEP_UNASSIGNED_COLUMNS)",
    to: "  const rows = await select(\n    SWEEPS,\n    (db) =>\n      db\n        .from(SWEEPS)\n        .select(SWEEP_UNASSIGNED_COLUMNS)",
  },

  // ==========================================================================
  // THE MOCKUP'S COPY, 5 Sep 2026: the trend foot, the singular, the counted scope.
  // ==========================================================================
  {
    defect: "trend foot",
    what: "the trend panel ignores leftFoot and counts weeks on the fleet too",
    file: TREND,
    from: '        <span>{leftFoot === "firstShare" ? pct(first.share) : `${points.length} weeks ago`}</span>',
    to: "        <span>{leftFoot ? `${points.length} weeks ago` : pct(first.share)}</span>",
  },
  {
    defect: "singular",
    what: 'the move-work card prints "1 points under their ceiling" again',
    file: PERSON,
    from: '                    {plural(mostRoom.person.ceiling - mostRoom.person.load, "point")} under their',
    to: "                    {fmt(mostRoom.person.ceiling - mostRoom.person.load)} points under their",
  },
  {
    defect: "counted scope",
    what: "the fleet scope line drops the count of people on the board",
    file: JARVIS,
    from: "        : `Answering across all ${word(scope.count)} account managers`",
    to: '        : "Answering across all account managers"',
  },

  {
    defect: "R11",
    what: "the self-report stops being a control on her own page and becomes management's read-only card",
    file: PERSON,
    from: "              {am ? (\n                <SelfReport initial={person.selfReport} />",
    to: "              {false ? (\n                <SelfReport initial={person.selfReport} />",
  },

  // ==========================================================================
  // THE SERVER ACTION, which no test, script or harness in this repo imported.
  // ==========================================================================
  {
    defect: "3",
    what: "the week decision goes back inside the try, so a structural fault becomes a database excuse",
    file: ACTION,
    from:
      "  const week = await weekToFileAgainst();\n" +
      "  if (!week.ok) return { ok: false, message: week.message };\n" +
      "\n" +
      "  try {\n" +
      "    const db = getOpsDb();",
    to:
      "  try {\n" +
      "    const week = await weekToFileAgainst();\n" +
      "    if (!week.ok) return { ok: false, message: week.message };\n" +
      "    const db = getOpsDb();",
  },

  // ==========================================================================
  // THE COMMENT COMPOSER, 6 Sep 2026. The prefix is the whole condition Leshan
  // set on shipping a write through the shared token, and the cap is what keeps
  // a request body from being a way to pad a request.
  // ==========================================================================
  {
    defect: "attribution",
    what: "composeComment posts the bare text, so Asana records the token's owner as the only author",
    file: COMMENT_TEXT,
    from: "  return `${attribution(authorName)}: ${text}`;",
    to: "  return text;",
  },
  {
    defect: "attribution",
    what: "normaliseComment drops the length cap, so a request body can be as long as it likes",
    file: COMMENT_TEXT,
    from: "  if (text.length > COMMENT_MAX) return null;",
    to: "  if (false) return null;",
  },
];

function runProof(): { code: number; output: string } {
  try {
    const output = execFileSync("npx", ["tsx", PROOF], {
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, output };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, output: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

/** The FAIL lines a run produced, which is what makes a red run informative
 *  rather than merely non-zero. */
function failedAssertions(output: string): string[] {
  return output
    .split("\n")
    .filter((l) => l.startsWith("FAIL  ") || l.startsWith("  FAILED: "))
    .filter((l) => l.startsWith("FAIL  "))
    .map((l) => l.slice(6));
}

function main(): void {
  // Snapshot every file the table names rather than a hand-kept list: the list
  // and the table drifted apart the moment the .tsx files joined it, and a file
  // mutated without a snapshot is a file left mutated on disk.
  const originals = new Map<string, string>();
  for (const m of MUTANTS) if (!originals.has(m.file)) originals.set(m.file, readFileSync(m.file, "utf8"));

  let survived = 0;
  let killed = 0;

  try {
    console.log("=== BASELINE ===");
    const base = runProof();
    if (base.code !== 0) {
      console.error(base.output);
      console.error("\nBASELINE IS RED. Nothing below means anything until it is green.");
      process.exit(1);
    }
    const baseCount = /(\d+) passed, (\d+) failed/.exec(base.output);
    console.log(`GREEN  exit 0, ${baseCount?.[0] ?? "counts not parsed"}\n`);

    for (const [i, m] of MUTANTS.entries()) {
      const current = readFileSync(m.file, "utf8");
      const hits = current.split(m.from).length - 1;
      if (hits !== 1) {
        console.error(
          `\nMUTANT ${i + 1} COULD NOT BE APPLIED: its anchor appears ${hits} times in ${m.file}.\n` +
            `A mutant that cannot be applied proves nothing, so this is a failure.\n  anchor: ${JSON.stringify(m.from.slice(0, 90))}`
        );
        process.exit(1);
      }
      writeFileSync(m.file, current.replace(m.from, m.to));

      const res = runProof();
      const failed = failedAssertions(res.output);
      const label = `MUTANT ${String(i + 1).padStart(2, " ")}  [defect ${m.defect}]  ${m.what}`;
      if (res.code === 0) {
        survived += 1;
        console.error(`SURVIVED  ${label}`);
        console.error("          the proof stayed GREEN with the defect back in. That assertion is decoration.");
      } else {
        killed += 1;
        console.log(`KILLED    ${label}`);
        console.log(`          exit ${res.code}, ${failed.length} assertion${failed.length === 1 ? "" : "s"} went red`);
        for (const f of failed.slice(0, 3)) console.log(`            RED: ${f}`);
        if (failed.length > 3) console.log(`            ... and ${failed.length - 3} more`);
      }

      writeFileSync(m.file, current);
    }
  } finally {
    for (const [f, text] of originals) writeFileSync(f, text);
  }

  console.log("\n=== RESTORED, RE-RUNNING BASELINE ===");
  const after = runProof();
  const ok = after.code === 0;
  console.log(ok ? "GREEN  the tree this left behind is the tree it found" : "RED    THE RESTORE DID NOT WORK");
  if (!ok) console.error(after.output);

  console.log(`\n${killed} killed, ${survived} survived, of ${MUTANTS.length} mutants`);
  if (survived > 0 || !ok) {
    console.error("A SURVIVING MUTANT IS A DEFECT IN THE PROOF.");
    process.exit(1);
  }
  console.log("every reintroduced defect was caught");
  process.exit(0);
}

main();
