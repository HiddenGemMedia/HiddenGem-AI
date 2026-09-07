// Capacity: the weekly snapshot writer. PLAN 4f + 8b.
//
// Two halves, deliberately separated:
//
//   buildSnapshot()    PURE. Swept Asana data plus sheet data in, snapshot rows out.
//                      No clock, no network, no database, no environment. The capture
//                      day and the sweep's own metadata are arguments, so a run is
//                      reproducible and a backfill states its own week rather than
//                      inheriting now().
//   persistSnapshot()  Thin. Takes the rows the pure half produced and writes them.
//                      Contains no arithmetic and no policy about the numbers, only
//                      about whether a given row is allowed to overwrite the row
//                      already stored.
//
// WHY THIS FILE IS URGENT. PLAN 4f defers calibration by roughly eight weeks on the
// explicit condition that "the snapshots start immediately regardless, storing the
// inputs per 8b, so the eight weeks of history accumulate from day one rather than
// from the day calibration ships". Nothing else recovers a week that was not
// captured. Every day this does not run is a day of history permanently lost.
//
// WHAT IS STORED. The INPUTS to the weight function, never the weight (PLAN 8b).
// Nothing derived is written: no load, no overdue share, no band, no ceiling. Weight
// is a proxy today and becomes hours the day the estimates cross the coverage gate,
// and a stored proxy weight would put every week before that day in a different unit,
// which resets every calibrated ceiling to zero weeks of history. toWeightInput()
// below is the guarantee in code: a stored row converts back into exactly the
// ClientWeightInput it was built from, so the whole history is recomputed in the new
// unit on the day the unit changes.
//
// Schema: supabase/migrations/00085_capacity_week_tables.sql, and the contract that
// governs it is supabase/migrations/CAPACITY_SCHEMA.md. Migrations are NOT applied on
// deploy in this project and must be pasted by hand.
//
// THE TABLE THIS WRITES USED TO BE CALLED capacity_snapshots AND IS NOW
// capacity_client_weeks. So did an unrelated per-PERSON table that read.ts was written
// against, at a different grain, by somebody who never saw this file. Both names now
// state their grain: capacity_client_weeks is one row per client per week,
// capacity_person_weeks is one row per person per week, and the ambiguous name is
// retired rather than reassigned.
//
// NOTE: relative imports only inside src/lib/capacity/. These modules are bundled
// into Netlify functions by esbuild, which has no path-alias configuration, and an
// "@/" import fails there silently at build time.

import { normalizeTaskType } from "./coverage";
import { normalizeTier, type ClientWeightInput } from "./weight";
import { isIsoDay, isoWeekStart } from "./week";
import { effectiveDueDate, isLate } from "./lateness";

// ── the shapes coming in ──────────────────────────────────────────────────────────

/**
 * One open or completed Asana task, as the sweep read it.
 *
 * `assignee_email` is the ONLY person key. PLAN section 7: people join by email and
 * never by name, because Anna on our client records is Ananya Arora in Asana and a
 * name join produced two rows that both looked fine and were both wrong. A task whose
 * assignee email is not in the registry passed to buildSnapshot is not silently
 * attributed to anybody: it is dropped and counted as a warning.
 */
export type SweptTask = {
  gid: string;
  assignee_email: string | null;
  /** Resolved by the caller. null when this task maps to no client at all. */
  client_key: string | null;
  /** YYYY-MM-DD, or null. Anything else is counted as open-but-undated and warned. */
  due_on: string | null;
  /**
   * The first due date the platform ever saw on this task (capacity_task_due_dates,
   * migration 00097), or null when the ledger has none. Optional because the proofs
   * and the backfill build inputs without a ledger; absent means "judge by the
   * current date alone". See lateness.ts.
   */
  first_due_on?: string | null;
  completed: boolean;
  /** Free text; normalised through the same function the coverage gate uses. */
  task_type: string | null;
  /**
   * Asana's `Estimated time` custom field (gid 1208718077621889), integer minutes,
   * read off the task as custom_fields.number_value. null when the field is empty.
   */
  estimated_minutes: number | null;
};

/** A client and its weight inputs, from the CRM sheet joined to the platform. */
export type SweptClient = {
  client_key: string;
  tenant_id: string | null;
  client_name: string | null;
  /** Who the sheet says carries this client. Lowercased on the way in. */
  person_email: string;
  active_services: number | null;
  /**
   * WHICH services, as the loader read them: "pms", "ghl", "meta", ... The count is
   * the weight input, because weight.ts takes a number; these are the evidence for
   * that count. A client reading 3 with two names is a bug that is otherwise
   * invisible six weeks later. Absent means the loader could not look at all, which
   * is a different fact from an empty array.
   */
  service_names?: string[] | null;
  properties: number | null;
  /**
   * The Business Tier cell, raw. `unknown` on purpose, matching ClientWeightInput:
   * this column has held dates and bold-formatted zeros, and typing it as a number
   * pushes the mess one layer out where somebody Number()s it.
   */
  tier: unknown;
  /** The cell verbatim, when the caller has it in a form the `tier` field would lose. */
  tier_raw?: string | null;
  business_type: string | null;
};

/** The registry. Who is on the board at all (PLAN section 7 and 7a). */
export type SweptPerson = {
  email: string;
  name: string | null;
  asana_gid: string | null;
};

/**
 * What the sweep knows about itself.
 *
 * `complete` is the Asana client's truncation flag carried into storage. PLAN 8a
 * requires the page to say when a sweep did not finish; the history needs it for a
 * harder reason, because a partial week understates load and overdue permanently and
 * would then be calibrated against as though it were a real week.
 *
 * `estimates_read_at` is null when this sweep did not read the estimate field at all.
 * When it is null, every estimate column on every row is written null. An estimate
 * without a stamp is unusable: PLAN 8b as amended records that Ridge and Falls carries
 * values from an older template version (Client Overview Document 30m against 20m,
 * Kick Off Call 75m against 45m), so estimates go stale rather than missing and an
 * undated one misprices a week without saying so.
 */
export type SweepMeta = {
  complete: boolean;
  projects_seen: number | null;
  projects_total: number | null;
  estimates_read_at: string | null;
  estimates_field_gid: string | null;
  source?: string;
};

export type BuildSnapshotInput = {
  /** The capture day, YYYY-MM-DD in America/New_York. `overdue_tasks` is measured
   *  against it and `late_tasks` against the Monday of the week it falls in. */
  asOf: string;
  /** Override the derived ISO week Monday. For backfills only. */
  weekStart?: string;
  /** ISO timestamp stored as captured_at. Defaults to `${asOf}T00:00:00.000Z`. */
  capturedAt?: string;
  people: SweptPerson[];
  clients: SweptClient[];
  tasks: SweptTask[];
  sweep: SweepMeta;
};

// ── the shapes going out: one field per column in migration 00085 ─────────────────

export type CapacitySnapshotRow = {
  week_start: string;
  person_email: string;
  person_asana_gid: string | null;
  client_key: string;
  tenant_id: string | null;
  client_name: string | null;
  active_services: number | null;
  service_names: string[];
  properties: number | null;
  business_tier: number | null;
  business_tier_raw: string | null;
  business_type: string | null;
  on_management_tab: boolean;
  has_live_asana_work: boolean;
  open_tasks: number;
  dated_tasks: number;
  overdue_tasks: number;
  /** Late per lateness.ts: due before the week began, by the earlier of the first
   *  due date seen and the current one, and still open. The count the board reads. */
  late_tasks: number;
  task_type_mix: TaskTypeMix;
  estimated_minutes: number | null;
  estimated_minutes_tasks: number | null;
  estimates_read_at: string | null;
  sweep_complete: boolean;
  source: string;
  captured_at: string;
  /**
   * When a sweep last asserted THIS ROW IS STILL TRUE. See migration 00090.
   *
   * Distinct from captured_at, which says when Asana was read and is what the page's
   * freshness line states. Today every confirmed write sets both from the same value,
   * so they are equal on every row this writer produces; they are separate columns
   * because they answer separate questions and read.ts has to ask the second one.
   *
   * A row this sweep did not emit, or emitted without attributes, keeps its previous
   * stamp and is rendered stale. Nothing deletes it.
   */
  last_confirmed_at: string;
  updated_at: string;
};

export type CapacityPersonWeekRow = {
  week_start: string;
  person_email: string;
  person_name: string | null;
  person_asana_gid: string | null;
  open_tasks: number;
  dated_tasks: number;
  overdue_tasks: number;
  /** Late per lateness.ts: due before the week began, by the earlier of the first
   *  due date seen and the current one, and still open. The count the board reads. */
  late_tasks: number;
  unattributed_open_tasks: number;
  task_type_mix: TaskTypeMix;
  estimated_minutes: number | null;
  estimated_minutes_tasks: number | null;
  estimates_read_at: string | null;
  estimates_field_gid: string | null;
  clients_swept: number;
  clients_on_management_tab: number;
  clients_off_management_tab: number;
  sweep_complete: boolean;
  sweep_projects_seen: number | null;
  sweep_projects_total: number | null;
  source: string;
  captured_at: string;
  /** Same meaning as on the client row. See migration 00090. */
  last_confirmed_at: string;
  updated_at: string;
};

/** Per-task-type open mix. Key "__unmapped__" holds tasks the mapper could not type. */
export type TaskTypeMix = Record<string, TaskTypeMixEntry>;
export type TaskTypeMixEntry = {
  open: number;
  dated: number;
  overdue: number;
  with_estimate: number;
  estimated_minutes: number;
};

export const UNMAPPED_TASK_TYPE = "__unmapped__";

/**
 * Anything the build could not account for. Emitted rather than swallowed: a snapshot
 * that quietly dropped work is the failure PLAN 8c exists to prevent, and it is only
 * detectable at capture time.
 */
export type SnapshotWarning = {
  kind:
    | "unknown_assignee"
    | "unassigned_task"
    | "malformed_due_date"
    | "invalid_estimate"
    | "non_integer_input"
    | "duplicate_client_key"
    | "client_person_not_in_registry"
    | "estimates_unstamped_dropped";
  detail: string;
  count: number;
};

export type BuiltSnapshot = {
  weekStart: string;
  asOf: string;
  capturedAt: string;
  rows: CapacitySnapshotRow[];
  personWeeks: CapacityPersonWeekRow[];
  warnings: SnapshotWarning[];
};

// ── pure helpers ──────────────────────────────────────────────────────────────────

// isIsoDay and isoWeekStart live in week.ts since 6 Sep 2026 (lateness.ts needs the
// week boundary and this file needs lateness.ts). Re-exported so every existing
// import from this module still resolves.
export { isIsoDay, isoWeekStart };

/** Lowercase and trim. The registry key, everywhere, with no second form of it. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim().toLowerCase();
  return t === "" ? null : t;
}

function isCountable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

/**
 * Every numeric column in migration 00085 is an INTEGER, so a fractional value would
 * be rounded by Postgres on the way in and the row that came back would not be the row
 * that was built. That breaks the one invariant this file exists to hold. Rounding here
 * instead keeps the write and the read identical, and the rounding is reported rather
 * than done quietly. Rounding rather than nulling because a null service count scores
 * zero services, and PLAN 8c is explicit that when in doubt we err toward showing more
 * load, never less.
 */
function toStoredInteger(
  value: unknown,
  label: string,
  addWarning: (kind: SnapshotWarning["kind"], detail: string) => void,
): number | null {
  if (!isCountable(value)) return null;
  if (Number.isInteger(value)) return value;
  const rounded = Math.round(value);
  addWarning("non_integer_input", `${label}=${value} stored as ${rounded}`);
  return rounded;
}

/** The Business Tier cell as text, for business_tier_raw. Never coerces a value into existence. */
function tierRawText(client: SweptClient): string | null {
  if (typeof client.tier_raw === "string") return client.tier_raw;
  if (client.tier_raw === null) return null;
  if (typeof client.tier === "string") return client.tier;
  if (typeof client.tier === "number" && Number.isFinite(client.tier)) return String(client.tier);
  return null;
}

function emptyMixEntry(): TaskTypeMixEntry {
  return { open: 0, dated: 0, overdue: 0, with_estimate: 0, estimated_minutes: 0 };
}

/** Stable key order, so two builds of the same week produce byte-identical jsonb. */
function sortedMix(mix: TaskTypeMix): TaskTypeMix {
  const out: TaskTypeMix = {};
  for (const key of Object.keys(mix).sort()) out[key] = mix[key];
  return out;
}

// ── the pure build ────────────────────────────────────────────────────────────────

type Tally = {
  open: number;
  dated: number;
  overdue: number;
  late: number;
  estimatedMinutes: number;
  estimatedTasks: number;
  mix: TaskTypeMix;
};

function newTally(): Tally {
  return { open: 0, dated: 0, overdue: 0, late: 0, estimatedMinutes: 0, estimatedTasks: 0, mix: {} };
}

function countInto(
  tally: Tally,
  opts: { dated: boolean; overdue: boolean; late: boolean; type: string; minutes: number | null },
) {
  tally.open += 1;
  if (opts.dated) tally.dated += 1;
  if (opts.overdue) tally.overdue += 1;
  // Not folded into the per-type mix: the mix is a jsonb the proofs compare shape
  // for shape, and the board reads the row's own late_tasks, never the mix.
  if (opts.late) tally.late += 1;
  const entry = (tally.mix[opts.type] ??= emptyMixEntry());
  entry.open += 1;
  if (opts.dated) entry.dated += 1;
  if (opts.overdue) entry.overdue += 1;
  if (opts.minutes !== null) {
    tally.estimatedMinutes += opts.minutes;
    tally.estimatedTasks += 1;
    entry.with_estimate += 1;
    entry.estimated_minutes += opts.minutes;
  }
}

/**
 * Swept Asana data plus sheet data to snapshot rows. Pure.
 *
 * The rules it enforces, all of them from the plan:
 *
 *  - People join by email against the registry (section 7). A task assigned to an
 *    email that is not in `people` is dropped and warned, never guessed at by name.
 *  - A client with live Asana work counts toward that person's LOAD whatever the
 *    sheet says; the client COUNT follows the sheet (8c). Both flags are stored, and
 *    an off-sheet client inherits the weight inputs we hold for it so its load is the
 *    real one rather than a bare base weight.
 *  - Nothing derived is emitted. No weight, no load, no overdue share (8b).
 *  - Estimates are written only when the sweep stamped them (8b as amended). An
 *    unstamped estimate is dropped with a warning rather than stored undated.
 *  - Every person in the registry gets a header row even at zero clients and zero
 *    tasks, so "observed at zero" is distinguishable from "never swept".
 */
export function buildSnapshot(input: BuildSnapshotInput): BuiltSnapshot {
  if (!isIsoDay(input.asOf)) throw new Error(`buildSnapshot: asOf is not an ISO day: ${JSON.stringify(input.asOf)}`);
  const weekStart = input.weekStart ?? isoWeekStart(input.asOf);
  if (!isIsoDay(weekStart)) throw new Error(`buildSnapshot: weekStart is not an ISO day: ${JSON.stringify(weekStart)}`);

  const capturedAt = input.capturedAt ?? `${input.asOf}T00:00:00.000Z`;
  const source = input.sweep.source ?? "asana+sheet";
  const estimatesReadAt = input.sweep.estimates_read_at;
  const estimatesStamped = typeof estimatesReadAt === "string" && estimatesReadAt.length > 0;

  const warn = new Map<string, SnapshotWarning>();
  const addWarning = (kind: SnapshotWarning["kind"], detail: string) => {
    const key = `${kind}|${detail}`;
    const existing = warn.get(key);
    if (existing) existing.count += 1;
    else warn.set(key, { kind, detail, count: 1 });
  };

  // Registry first: it decides who exists.
  const people = new Map<string, SweptPerson>();
  for (const p of input.people) {
    const email = normalizeEmail(p.email);
    if (email === null) continue;
    people.set(email, { email, name: p.name ?? null, asana_gid: p.asana_gid ?? null });
  }

  // Client attributes are keyed by client_key across the WHOLE book, not per person.
  // PLAN 8c: when a client's Asana work sits with somebody other than the person the
  // sheet names, the work still counts toward whoever is doing it, and it should carry
  // that client's real weight rather than a stranger's default.
  const attrs = new Map<string, SweptClient>();
  const sheetOwner = new Map<string, string>(); // client_key -> person_email per the sheet
  for (const c of input.clients) {
    if (typeof c.client_key !== "string" || c.client_key.trim() === "") continue;
    const key = c.client_key.trim();
    const owner = normalizeEmail(c.person_email);
    if (attrs.has(key)) {
      addWarning("duplicate_client_key", key);
      continue;
    }
    attrs.set(key, c);
    if (owner === null) continue;
    if (!people.has(owner)) {
      // The sheet names somebody who is not on the board. Recorded, not invented.
      addWarning("client_person_not_in_registry", owner);
      continue;
    }
    sheetOwner.set(key, owner);
  }

  // (person_email -> client_key -> tally) and (person_email -> person-level tally)
  const perClient = new Map<string, Map<string, Tally>>();
  const perPerson = new Map<string, Tally>();
  const unattributed = new Map<string, number>();

  for (const t of input.tasks) {
    if (t.completed) continue; // open work only: a finished task is not this week's load

    const email = normalizeEmail(t.assignee_email);
    if (email === null) {
      addWarning("unassigned_task", t.gid);
      continue;
    }
    if (!people.has(email)) {
      // Engineering and management carry Asana work too (PLAN section 7 lists nine
      // people who do not belong on a client-capacity view). Dropping them here is the
      // registry doing its job, and it is counted so a genuinely missing registry row
      // is visible rather than looking like a quiet week.
      addWarning("unknown_assignee", email);
      continue;
    }

    const dueValid = t.due_on === null ? false : isIsoDay(t.due_on);
    if (t.due_on !== null && !dueValid) addWarning("malformed_due_date", String(t.due_on));
    // THE DUE DATE A TASK IS JUDGED BY is the earlier of the first one the platform saw
    // and the one it carries now (lateness.ts says why, with the measurements). A task
    // whose date was removed after being seen still counts as dated here: the date it
    // had is the date it is judged by. `overdue` keeps its old calendar meaning (due
    // before the capture day, current date) and is stored beside `late`; the board
    // reads `late`.
    const effective = effectiveDueDate(t.first_due_on ?? null, dueValid ? t.due_on : null);
    const dated = effective !== null;
    const overdue = dueValid && (t.due_on as string) < input.asOf;
    const late = isLate(effective, input.asOf);

    let minutes: number | null = null;
    if (t.estimated_minutes !== null && t.estimated_minutes !== undefined) {
      if (!isCountable(t.estimated_minutes)) {
        addWarning("invalid_estimate", `${t.gid}=${String(t.estimated_minutes)}`);
      } else if (!estimatesStamped) {
        // The sweep did not record WHEN it read the estimates, so this number cannot
        // be dated and must not be stored. See SweepMeta.estimates_read_at.
        addWarning("estimates_unstamped_dropped", t.gid);
      } else {
        minutes = toStoredInteger(t.estimated_minutes, `estimated_minutes(${t.gid})`, addWarning);
      }
    }

    const type = normalizeTaskType(t.task_type) ?? UNMAPPED_TASK_TYPE;

    const personTally = perPerson.get(email) ?? newTally();
    perPerson.set(email, personTally);
    countInto(personTally, { dated, overdue, late, type, minutes });

    const key = typeof t.client_key === "string" && t.client_key.trim() !== "" ? t.client_key.trim() : null;
    if (key === null) {
      unattributed.set(email, (unattributed.get(email) ?? 0) + 1);
      continue;
    }
    const byClient = perClient.get(email) ?? new Map<string, Tally>();
    perClient.set(email, byClient);
    const clientTally = byClient.get(key) ?? newTally();
    byClient.set(key, clientTally);
    countInto(clientTally, { dated, overdue, late, type, minutes });
  }

  // Rows: every sheet client of a registry person, plus every client any registry
  // person has live work on.
  const rows: CapacitySnapshotRow[] = [];
  const rowKeys = new Set<string>();

  const emitRow = (email: string, clientKey: string) => {
    const dedupe = `${email}|${clientKey}`;
    if (rowKeys.has(dedupe)) return;
    rowKeys.add(dedupe);

    const person = people.get(email)!;
    const attr = attrs.get(clientKey) ?? null;
    const tally = perClient.get(email)?.get(clientKey) ?? newTally();
    const onSheet = sheetOwner.get(clientKey) === email;
    const rawTier = attr === null ? null : tierRawText(attr);

    rows.push({
      week_start: weekStart,
      person_email: email,
      person_asana_gid: person.asana_gid,
      client_key: clientKey,
      tenant_id: attr?.tenant_id ?? null,
      client_name: attr?.client_name ?? null,
      active_services: attr === null ? null : toStoredInteger(attr.active_services, `active_services(${clientKey})`, addWarning),
      // The column is NOT NULL with a '{}' default, so an absent list stores as the
      // empty array rather than as null. Non-string members are dropped rather than
      // stringified: a text[] element that reads "[object Object]" is worse than a
      // shorter list, because a shorter list disagrees with active_services visibly.
      service_names: Array.isArray(attr?.service_names)
        ? attr.service_names.filter((s): s is string => typeof s === "string" && s.trim() !== "")
        : [],
      properties: attr === null ? null : toStoredInteger(attr.properties, `properties(${clientKey})`, addWarning),
      business_tier: attr === null ? null : normalizeTier(attr.tier),
      business_tier_raw: rawTier,
      business_type: attr?.business_type ?? null,
      on_management_tab: onSheet,
      has_live_asana_work: tally.open > 0,
      open_tasks: tally.open,
      dated_tasks: tally.dated,
      overdue_tasks: tally.overdue,
      late_tasks: tally.late,
      task_type_mix: sortedMix(tally.mix),
      estimated_minutes: estimatesStamped ? tally.estimatedMinutes : null,
      estimated_minutes_tasks: estimatesStamped ? tally.estimatedTasks : null,
      estimates_read_at: estimatesStamped ? estimatesReadAt : null,
      sweep_complete: input.sweep.complete,
      source,
      captured_at: capturedAt,
      // A row this sweep emits IS a row this sweep confirms - unless persistSnapshot
      // refuses to write it, in which case the stored row keeps its older stamp and
      // nothing here has said otherwise. Set in the pure half so that two builds of
      // the same input are byte identical and a backfill states its own stamp.
      last_confirmed_at: capturedAt,
      updated_at: capturedAt,
    });
  };

  for (const [clientKey, owner] of sheetOwner) emitRow(owner, clientKey);
  for (const [email, byClient] of perClient) {
    for (const clientKey of byClient.keys()) emitRow(email, clientKey);
  }

  // Header rows: every person in the registry, whether or not they carried anything.
  const personWeeks: CapacityPersonWeekRow[] = [];
  for (const [email, person] of people) {
    const tally = perPerson.get(email) ?? newTally();
    const myRows = rows.filter((r) => r.person_email === email);
    personWeeks.push({
      week_start: weekStart,
      person_email: email,
      person_name: person.name,
      person_asana_gid: person.asana_gid,
      open_tasks: tally.open,
      dated_tasks: tally.dated,
      overdue_tasks: tally.overdue,
      late_tasks: tally.late,
      unattributed_open_tasks: unattributed.get(email) ?? 0,
      task_type_mix: sortedMix(tally.mix),
      estimated_minutes: estimatesStamped ? tally.estimatedMinutes : null,
      estimated_minutes_tasks: estimatesStamped ? tally.estimatedTasks : null,
      estimates_read_at: estimatesStamped ? estimatesReadAt : null,
      estimates_field_gid: estimatesStamped ? input.sweep.estimates_field_gid : null,
      clients_swept: myRows.length,
      clients_on_management_tab: myRows.filter((r) => r.on_management_tab).length,
      clients_off_management_tab: myRows.filter((r) => !r.on_management_tab).length,
      sweep_complete: input.sweep.complete,
      sweep_projects_seen: input.sweep.projects_seen,
      sweep_projects_total: input.sweep.projects_total,
      source,
      captured_at: capturedAt,
      last_confirmed_at: capturedAt,
      updated_at: capturedAt,
    });
  }

  rows.sort((a, b) => a.person_email.localeCompare(b.person_email) || a.client_key.localeCompare(b.client_key));
  personWeeks.sort((a, b) => a.person_email.localeCompare(b.person_email));

  return { weekStart, asOf: input.asOf, capturedAt, rows, personWeeks, warnings: [...warn.values()] };
}

/**
 * A stored row back into the weight function's input. THIS is what PLAN 8b is for.
 *
 * The day weight changes from a proxy to hours, every week already captured is
 * recomputed through this function in the new unit, and no ceiling loses its history.
 * If this function ever cannot reconstruct a field, the column for it is missing and
 * the history is already broken.
 *
 * `tier` is handed back as the raw cell when we have it, exactly as the sheet held it,
 * because normalizeTier is the thing that decides what a tier is and it must make the
 * same decision on the way out that it made on the way in.
 */
export function toWeightInput(row: CapacitySnapshotRow): ClientWeightInput {
  return {
    client_id: row.client_key,
    active_services: row.active_services,
    properties: row.properties,
    tier: row.business_tier_raw ?? row.business_tier,
    business_type: row.business_type,
    estimated_hours: row.estimated_minutes === null ? null : row.estimated_minutes / 60,
    on_management_tab: row.on_management_tab,
    has_live_asana_work: row.has_live_asana_work,
  };
}

// ── the thin persistence layer ────────────────────────────────────────────────────

/**
 * The minimum surface of a supabase-js client this file uses. Declared structurally so
 * the pure half stays testable with a fake and no environment, and so nothing here
 * depends on the generated Database type (these tables are not in it until somebody
 * regenerates it, which is exactly the kind of step that does not happen).
 */
export type SnapshotFilter = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> & {
  eq(column: string, value: unknown): SnapshotFilter;
};
/**
 * THERE IS NO `delete()` ON THIS TYPE AND THERE MUST NEVER BE ONE.
 *
 * This is the no-deletion rule in the type system rather than in a comment. The
 * previous version of this file declared `delete(): SnapshotFilter` here and called it
 * required "and that is the point", so that a database fake omitting it would stop
 * compiling. The point was wrong. Deleting from capacity_client_weeks destroyed three
 * weeks of real history in three separate measured ways, all of them from ordinary
 * events, and a stale row was the safe direction the whole time (PLAN 8c: err toward
 * showing more load, never less).
 *
 * Removing the method from the type is what makes the defect impossible instead of
 * guarded: `db.from(SNAPSHOT_TABLE).delete()` does not typecheck in this module, so no
 * future edit can reintroduce a retraction without first reintroducing this line and
 * arguing with this paragraph. The runtime half of the proof is in
 * scripts/capacity-snapshot-proof.ts, whose fake still OFFERS delete() and asserts it
 * is never called.
 */
export type SnapshotTable = {
  select(columns: string): SnapshotFilter;
  upsert(
    values: Record<string, unknown>[],
    options?: { onConflict?: string },
  ): PromiseLike<{ error: { message: string } | null }>;
};
export type SnapshotDb = { from(table: string): SnapshotTable };

/**
 * The columns that make a client row worth anything: every weight input plus the two
 * identity fields. Named once, used by carriesAttributes against BOTH a row this build
 * produced and a row already stored, so the two readings cannot drift.
 *
 * service_names is handled separately below because empty and absent are the same fact
 * for this question and `[]` is not null.
 */
export const CLIENT_ATTRIBUTE_COLUMNS = [
  "tenant_id",
  "client_name",
  "active_services",
  "properties",
  "business_tier",
  "business_tier_raw",
  "business_type",
] as const;

/**
 * Does this row carry anything about the client, or only its key?
 *
 * A CLIENT KEY CAN COME BACK STRIPPED RATHER THAN MISSING, and that is the failure this
 * predicate exists for. loadCapacityInputs skips any tenant whose account_manager does
 * not resolve through the registry - it warns and carries on, and the sweep still
 * reports complete - so the client vanishes from the attribute map while its Asana
 * tasks keep emitting the same client_key from the task side. buildSnapshot then emits
 * a row with the key and nothing else: client_name null, tenant_id null, every weight
 * input null, service_names empty, on_management_tab false because the sheet no longer
 * names an owner.
 *
 * Upserted, that row overwrites a good stored row in place and takes one measured
 * client from 5.65 weight to 1.00 with no error, no warning and no retraction. It also
 * converts a row the freeze guard protects (on the management tab) into one it does not
 * (off it), which is how the guard got bypassed by the very event it was built for.
 *
 * So: A WRITE WITHOUT ATTRIBUTES IS NOT A CONFIRMATION. persistSnapshot refuses to let
 * one overwrite a stored row that has them, and the stored row keeps its previous
 * last_confirmed_at and renders stale. A row with no attributes over NOTHING stored is
 * still written, because a client with live Asana work carries load even when nobody
 * can say anything else about it (PLAN 8c), and writing it can only make the week
 * bigger.
 */
export function carriesAttributes(row: Record<string, unknown>): boolean {
  for (const column of CLIENT_ATTRIBUTE_COLUMNS) {
    const v = row[column];
    if (v !== null && v !== undefined) return true;
  }
  return Array.isArray(row.service_names) && row.service_names.length > 0;
}

export type PersistResult = {
  weekStart: string;
  rowsAttempted: number;
  rowsWritten: number;
  /**
   * Rows this sweep was not entitled to write, per person and never per row: this sweep
   * is INCOMPLETE and a complete reading of her week is already stored, or this complete
   * sweep emitted no client rows for her at all while the week holds some.
   */
  rowsPreserved: number;
  /**
   * Rows withheld because they came back with a key and NO attributes, over a stored row
   * that has them. A write without attributes is not a confirmation and must not
   * overwrite good stored values: see carriesAttributes. Also counts rows withheld
   * because the stored week could not be read at all, since an unreadable week cannot
   * prove the write is safe.
   *
   * NON-ZERO IS A LOADER FAILURE, essentially always, and it is the one this project has
   * measured in production: a retyped name in tenants.account_manager. The cron stamps
   * the run 'partial' on it.
   */
  rowsAttributeless: number;
  personWeeksAttempted: number;
  personWeeksWritten: number;
  /** Headers withheld: the same per-person rules, plus a header whose client rows did
   *  not land, which would otherwise manufacture a header/rows split. */
  personWeeksPreserved: number;
  /**
   * Stored client rows of this week, belonging to somebody this sweep re-read, that this
   * sweep did NOT re-confirm. NOTHING IS DELETED - they keep their values and their older
   * last_confirmed_at, and read.ts renders them stale. This is the size of that set.
   *
   * Ordinary causes: a client moved to another manager (the reader resolves that one by
   * supersession), an off-sheet board's tasks all got closed, a board dropped out of the
   * sweep's listing. Alarming causes: the client loader lost a tenant. The two are not
   * distinguishable here, which is exactly why the row is kept rather than deleted.
   *
   * `null` when the stored week could not be read, because then the number is unknown
   * rather than zero.
   */
  rowsUnconfirmed: number | null;
  errors: string[];
};

const SNAPSHOT_TABLE = "capacity_client_weeks";
const PERSON_WEEK_TABLE = "capacity_person_weeks";
const CHUNK = 500;

/**
 * One client row as the week already holds it, in the fields the guards need.
 *
 * `hasAttributes` rather than `on_management_tab`: the flag the old guards keyed on is
 * itself one of the things a stripped client key destroys, so a guard reading it was
 * reading the damage.
 */
type StoredRow = {
  person_email: string;
  client_key: string;
  sweep_complete: boolean;
  hasAttributes: boolean;
};

/** Everything readStored needs, and nothing else. Named so the select cannot drift. */
const STORED_COLUMNS = ["person_email", "client_key", "sweep_complete", "service_names", ...CLIENT_ATTRIBUTE_COLUMNS].join(
  ", ",
);

async function chunkUpsert(
  db: SnapshotDb,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
  errors: string[],
): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const { error } = await db.from(table).upsert(slice, { onConflict });
    if (error) errors.push(`${table} upsert [${i}..${i + slice.length}): ${error.message}`);
    else written += slice.length;
  }
  return written;
}

/**
 * Write one built week. Idempotent: re-running the same week upserts on
 * (week_start, person_email, client_key).
 *
 * ══════════════════════════════════════════════════════════════════════════════════
 * NOTHING IS EVER DELETED FROM capacity_client_weeks OR capacity_person_weeks.
 * ══════════════════════════════════════════════════════════════════════════════════
 *
 * This function used to RETRACT: a complete sweep deleted stored client rows it no
 * longer emitted for a person it had just re-read, so that a client moving between
 * managers mid-week did not end up counted under both of them. Deleting was the wrong
 * half of that trade and the decision is settled. A stale row OVERSTATES load, which
 * PLAN 8c calls the safe direction in those words. A deleted row UNDERSTATES it, which
 * 8c forbids, and it understates it permanently: nothing re-reads a past week and PLAN
 * 4f's calibration reads these two tables and nothing else. Tidiness was bought with
 * safety.
 *
 * Three measured losses, each from an ordinary event, each with rowsRetracted counted
 * and errors empty and the ledger reading 'succeeded':
 *
 *   - One retyped name in tenants.account_manager. loadCapacityInputs skips a tenant
 *     whose manager string does not resolve through the registry, warns, and carries on
 *     with complete: true. PLAN 7a counts six wrong values already sitting in that
 *     column in production.
 *   - An Asana board that stopped being listed. The sweep tolerates a handful of
 *     vanished boards without truncating - its own text says "a board the sweep cannot
 *     see is not a board without work" - and the retraction read that as the board's
 *     work being finished. capacity_tasks pruning consults sweptProjectGids for exactly
 *     this reason; the retraction did not, so the same event kept the tasks in the
 *     30-minute mirror and deleted them from the permanent history.
 *   - A stripped client key, which nulled a stored row in place and flipped
 *     on_management_tab true -> false, converting a row the freeze protected into one it
 *     deleted on the next sweep.
 *
 * WHAT REPLACES IT IS STALENESS. A row this sweep re-writes gets a fresh
 * last_confirmed_at. A row it no longer emits keeps its values and its old stamp and is
 * simply not re-confirmed. read.ts renders an unconfirmed row as stale rather than as
 * current, and resolves the double count retraction existed to prevent on the READ side:
 * when one week holds one client under two people, the newer stamp is the current
 * assignment and the older row is reported as superseded. That is a decision the reader
 * can revisit every time the page loads, which is the whole difference - a delete is a
 * decision taken once, at 3am, on incomplete information, for ever.
 *
 * SO WHAT IS LEFT HERE IS ONLY ABOUT WHETHER A GIVEN ROW MAY OVERWRITE THE STORED ONE.
 * Four rules, and every one of them is a refusal to write rather than a licence to
 * delete:
 *
 *  1. AN INCOMPLETE SWEEP NEVER TOUCHES A PERSON-WEEK A COMPLETE SWEEP ALREADY STORED.
 *     PLAN 8a: a partial read must never render as a healthy team, and in the history it
 *     is worse than on the page, because the page recovers in thirty minutes and a
 *     clobbered week never does.
 *
 *     THE UNIT IS THE PERSON-WEEK, NOT THE ROW. Preserving per (person, client) looks
 *     equivalent and is not: a client key that is NEW in the truncated sweep matches no
 *     stored key, so it would be written with sweep_complete=false while her header -
 *     preserved per person - keeps saying true. That single week then holds three wrong
 *     readings at once: a header claiming a sweep finished over data from one that did
 *     not, clients_swept disagreeing with the rows it counts, and a header open_tasks
 *     that no longer reconciles with its client rows, which is the exact discrepancy the
 *     person table exists to reveal. band.ts consumes the header verbatim once
 *     calibration returns.
 *
 *     A person counts as already completely observed if EITHER a complete header OR any
 *     complete client row is stored for her this week; both pre-reads feed one set of
 *     emails, which also survives a half-written week where the client rows landed and
 *     the header did not. If the pre-read FAILS the decision is asymmetric on purpose: a
 *     complete sweep writes anyway, because complete data is always safe to store, and
 *     an incomplete sweep refuses, because it cannot tell what it is about to overwrite.
 *
 *  2. A WRITE WITHOUT ATTRIBUTES IS NOT A CONFIRMATION. A row carrying a client key and
 *     nothing else does not overwrite a stored row that carries attributes. See
 *     carriesAttributes for the failure this is, in numbers. The stored row keeps its
 *     values and its stamp and goes stale, which is visible; the alternative was 82% of
 *     one manager's load on that client deleted in place with errors empty.
 *
 *  3. A COMPLETE SWEEP THAT EMITTED NO CLIENT ROWS AT ALL, into a week that holds some,
 *     writes NOTHING - headers included. "The whole company has no clients" is a loader
 *     failure long before it is an observation, and zeroed headers over last sweep's
 *     client rows manufacture the header/rows disagreement by hand. THE SAME RULE PER
 *     PERSON: a complete sweep that emitted no client rows for one manager, into a week
 *     that holds some for her, leaves her week entirely alone. "Nicole has no clients" is
 *     the same failure one row further down, and it is the shape a whole book takes when
 *     her name stops resolving.
 *
 *     Note what these two guards are NOT any more. They used to protect against deletion.
 *     Nothing deletes now, so they protect against one thing only: RECORDING A FICTION in
 *     the header. clients_swept exists to separate "zero clients, observed" from "never
 *     swept", and writing zero over a week that holds forty rows is the first of those
 *     two sentences being false for ever.
 *
 *  4. A HEADER IS NOT WRITTEN WHEN ITS CLIENT ROWS DID NOT LAND. The client-row upsert
 *     runs first and can be rejected on its own - PGRST204 for a column PostgREST does
 *     not know is the half-pasted-migration case this project is actually in - and the
 *     header write used to run unconditionally afterwards. Measured: a week holding
 *     clients A and B from a clean sweep, a next sweep that gains client C and whose
 *     client upsert is rejected, and a stored state of clients_swept=3 stamped 14:30
 *     sitting over two client rows captured at 09:00. That is the header/rows split this
 *     function's own rules exist to prevent, manufactured by the function itself.
 *
 * THE UNACCOUNTED-SHRINK FREEZE IS GONE, and it is worth saying why rather than leaving
 * its absence to be read as an oversight. It withheld a person's ENTIRE write - every
 * fresh observation of every other client she carries, plus her header - whenever one
 * stored client of hers went missing with no reassignment and no finished Asana work to
 * explain it. Its whole purpose was to decide when deleting was safe. With nothing to
 * delete, all it does is trade a stale row for a stale WEEK, and the reader now shows
 * the stale row for what it is. Deleting the mechanism is the fix; guarding it harder
 * was the mistake that produced the fixed-point loop it needed.
 *
 * The pre-read is a read-then-write and therefore racy in principle. In practice one
 * cron writes these tables every thirty minutes; if a second writer is ever added, this
 * needs to become a conditional upsert in SQL.
 */
export async function persistSnapshot(built: BuiltSnapshot, opts?: { db?: SnapshotDb }): Promise<PersistResult> {
  const db = opts?.db ?? (await defaultDb());
  const errors: string[] = [];

  const result: PersistResult = {
    weekStart: built.weekStart,
    rowsAttempted: built.rows.length,
    rowsWritten: 0,
    rowsPreserved: 0,
    rowsAttributeless: 0,
    personWeeksAttempted: built.personWeeks.length,
    personWeeksWritten: 0,
    personWeeksPreserved: 0,
    rowsUnconfirmed: null,
    errors,
  };

  const anyIncomplete =
    built.rows.some((r) => !r.sweep_complete) || built.personWeeks.some((p) => !p.sweep_complete);
  const sweptEveryone = !anyIncomplete && built.personWeeks.length > 0;

  /**
   * ONE read of the week's stored client rows, serving every rule above, taken BEFORE
   * anything is written because writing first and only then declining leaves the worst
   * of both: a fresh header over last sweep's rows.
   *
   * Unlike the version this replaces, it runs on EVERY sweep rather than only on a
   * complete one. Rule 2 applies to an incomplete sweep too: a truncated run that
   * reaches a person with no complete reading stored is entitled to write her, and it
   * must still not write a stripped row over a good one.
   */
  const stored: StoredRow[] = [];
  let storedReadError: string | null = null;
  {
    const res = await db.from(SNAPSHOT_TABLE).select(STORED_COLUMNS).eq("week_start", built.weekStart);
    if (res.error) {
      storedReadError = res.error.message;
    } else {
      for (const raw of res.data ?? []) {
        const r = raw as Record<string, unknown>;
        if (typeof r.person_email !== "string" || typeof r.client_key !== "string") continue;
        stored.push({
          person_email: r.person_email,
          client_key: r.client_key,
          sweep_complete: r.sweep_complete === true,
          hasAttributes: carriesAttributes(r),
        });
      }
    }
  }

  const storedByPair = new Map<string, StoredRow>();
  const storedPerPerson = new Map<string, number>();
  for (const s of stored) {
    storedByPair.set(`${s.person_email}|${s.client_key}`, s);
    storedPerPerson.set(s.person_email, (storedPerPerson.get(s.person_email) ?? 0) + 1);
  }

  // ── RULE 1: an incomplete sweep may not edit a complete reading ──────────────────
  //
  // ONE set of emails, fed by BOTH pre-reads: a person whose header says complete and a
  // person who has even one complete client row are the same case.
  const completelyObserved = new Set<string>();
  let preReadFailed = false;

  if (anyIncomplete) {
    if (storedReadError !== null) {
      preReadFailed = true;
      errors.push(`${SNAPSHOT_TABLE} pre-read: ${storedReadError}`);
    } else {
      for (const s of stored) if (s.sweep_complete) completelyObserved.add(s.person_email);
    }

    const existingWeeks = await db
      .from(PERSON_WEEK_TABLE)
      .select("person_email, sweep_complete")
      .eq("week_start", built.weekStart);
    if (existingWeeks.error) {
      preReadFailed = true;
      errors.push(`${PERSON_WEEK_TABLE} pre-read: ${existingWeeks.error.message}`);
    } else {
      for (const raw of existingWeeks.data ?? []) {
        const p = raw as { person_email?: unknown; sweep_complete?: unknown };
        if (p.sweep_complete === true) completelyObserved.add(String(p.person_email));
      }
    }
  }

  // ── RULE 3: the wipe guards, whole sweep and then per person ─────────────────────
  //
  // `frozen` holds a person whose stored week this sweep is not entitled to edit at all.
  const frozen = new Set<string>();
  const observed = new Set(built.personWeeks.map((p) => p.person_email));

  if (sweptEveryone && built.rows.length === 0) {
    if (storedReadError !== null) {
      // Cannot see the week, so cannot know whether this is a wipe. Refuse and report:
      // the asymmetry is the same one rule 1 uses, in the same direction. This one DOES
      // go into errors, because nothing is written either way, so the header gate in
      // rule 4 has nothing left to block.
      errors.push(`${SNAPSHOT_TABLE} wipe-guard read: ${storedReadError}`);
      result.personWeeksPreserved = built.personWeeks.length;
      return result;
    }
    const atRisk = stored.filter((s) => observed.has(s.person_email));
    if (atRisk.length > 0) {
      result.rowsUnconfirmed = atRisk.length;
      result.personWeeksPreserved = built.personWeeks.length;
      console.warn(
        `[capacity-snapshot] week ${built.weekStart}: a COMPLETE sweep emitted no client rows at all while the ` +
          `week holds ${atRisk.length}. Nothing was written: this is a client-loader failure until somebody ` +
          `proves otherwise. The ${atRisk.length} stored row(s) stand unconfirmed and read as stale.`,
      );
      return result;
    }
  }

  if (sweptEveryone && built.rows.length > 0) {
    const emittedPerPerson = new Map<string, number>();
    for (const r of built.rows) emittedPerPerson.set(r.person_email, (emittedPerPerson.get(r.person_email) ?? 0) + 1);
    for (const email of observed) {
      if ((emittedPerPerson.get(email) ?? 0) > 0) continue;
      // An unreadable week cannot prove her book is empty, and "she has no clients" is a
      // loader failure long before it is an observation. Same asymmetry as
      // attributeStripped: an unknown resolves toward leaving the stored week alone,
      // because writing clients_swept=0 over a book nobody could read records a fiction
      // that no later sweep re-reads.
      const held = storedReadError !== null ? -1 : storedPerPerson.get(email) ?? 0;
      if (held === 0) continue;
      frozen.add(email);
      console.warn(
        `[capacity-snapshot] week ${built.weekStart}: a COMPLETE sweep emitted no client rows for ${email} while ` +
          `the week holds ${held === -1 ? "an unknown number of" : held}. Her week was left exactly as it was, ` +
          `header included: this is a client-loader ` +
          `failure until somebody proves otherwise.`,
      );
    }
  }

  /**
   * The one decision, asked once per person and answered identically for her header and
   * for every one of her client rows. Anything else lets a week hold two provenances.
   */
  const withhold = (personEmail: string, sweepComplete: boolean): boolean => {
    if (frozen.has(personEmail)) return true;
    if (sweepComplete) return false;
    if (preReadFailed) return true;
    return completelyObserved.has(personEmail);
  };

  /**
   * RULE 2. True when this row would overwrite a stored row that knows more than it does.
   *
   * An unreadable week counts as unsafe: it cannot prove the write harmless, and the
   * costs are not symmetric. Withholding a genuinely new attribute-less row loses one
   * base-weight client for thirty minutes and it comes back on the next sweep; writing a
   * stripped row over a stored one nulls every weight input permanently.
   */
  const attributeStripped = (r: CapacitySnapshotRow): boolean => {
    if (carriesAttributes(r as unknown as Record<string, unknown>)) return false;
    if (storedReadError !== null) return true;
    return storedByPair.get(`${r.person_email}|${r.client_key}`)?.hasAttributes === true;
  };

  const strippedKeys: string[] = [];
  const rowsToWrite = built.rows.filter((r) => {
    if (withhold(r.person_email, r.sweep_complete)) {
      result.rowsPreserved += 1;
      return false;
    }
    if (attributeStripped(r)) {
      result.rowsAttributeless += 1;
      strippedKeys.push(`${r.person_email}/${r.client_key}`);
      return false;
    }
    return true;
  });

  if (strippedKeys.length > 0) {
    console.warn(
      `[capacity-snapshot] week ${built.weekStart}: ${strippedKeys.length} client row(s) came back with a key and ` +
        `no attributes over a stored row that has them, so they were NOT written and the stored rows keep their ` +
        `values and read as stale (${strippedKeys.join(", ")}). ` +
        (storedReadError === null
          ? `A client key that is still emitted but whose attributes have gone is a client-loader failure: check ` +
            `tenants.account_manager resolves through the registry.`
          : `The stored week could not be read (${storedReadError}), so no row without attributes was trusted.`),
    );
  }

  const weeksToWrite = built.personWeeks.filter((p) => {
    if (withhold(p.person_email, p.sweep_complete)) {
      result.personWeeksPreserved += 1;
      return false;
    }
    return true;
  });

  if (rowsToWrite.length > 0) {
    result.rowsWritten = await chunkUpsert(
      db,
      SNAPSHOT_TABLE,
      rowsToWrite as unknown as Record<string, unknown>[],
      "week_start,person_email,client_key",
      errors,
    );
  }

  // ── RULE 4: the header follows its rows, or it does not go at all ────────────────
  //
  // Symmetric with the gate the retraction used to sit behind, and for the same reason
  // that gate existed: a header stamped by this sweep over client rows from the last one
  // is three wrong readings at once, and band.ts consumes the header verbatim.
  //
  // Every error that can be in `errors` by this point either comes from the client-row
  // upsert immediately above, or is a pre-read failure that has already emptied
  // weeksToWrite through withhold(). The stored-read failure is deliberately NOT in
  // here: it is reported through rowsAttributeless and the log, because blocking every
  // header on it would leave a first-ever write with client rows and no headers at all,
  // and latestWeekStart() reads the header table - the page would say "awaiting the
  // first sweep" while rows piled up underneath it, which is the failure CAPACITY_
  // SCHEMA.md opens with.
  if (weeksToWrite.length > 0) {
    if (errors.length === 0) {
      result.personWeeksWritten = await chunkUpsert(
        db,
        PERSON_WEEK_TABLE,
        weeksToWrite as unknown as Record<string, unknown>[],
        "week_start,person_email",
        errors,
      );
    } else {
      result.personWeeksPreserved += weeksToWrite.length;
      console.warn(
        `[capacity-snapshot] week ${built.weekStart}: the client rows did not land, so ${weeksToWrite.length} ` +
          `person-week header(s) were withheld rather than written over rows from an older sweep.`,
      );
    }
  }

  // ── WHAT THIS SWEEP DID NOT CONFIRM ──────────────────────────────────────────────
  //
  // The number that replaces rowsRetracted, and the one thing the old counters never
  // did: it reaches the cron log line and the sweep ledger. Counted over the people this
  // sweep re-read, including a frozen one, because her whole week stands unconfirmed.
  if (storedReadError === null && result.rowsUnconfirmed === null) {
    const confirmed = new Set(rowsToWrite.map((r) => `${r.person_email}|${r.client_key}`));
    result.rowsUnconfirmed = stored.filter(
      (s) => observed.has(s.person_email) && !confirmed.has(`${s.person_email}|${s.client_key}`),
    ).length;
  }

  return result;
}

/**
 * The untyped service-role client, loaded lazily so that importing this module for its
 * pure half never touches the environment. getOpsDb is the right client here: these
 * tables are not in the generated Database type, and the typed client would reject
 * every call until somebody regenerates it.
 */
async function defaultDb(): Promise<SnapshotDb> {
  const mod = await import("../supabase/ops-service");
  return mod.getOpsDb() as unknown as SnapshotDb;
}
