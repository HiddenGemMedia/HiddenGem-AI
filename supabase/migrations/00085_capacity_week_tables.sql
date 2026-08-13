-- Capacity dashboard, PLAN 4f + 8b: the two WEEKLY HISTORY tables.
--
-- THE CONTRACT FOR EVERY CAPACITY TABLE IS supabase/migrations/CAPACITY_SCHEMA.md.
-- Read it before editing this file. It names every table, its grain, its unique key,
-- the module that writes it and the modules that read it, and this file conforms to
-- it rather than the other way round.
--
-- MUST BE PASTED BY HAND into the Supabase SQL editor. Migrations in this project
-- are NOT applied on deploy (the Netlify build is `npm run build` and nothing else),
-- so until somebody runs this, the snapshot writer has nowhere to write and every
-- week that passes is a week of history that cannot be recovered afterwards. That is
-- the whole reason this file is urgent rather than merely next: PLAN 4f defers
-- calibration by roughly eight weeks on the explicit promise that the eight weeks of
-- history accrue in the meantime, and the clock does not start until this runs.
--
-- Idempotent. Safe to paste repeatedly, and safe to paste over an earlier edit of
-- itself: every column is added with `if not exists` after the create, so a table
-- left behind by a previous version of this file converges rather than staying wrong
-- and silent.
--
-- ---------------------------------------------------------------------------------
-- WHY THIS FILE IS NOT CALLED 00085_capacity_snapshots.sql ANY MORE
-- ---------------------------------------------------------------------------------
-- Its per-client table used to be called capacity_snapshots, and so did an entirely
-- different per-person table that src/components/capacity/read.ts was written
-- against. Two grains, one name, built in parallel by two people who never saw each
-- other's file. Pasting the old version made every read fail with PostgREST 42703,
-- which read.ts swallowed into a bare `return null`, so /capacity would have rendered
-- "awaiting the first sweep" forever while rows piled up underneath it.
--
-- "Snapshot" was the problem. It reads as "one row per person per week" to somebody
-- building a dashboard and as "one row per thing we captured" to somebody building a
-- writer, and both readings are defensible, which is why the collision survived four
-- reviews. Both names now state their grain and neither can be misread.
--
-- The rename below is guarded so that an environment where the OLD file was already
-- pasted converges rather than ending up with two tables and an orphaned week of
-- history. Verified 13 Aug 2026 by direct PostgREST probe against production with the
-- service role key: no capacity_* table exists there yet, so on the one environment
-- that matters this block is a no-op. It is here for every other environment and for
-- the operator who pastes the files out of order.
do $$
begin
  if exists (select 1 from information_schema.tables
             where table_schema = 'public' and table_name = 'capacity_snapshots')
     and not exists (select 1 from information_schema.tables
                     where table_schema = 'public' and table_name = 'capacity_client_weeks')
  then
    execute 'alter table public.capacity_snapshots rename to capacity_client_weeks';
    -- Constraint and index names follow the table, so bring them across too. Named
    -- individually rather than looped, because a loop over pg_constraint would also
    -- catch anything a future migration adds and rename it on a guess.
    execute 'alter table public.capacity_client_weeks rename constraint capacity_snapshots_week_person_client_key to capacity_client_weeks_week_person_client_key';
    execute 'alter index if exists public.capacity_snapshots_person_week rename to capacity_client_weeks_person_week';
    execute 'alter index if exists public.capacity_snapshots_week rename to capacity_client_weeks_week';
    execute 'alter index if exists public.capacity_snapshots_tenant_week rename to capacity_client_weeks_tenant_week';
    raise notice 'capacity_snapshots renamed to capacity_client_weeks (% rows preserved)',
      (select count(*) from public.capacity_client_weeks);
  end if;
end $$;
--
-- ---------------------------------------------------------------------------------
-- WHAT IS STORED, AND WHAT IS DELIBERATELY NOT
-- ---------------------------------------------------------------------------------
-- PLAN 8b: snapshots store the INPUTS to the weight function, never the weight it
-- produced. Nothing derived is in either table. No load, no overdue share, no band,
-- no ceiling, no headroom. Those are all recomputed at read time from these columns.
--
-- The reason, in one sentence: weight is a proxy today and becomes hours the day
-- Gillian's estimates cross the 95% coverage gate, and if we had stored the derived
-- number then every week before that day would be recorded in a different unit, the
-- history would be unusable, every calibrated ceiling would reset to zero weeks, and
-- we would wait another eight weeks to get them back. Storing the inputs means the
-- whole history is recomputed in the new unit the day the unit changes.
--
-- The exact input list is WEIGHT_INPUT_FIELDS in src/lib/capacity/config.ts and
-- ClientWeightInput in src/lib/capacity/weight.ts: active_services, properties, tier,
-- business_type, estimated_hours, plus the two PLAN 8c flags. Every one of them has a
-- column here. If that type gains a field, it gains a column here in the same commit
-- or the history silently stops being recomputable.
--
-- service_names is the one column here that is NOT an input to the weight function.
-- It is the evidence FOR one: active_services alone is a bare integer nobody can audit
-- six weeks later, and a client reading 3 with two names is a bug that is otherwise
-- invisible. scripts/capacity-e2e.ts asserts the names round trip to the client book.
--
-- ---------------------------------------------------------------------------------
-- TWO TABLES, AND WHY THE SECOND ONE IS NOT OPTIONAL
-- ---------------------------------------------------------------------------------
-- capacity_client_weeks   one row per person per client per week.
-- capacity_person_weeks one row per person per week.
--
-- The second is not a convenience aggregate. It records facts that do not exist in
-- the first table and cannot be derived from it:
--
--   1. A week where a person carried nothing. Zero clients means zero rows in
--      capacity_client_weeks, which is indistinguishable from a week we never swept. A
--      new account manager's first weeks (PLAN 4d) are exactly this case, and the
--      difference between "observed at zero" and "not observed" is the difference
--      between a calibrated ceiling and a borrowed one.
--   2. A sweep that failed so badly a person got no rows at all. Without a header
--      row that says the sweep was incomplete, that week is permanently recorded as
--      a light, healthy week. PLAN 8a: "an incomplete read that looks like good news
--      is the worst outcome this system can produce", and here it is worse than on
--      the page, because the page recovers in thirty minutes and the history does
--      not recover at all.
--   3. Open work assigned to a person that maps to no client. It is real work in her
--      week (PLAN 8c: work that exists is work she is doing) and it has no client row
--      to live in. Forcing it into a fake client would give it a client's base weight
--      and corrupt her load; dropping it would understate her open and overdue counts,
--      which is the error PLAN 8c says to never make. So it is counted here, visibly,
--      as unattributed.
--
-- capacity_person_weeks is also the row shape band.ts consumes once calibration
-- returns: one person, one week, open_tasks, dated_tasks, overdue_tasks. Load and
-- overdue share are computed from these columns at read time, not stored.

-- ---------------------------------------------------------------------------------
-- capacity_client_weeks: per person, per client, per week
-- ---------------------------------------------------------------------------------
create table if not exists capacity_client_weeks (
  id                    uuid primary key default gen_random_uuid(),

  -- The Monday of the ISO week, in the team's timezone (America/New_York, same basis
  -- as nyToday() in src/lib/ops-agent/asana.ts). Computed by the writer, never by the
  -- database, so a backfill can state its own week rather than inheriting now().
  week_start            date not null,

  -- PLAN section 7: people join by email, never by name. Anna on our client records is
  -- Ananya Arora in Asana, and a name join produced two rows that both looked fine and
  -- were both wrong. Email is the registry key and it is the grain key here.
  --
  -- Deliberately NOT a foreign key to the staff registry. Two reasons, both about
  -- history: the registry table is a sibling migration and may be applied after this
  -- one, and a person who leaves the company must not take her weeks with her when
  -- her registry row is deleted. A snapshot is a record of what was true in a week;
  -- nothing that happens later may edit it.
  person_email          text not null,

  -- Provenance for the join above, not a key. Which Asana user this row was built
  -- from, so a mis-mapped registry entry is visible after the fact instead of being
  -- an unexplainable jump in somebody's history.
  person_asana_gid      text,

  -- Stable client identity, resolved by the caller before it gets here. The
  -- convention, in order of preference: the tenant uuid as text; else "asana:<project
  -- gid>"; else "name:<lowercased trimmed name>". A key is required because PLAN 8c
  -- clients exist that have live Asana work and no row in tenants, and those still
  -- carry load.
  client_key            text not null,

  -- Set when this client is a known tenant. ON DELETE SET NULL rather than CASCADE:
  -- deleting a client today must not silently rewrite what an account manager was
  -- carrying six weeks ago. client_name below keeps the row readable afterwards.
  tenant_id             uuid references tenants(id) on delete set null,
  client_name           text,

  -- ── weight inputs (PLAN 8b) ─────────────────────────────────────────────────────
  -- Count of active services: PMS, GHL, Meta, email. NULL means unknown, which the
  -- weight function scores as zero and reports as unknown rather than as none.
  active_services       integer,
  -- WHICH services, as the sweep read them: 'pms', 'ghl', 'meta', ... This is not
  -- decoration and it is not a second copy of the count. active_services alone is a
  -- bare integer nobody can audit six weeks later; the names are the evidence for it,
  -- and a client that reads 3 with only two names is a bug that is otherwise
  -- invisible. The COUNT stays the weight input because weight.ts takes a number.
  -- Empty array means the sweep looked and found none; the count is NULL when it
  -- could not look at all, which is a different fact.
  service_names         text[] not null default '{}',
  -- pms_properties count for this client. NULL means no PMS connection at all.
  properties            integer,

  -- Business tier, stored the same way migration 00084 stores it on tenants: the
  -- normalised value AND the cell verbatim. That is not belt and braces, it is the
  -- only way the two facts stay separable. business_tier alone is NULL both for "this
  -- cell was empty" and for "this cell said **0**" (five live rows on 12 Aug 2026) or
  -- "this cell held a date", and a NULL tier weighs the same as tier 3, the lightest
  -- in the book. Without the raw cell a week can never be re-priced once the tier
  -- question is answered, because the evidence was thrown away at capture time.
  business_tier         smallint,
  business_tier_raw     text,
  business_type         text,

  -- PLAN 8c, the two flags that decide what this row counts toward. The client COUNT
  -- follows the sheet; the LOAD counts everything with live Asana work whatever the
  -- sheet says. Stored separately because the board shows both: "6 clients, plus 1
  -- not on the management tab".
  on_management_tab     boolean not null default false,
  has_live_asana_work   boolean not null default false,

  -- ── observed Asana work for this client, assigned to this person ────────────────
  -- open   = not completed.
  -- dated  = open and carrying a well formed due date.
  -- overdue= dated and the due date is before the capture day, in New York.
  -- Overdue share is dated/overdue at read time and is not stored: it is derived, and
  -- storing it would let a stored share disagree with its own numerator.
  open_tasks            integer not null default 0,
  dated_tasks           integer not null default 0,
  overdue_tasks         integer not null default 0,

  -- The per-task-type open mix. Object keyed by normalised task type, with the key
  -- "__unmapped__" for open tasks the mapper could not type. Shape per key:
  --   { "open": int, "dated": int, "overdue": int,
  --     "with_estimate": int, "estimated_minutes": int }
  -- Keys are produced by normalizeTaskType() in src/lib/capacity/coverage.ts, which is
  -- the same function the coverage gate uses, so a stored mix can be re-priced by a
  -- future estimate table without a second mapping to keep in step.
  task_type_mix         jsonb not null default '{}'::jsonb,

  -- ── estimated time, PLAN 8b as amended 12 Aug ──────────────────────────────────
  -- Minutes, summed over this client's OPEN tasks, read from Asana's workspace-global
  -- `Estimated time` custom field (gid 1208718077621889, number, duration format,
  -- integer minutes, arriving as custom_fields.number_value). Minutes, not hours,
  -- because that is the unit Asana stores and a conversion at capture time is a
  -- rounding error baked into history for no gain.
  --
  -- estimates_read_at is REQUIRED whenever a value is present, and the CHECK below
  -- enforces it. The amendment's finding is the reason: Ridge and Falls carries
  -- estimates from an earlier version of the onboarding template, where Client
  -- Overview Document reads 30m against 20m in the current one and Kick Off Call
  -- reads 75m against 45m. Estimates are therefore STALE rather than absent, an
  -- unstamped number cannot be told from a current one, and a week priced on the old
  -- template is mispriced silently and forever. A stamp makes that recoverable.
  estimated_minutes     integer,
  -- How many of this client's open tasks actually carried an estimate. The coverage
  -- gate is a share of tasks, not of minutes, so it cannot be computed without this.
  estimated_minutes_tasks integer,
  estimates_read_at     timestamptz,

  -- ── provenance ─────────────────────────────────────────────────────────────────
  -- False when the sweep that produced this row did not complete: the Asana client's
  -- truncation flag, carried all the way into storage. PLAN 8a requires the page to
  -- say so; the history has the same requirement for a stronger reason, since a
  -- partial week silently understates load and overdue forever and would then be
  -- calibrated against as if it were a real week.
  sweep_complete        boolean not null default false,
  source                text not null default 'asana+sheet',
  captured_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint capacity_client_weeks_week_person_client_key
    unique (week_start, person_email, client_key)
);

-- Converge a table left behind by an earlier edit of this file. Every column added
-- here carries a default where it is NOT NULL, so this runs on a populated table.
alter table capacity_client_weeks add column if not exists person_asana_gid text;
alter table capacity_client_weeks add column if not exists tenant_id uuid references tenants(id) on delete set null;
alter table capacity_client_weeks add column if not exists client_name text;
alter table capacity_client_weeks add column if not exists active_services integer;
alter table capacity_client_weeks add column if not exists service_names text[] not null default '{}';
alter table capacity_client_weeks add column if not exists properties integer;
alter table capacity_client_weeks add column if not exists business_tier smallint;
alter table capacity_client_weeks add column if not exists business_tier_raw text;
alter table capacity_client_weeks add column if not exists business_type text;
alter table capacity_client_weeks add column if not exists on_management_tab boolean not null default false;
alter table capacity_client_weeks add column if not exists has_live_asana_work boolean not null default false;
alter table capacity_client_weeks add column if not exists open_tasks integer not null default 0;
alter table capacity_client_weeks add column if not exists dated_tasks integer not null default 0;
alter table capacity_client_weeks add column if not exists overdue_tasks integer not null default 0;
alter table capacity_client_weeks add column if not exists task_type_mix jsonb not null default '{}'::jsonb;
alter table capacity_client_weeks add column if not exists estimated_minutes integer;
alter table capacity_client_weeks add column if not exists estimated_minutes_tasks integer;
alter table capacity_client_weeks add column if not exists estimates_read_at timestamptz;
alter table capacity_client_weeks add column if not exists sweep_complete boolean not null default false;
alter table capacity_client_weeks add column if not exists source text not null default 'asana+sheet';
alter table capacity_client_weeks add column if not exists captured_at timestamptz not null default now();
alter table capacity_client_weeks add column if not exists created_at timestamptz not null default now();
alter table capacity_client_weeks add column if not exists updated_at timestamptz not null default now();

-- Constraints are dropped and re-added rather than skipped if present, so a re-paste
-- of an edited file actually replaces the older form. Re-adding validates the rows
-- already in the table, which is the point.

-- The email is the join key, so its case is load bearing. Lowercasing on the way in
-- and refusing anything else is what stops "Nicole@..." and "nicole@..." becoming two
-- people with half a book each, which is PLAN section 7's failure with a different
-- cause. Enforced here rather than only in the writer because a backfill script is a
-- writer too.
-- Drop the pre-rename names outright. A table carried across by the guarded rename
-- above still wears its old constraints, which check exactly the same things under
-- capacity_snapshots_* names. Leaving them would be harmless and confusing, and
-- confusing is what this whole file is fixing.
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_email_lower;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_client_key_present;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_counts_sane;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_tier_range;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_estimates_sane;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_estimate_stamped;
alter table capacity_client_weeks drop constraint if exists capacity_snapshots_mix_is_object;

alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_email_lower;
alter table capacity_client_weeks add constraint capacity_client_weeks_email_lower
  check (person_email = lower(person_email) and length(person_email) > 0);

alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_client_key_present;
alter table capacity_client_weeks add constraint capacity_client_weeks_client_key_present
  check (length(client_key) > 0);

-- Counts are non-negative and nested: every overdue task is a dated task, and every
-- dated task is an open task. This is not defensive noise. Overdue share is
-- overdue/dated computed at read time, so a stored pair that violates the nesting
-- produces a share above 1 or below 0 and there is no way to tell afterwards which of
-- the two numbers was wrong. Failing the write loudly is strictly better than storing
-- a week that can never be interpreted.
alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_counts_sane;
alter table capacity_client_weeks add constraint capacity_client_weeks_counts_sane
  check (
    open_tasks >= 0 and dated_tasks >= 0 and overdue_tasks >= 0
    and dated_tasks <= open_tasks
    and overdue_tasks <= dated_tasks
  );

-- Mirrors 00084's range on tenants.business_tier, including 0 being INSIDE the range
-- on purpose: a CHECK constraint must not be the thing that decides the open question
-- of whether "**0**" is a real Tier 0, because answering it would then require
-- re-pasting this file by hand.
alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_tier_range;
alter table capacity_client_weeks add constraint capacity_client_weeks_tier_range
  check (business_tier is null or business_tier between 0 and 9);

-- Non-negative estimates, and the count of estimated tasks cannot exceed the open
-- tasks it is a subset of.
alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_estimates_sane;
alter table capacity_client_weeks add constraint capacity_client_weeks_estimates_sane
  check (
    (estimated_minutes is null or estimated_minutes >= 0)
    and (estimated_minutes_tasks is null or (estimated_minutes_tasks >= 0 and estimated_minutes_tasks <= open_tasks))
  );

-- The stamp rule from the 8b amendment, in the schema rather than in a comment.
-- Either the estimates were read this sweep, in which case all three columns are
-- present (a read that found nothing is a real reading: zero minutes over zero tasks,
-- stamped), or they were not read, in which case all three are absent. There is no
-- third state, because the third state is a number nobody can date, which is exactly
-- the thing that misprices a week without saying so.
alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_estimate_stamped;
alter table capacity_client_weeks add constraint capacity_client_weeks_estimate_stamped
  check (
    (estimates_read_at is null and estimated_minutes is null and estimated_minutes_tasks is null)
    or (estimates_read_at is not null and estimated_minutes is not null and estimated_minutes_tasks is not null)
  );

alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_mix_is_object;
alter table capacity_client_weeks add constraint capacity_client_weeks_mix_is_object
  check (jsonb_typeof(task_type_mix) = 'object');

-- The read pattern this exists for: one person, twelve weeks, ordered. PLAN 4d and
-- the band calibration both walk a single person's recent weeks in descending order,
-- and the person view does the same for the trend. The unique constraint above leads
-- with week_start and cannot serve it.
create index if not exists capacity_client_weeks_person_week
  on capacity_client_weeks (person_email, week_start desc);

-- The fleet view: everybody, one week.
create index if not exists capacity_client_weeks_week
  on capacity_client_weeks (week_start desc);

-- The client drill-down's history: one client across weeks, including after it has
-- moved between managers.
create index if not exists capacity_client_weeks_tenant_week
  on capacity_client_weeks (tenant_id, week_start desc)
  where tenant_id is not null;

-- Service role only, same posture as revenue_snapshots (00069) and every other
-- internal table here. The route re-checks identity itself; nothing reaches these
-- rows with an anon or authenticated key.
alter table capacity_client_weeks enable row level security;
revoke all on capacity_client_weeks from anon, authenticated;

-- ---------------------------------------------------------------------------------
-- capacity_person_weeks: per person, per week
-- ---------------------------------------------------------------------------------
create table if not exists capacity_person_weeks (
  id                    uuid primary key default gen_random_uuid(),
  week_start            date not null,
  person_email          text not null,
  -- Display name and Asana gid as they were that week. Provenance again, not keys:
  -- if somebody's registry row is corrected later, the weeks built from the old one
  -- still say which identity produced them.
  person_name           text,
  person_asana_gid      text,

  -- Every open task assigned to this person, whether or not it maps to a client. This
  -- is the person-level observation and it is measured independently of the client
  -- rows rather than summed from them, so the two can be compared and a mapping gap
  -- shows up as a discrepancy instead of disappearing.
  open_tasks            integer not null default 0,
  dated_tasks           integer not null default 0,
  overdue_tasks         integer not null default 0,
  -- The part of open_tasks that mapped to no client. open_tasks minus the sum of the
  -- client rows for this person and week, recorded rather than derived so it survives
  -- a client row being deleted.
  unattributed_open_tasks integer not null default 0,

  -- Same shape and the same normaliser as capacity_client_weeks.task_type_mix, over all
  -- of this person's open work. The coverage gate (share of open tasks carrying an
  -- estimate) is computable per person per week from this column alone.
  task_type_mix         jsonb not null default '{}'::jsonb,

  estimated_minutes     integer,
  estimated_minutes_tasks integer,
  estimates_read_at     timestamptz,
  -- Which Asana custom field the estimates were read from. 1208718077621889 today. If
  -- that ever changes, old weeks still say what they measured.
  estimates_field_gid   text,

  -- Book shape for the week. clients_swept is how many client rows this header was
  -- written alongside, which is what makes "zero clients, observed" distinguishable
  -- from "no sweep".
  clients_swept             integer not null default 0,
  clients_on_management_tab integer not null default 0,
  clients_off_management_tab integer not null default 0,

  -- PLAN 8a's truncation flag, plus the two numbers that say how bad it was. A week
  -- captured from an incomplete sweep must never be calibrated against as though it
  -- were complete.
  sweep_complete        boolean not null default false,
  sweep_projects_seen   integer,
  sweep_projects_total  integer,

  source                text not null default 'asana+sheet',
  captured_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint capacity_person_weeks_week_person_key unique (week_start, person_email)
);

alter table capacity_person_weeks add column if not exists person_name text;
alter table capacity_person_weeks add column if not exists person_asana_gid text;
alter table capacity_person_weeks add column if not exists open_tasks integer not null default 0;
alter table capacity_person_weeks add column if not exists dated_tasks integer not null default 0;
alter table capacity_person_weeks add column if not exists overdue_tasks integer not null default 0;
alter table capacity_person_weeks add column if not exists unattributed_open_tasks integer not null default 0;
alter table capacity_person_weeks add column if not exists task_type_mix jsonb not null default '{}'::jsonb;
alter table capacity_person_weeks add column if not exists estimated_minutes integer;
alter table capacity_person_weeks add column if not exists estimated_minutes_tasks integer;
alter table capacity_person_weeks add column if not exists estimates_read_at timestamptz;
alter table capacity_person_weeks add column if not exists estimates_field_gid text;
alter table capacity_person_weeks add column if not exists clients_swept integer not null default 0;
alter table capacity_person_weeks add column if not exists clients_on_management_tab integer not null default 0;
alter table capacity_person_weeks add column if not exists clients_off_management_tab integer not null default 0;
alter table capacity_person_weeks add column if not exists sweep_complete boolean not null default false;
alter table capacity_person_weeks add column if not exists sweep_projects_seen integer;
alter table capacity_person_weeks add column if not exists sweep_projects_total integer;
alter table capacity_person_weeks add column if not exists source text not null default 'asana+sheet';
alter table capacity_person_weeks add column if not exists captured_at timestamptz not null default now();
alter table capacity_person_weeks add column if not exists created_at timestamptz not null default now();
alter table capacity_person_weeks add column if not exists updated_at timestamptz not null default now();

alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_email_lower;
alter table capacity_person_weeks add constraint capacity_person_weeks_email_lower
  check (person_email = lower(person_email) and length(person_email) > 0);

alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_counts_sane;
alter table capacity_person_weeks add constraint capacity_person_weeks_counts_sane
  check (
    open_tasks >= 0 and dated_tasks >= 0 and overdue_tasks >= 0
    and dated_tasks <= open_tasks
    and overdue_tasks <= dated_tasks
    and unattributed_open_tasks >= 0
    and unattributed_open_tasks <= open_tasks
    and clients_swept >= 0
    and clients_on_management_tab >= 0
    and clients_off_management_tab >= 0
  );

alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_estimates_sane;
alter table capacity_person_weeks add constraint capacity_person_weeks_estimates_sane
  check (
    (estimated_minutes is null or estimated_minutes >= 0)
    and (estimated_minutes_tasks is null or (estimated_minutes_tasks >= 0 and estimated_minutes_tasks <= open_tasks))
  );

alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_estimate_stamped;
alter table capacity_person_weeks add constraint capacity_person_weeks_estimate_stamped
  check (
    (estimates_read_at is null and estimated_minutes is null and estimated_minutes_tasks is null)
    or (estimates_read_at is not null and estimated_minutes is not null and estimated_minutes_tasks is not null)
  );

alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_mix_is_object;
alter table capacity_person_weeks add constraint capacity_person_weeks_mix_is_object
  check (jsonb_typeof(task_type_mix) = 'object');

create index if not exists capacity_person_weeks_person_week
  on capacity_person_weeks (person_email, week_start desc);

create index if not exists capacity_person_weeks_week
  on capacity_person_weeks (week_start desc);

alter table capacity_person_weeks enable row level security;
revoke all on capacity_person_weeks from anon, authenticated;
