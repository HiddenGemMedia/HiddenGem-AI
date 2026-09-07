# Capacity schema contract

Leshan Patterson, leshan@hiddengem.media
13 Aug 2026

**This document is the authority.** Every capacity table, its grain, its unique key,
the module that writes it and the modules that read it. A migration, a writer or a
reader that disagrees with this file is the thing that is wrong.

It exists because four pieces of phase 1 were built in parallel against four different
assumptions, and the assumptions did not connect. Two of them both defined a table
called `capacity_snapshots`, at two different grains, and neither knew about the other.
The page would have rendered "awaiting the first sweep" forever while rows piled up
underneath it, because the reader swallowed the resulting PostgREST 42703 into a bare
`return null`.

Verified against production on 13 Aug 2026 by direct PostgREST probe with the service
role key: **none** of the tables below exist yet. Every migration here is unapplied.
Migrations are not applied on deploy in this project - the Netlify build is
`node scripts/build-functions.mjs && next build` and nothing else - so every file must
be pasted by hand into the Supabase SQL editor, and every file is idempotent so that
pasting it twice, or pasting an edited version over an earlier one, converges.

---

## The name `capacity_snapshots` is retired

Nothing creates it, nothing reads it, nothing writes it. It is not renamed to something
better in one place and left alone in another: the identifier is gone from the codebase.

The reason is that it was never a grain, it was a mood. "Snapshot" reads as
"one row per person per week" to somebody building a dashboard and as "one row per
thing we captured" to somebody building a writer, and both readings are defensible,
which is exactly why the collision survived four reviews. Both replacement names state
their grain in the name: `capacity_person_weeks` is one row per person per week and
`capacity_client_weeks` is one row per client per week. Neither can be misread.

`00085_capacity_week_tables.sql` carries a guarded rename, so if an earlier copy of
`00085_capacity_snapshots.sql` was pasted into any environment before this landed, the
table and its rows are carried across rather than orphaned.

---

## The tables

### 1. `capacity_people` - the registry

| | |
|---|---|
| **Grain** | One row per member of staff. |
| **Unique key** | `email` (primary key, forced lowercase by CHECK). |
| **Migration** | `00086_capacity_people.sql` |
| **Written by** | `upsertCapacityPerson` / `deleteCapacityPerson` in `src/lib/capacity/people.ts`, from the admin screen. Seeded by the migration. |
| **Read by** | `listCapacityPeople` / `getPeopleResolver` / `tryGetPeopleResolver` in `src/lib/capacity/people.ts`; `src/components/capacity/read.ts`; the sweep bridge in `src/lib/capacity/asana-sweep.ts`; `src/app/api/v1/admin/sync-sheet/route.ts`. |

Columns: `email`, `display_name`, `asana_gid`, `sheet_aliases text[]`, `role_title`,
`active`, `on_capacity_board`, `created_at`, `updated_at`.

This is PLAN section 7 in a table. People join by email and never by name, because Anna
on our client records is Ananya Arora in Asana. `on_capacity_board` is what keeps the
nine engineering and management logins off a client-capacity view.

**`on_capacity_board = false` removes somebody from `/capacity` immediately, including
from its clock.** `capacity_person_weeks` keeps their historical rows for ever - nothing
deletes them and `snapshot.ts` simply stops writing new ones - so `loadFleet` filters the
week's rows against this column on every read. It has to do both halves of that. Dropping
the row from the chart alone left its old `captured_at` in the set `readAt` is the MINIMUM
of, and the header dates the whole board from its stalest row: one person taken off the
board on Monday made Thursday's board announce "Read 3 days ago" over figures that were
thirty minutes old, with no banner, because the sweep that wrote the abandoned row had
completed successfully. `truncated` cannot catch this and is not supposed to.

The filter stands down when the registry read FAILS (an unreadable registry knows nothing,
and filtering on it would empty the board wherever 00086 is unapplied) and when it reads
back empty. Both conditions are in `loadFleet`, both are asserted in
`scripts/capacity-registry-proof.ts` section C, and the second assertion is the one that
stops the fix for a stale header from becoming a blank dashboard.

**`loadRegistry` selects the whole table and applies `active` and `on_capacity_board` in
code, and that is not a style choice.** Filtering in the query threw away the one fact
that separates a decision from an accident. A weekly row whose email is missing from the
result arrives at `loadFleet` identically whether an operator toggled her off on the admin
screen, or nobody ever registered the address, or the address is registered under a
different spelling from the one the sweep stamps. The board must honour the first in
silence and must NOT honour the other two in silence: PLAN 8c calls understating load the
expensive direction, and a dropped person takes her whole book, her open work and her
overdue count out of every figure at once. So `RegistryResult` carries `known`, every
address the table holds a row for whatever its flags say, `loadFleet` counts the rows it
drops that are not in it, and `FleetSnapshot.withheld` puts the count and the work behind
it on the page in words. It is NOT folded into `truncated`, for the same reason
`registryFault` is not: that banner blames Asana and tells the operator to wait for a
complete sweep, and no sweep will fix either of these.

**It has no `slug` column and does not need one.** The URL segment is derived from
`display_name` by `personSlug()` in `src/components/capacity/read.ts`: first name alone
when exactly one person on the board has that first name, otherwise the full name
hyphenated. `loadPerson` accepts the full-name form as an alias for the short one, so a
second Nicole joining the company cannot kill the first Nicole's bookmark. Adding a slug
column would put the mapping in two places and `people.ts` is not on this branch's
editable surface.

### 2. `capacity_client_weeks` - the weekly history, per client

| | |
|---|---|
| **Grain** | One row per (person, client, week). |
| **Unique key** | `(week_start, person_email, client_key)` |
| **Migration** | `00085_capacity_week_tables.sql`, plus `00090_capacity_last_confirmed.sql` for `last_confirmed_at`. |
| **Written by** | `persistSnapshot()` in `src/lib/capacity/snapshot.ts`, called from `netlify/functions/capacity-sweep-bg-background.mts`. **Never deleted from, by anything.** |
| **Read by** | `src/components/capacity/read.ts` - the client book, the per-person weighted load, and the board's freshness and completeness. |

Holds the **INPUTS** to the weight function and the observed per-client task counts.
Per PLAN 8b it holds nothing derived: no weight, no load, no overdue share, no band, no
ceiling. Weight is a proxy today and becomes hours the day Gillian's estimates cross the
95% coverage gate, and a stored proxy weight would put every week before that day in a
different unit, which resets every calibrated ceiling to zero weeks of history.

Weight inputs: `active_services`, `service_names text[]`, `properties`, `business_tier`,
`business_tier_raw`, `business_type`, `estimated_minutes`, `estimated_minutes_tasks`,
`estimates_read_at`, plus PLAN 8c's two flags `on_management_tab` and
`has_live_asana_work`.

Observed: `open_tasks`, `dated_tasks`, `overdue_tasks`, `late_tasks` (00097, nullable),
`task_type_mix jsonb`. `overdue_tasks` is the calendar reading (due before the capture
day, current date); `late_tasks` is the board's (due before the Monday of the week, by
the earlier of the first due date the platform saw and the current one, still open),
and it is the one every late figure on the page reads. See "Late, and the due-date
ledger" under `capacity_person_weeks`.

Identity and provenance: `person_email`, `person_asana_gid`, `client_key`, `tenant_id`,
`client_name`, `sweep_complete`, `source`, `captured_at`, `last_confirmed_at`.

`client_key` is resolved before it reaches the writer, in this order of preference: the
tenant uuid as text, else `asana:<project gid>`, else `name:<lowercased trimmed name>`.
A key is required rather than a `tenant_id`, because PLAN 8c clients exist that have
live Asana work and no row in `tenants`, and those still carry load.

**`sweep_complete` and `captured_at` on THIS table are read, not only on the person
table.** They were selected on `capacity_person_weeks` alone, and every weight on the
page is computed from `capacity_client_weeks`, so a client row written by a truncated
run - or standing unrefreshed from Friday while the person row beside it was rewritten
this morning - produced a load the header dated as current and the banner declared
complete. `loadFleet` and `loadPerson` now OR the client rows' `sweep_complete` into
`truncated` and fold their `captured_at` into `oldestCapture`, in the same conservative
direction PLAN 8a already sets for the person rows. No column changed; two that already
existed stopped being ignored.

`service_names` is new and is not decoration. `active_services` alone is a bare integer
that nobody can audit; the names are the evidence for the count, and the client book
renders them as chips. The count remains the weight input, because `weight.ts` takes a
number.

### NOTHING IS EVER DELETED FROM THIS TABLE, OR FROM `capacity_person_weeks`

**This is a contract, not a preference, and it applies to every writer that ever touches
these two tables.** No `DELETE`. No `TRUNCATE`. No "cleanup" job. No retraction under a
new name. `SnapshotTable` in `src/lib/capacity/snapshot.ts` does not declare a `delete`
method, so `db.from(...).delete()` does not compile in the writer; that is the enforcement
and removing it is the thing this section forbids.

**Why, in one line.** A stale row OVERSTATES load, which PLAN 8c calls the safe direction
in those words. A deleted row UNDERSTATES it, which 8c forbids, and it understates it
permanently: nothing re-reads a past week, and PLAN 4f's calibration reads these two
tables and nothing else.

The rule exists because the opposite was tried. A retraction was introduced to stop a
client that moved between managers mid-week being counted under both of them, and it
then destroyed real history in three separate measured ways, each from an ordinary event,
each with `rowsRetracted` counted, `errors` empty and the ledger reading `succeeded`:

1. **A retyped name.** `loadCapacityInputs` skips any tenant whose `account_manager`
   string does not resolve through the registry alias table - it warns and carries on,
   and the sweep still reports `complete: true`. PLAN 7a counts six wrong values already
   sitting in that column in production. The tenant's client rows were deleted.
2. **A board that stopped being listed.** The sweep tolerates a handful of vanished
   boards without truncating; its own truncation text reads "a board the sweep cannot
   see is not a board without work". The retraction read that absence as the board's work
   being finished. `pruneConfirmedRows` consults `sweptProjectGids` before deleting a
   `capacity_tasks` row for exactly this reason, and the retraction did not, so one event
   kept the tasks in the 30-minute mirror and deleted them from the permanent history.
3. **A stripped client key.** A key that came back with no attributes overwrote a good
   row in place, nulling every weight input and flipping `on_management_tab` true to
   false - which converted a row the freeze guard protected into one the next sweep
   deleted. Measured: one client's load fell 5.65 to 1.00 with nothing logged.

**What replaces it is staleness.** A sweep CONFIRMS. A row it re-writes gets a fresh
`last_confirmed_at`; a row it no longer emits keeps its values and its old stamp and is
simply not re-confirmed. `read.ts` renders an unconfirmed row as stale rather than as
current, and it is still COUNTED, because 8c's direction has not changed.

**The double count is resolved on the READ side.** When one week holds one client under
two people - the unique key makes any second row necessarily a different person - the row
with the newer `last_confirmed_at` is the current assignment and the older one is reported
as **superseded**: excluded from load and from the client count, rendered anyway and
labelled. That is a decision the reader can revisit on every page load, which is the whole
difference from a `DELETE`, which is a decision taken once, at 3am, on incomplete
information, for ever.

`classifyRow` and `weekConfirmations` in `src/components/capacity/read.ts` are that rule,
and `scripts/capacity-snapshot-proof.ts` drives those exact functions rather than a copy.

### The four rules that remain, all of them refusals to WRITE

- An **incomplete** sweep never touches a person-week a **complete** sweep already
  stored. The unit is the person-week, not the row: a client key that is new in the
  truncated sweep matches no stored key, so per-row preservation would write it with
  `sweep_complete = false` under a header that still says true. If the pre-read fails, a
  complete sweep writes anyway and an incomplete one refuses.
- **A write without attributes is not a confirmation.** A row carrying a client key and
  nothing else - no `client_name`, no `tenant_id`, no weight input, no `service_names` -
  does not overwrite a stored row that carries them. `carriesAttributes` in `snapshot.ts`
  is the predicate, and it runs against the built row and the stored row so the two
  readings cannot drift. Over an empty slot such a row IS written, because a client with
  live Asana work carries load even when nobody can say anything else about it. Counted
  as `rowsAttributeless`, which stamps the sweep `partial`.
- A complete sweep that emitted **no client rows at all**, into a week that holds some,
  writes nothing - headers included - and the **same rule applies per person**. These
  two guards no longer prevent a deletion; they prevent a FICTION. `clients_swept` exists
  to separate "zero clients, observed" from "never swept", and writing zero over a week
  that holds forty rows makes the first of those sentences false for ever.
- **A header is not written when its client rows did not land.** The client-row upsert
  runs first and can be rejected on its own (PGRST204 for a column PostgREST does not
  know is the half-pasted-migration case this project is in). The header write is gated
  on `errors.length === 0`, because a header stamped 14:30 saying `clients_swept = 3`
  over two client rows captured at 09:00 is three wrong readings at once and `band.ts`
  consumes the header verbatim.

**The unaccounted-shrink freeze is gone.** It withheld a person's entire write - every
fresh observation of every other client she carries, plus her header - whenever one
stored client of hers went missing unexplained. Its only purpose was deciding when
deleting was safe. With nothing to delete it trades a stale row for a stale WEEK, and the
reader now shows the stale row for what it is.

### `last_confirmed_at`

Added by `00090_capacity_last_confirmed.sql` to **both** weekly tables, `not null`,
backfilled from `captured_at`. Set on every confirmed write.

It is not a duplicate of `captured_at` and the difference is worth stating because today
their values are identical on every row this writer produces. `captured_at` says when the
sweep READ Asana and is what the freshness line states; `buildSnapshot` lets a backfill
override it. `last_confirmed_at` says when a sweep last asserted THIS ROW IS STILL TRUE,
and it is what decides whether the row counts as current. A future writer that
re-confirms a row without recapturing it makes them diverge, and a reader written against
`captured_at` would then answer the wrong question silently.

Two derived facts, both computed per week and never stored:

- **stale** - `last_confirmed_at` is older than the newest stamp carried by any row a
  COMPLETE sweep wrote in that week. A truncated run that landed later does not make a
  row stale; the question is whether the last sweep that saw the whole workspace still
  saw this row. With no complete row in the week, nothing is stale, because the reference
  is unknown rather than zero.
- **superseded** - another row for the same `client_key` in the same week carries a
  strictly newer stamp. Scoped to the week, because every query in `read.ts` carries
  `.eq("week_start", week)`. A null stamp neither supersedes nor is superseded.

**Only CURRENT rows date the board.** `loadFleet` and `loadPerson` fold client rows'
`captured_at` into `oldestCapture`, and a row nothing deletes stands until the week rolls,
so a client that changed hands on Monday would otherwise stamp "Read 3 days ago" over a
board of figures that are thirty minutes old. A stale row states its own age on its own
line in the client book instead.

### The counters, and why they are on the ledger

`PersistResult` carries `rowsWritten`, `rowsPreserved`, `rowsAttributeless`,
`personWeeksWritten`, `personWeeksPreserved`, `rowsUnconfirmed` and `errors`.
`rowsUnconfirmed` is `null`, not `0`, when the stored week could not be read: unknown is
not zero.

`rowsRetracted` and `rowsRetractionSkipped` are gone, and their real defect was not the
deletion they counted. They were read by NOTHING outside the proof script, so a sweep
that deleted three client weeks printed the same log line as a healthy one and stamped
`capacity_sweeps` `succeeded`. **Every counter that survives reaches the cron log line
AND the ledger**: `00090` adds `snapshot_rows_written`, `snapshot_person_weeks_written`,
`snapshot_rows_unconfirmed` and `snapshot_rows_attributeless` to `capacity_sweeps`, and
`capacity-sweep-bg-background.mts` writes all four. A run with
`snapshot_rows_attributeless > 0` is stamped `partial` with the reason in words, because
a client whose attributes stopped arriving is the loader failure that used to be
invisible. A plain unconfirmed row is NOT `partial`: that is the ordinary shape of a week
nothing deletes from.

### 3. `capacity_person_weeks` - the weekly history, per person

| | |
|---|---|
| **Grain** | One row per (person, week). Written for **every** registry person on the board, including one who carried nothing. |
| **Unique key** | `(week_start, person_email)` |
| **Migration** | `00085_capacity_week_tables.sql`, plus `00090_capacity_last_confirmed.sql` for `last_confirmed_at`. |
| **Written by** | `persistSnapshot()` in `src/lib/capacity/snapshot.ts`. **Never deleted from, by anything.** |
| **Read by** | `src/components/capacity/read.ts` - `loadFleet`, `loadPerson`, `loadLateShareSeries`. |

This is not a convenience aggregate over the table above. It records three facts that do
not exist in that table and cannot be derived from it:

1. **A week where a person carried nothing.** Zero clients means zero client rows, which
   is indistinguishable from a week we never swept. A new account manager's first weeks
   are exactly this case, and "observed at zero" versus "not observed" is the difference
   between a calibrated ceiling and a borrowed one.
2. **A sweep that failed so badly a person got no rows at all.** Without a header row
   saying the sweep was incomplete, that week is permanently recorded as a light,
   healthy week.
3. **Open work assigned to a person that maps to no client** - `unattributed_open_tasks`.
   Real work in her week per PLAN 8c, with no client row to live in.

Person-level counts are measured **independently** of the client rows rather than summed
from them, so a mapping gap shows up as a discrepancy instead of disappearing.

Columns: `person_email`, `person_name`, `person_asana_gid`, `open_tasks`, `dated_tasks`,
`overdue_tasks`, `late_tasks`, `unattributed_open_tasks`, `task_type_mix`,
`estimated_minutes`, `estimated_minutes_tasks`, `estimates_read_at`,
`estimates_field_gid`, `clients_swept`, `clients_on_management_tab`,
`clients_off_management_tab`, `sweep_complete`, `sweep_projects_seen`,
`sweep_projects_total`, `source`, `captured_at`, `last_confirmed_at`.

#### Late, and the due-date ledger (`00097_capacity_lateness.sql`, 6 Sep 2026)

`late_tasks` is what the ceilings are calibrated from, what the band reads, what the
trend draws and what every "N late" on the page counts. Its rule lives in one file,
`src/lib/capacity/lateness.ts`: a task is late when it is still open and due before the
Monday of the current week (America/New_York), judged against the **earlier** of the
first due date the platform ever saw on it and the date it carries now. The file's
header carries the measurements that forced both halves of that sentence: on Sunday 6
Sep 2026 the old reading (due before today, frozen Sunday night) called Nicole 62% late
on 26 tasks that were all due the Thursday or Friday just gone, and over the preceding
28 days due dates had been moved later 12 times on her open tasks alone.

`overdue_tasks` keeps its old calendar meaning and is still written, so the history
holds both readings. `late_tasks` is nullable: a row written before 00097 has null, and
`read.ts` treats such a week as **unmeasured** for the calibration window and the trend
rather than reading it under the old rule (the client book alone falls back to
`overdue_tasks` for a null, and only until the next sweep rewrites the current week).
`scripts/capacity-late-rebuild.ts` fills the past weeks from Asana's own due-date
change history, exactly rather than as a floor.

`dated_tasks` counts tasks with an effective due date, so a task whose date was removed
after being seen still counts as dated and `late_tasks <= dated_tasks` holds (CHECK
`capacity_person_weeks_late_sane`, and the client table's twin).

The memory behind "first due date seen" is **`capacity_task_due_dates`**: one row per
Asana task gid, `first_due_date`, `first_seen_at`, `first_seen_sweep`, `last_due_date`,
`last_seen_at`, `moves`, `moved_later`. Written ONLY through the SQL function
`capacity_remember_due_dates(jsonb, text, timestamptz)`, whose `COALESCE` keeps an
existing first date whenever there is one, so nothing can move it later; the rebuild
script may move it earlier from Asana's history. Called by `rememberDueDates` in
`asana-sweep.ts` between the sweep and `persistSweep`, all-or-nothing per run, degrading
to "judge by the current date" with a logged warning if the function is missing. Never
deleted from. `capacity_tasks` carries a copy per row as `first_due_date`, plus the
sweep's `late` flag, which the task lists' Late tab reads; `kind` stays the calendar
bucket and drives the other tabs.

### 4. `capacity_sweeps` - the run ledger

| | |
|---|---|
| **Grain** | One row per sweep run. |
| **Unique key** | `sweep_id` |
| **Migration** | `00087_capacity_sweep_state.sql`, plus `00090_capacity_last_confirmed.sql` for the four `snapshot_*` counters and `00091_capacity_unassigned_clients.sql` for `week_start` and the three `clients_owner_*` counters. |
| **Written by** | `persistSweep()` and `recordSweepFailure()` in `src/lib/capacity/asana-sweep.ts`; the `snapshot_*` counters, `week_start` and the `clients_owner_*` counters by `netlify/functions/capacity-sweep-bg-background.mts`. |
| **Read by** | `src/components/capacity/read.ts` - the freshness line, the truncation banner, and the count of clients that fall outside every figure on the page. |

`week_start` is the week the run WROTE, copied from `buildSnapshot`'s own verdict rather
than recomputed from the clock, and it exists so a per-run count can be rendered on a
per-week page without the two silently disagreeing. The freshness line and the truncation
banner still read the newest run overall and ignore it, because "has a sweep failed since"
is a question about now rather than about the week.

`status` is one of `running`, `succeeded`, `partial`, `failed`. Rows go in as `running`
before the task rows are written and are stamped afterwards, so a crash between the two
leaves the ledger saying the run failed. That is the safe direction: the page then reads
as stale rather than as current.

### 5. `capacity_tasks` - the live open-task mirror

| | |
|---|---|
| **Grain** | One row per open Asana task, workspace-wide. Current state, not history. |
| **Unique key** | `task_gid` |
| **Migration** | `00087_capacity_sweep_state.sql` |
| **Written by** | `persistSweep()` in `src/lib/capacity/asana-sweep.ts`, every 30 minutes. |
| **Read by** | Nothing in `src/` today. |

Stated plainly because a table with no reader is a liability, not an asset: this exists
for the client drill-down at `/capacity/[person]/[client]` in PLAN 8d, which is not
built. It is written now because PLAN 8a requires the drill-down to be already in our
database when somebody clicks it, and because pruning rules only work if the table has
been maintained continuously.

Rows not re-confirmed by a sweep are deleted **only when that sweep was complete**. A
truncated sweep deletes nothing, because a task we failed to re-read is not a task that
got finished, and removing it would shrink a late count that should have grown.

### 6. `capacity_person_load` - the live per-person aggregate

| | |
|---|---|
| **Grain** | One row per Asana assignee email. Current state, not history. |
| **Unique key** | `assignee_email` |
| **Migration** | `00087_capacity_sweep_state.sql` |
| **Written by** | `persistSweep()` in `src/lib/capacity/asana-sweep.ts`. |
| **Read by** | `listUnregisteredAssignees` in `src/lib/capacity/people.ts`, for the admin registry screen only. Not by any `/capacity` page. |

The 30-minute mirror of what `capacity_person_weeks` records weekly. It covers **every**
Asana assignee, including the nine people PLAN section 7 keeps off the board, which is
what makes it useful for spotting a registry gap: a name here with no matching
`capacity_people` row is a new hire nobody registered.

**That gap is now read, and it is the only thing this table is read for.**
`listUnregisteredAssignees` subtracts the registry from this table and
`/admin/capacity-people` renders the remainder, weighted by open task count. It is the
one place in the database that can see an unregistered person at all: `buildSnapshot`
drops their tasks by design, so the weekly tables are structurally incapable of
recording them, and before this the only trace of a new hire holding sixty tasks was a
`console.warn` in a cron log. The read is soft - `00087` is unapplied everywhere today,
and the screen states that reason rather than showing a reassuring empty list.

**The `""` row is not a person and must never be resolved as one.** `aggregatePeople`
in `asana-sweep.ts` keys on `t.assigneeEmail ?? "\0unassigned"`, and `mapAsanaTask` sets
`assigneeEmail` to null for BOTH a task with no assignee AND a task whose assignee is a
real Asana account carrying no email address (a bot or app assignee, a guest, a
deactivated user). Those two things therefore share one bucket, which `persistSweep`
writes as a single row with `assignee_email = ''` and with the `assignee_gid` and
`assignee_name` of whichever task in the bucket the sweep saw FIRST.

So that row's identity is order-dependent and its count is a sum over two different
things, and both obvious readings of it are wrong. Resolving it by its gid attributes the
whole bucket to one person - on this workspace that bucket is **917 open tasks** - and
invites somebody to register a phantom. Dropping it silently hides a real unregistered
person the moment an assignee's email is absent, on the one screen built to surface
exactly that. Reversing the order of two tasks in Asana flips between the two.

`unregisteredAssignees` therefore returns it separately, as `UnattributedLoad`, and
`/admin/capacity-people` renders it as a count of work nobody can be attributed with and
offers no Register button on it. `containsNamedAccount` is a one-way signal: true proves
a real account is in there (an unassigned task has no gid, so a gid can only have come
from an assigned one); false proves nothing, because it only says the first task in the
bucket had no assignee. The card's copy says so. Splitting the bucket properly is a
change to the sweep's key, not to the registry's reading of it.

The `/capacity` **page** still does not read it, and that is deliberate rather than an
oversight. The page renders a **week**, and this table has no `week_start`; joining a
live aggregate onto a weekly view is how a figure ends up disagreeing with the chart
beside it. An admin screen that is explicitly asking "who is missing right now" has no
such problem.

### 7. `capacity_self_reports` - her weekly declaration

| | |
|---|---|
| **Grain** | One row per (person, week). |
| **Unique key** | `(week_start, person_email)` |
| **Migration** | `00088_capacity_self_reports.sql` |
| **Written by** | `saveSelfReport()` in `src/components/capacity/self-report-action.ts`. |
| **Read by** | `src/components/capacity/read.ts`. |

PLAN section 5. `value` is one of `room`, `about_right`, `underwater`, enforced by CHECK
rather than only in the action, because a CHECK is what survives the next writer.

The server action already wrote to this table and no migration defined it. That is the
same class of failure as the sweep's three tables and it is closed here.

### 8. `capacity_client_map` - Asana project to client

| | |
|---|---|
| **Grain** | One row per Asana project that belongs to a client. |
| **Unique key** | `asana_project_gid` (primary key) |
| **Migration** | `00087_capacity_sweep_state.sql`, plus `00089_capacity_client_map_provenance.sql` for the four provenance columns. |
| **Written by** | `applyProposals` / `setManualMapping` / `clearMapping` in `src/lib/capacity/client-map.ts`, from `/admin/capacity-client-map`. Never on a schedule. |
| **Read by** | `loadCapacityInputs()` in `src/lib/capacity/asana-sweep.ts`; `buildReview()` in `src/lib/capacity/client-map.ts`. |

Columns as of 00089: `asana_project_gid`, `tenant_id`, `client_key`, `client_name`,
`note`, `match_confidence`, `manual_override`, `matched_at`, `asana_project_name`,
`created_at`, `updated_at`.

**This row used to read "Written by: a human. Nothing writes it automatically and
nothing should", and that has changed by an owner's decision.** The reason it could
change is that the matcher is not a name join. `client-map.ts` runs the SAME
exact-then-unique-prefix matcher `/api/v1/admin/sync-sheet` has been running against
this client list for months, and it REFUSES rather than guesses: a board name that
prefix-relates to two clients gets no row, and a board that resolves to nothing gets
no row. `scripts/capacity-client-map-proof.ts` asserts the two normalizers are
character for character identical, so the copy cannot drift.

**An unmapped board is still unmapped.** No row means `client_key` falls back to
`asana:<project gid>` exactly as before, so the honest empty state is unchanged; what
is new is that the boards nobody has resolved are enumerated at
`/admin/capacity-client-map`, ordered by the open work riding on each.

**`manual_override = true` is the one flag no re-run may touch.** `applyProposals`
skips those gids and counts them as preserved. It also refuses to write **anything**
while 00089 is unapplied, because without that column an auto row cannot be told from
a hand-made one and every write would be a coin flip on somebody's decision. 00089
backfills every pre-existing row as manual for the same reason.

---

## What is derived at read time, and never stored

`src/components/capacity/read.ts` reads observations and inputs, and computes everything
else on the way to the page. Nothing in this list has a column anywhere.

| Figure | Derived from | By |
|---|---|---|
| Weighted load | `capacity_client_weeks` weight inputs | `computePersonLoad` in `src/lib/capacity/weight.ts` |
| Client count, off-sheet count | `on_management_tab` / `has_live_asana_work` | `computePersonLoad`, PLAN 8c |
| Per-client weight | the same inputs | `computeClientWeight` |
| Late share | `late_tasks / dated_tasks` (`overdue_tasks` only for a pre-00097 row) | `overdueShare` in `model.ts`, over `lateOf()` in `read.ts` |
| Band | load, ceiling and overdue share | `bandOf` in `model.ts` |
| Ceiling | `CAPACITY_THRESHOLDS.seedCeiling` = 38 | constant, PLAN 4f |
| Ceiling provenance | always `"seed"` in phase 1 | constant, PLAN 4f |
| Weight mode | estimate coverage against the 95% gate | `selectWeightMode` in `coverage.ts` |
| Room, headroom, ranked actions | the above | `model.ts` |
| Freshness | `captured_at` of the CURRENT rows only | `oldestCapture` + `freshness` in `model.ts` |
| Stale | `last_confirmed_at` against the week's newest complete confirmation | `classifyRow` in `read.ts` |
| Superseded | `last_confirmed_at` against the week's newest stamp for that `client_key` | `classifyRow` in `read.ts` |
| Withheld rows | the weekly rows the registry filter and the name filter drop | counted at the filter in `loadFleet`, rendered by `withheldHeadline` / `withheldDetail` |
| Clients outside every figure | `capacity_sweeps.clients_owner_*` for this week | `loadUnassignedClients` in `read.ts`, rendered by `unassignedCaption` |

This is why the fourteen columns `read.ts` used to select - `person_slug`,
`display_name`, `title`, `clients`, `clients_off_sheet`, `load_points`,
`ceiling_points`, `ceiling_provenance`, `weight_mode`, `self_report`, `band_status`,
`sweep_truncated`, `unassigned_clients`, `read_at` - do not exist and must not be added.
Ten of them are derived, so storing them would violate PLAN 8b outright. Three are
registry facts that belong in `capacity_people`. One, `sweep_truncated`, exists under
its real name, `sweep_complete`, inverted.

**`unassignedClients` HAS a source now, and the note that said it did not was the
defect rather than the justification.** It was the literal `null` in `read.ts` with no
producer anywhere in `src/` or `scripts/`, so the fleet view's "outside every figure
here" tile was unreachable in every state the route can be in and the board had no way
at all to say how many clients fall outside every number on it.

The count was never missing. It was being looked at and discarded. `loadCapacityInputs`
in `asana-sweep.ts` walks every active tenant and skips three kinds - nobody in the
account-manager cell, a name the registry cannot resolve, and an owner whose
`on_capacity_board` is false - and each skip means no `capacity_client_weeks` row, so no
reader can recover the client afterwards: the row that would prove it exists is the row
that was not written. Two of those three were silent, and they are the two ordinary
ones. `people.ts` defaults `on_capacity_board` to false for anybody added without the
flag, and the blank cell was the one case whose warning was explicitly suppressed.

`00091_capacity_unassigned_clients.sql` adds `week_start`, `clients_owner_blank`,
`clients_owner_unresolved` and `clients_owner_off_board` to `capacity_sweeps`. They are
nullable and null is not zero: a run that died before it read the client list counted
nothing, and stamping that as 0 prints "no clients are being dropped" over a week nobody
measured. `loadUnassignedClients` in `read.ts` takes the most recent run FOR THE WEEK
that actually recorded them, and the tile states that run's timestamp, because a
run-level count rendered on a weekly page has to say which run produced it. The week
filter is the same rule that keeps `capacity_person_load` off this page: joining an
unscoped aggregate onto a weekly view is how a figure ends up disagreeing with the chart
beside it, and on Monday at 00:05 the newest run belongs to the new week.

Its read fault goes to a LOCAL sink and never to `loadFleet`'s. 00091 is pasted by hand
like everything else here, and a database without it must cost the tile and nothing
else; pushing that fault into the shared array would OR it into `truncated` and raise a
banner blaming Asana for a missing column.

**This does not reopen the fourteen columns above.** `unassigned_clients` remains
forbidden on the weekly tables. The count is a fact about a RUN, it lives on the run
ledger, and the reader joins it to a week by the ledger's own `week_start`.

---

## How a schema mismatch behaves now

The failure this document exists to prevent was invisible, and it was invisible because
`read.ts` caught every error and returned `null`, and `null` renders as "awaiting the
first sweep". A missing column and a genuinely empty table produced the identical page.

`read.ts` now classifies every PostgREST error before deciding what to do with it:

- **Structural** - `42P01` undefined table, `42703` undefined column, `PGRST20x` schema
  cache miss, or a message matching "does not exist" / "schema cache". This means the
  code and the database disagree, which no amount of waiting fixes.
  - In **development** it throws. The route's `error.tsx` renders it and the terminal
    prints it. A schema mismatch is louder than a crash because it names the table and
    the column.
  - In **production** it returns `{ status: "degraded", fault }`, and the page renders
    `SchemaFault`, which states the table, the code and the message in words. It is
    visibly broken. It never renders as an empty dashboard.
- **Anything else** - a timeout, a dropped connection, a transient 5xx - degrades that
  one panel per PLAN 8e and leaves the rest of the page alone.
- **No rows at all**, with no error, is the only thing that still renders
  "awaiting the first sweep", which is what that state was always meant to mean.

`loadFleet` and `loadPerson` return a discriminated union rather than `T | null`, so a
caller cannot accidentally collapse "broken" and "empty" into the same branch again. The
type system is now the thing enforcing the distinction.

---

## The write path, end to end

```
Asana (221 active projects, every 30 min)
  |
  |  netlify.toml [functions."capacity-sweep"] schedule "9,39 * * * *"
  |  netlify/functions/capacity-sweep.mts            (scheduled stub, 30s budget)
  v
netlify/functions/capacity-sweep-bg-background.mts   (background worker, 900s budget)
  |
  +-- sweepAsanaCapacity()          asana-sweep.ts   -> SweepResult (tasks, per-person)
  |
  +-- persistSweep(db, result)      asana-sweep.ts   -> capacity_sweeps
  |                                                     capacity_tasks
  |                                                     capacity_person_load
  |
  +-- loadCapacityInputs(db)        asana-sweep.ts   <- capacity_people
  |                                                     tenants
  |                                                     pms_connections, ghl_connections,
  |                                                     meta_client_assignments,
  |                                                     pms_properties
  |
  +-- buildSnapshotInputFromSweep() asana-sweep.ts   -> BuildSnapshotInput   (pure)
  |
  +-- buildSnapshot()               snapshot.ts      -> BuiltSnapshot        (pure)
  |
  +-- persistSnapshot()             snapshot.ts      -> capacity_client_weeks
                                                        capacity_person_weeks
```

The weekly half of that chain had no caller at all before this change. `snapshot.ts` was
imported only by its own proof script, so pasting the migration and waiting a week would
have left both weekly tables empty, and PLAN 4f defers calibration by eight weeks on the
explicit promise that the eight weeks of history accrue in the meantime.

**Every module in that diagram uses relative imports, all the way down.** Anything
reachable from `netlify/functions/` is bundled by esbuild with no tsconfig path alias
configuration, so an `@/` import typechecks locally and fails at runtime in production
only. `read.ts` and `model.ts` are also relative now, which is not required for
correctness but is what lets `scripts/capacity-e2e.ts` drive the real reader without a
bundler.

---

## The client mapping is the honest gap

An Asana project has no stored link to a client. There is no `asana_project_gid` column
on `tenants` and no mapping table anywhere in `supabase/`, verified by grep across every
migration.

So the bridge does not guess. `client_key` falls back to `asana:<project gid>` and
`client_name` to the project's own name, which is true and useless-but-safe. A name
match between a project title and `tenants.name` would have been the obvious shortcut
and it is exactly the failure PLAN section 7 documents for people, one table over.

**The gap is now worked rather than only declared, and it is worked the same way the
sheet sync works it.** `src/lib/capacity/client-map.ts` matches every board the sweep
has seen against the client list on an exact normalized key, then on a unique prefix
either way, and refuses anything else - with the candidates named, so the refusal is
actionable. `/admin/capacity-client-map` shows the tail that needs a person, ordered
by open tasks so the expensive decisions come first, and a decision made there is
flagged `manual_override` and is never revisited by a run. What has NOT changed is the
answer for a board nobody has resolved: no row, `asana:<project gid>`, visible as
unresolved.

Sheet ownership does resolve properly: `tenants.account_manager` holds a name, and it is
resolved through `PeopleResolver.bySheetName`, which is registry-gated and returns an
explicit `unresolved` reason rather than a plausible wrong person.

`tenants.account_manager` keeps holding the sheet's **name**, not a resolved email, and
that is a decision rather than an omission. It is free text that predates this registry
and is rendered verbatim as the AM badge in the chat sidebar and the client settings
panel; writing `ananya@hiddengem.media` into it would change three screens that never
asked for an identity. The resolution happens at read time where it is needed, and
`/api/v1/admin/sync-sheet` now reports, per run, which sheet names resolved to nobody -
in its response and in its log - so an unregistered spelling is visible at the moment
the sheet is read instead of only as a missing client on a capacity board weeks later.

---

## What done looks like

Falsifiable, and every one of these was run on 13 Aug 2026 rather than asserted.

1. **No identifier `capacity_snapshots` survives as a table name.**
   `grep -rn "capacity_snapshots" src netlify supabase scripts` returns only prose in
   three comment blocks and the guarded rename in `00085`, all of which are about the
   retirement itself. RESULT: pass.
2. **Every table any module names has a `create table`.** `read.ts` names five,
   `snapshot.ts` two, `asana-sweep.ts` five, `self-report-action.ts` one. All eight
   distinct tables are defined in `00085` to `00088` plus `00086`. RESULT: pass, and
   the e2e asserts six of them by name so it cannot rot.
3. **`npx tsc --noEmit` is clean.** RESULT: exit 0, after deleting
   `tsconfig.tsbuildinfo` first - the incremental cache reported a false clean on the
   first attempt and hid three real errors in the e2e script.
4. **`npx tsx scripts/capacity-e2e.ts` exits 0.** RESULT: 82 passed, 0 failed, exit 0.
5. **And exits non-zero when the seam is broken.** Both failures were reintroduced
   deliberately and the proof was re-run:
   - Deleting the `service_names` column from `00085` (both the `create table` line and
     the `add column if not exists`): **exit 1**, 21 passed, 4 failed, first failure
     `no write error from the weekly writer - got ["capacity_client_weeks upsert
     [0..3): Could not find the 'service_names' column ..."]`. The e2e parses its
     column set out of the migration file rather than restating it, so the schema
     document cannot drift from the schema.
   - Stubbing out the `persistSnapshot` call in
     `netlify/functions/capacity-sweep-bg-background.mts`, which is failure 3 exactly:
     **exit 1**, 80 passed, 2 failed, `THE CRON WROTE THE WEEK ... got 0, expected 2`.
     Worth recording that the FIRST version of that test passed with the wiring cut
     (77 passed, 0 failed), because it invoked the cron after a complete week was
     already stored and the preservation rule meant an incomplete run correctly wrote
     nothing. The test only bites when it runs against empty weekly tables, which is
     the ordering the script now enforces and comments.
6. **The sibling proof still passes.** Renaming the table broke
   `scripts/capacity-snapshot-proof.ts`, whose in-memory fake was keyed on the old
   name: it threw `Cannot read properties of undefined (reading 'map')`. Renamed and
   re-run: 51 passed, 0 failed, exit 0. Its live round trip still prints
   `SKIP  live round trip - no Supabase credentials in the environment` and still exits
   0, which is why `capacity-e2e.ts` exists and contains no SKIP at all.
7. **Nothing reachable from `netlify/functions/` uses the `@/` alias.** Checked file by
   file across the whole cron import tree: the two function entry points,
   `asana-sweep.ts`, `snapshot.ts`, `people.ts`, `weight.ts`, `coverage.ts`,
   `config.ts`, `ops-service.ts`, `ops-agent/asana.ts`. RESULT: zero hits. esbuild has
   no alias configuration and an aliased import there fails at runtime in production
   only.

---

## What done looks like, for the removal of deletion

Run on 13 Aug 2026. `npx tsc --noEmit` exit 0 (after deleting `tsconfig.tsbuildinfo`);
`npx tsx scripts/capacity-snapshot-proof.ts` **162 passed, 0 failed**.

The list that matters is the one where the assertions were made to FAIL. Each fix below
was reverted in the source, the proof was re-run, and the red output recorded. An
assertion nobody has seen fail is not evidence.

| Reverted | Red |
|---|---|
| The retraction, reinstated in full | `the reassignment: no client row was deleted - LOST ["2026-08-10\|nicole@hiddengem.media\|1111..."]`, then FATAL. 86 passed, 3 failed |
| The retraction, reinstated for off-sheet rows only (the "work finished" account) | 153 passed, **7 failed**, including `A BOARD THE SWEEP CANNOT SEE IS NOT A BOARD WITHOUT WORK: its row survives a complete sweep - rows=0` and `NOT ONE DELETE ... - [{"table":"capacity_client_weeks","filters":[...]}]` |
| `carriesAttributes` guard removed (defect 1) | 155 passed, **5 failed**: `A WRITE WITHOUT ATTRIBUTES IS NOT A CONFIRMATION ... stored name=null services=null`, and her load 14.45 -> 9.55 |
| Header gate `errors.length === 0` removed (defect 4) | 158 passed, **2 failed**: `clients_swept=2 but 0 row(s) share the header's confirmation 2026-08-13T14:30:00.000Z`, on both people |
| Supersession removed from `classifyRow` | 154 passed, **6 failed**: `counted under ["nicole","anna"]`, `unresolved=14.45 over 2 clients, resolved=14.45 over 2` |
| Staleness removed from `classifyRow` | 156 passed, **4 failed**: `stale=0 current=5` |
| `last_confirmed_at` removed from `00090` | 52 passed, **5 failed**: `NO SUCH COLUMN: ["last_confirmed_at"]`, then PGRST204 on the write, then FATAL |
| Per-person zero guard removed | 159 passed, **1 failed**: `clients_swept=0` over a stored book of 2 |
| Whole-sweep wipe guard removed | 158 passed, **2 failed**: 3 zeroed headers written over 4 stored client rows |
| `rowsUnconfirmed` hardcoded to 0 | 155 passed, **5 failed**: `reassignment=0 stripped=1 shrink=0` |
| The unreadable-week arm of the per-person zero guard | 161 passed, **1 failed**: `her header clients_swept=[0] preserved=0 unconfirmed=null` |

**The harness was not deleted afterwards.** Two of those mutations are now permanent
assertions in the file rather than one-off experiments: the stripped row is upserted by
hand and the load collapse is measured against the guarded figure, and the header sweep 2
would have written is upserted on its own and the reconciliation predicate is REQUIRED to
report it.

**Known red elsewhere, and it is not this change.** `npx tsx scripts/capacity-e2e.ts`
reports 134 passed, 1 failed: `the fleet is not falsely truncated - got true, expected
false`. The failing term is `sweepIncomplete`, from `latestSweepIncomplete()` reading
`capacity_sweeps`. That file seeds a clean ledger row at a FIXED `2026-08-13T13:30:00Z`
and then invokes the real cron, which stamps its own row with `new Date().toISOString()`
and is truncated by design (the test clears `ASANA_ACCESS_TOKEN`). After 13:30Z the
cron's own partial row is the newest and the assertion cannot hold. Confirmed by removing
the ledger write added here entirely and re-running: same failure. `capacity-e2e.ts` was
not edited in this round.

---

## What done looks like, for the two silent losses on the views

Run on 13 Aug 2026, on the fleet and person views. `npx tsc --noEmit` exit 0 after
deleting `tsconfig.tsbuildinfo`; `npx tsx scripts/capacity-views-proof.ts`
**233 passed, 0 failed** (was 177); `npx tsx scripts/capacity-views-mutants.ts`
**56 killed, 0 survived** (was 44).

Both losses were in the direction PLAN 8c forbids in those words. A person the board
could not draw took her whole client book, her open work and her overdue count out of
every figure at once and nothing on screen said so. A client whose owner the sweep could
not use never got a row at all, and the tile that exists to disclose that could not
render.

The list that matters is the one where each new assertion was made to FAIL. Every fix
below was reverted by `capacity-views-mutants.ts`, the proof was re-run as a child
process, and the run had to exit non-zero. An assertion nobody has seen fail is not
evidence.

| Reverted | Red |
|---|---|
| `{snapshot.truncated ? (` becomes `{false ? (` in `FleetView` | 3 red: `a truncated sweep raises the banner on the fleet view`, `and the banner says the counts under it are a floor`, `and says not to make a placement decision on it` |
| `{truncated ? (` becomes `{false ? (` in `PersonView` | 2 red: `and on the page an account manager actually opens`, `where it says her late count is a floor too` |
| The withheld-rows banner is not rendered | 14 red, first `the page says how many account managers it could not draw - got ""` |
| The unassigned-clients tile is not rendered | 7 red, first `the tile renders at all - 0 chars` |
| An unregistered person is dropped in silence again | 9 red: `but the board says it withheld one - null` |
| A row with no resolvable name is dropped in silence again | 5 red: `and the board says one row had no name - got undefined, expected 1` |
| `withheld` stops reaching the snapshot | 14 red |
| `known` drops the deliberately toggled-off manager, so the banner cries wolf | 6 red: `a board that drew every row it could reports nothing withheld - got {"unknownToRegistry":1,...}, expected null` |
| `unassignedClients` goes back to the literal `null` | 5 red: `the tile totals the three reasons - got undefined, expected 9` |
| The ledger read stops being scoped to the week | 1 red: `another week's count is not printed over this week's figures - got {"total":40,...}` |
| A run that recorded no count is read as a count of zero | 2 red: `a run that recorded nothing does not blank the tile - got 0, expected 3` |
| The tile's read uses `select` rather than `softSelect` | FATAL: `an unapplied 00091 took the page down: degraded` |

**Both banner mutants used to survive.** Before this round, replacing either conditional
with `{false ? (` left `capacity-views-proof.ts` at 177 passed, 0 failed and
`capacity-registry-proof.ts` at 220 passed, 0 failed. The components had been really
rendered since the loader hooks landed; rendering is not assertion.

**The 00091-unapplied case is simulated by deleting the four columns from the proof's
parsed schema**, not by making `capacity_sweeps` unreadable. Those are different
databases: 00091 unapplied leaves the table perfectly readable for the freshness line and
answers 42703 only for the new columns, and a whole-table fault would let a reader that
takes the page down pass the test.

Sibling proofs on the same tree: snapshot 162/0, registry 229/0, client-map 112/0, e2e
154/0, spec-suite 1395 mutation comparisons with no complaint.
