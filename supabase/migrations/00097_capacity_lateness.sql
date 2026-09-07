-- Capacity: what "late" means, and the memory that makes it hard to fake.
--
-- APPLY THIS BY HAND before deploying the code that reads it. Migrations in this
-- project are NOT applied by the deploy (the Netlify build is just `npm run build`);
-- paste this file into the Supabase SQL editor, or run scripts/apply-migration.sh
-- against it. See MIGRATION_RUNBOOK.md, "Schema migration ordering".
--
-- Until it is applied: the sweep writes capacity_tasks without the two new columns
-- and marks the run truncated with the reason in words (asana-sweep.ts, persistSweep);
-- the ledger call degrades to "judge by the current date" with a warning in the log
-- (rememberDueDates); the weekly writes FAIL on the missing late_tasks column and the
-- run is recorded 'partial' with the reason. Nothing 500s and nothing is misread as
-- healthy. Apply this first and none of that happens.
--
-- ===========================================================================
-- WHY, IN ONE PARAGRAPH (the long form is src/lib/capacity/lateness.ts)
--
-- Until 6 Sep 2026 a task was overdue the calendar day after its due date, and each
-- week's stored reading was frozen by the last sweep on Sunday night. Measured that
-- Sunday: Nicole's 26 overdue tasks, "62% late", were ALL due the Thursday or Friday
-- just gone, recurring routines one copy per client board; Ananya's 7 and Chiara's 5
-- were all due that Friday. Two ceilings had learned "strain" from unticked Friday
-- tasks and the fleet's top action was "do not add to Nicole". Separately, due dates
-- are moved: over the 28 days to 6 Sep, on open tasks alone, Nicole moved 12 (all
-- later), Makenna 10, Charlotte 11, and a moved date erased lateness with no work
-- done. So: (1) late now means due before the Monday of the current week and still
-- open, and (2) it is judged against the EARLIER of the first due date the platform
-- ever saw on the task and the date it carries now. This file holds the memory for
-- (2) and the columns for (1).
--
-- Idempotent throughout.

-- ===========================================================================
-- capacity_task_due_dates: the first due date the platform saw on each task.
-- ===========================================================================
-- One row per Asana task gid, written by every sweep through the function below,
-- and NEVER by a plain upsert: an upsert would overwrite first_due_date with the
-- current one, which is the whole thing this table exists not to do. It is kept
-- separately from capacity_tasks because that table is pruned as tasks close and
-- this memory must outlive the row it describes: a recurring task's next instance
-- is a new gid, but a task reopened weeks later is the same gid and its first date
-- still stands.
--
-- Nothing deletes from it. Rows are a few dozen bytes each; a year of this
-- workspace is well under a hundred thousand of them.
create table if not exists capacity_task_due_dates (
  -- Asana gids exceed 2^53 and must never be parsed to a number. Text, everywhere.
  task_gid          text primary key,
  -- The first due date the platform saw. Null when the task has never carried one
  -- in our sight; the function below fills it the first time it does and never
  -- changes it afterwards. scripts/capacity-late-rebuild.ts may set it EARLIER from
  -- Asana's own change history, never later.
  first_due_date    date,
  first_seen_at     timestamptz not null,
  first_seen_sweep  text,
  -- The date carried at the last sweep, and how many sweeps saw it change. These
  -- are diagnostics, not inputs to any figure: the board judges by first_due_date
  -- and the current date, and reads neither of these.
  last_due_date     date,
  last_seen_at      timestamptz not null,
  moves             integer not null default 0,
  moved_later       integer not null default 0
);
alter table capacity_task_due_dates add column if not exists first_due_date date;
alter table capacity_task_due_dates add column if not exists first_seen_at timestamptz;
alter table capacity_task_due_dates add column if not exists first_seen_sweep text;
alter table capacity_task_due_dates add column if not exists last_due_date date;
alter table capacity_task_due_dates add column if not exists last_seen_at timestamptz;
alter table capacity_task_due_dates add column if not exists moves integer not null default 0;
alter table capacity_task_due_dates add column if not exists moved_later integer not null default 0;

-- Service-role only, matching every other capacity table (00085 and after). RLS on
-- with no policies means PostgREST's anon and authenticated roles see nothing.
alter table capacity_task_due_dates enable row level security;

-- ---------------------------------------------------------------------------
-- capacity_remember_due_dates: the ONLY writer.
-- ---------------------------------------------------------------------------
-- Takes the sweep's tasks as [{task_gid, due_date}] and returns, for each, the
-- first due date now on record, so the sweep can judge lateness against it in the
-- same round trip. The rules, each one a line below:
--   * a new task is inserted with first_due_date = the date it carries today;
--   * an existing task keeps its first_due_date, EXCEPT that a null one (never seen
--     dated) is filled the first time the task carries a date: COALESCE keeps the
--     existing value whenever there is one, so a later date can never replace an
--     earlier one;
--   * last_due_date, last_seen_at and the two move counters are updated freely.
-- Duplicate gids inside one call are collapsed to the first occurrence, because
-- "ON CONFLICT DO UPDATE command cannot affect row a second time" would otherwise
-- fail the whole chunk on a task that sits on two boards.
create or replace function capacity_remember_due_dates(
  p_rows jsonb,
  p_sweep_id text default null,
  p_seen_at timestamptz default now()
)
returns table (task_gid text, first_due_date date, moves integer)
language plpgsql
as $$
-- The three RETURNS TABLE names are PL/pgSQL variables inside the body, and the body
-- names the same columns in the INSERT list and the ON CONFLICT target. Without this
-- pragma PostgreSQL refuses the call with 42702 "column reference task_gid is
-- ambiguous", which is what the first smoke test of this function returned on 6 Sep
-- 2026. use_column resolves every such name to the table column, which is the only
-- reading the body ever intends. The pragma has to be the first line INSIDE the body.
#variable_conflict use_column
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array of {task_gid, due_date}' using errcode = 'HG001';
  end if;

  return query
  with incoming as (
    select distinct on (r.task_gid)
      r.task_gid,
      r.due_date
    from jsonb_to_recordset(p_rows) as r(task_gid text, due_date date)
    where r.task_gid is not null and r.task_gid <> ''
    order by r.task_gid
  ),
  written as (
    insert into capacity_task_due_dates as t
      (task_gid, first_due_date, first_seen_at, first_seen_sweep, last_due_date, last_seen_at, moves, moved_later)
    select i.task_gid, i.due_date, p_seen_at, p_sweep_id, i.due_date, p_seen_at, 0, 0
    from incoming i
    on conflict (task_gid) do update set
      first_due_date = coalesce(t.first_due_date, excluded.first_due_date),
      last_due_date  = excluded.last_due_date,
      last_seen_at   = excluded.last_seen_at,
      moves          = t.moves + case when t.last_due_date is distinct from excluded.last_due_date then 1 else 0 end,
      moved_later    = t.moved_later + case
                         when t.last_due_date is not null and excluded.last_due_date is not null
                              and excluded.last_due_date > t.last_due_date then 1
                         else 0 end
    returning t.task_gid, t.first_due_date, t.moves
  )
  select w.task_gid, w.first_due_date, w.moves from written w;
end;
$$;

revoke execute on function capacity_remember_due_dates(jsonb, text, timestamptz) from public;
grant execute on function capacity_remember_due_dates(jsonb, text, timestamptz) to service_role;

-- ===========================================================================
-- late_tasks on the two weekly tables: the count the board reads.
-- ===========================================================================
-- NULLABLE ON PURPOSE. overdue_tasks keeps its old meaning (due before the capture
-- day, current date) and is still written, so the history stores both readings and
-- either can be asked for later; late_tasks is the new one. A row written before
-- this file has null here, and read.ts treats such a week as unmeasured for the
-- calibration and the trend rather than falling back to the old rule inside the
-- same window. scripts/capacity-late-rebuild.ts fills the past weeks from Asana's
-- own history.
--
-- late <= dated holds by construction: a task counts as late only when it has an
-- effective due date, and dated_tasks counts tasks with one (snapshot.ts).
alter table capacity_person_weeks add column if not exists late_tasks integer;
alter table capacity_person_weeks drop constraint if exists capacity_person_weeks_late_sane;
alter table capacity_person_weeks add constraint capacity_person_weeks_late_sane
  check (late_tasks is null or (late_tasks >= 0 and late_tasks <= dated_tasks));

alter table capacity_client_weeks add column if not exists late_tasks integer;
alter table capacity_client_weeks drop constraint if exists capacity_client_weeks_late_sane;
alter table capacity_client_weeks add constraint capacity_client_weeks_late_sane
  check (late_tasks is null or (late_tasks >= 0 and late_tasks <= dated_tasks));

-- ===========================================================================
-- capacity_tasks: the same judgement, per row, for the task lists.
-- ===========================================================================
-- `late` is what the Late tab and its count are made from; `kind` keeps its five
-- calendar values and drives the other tabs. `first_due_date` is copied from the
-- ledger so the row can show a moved date without a join.
alter table capacity_tasks add column if not exists first_due_date date;
alter table capacity_tasks add column if not exists late boolean;

-- ===========================================================================
-- ROLLBACK, should the definition be reverted WITHOUT reverting the code:
--   update capacity_person_weeks set late_tasks = overdue_tasks;
--   update capacity_client_weeks set late_tasks = overdue_tasks;
-- puts every figure back on the old calendar rule: the ceilings, the trend, the
-- headers and the client book all read late_tasks, and now read the old count.
-- Do NOT null the column instead: read.ts treats a null late_tasks as an
-- UNMEASURED week for the calibration and the trend (only the header and the
-- client book fall back to overdue_tasks), so nulling would empty every ceiling's
-- window and blank the trend rather than revert them. The next sweep writes the
-- new rule again for the current week, so a rollback that has to hold needs the
-- code reverted too. The columns can stay. Dropping capacity_task_due_dates loses
-- the memory for good, so leave it.
-- ===========================================================================
