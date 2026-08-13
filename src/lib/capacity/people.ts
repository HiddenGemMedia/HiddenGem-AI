// The email-keyed staff registry, and the only sanctioned way to turn an Asana
// gid or a CRM-sheet name into a person. PLAN section 7: join people by
// identity, never by name.
//
// The failure this file exists to prevent, stated once: Asana calls her Ananya
// Arora, our client records call her Anna. A name join produced two rows that
// both looked plausible and were both wrong. So there is no fuzzy matcher here
// and there must never be one. A lookup either finds an exact registered
// identity or it returns an Unresolved value that the caller has to handle.
// There is no third outcome and no silent default.
//
// Relative import, not the "@/" alias, deliberately: anything under
// netlify/functions/ is bundled by esbuild with no alias config, so an aliased
// import in a module a cron reaches breaks that cron silently at runtime. The
// Asana sweep is going to reach this file.
import { getOpsDb } from "../supabase/ops-service";

/** A registered member of staff. One row of capacity_people. */
export type CapacityPerson = {
  /** Lowercased. The identity, and the only key anything joins on. */
  email: string;
  displayName: string;
  /** Asana user gid as a STRING. Asana gids exceed 2^53; never parse to number. */
  asanaGid: string | null;
  /** Normalized (lowercase, whitespace-collapsed) CRM-sheet spellings. */
  sheetAliases: string[];
  /** Override lane, normally empty. See resolveTitle for the precedence. */
  roleTitle: string | null;
  /** Still with the company. Inactive people still resolve; they just leave the board. */
  active: boolean;
  /** Appears on the client-capacity board (PLAN 7 keeps engineering and management off it). */
  onCapacityBoard: boolean;
};

/**
 * Why a lookup did not produce a person. Every one of these is a thing a human
 * has to act on, which is why they are distinct values and not a single null.
 *
 *  unknown_asana_gid  - a task is assigned to somebody who is not registered.
 *                       Usually a new hire. Add them at /admin/capacity-people.
 *  unknown_email      - a logged-in address with no registry row. On /capacity/me
 *                       this is the difference between "you have no clients this
 *                       week" and "we do not know who you are", and those must
 *                       not render as the same empty page.
 *  unknown_sheet_name - a name in the sheet that no registry row claims. Either
 *                       a new hire, or a client-side contact who correctly does
 *                       not belong to us (PLAN 7a counts six of those sitting in
 *                       the Marketing Assistant column). Deciding which is a
 *                       human's job.
 *  ambiguous_sheet_name - two or more rows claim the same alias. The registry is
 *                       broken and must be repaired; picking either one would be
 *                       the exact guess this module refuses to make.
 *  blank_query        - the caller passed an empty cell. Not an error, but not a
 *                       person either.
 */
export type UnresolvedReason =
  | "unknown_asana_gid"
  | "unknown_email"
  | "unknown_sheet_name"
  | "ambiguous_sheet_name"
  | "blank_query";

export type PersonLookup =
  | { status: "resolved"; person: CapacityPerson }
  | {
      status: "unresolved";
      reason: UnresolvedReason;
      /** Exactly what was looked up, so the UI can name it rather than say "someone". */
      query: string;
      /** Emails of the colliding rows. Only ever set for ambiguous_sheet_name. */
      candidates?: string[];
    };

/** Narrowing helper, so call sites read as prose. */
export function isResolved(
  lookup: PersonLookup
): lookup is { status: "resolved"; person: CapacityPerson } {
  return lookup.status === "resolved";
}

/**
 * The two titles PLAN 7a hardcodes, keyed by email like everything else here.
 *
 * They are hardcoded because neither Dustin nor Gillian carries clients, so
 * neither appears in the CRM sheet, so the sheet can never supply their title.
 * They are ALSO seeded into capacity_people by migration 00086. Holding them in
 * both places is deliberate and cheap: it means "Dustin, CEO" cannot be blanked
 * by an accidental edit on the admin screen, and it means the pair still render
 * correctly against an unmigrated database. Code wins over the column, so the
 * two sources cannot disagree on screen.
 */
export const HARDCODED_TITLES: ReadonlyMap<string, string> = new Map([
  ["dustin@hiddengem.media", "CEO"],
  ["gillian@hiddengem.media", "Operations Manager"],
]);

/**
 * The one normalizer, used on every write and every read.
 *
 * Lowercase, trim, collapse internal runs of whitespace. That is the whole of
 * it. It is case and spacing insensitive and nothing else: it does not strip
 * punctuation, split on words, compare first names or measure edit distance,
 * because every one of those turns a miss into a plausible wrong answer.
 * "Anna" matches the registered alias "anna"; it does not match "Ananya".
 */
export function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Emails are identities, so they are normalized the same way every time. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

type Row = {
  email: string;
  display_name: string;
  asana_gid: string | null;
  sheet_aliases: string[] | null;
  role_title: string | null;
  active: boolean;
  on_capacity_board: boolean;
};

function toPerson(row: Row): CapacityPerson {
  return {
    email: normalizeEmail(String(row.email)),
    displayName: String(row.display_name),
    // Coerced to string on the way out as well as in: a gid that has been
    // through a JSON round trip as a number is already corrupt, and a silently
    // corrupt gid joins to nothing while looking perfectly well formed.
    asanaGid: row.asana_gid == null ? null : String(row.asana_gid),
    sheetAliases: (row.sheet_aliases ?? []).map((a) => normalizeName(String(a))).filter(Boolean),
    roleTitle: row.role_title?.trim() ? row.role_title.trim() : null,
    active: row.active !== false,
    onCapacityBoard: row.on_capacity_board === true,
  };
}

/**
 * Every row, newest read, no cache.
 *
 * THROWS on a failed read rather than answering []. This is the same rule
 * src/lib/chat-access.ts had to learn the hard way, and it bites harder here.
 * An empty registry is not a neutral value on a capacity board: it means every
 * Asana assignee and every sheet name is unresolved, so a swallowed error
 * renders as "nobody here works for us" - a whole screen of confident, wrong,
 * unremarkable-looking output. An unreadable registry is unknown, never empty.
 * Callers that must degrade rather than fail should catch this and say so on
 * screen in words.
 */
export async function listCapacityPeople(): Promise<CapacityPerson[]> {
  const { data, error } = await getOpsDb()
    .from("capacity_people")
    .select("email, display_name, asana_gid, sheet_aliases, role_title, active, on_capacity_board")
    .order("display_name", { ascending: true });
  if (error) throw new Error(`Could not read capacity_people: ${error.message}`);
  return ((data ?? []) as Row[]).map(toPerson);
}

/**
 * A resolver built once over a snapshot of the registry, then queried many
 * times with no further database traffic.
 *
 * Shaped this way because the Asana sweep resolves an assignee per task across
 * thousands of tasks. A per-lookup query would be thousands of round trips and,
 * worse, would let the registry change underneath a single sweep so that the
 * same person resolved differently in two halves of one snapshot.
 */
export type PeopleResolver = {
  /** Every registered person, as loaded. */
  all: CapacityPerson[];
  /** Registered, active, and on the client-capacity board (PLAN 7). */
  board: CapacityPerson[];
  byEmail(email: string): PersonLookup;
  byAsanaGid(gid: string | number | null | undefined): PersonLookup;
  bySheetName(name: string | null | undefined): PersonLookup;
  /**
   * The title to show beside a name, given what the CRM sheet said about them.
   * Precedence: hardcoded (Dustin, Gillian) > the row's override > the sheet >
   * blank. Pass null when the sheet has nothing.
   *
   * The gate direction matters and is the whole reason the registry sits in
   * front of the sheet rather than behind it: this function is a method on a
   * resolved PERSON, so a sheet name that never resolved never reaches it.
   * That is what stops the six client-side contacts in the sheet's Marketing
   * Assistant column - John & Cissy Williams, Kristin Ehrgott, Jandy Salguero,
   * Sheila Westray, Steve Glenn, Catherine - from being labelled as our staff.
   */
  titleFor(person: CapacityPerson, sheetTitle?: string | null): string;
  /**
   * Aliases claimed by more than one row. Empty is the healthy state. The admin
   * screen refuses writes that would create one, so a non-empty list here means
   * the table was edited outside the app.
   */
  aliasCollisions: { alias: string; emails: string[] }[];
};

export function buildPeopleResolver(people: CapacityPerson[]): PeopleResolver {
  const byEmail = new Map<string, CapacityPerson>();
  const byGid = new Map<string, CapacityPerson>();
  // alias -> every person claiming it, so a collision is detectable instead of
  // being resolved by whichever row happened to be inserted last.
  const byAlias = new Map<string, CapacityPerson[]>();

  const claim = (alias: string, person: CapacityPerson) => {
    const key = normalizeName(alias);
    if (!key) return;
    const bucket = byAlias.get(key);
    if (bucket) {
      if (!bucket.some((p) => p.email === person.email)) bucket.push(person);
    } else {
      byAlias.set(key, [person]);
    }
  };

  for (const person of people) {
    byEmail.set(person.email, person);
    if (person.asanaGid) byGid.set(person.asanaGid, person);
    // The display name is an implicit alias, so the ordinary case needs no hand
    // entry at all. This is an exact full-name match against a curated row, not
    // a name-based join across systems: "Nicole" does not match "Nicole Araya",
    // and a sheet that writes first names only will resolve nobody until the
    // aliases are entered. That is the intended, visible, correct behaviour.
    claim(person.displayName, person);
    for (const alias of person.sheetAliases) claim(alias, person);
  }

  const aliasCollisions = [...byAlias.entries()]
    .filter(([, bucket]) => bucket.length > 1)
    .map(([alias, bucket]) => ({ alias, emails: bucket.map((p) => p.email).sort() }));

  return {
    all: people,
    board: people.filter((p) => p.onCapacityBoard && p.active),

    byEmail(email) {
      const query = String(email ?? "");
      const key = normalizeEmail(query);
      if (!key) return { status: "unresolved", reason: "blank_query", query };
      const person = byEmail.get(key);
      return person
        ? { status: "resolved", person }
        : { status: "unresolved", reason: "unknown_email", query };
    },

    byAsanaGid(gid) {
      // Accepts a number so a caller who already lost precision is not silently
      // rewarded, but note that String(1210381119159015) is exact only because
      // this gid is below 2^53. Pass the string Asana gave you.
      const query = gid == null ? "" : String(gid);
      if (!query.trim()) return { status: "unresolved", reason: "blank_query", query };
      const person = byGid.get(query.trim());
      return person
        ? { status: "resolved", person }
        : { status: "unresolved", reason: "unknown_asana_gid", query };
    },

    bySheetName(name) {
      const query = String(name ?? "");
      const key = normalizeName(query);
      if (!key) return { status: "unresolved", reason: "blank_query", query };
      const bucket = byAlias.get(key);
      if (!bucket || bucket.length === 0) {
        return { status: "unresolved", reason: "unknown_sheet_name", query };
      }
      if (bucket.length > 1) {
        // Two rows claim this spelling. Refuse rather than pick.
        return {
          status: "unresolved",
          reason: "ambiguous_sheet_name",
          query,
          candidates: bucket.map((p) => p.email).sort(),
        };
      }
      return { status: "resolved", person: bucket[0] };
    },

    titleFor(person, sheetTitle) {
      const hardcoded = HARDCODED_TITLES.get(person.email);
      if (hardcoded) return hardcoded;
      if (person.roleTitle) return person.roleTitle;
      const fromSheet = sheetTitle?.trim();
      if (fromSheet) return fromSheet;
      // Blank, never guessed (PLAN 7a). Leshan and Pooja land here and that is
      // the correct output, not a gap to be filled.
      return "";
    },

    aliasCollisions,
  };
}

/** Load the registry and build a resolver over it. Throws if the read fails. */
export async function getPeopleResolver(): Promise<PeopleResolver> {
  return buildPeopleResolver(await listCapacityPeople());
}

/**
 * Collects the misses a sweep hit, so they can be shown rather than dropped.
 *
 * "Unresolved must be visible, not silent" is the requirement, and a per-row
 * unresolved value only satisfies it if something accumulates the rows. Pass
 * every lookup through record(), then render summary() somewhere a human
 * looks. Deduplicated and counted, because one new hire produces sixty
 * unresolved tasks and sixty identical warnings is how a real one gets ignored.
 */
export type UnresolvedTally = {
  /**
   * `times` records one miss that is already known to have happened n times -
   * an assignee row that says "sixty open tasks" is sixty misses, not one, and
   * counting it as one would report the new hire as a smaller problem than the
   * person with two stray tasks. Defaults to 1. Anything below 1 records
   * nothing, so an empty aggregate cannot inflate the count.
   */
  record(lookup: PersonLookup, context?: string, times?: number): void;
  /** One entry per distinct miss, most frequent first. */
  summary(): UnresolvedSummary[];
  /** Total misses recorded, including duplicates. */
  total(): number;
};

/** One distinct miss, with how many times it happened. */
export type UnresolvedSummary = {
  reason: UnresolvedReason;
  query: string;
  count: number;
  contexts: string[];
};

export function createUnresolvedTally(): UnresolvedTally {
  const seen = new Map<
    string,
    { reason: UnresolvedReason; query: string; count: number; contexts: Set<string> }
  >();
  let total = 0;

  return {
    record(lookup, context, times = 1) {
      if (lookup.status !== "unresolved") return;
      // A blank cell is an empty field, not an unknown person, and counting it
      // as a miss would bury the real ones under routine noise.
      if (lookup.reason === "blank_query") return;
      const n = Math.floor(times);
      if (!Number.isFinite(n) || n < 1) return;
      total += n;
      const key = `${lookup.reason}::${normalizeName(lookup.query)}`;
      const entry = seen.get(key);
      if (entry) {
        entry.count += n;
        // Capped: the point is to name the miss, not to list every task.
        if (context && entry.contexts.size < 5) entry.contexts.add(context);
      } else {
        seen.set(key, {
          reason: lookup.reason,
          query: lookup.query,
          count: n,
          contexts: new Set(context ? [context] : []),
        });
      }
    },
    summary() {
      return [...seen.values()]
        .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query))
        .map(({ reason, query, count, contexts }) => ({
          reason,
          query,
          count,
          contexts: [...contexts],
        }));
    },
    total: () => total,
  };
}

// ---------------------------------------------------------------------------
// Reading the registry from a caller that must not die with it
// ---------------------------------------------------------------------------

/**
 * The registry, or a stated reason there is no registry to read. NEVER an empty
 * list.
 *
 * listCapacityPeople throws, which is right for the capacity board (a swept week
 * written against an unknown registry is a lie that PLAN 4f will calibrate
 * against in eight weeks). It is wrong for a caller whose own job does not
 * depend on the registry: the CRM sheet sync writes account managers onto
 * tenants and has done since long before this table existed, and it must keep
 * doing that on a database where 00086 has not been pasted yet - which, as of
 * 13 Aug 2026, is every database we have.
 *
 * So the failure is turned into a VALUE that the caller has to render, rather
 * than into a silent [] or a dead sync. "unavailable" and "nobody is
 * registered" stay two different sentences all the way to the screen.
 */
export type RegistryRead =
  | { status: "ok"; resolver: PeopleResolver }
  | { status: "unavailable"; reason: string };

export async function tryGetPeopleResolver(): Promise<RegistryRead> {
  try {
    return { status: "ok", resolver: await getPeopleResolver() };
  } catch (e) {
    return { status: "unavailable", reason: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------
// Who is carrying Asana work and is not in the registry
// ---------------------------------------------------------------------------

/**
 * One row of capacity_person_load, reduced to what the registry needs.
 *
 * That table is the 30-minute mirror of every Asana assignee, board or not, and
 * CAPACITY_SCHEMA.md names this exact use for it: "a name here with no matching
 * capacity_people row is a new hire nobody registered". It is the only place in
 * the database that knows an unregistered person exists at all - the weekly
 * tables cannot, because buildSnapshot drops their tasks by design.
 */
export type AsanaAssignee = {
  email: string | null;
  name: string | null;
  gid: string | null;
  /** Open tasks they are holding right now. The size of the miss. */
  openTasks: number;
};

/**
 * The one row of capacity_person_load that is not a person, described honestly.
 *
 * THE FACT THIS TYPE EXISTS FOR, and it is a fact about the sweep, not a guess:
 * aggregatePeople in asana-sweep.ts buckets by `t.assigneeEmail ?? "\0unassigned"`,
 * and mapAsanaTask sets assigneeEmail to null BOTH for a task with no assignee at
 * all AND for a task whose assignee is a real Asana account that carries no email
 * address (a bot or app assignee, a guest, a deactivated user). Those two things
 * therefore land in ONE bucket, which persistSweep writes as a single row with
 * assignee_email "" and with the gid and name of whichever task in the bucket the
 * sweep happened to see FIRST.
 *
 * So that row's identity is order-dependent and its count is a sum over two
 * different things. Both of the obvious readings of it are wrong:
 *
 *   - resolving it by gid attributes the ENTIRE bucket to one person. On this
 *     workspace that bucket is 917 open tasks (asana-sweep.ts, measured 13 Aug),
 *     so the registry screen would invite somebody to register a phantom holding
 *     917 tasks.
 *   - dropping it silently hides a real unregistered person whenever an assignee's
 *     email is absent, on the one screen built to surface exactly that.
 *
 * The row is therefore reported AS the mixed bucket it is, and never as a person.
 * A human reading it can go to Asana and split it; no arithmetic here can.
 */
export type UnattributedLoad = {
  /** Open tasks in the bucket. Unassigned work PLUS any no-email assignee's work. */
  openTasks: number;
  /**
   * True when the bucket provably contains at least one real Asana account: a
   * truly unassigned task has no assignee gid, so a gid on this row can only have
   * come from a task that had an assignee.
   *
   * Note the asymmetry, which is the whole reason this is not called `mixed`:
   * false does NOT mean "purely unassigned". It means the FIRST task in the bucket
   * had no assignee, which says nothing about the rest. A negative here is an
   * absence of evidence and the copy on screen must not turn it into evidence of
   * absence.
   */
  containsNamedAccount: boolean;
  /** The gid the bucket happened to stamp. A lead for a human, never a lookup key. */
  sampleGid: string | null;
  /** The name the bucket happened to stamp. Same caveat. */
  sampleName: string | null;
};

/** What the registry can say about who is carrying Asana work outside it. */
export type UnregisteredAssignees = {
  /** Distinct unregistered people, identified by email or by a registered gid. */
  people: UnresolvedSummary[];
  /** The sweep's null-assignee bucket, or null when the sweep wrote no such row. */
  unattributed: UnattributedLoad | null;
};

/**
 * Assignees carrying open Asana work whom the registry does not know. PURE.
 *
 * Weighted by open task count on purpose, through the tally's `times`: one
 * unregistered hire holding sixty tasks is ONE line saying sixty, which is what
 * createUnresolvedTally's docstring asks for and what nothing was doing with it.
 *
 * Rows WITH an email are looked up by email. Rows without one are not looked up at
 * all - see UnattributedLoad for why a gid on such a row cannot be trusted to name
 * the person holding the work, and why using it produced a phantom assignee whose
 * task count was the whole unassigned pile.
 */
export function unregisteredAssignees(
  resolver: PeopleResolver,
  rows: ReadonlyArray<AsanaAssignee>
): UnregisteredAssignees {
  const tally = createUnresolvedTally();
  // Summed rather than assigned, because nothing in this function's contract
  // promises the caller passed only one such row. persistSweep upserts on
  // assignee_email so today there is at most one; a second write path, or a
  // hand-inserted row, must not silently replace the first.
  let openTasks = 0;
  let rowsSeen = 0;
  let containsNamedAccount = false;
  let sampleGid: string | null = null;
  let sampleName: string | null = null;

  for (const row of rows) {
    const email = (row.email ?? "").trim();
    if (!email) {
      rowsSeen++;
      openTasks += Number.isFinite(row.openTasks) ? Math.max(0, Math.trunc(row.openTasks)) : 0;
      const gid = row.gid?.trim() || null;
      const name = row.name?.trim() || null;
      if (gid) containsNamedAccount = true;
      sampleGid ??= gid;
      sampleName ??= name;
      continue;
    }
    const lookup = resolver.byEmail(email);
    if (isResolved(lookup)) continue;
    tally.record(lookup, row.name?.trim() || undefined, row.openTasks);
  }

  return {
    people: tally.summary(),
    // A bucket that exists but holds nothing is still not a finding. No row at
    // all and a row of zero both mean there is nothing to show a human.
    unattributed:
      rowsSeen > 0 && openTasks > 0
        ? { openTasks, containsNamedAccount, sampleGid, sampleName }
        : null,
  };
}

export type UnregisteredRead =
  | {
      status: "ok";
      people: UnresolvedSummary[];
      unattributed: UnattributedLoad | null;
      sweptAt: string | null;
    }
  | { status: "unavailable"; reason: string };

/**
 * The same question, against the live table. SOFT, and it has to be: 00087 is
 * unapplied everywhere today, and a registry screen that refuses to render
 * because a sweep table is missing helps nobody register anybody.
 */
export async function listUnregisteredAssignees(
  resolver: PeopleResolver
): Promise<UnregisteredRead> {
  const { data, error } = await getOpsDb()
    .from("capacity_person_load")
    .select("assignee_email, assignee_name, assignee_gid, open_tasks, swept_at");
  if (error) return { status: "unavailable", reason: error.message };

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  let sweptAt: string | null = null;
  const assignees: AsanaAssignee[] = rows.map((r) => {
    const t = r.swept_at == null ? null : String(r.swept_at);
    if (t && (sweptAt === null || t > sweptAt)) sweptAt = t;
    const open = Number(r.open_tasks);
    return {
      email: r.assignee_email == null ? null : String(r.assignee_email),
      name: r.assignee_name == null ? null : String(r.assignee_name),
      gid: r.assignee_gid == null ? null : String(r.assignee_gid),
      openTasks: Number.isFinite(open) ? open : 0,
    };
  });
  const { people, unattributed } = unregisteredAssignees(resolver, assignees);
  return { status: "ok", people, unattributed, sweptAt };
}

// ---------------------------------------------------------------------------
// Writes. Used by /api/v1/admin/capacity-people only.
// ---------------------------------------------------------------------------

export type CapacityPersonInput = {
  email: string;
  displayName: string;
  /**
   * OMITTING one of these is not the same as setting it. An absent field keeps
   * whatever the stored row already says; an explicit value - including an
   * explicit null - overwrites it. See the write below for why that distinction
   * is load bearing and not fastidiousness.
   */
  asanaGid?: string | null;
  sheetAliases?: string[];
  roleTitle?: string | null;
  active?: boolean;
  onCapacityBoard?: boolean;
  /**
   * "create" refuses an email that already has a row. The Add-someone form
   * sends it; the row editors do not.
   */
  intent?: "create" | "save";
};

/**
 * Create or update one row.
 *
 * Throws unless PostgREST accepted the write. A revoke or a correction that
 * fails quietly and is reported as done is worse than an error: the person
 * managing the registry then believes a name is fixed while every join keeps
 * using the old spelling.
 *
 * Alias uniqueness is checked here, against a fresh read, because the table
 * cannot express it as a constraint (see 00086). This is a check-then-write and
 * therefore racy in principle; in practice one person edits this screen and the
 * resolver reports any collision that slips through as ambiguous rather than
 * resolving it wrongly, which is the outcome that actually matters.
 *
 * TWO GUARDS AGAINST THE SAME DESTRUCTION, and it is worth saying what it was.
 * This function used to write every column of the payload it was handed, and
 * the Add-someone form hands it `sheetAliases: []`, no roleTitle and
 * `onCapacityBoard: false`. Re-adding an email that was already registered
 * therefore answered 200 and silently emptied that person's aliases, title and
 * board flag - and the alias is the one fact in this table that no API can
 * supply, which is exactly why 00086's seed is on-conflict-do-nothing and
 * re-pasting it would NOT have brought it back.
 *
 *   1. `intent: "create"` refuses outright, naming who already holds the email,
 *      so the operator learns they are editing rather than adding.
 *   2. An omitted field is left as stored, on any path. That makes the whole
 *      class unreachable rather than only this one form's version of it: a
 *      future caller that posts {email, displayName} can no longer blank a row
 *      by not mentioning it.
 *
 * Clearing a field is still possible and still one call - it just has to be
 * said out loud, as null or as [].
 */
export async function upsertCapacityPerson(input: CapacityPersonInput): Promise<void> {
  const email = normalizeEmail(input.email);
  if (!email || !email.includes("@")) throw new Error("A valid email is required");
  const displayName = input.displayName?.trim();
  if (!displayName) throw new Error("A display name is required");

  const existing = await listCapacityPeople();
  const current = existing.find((p) => p.email === email);

  if (input.intent === "create" && current) {
    throw new Error(
      `${email} is already registered as "${current.displayName}". Edit that row instead - ` +
        `adding them again would overwrite their sheet names, title and board setting.`
    );
  }

  // Absent means unchanged. `undefined` is the only value that means absent;
  // null means "clear it" and is honoured.
  const gid =
    input.asanaGid === undefined ? (current?.asanaGid ?? null) : input.asanaGid?.trim() || null;
  if (gid && !/^\d+$/.test(gid)) throw new Error("Asana gid must be digits only");

  // Normalized, deduplicated, blanks dropped.
  const aliases =
    input.sheetAliases === undefined
      ? (current?.sheetAliases ?? [])
      : [...new Set(input.sheetAliases.map(normalizeName).filter(Boolean))];

  const roleTitle =
    input.roleTitle === undefined ? (current?.roleTitle ?? null) : input.roleTitle?.trim() || null;
  const active = input.active === undefined ? (current?.active ?? true) : input.active !== false;
  const onCapacityBoard =
    input.onCapacityBoard === undefined
      ? (current?.onCapacityBoard ?? false)
      : input.onCapacityBoard === true;

  const gidOwner = gid ? existing.find((p) => p.asanaGid === gid && p.email !== email) : undefined;
  if (gidOwner) {
    throw new Error(`Asana gid ${gid} already belongs to ${gidOwner.email}`);
  }

  // A name that resolves to two people resolves to nobody (the resolver refuses
  // to pick), so it is rejected at the point of entry where there is a human
  // present to fix it.
  //
  // The display name is checked alongside the aliases, not just the aliases,
  // because the resolver treats a display name as an implicit alias. Guarding
  // only the alias list leaves the collision reachable from the other side:
  // registering a new person whose display name is "Anna" collides with the
  // seeded alias on ananya@hiddengem.media just as surely as typing "anna" into
  // her alias box, and it would have been accepted.
  for (const claimed of [...new Set([normalizeName(displayName), ...aliases])]) {
    const owner = existing.find(
      (p) =>
        p.email !== email &&
        (normalizeName(p.displayName) === claimed || p.sheetAliases.includes(claimed))
    );
    if (owner) {
      throw new Error(`The sheet name "${claimed}" is already claimed by ${owner.email}`);
    }
  }

  const { error } = await getOpsDb().from("capacity_people").upsert(
    {
      email,
      display_name: displayName,
      asana_gid: gid,
      sheet_aliases: aliases,
      role_title: roleTitle,
      active,
      on_capacity_board: onCapacityBoard,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "email" }
  );
  if (error) throw new Error(`Could not save capacity_people row: ${error.message}`);
}

/**
 * Remove a row.
 *
 * Deactivating (active = false) is almost always the right action instead:
 * historical Asana tasks keep that person's gid on them forever, and a deleted
 * row turns every one of those into an unresolved warning. Deletion is here for
 * rows added in error.
 */
export async function deleteCapacityPerson(email: string): Promise<void> {
  const key = normalizeEmail(email);
  if (!key) throw new Error("email required");
  const { error } = await getOpsDb().from("capacity_people").delete().eq("email", key);
  if (error) throw new Error(`Could not delete capacity_people row: ${error.message}`);
}
