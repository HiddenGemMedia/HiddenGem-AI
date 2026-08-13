-- Capacity dashboard, PLAN 8a: the LIVE sweep state tables.
--
-- THE CONTRACT FOR EVERY CAPACITY TABLE IS supabase/migrations/CAPACITY_SCHEMA.md.
-- Read it before editing this file.
--
-- MUST BE PASTED BY HAND into the Supabase SQL editor. Migrations are NOT applied on
-- deploy in this project.
--
-- ---------------------------------------------------------------------------------
-- WHY THIS FILE EXISTS, WHICH IS NOT A PLEASANT REASON
-- ---------------------------------------------------------------------------------
-- src/lib/capacity/asana-sweep.ts has been writing capacity_sweeps, capacity_tasks
-- and capacity_person_load since it was written. None of the three had a migration
-- anywhere in supabase/. Their DDL existed only as text in a chat report, which is
-- to say it existed nowhere a future operator could find it.
--
-- Meanwhile netlify.toml schedules the sweep at 9,39 past the hour. So on the next
-- deploy the cron would have thrown `relation "capacity_sweeps" does not exist`
-- every thirty minutes, forever, into a log nobody reads, and the dashboard would
-- have gone on saying it was awaiting its first sweep.
--
-- ---------------------------------------------------------------------------------
-- THESE ARE CURRENT STATE, NOT HISTORY. THAT DISTINCTION IS LOAD BEARING.
-- ---------------------------------------------------------------------------------
-- capacity_tasks and capacity_person_load hold what is true NOW, refreshed every
-- thirty minutes and pruned. The weekly history lives in capacity_person_weeks and
-- capacity_client_weeks (00085) and is never pruned, because a week that is deleted
-- is a week that cannot be calibrated against and PLAN 4f is spending eight weeks
-- accumulating exactly those rows.
--
-- Nothing joins the two. A live aggregate rendered onto a weekly view is how a figure
-- ends up disagreeing with the chart beside it, and PLAN 8e is explicit that a
-- disagreement between two numbers on this page costs more than either number is
-- worth.
--
-- Idempotent throughout.

-- ---------------------------------------------------------------------------------
-- capacity_sweeps: one row per sweep run. The ledger.
-- ---------------------------------------------------------------------------------
-- Written twice per run on purpose. It goes in as 'running' BEFORE the task rows,
-- and is stamped 'succeeded' or 'partial' after them, so a crash between the two
-- leaves the ledger saying the run did not finish. That is the safe direction: the
-- page then reads as stale rather than as current, and PLAN 8a's rule is that an
-- incomplete read which looks like good news is the worst thing this system can
-- produce.
create table if not exists capacity_sweeps (
  id                    uuid primary key default gen_random_uuid(),

  -- The caller's identity for the run, an ISO timestamp today. Supplied by the
  -- caller rather than generated here so a run that dies mid-write UPDATES its own
  -- row instead of inserting a second one. Two rows per run makes "what is the
  -- latest sweep" ambiguous, and the ambiguous answer is the one that renders stale
  -- data as current.
  sweep_id              text not null unique,

  started_at            timestamptz not null,
  finished_at           timestamptz,
  duration_ms           integer,

  -- running | succeeded | partial | failed. Constrained rather than documented,
  -- because a typo'd status is indistinguishable from a new one at read time and the
  -- read side would then treat an unknown value as healthy.
  status                text not null default 'running',

  -- PLAN 8a's flag, and the reasons in words. The reasons are stored rather than
  -- logged because the page shows them: "3 of 222 Asana projects could not be read"
  -- is what makes a truncation banner actionable instead of ominous.
  truncated             boolean not null default false,
  truncation_reasons    text[] not null default '{}',

  projects_total        integer,
  projects_swept        integer,
  projects_failed       integer,
  projects_pagination_truncated integer,
  asana_calls           integer,

  open_tasks            integer,
  unassigned_tasks      integer,

  -- The PLAN 8b coverage gate's two candidate denominators, both stored, neither
  -- chosen here. Measured on this workspace 13 Aug: 917 of 1565 open tasks carry no
  -- assignee and 659 of those sit in one recurring board, so the all-tasks figure
  -- reads 11.3% and the assigned-only figure reads 23.3%. Storing both means the
  -- gate's owner picks later from real measurements rather than re-running a sweep.
  tasks_with_estimate   integer,
  estimate_coverage     numeric,
  assigned_open_tasks   integer,
  assigned_with_estimate integer,
  assigned_estimate_coverage numeric,
  -- Estimates go STALE rather than missing (PLAN 8b as amended): Ridge and Falls
  -- carries values from an older template version. An unstamped estimate misprices a
  -- week silently, so every reading carries when it was read.
  estimate_read_at      timestamptz,

  stale_rows_deleted    integer,

  created_at            timestamptz not null default now()
);

alter table capacity_sweeps add column if not exists finished_at timestamptz;
alter table capacity_sweeps add column if not exists duration_ms integer;
alter table capacity_sweeps add column if not exists status text not null default 'running';
alter table capacity_sweeps add column if not exists truncated boolean not null default false;
alter table capacity_sweeps add column if not exists truncation_reasons text[] not null default '{}';
alter table capacity_sweeps add column if not exists projects_total integer;
alter table capacity_sweeps add column if not exists projects_swept integer;
alter table capacity_sweeps add column if not exists projects_failed integer;
alter table capacity_sweeps add column if not exists projects_pagination_truncated integer;
alter table capacity_sweeps add column if not exists asana_calls integer;
alter table capacity_sweeps add column if not exists open_tasks integer;
alter table capacity_sweeps add column if not exists unassigned_tasks integer;
alter table capacity_sweeps add column if not exists tasks_with_estimate integer;
alter table capacity_sweeps add column if not exists estimate_coverage numeric;
alter table capacity_sweeps add column if not exists assigned_open_tasks integer;
alter table capacity_sweeps add column if not exists assigned_with_estimate integer;
alter table capacity_sweeps add column if not exists assigned_estimate_coverage numeric;
alter table capacity_sweeps add column if not exists estimate_read_at timestamptz;
alter table capacity_sweeps add column if not exists stale_rows_deleted integer;
alter table capacity_sweeps add column if not exists created_at timestamptz not null default now();

alter table capacity_sweeps drop constraint if exists capacity_sweeps_status_known;
alter table capacity_sweeps add constraint capacity_sweeps_status_known
  check (status in ('running', 'succeeded', 'partial', 'failed'));

-- A 'succeeded' row may not also be truncated. The two together is the exact state
-- PLAN 8a forbids: a partial read presented as a complete one. persistSweep already
-- sets status and truncated from the same expression; this is the backstop for the
-- next writer, who will not have read that function.
alter table capacity_sweeps drop constraint if exists capacity_sweeps_succeeded_is_complete;
alter table capacity_sweeps add constraint capacity_sweeps_succeeded_is_complete
  check (status <> 'succeeded' or truncated = false);

-- The only read this table gets: the most recent run. Descending so the index serves
-- the ORDER BY directly.
create index if not exists capacity_sweeps_started
  on capacity_sweeps (started_at desc);

alter table capacity_sweeps enable row level security;
revoke all on capacity_sweeps from anon, authenticated;

-- ---------------------------------------------------------------------------------
-- capacity_tasks: every open Asana task in the workspace. Current state.
-- ---------------------------------------------------------------------------------
-- PLAN 8a: the drill-down has to be already in our database when somebody clicks it,
-- because nothing the page renders may wait on Asana.
--
-- NO READER IN src/ TODAY, and that is written down rather than left to be
-- discovered. The client drill-down at /capacity/[person]/[client] (PLAN 8d) is what
-- reads it and is not built. It is written now anyway, because the pruning rule below
-- only means anything if the table has been maintained continuously.
create table if not exists capacity_tasks (
  -- Asana gids exceed 2^53 and must never be parsed to a number. Text, everywhere.
  task_gid              text primary key,
  name                  text,

  -- Email is the join key (PLAN section 7). The gid and the name are provenance, so
  -- a mis-mapped registry row is visible after the fact rather than being an
  -- unexplainable jump in somebody's history. NULL email means unassigned, which is
  -- counted rather than dropped: it is real work that nobody owns.
  assignee_gid          text,
  assignee_email        text,
  assignee_name         text,

  -- YYYY-MM-DD in America/New_York, resolved from due_on or due_at by the sweep.
  due_date              date,
  -- overdue | due_today | due_soon | due_later | no_due_date, classified against the
  -- capture day in New York by classifyTaskDue() in asana-sweep.ts.
  kind                  text,

  -- Named for their source. A bare created_at here would sooner or later acquire a
  -- `default now()` and start reporting when we swept the task rather than when
  -- Asana created it.
  task_created_at       timestamptz,
  task_modified_at      timestamptz,
  permalink_url         text,

  -- One task can sit on many projects. Both arrays, so the drill-down can name the
  -- board without a second Asana call.
  project_gids          text[] not null default '{}',
  project_names         text[] not null default '{}',
  -- True when EVERY project this task sits on is private to its members. The sweep
  -- reads private boards because omitting real work understates a person's week,
  -- which PLAN 8c says never to do; this flag is what lets the read layer still
  -- decide whether to show the TITLE to a colleague.
  private_only          boolean not null default false,

  estimated_minutes     integer,
  estimate_read_at      timestamptz,
  -- The workspace "Team" enum, already carrying "AM". Most of what extending this to
  -- the web team needs (PLAN 9), stored now because it costs nothing to carry.
  team                  text,

  -- The run that last confirmed this row. The prune below is `swept_at < this run`,
  -- so these two are the whole freshness mechanism.
  swept_at              timestamptz not null,
  sweep_id              text
);

alter table capacity_tasks add column if not exists name text;
alter table capacity_tasks add column if not exists assignee_gid text;
alter table capacity_tasks add column if not exists assignee_email text;
alter table capacity_tasks add column if not exists assignee_name text;
alter table capacity_tasks add column if not exists due_date date;
alter table capacity_tasks add column if not exists kind text;
alter table capacity_tasks add column if not exists task_created_at timestamptz;
alter table capacity_tasks add column if not exists task_modified_at timestamptz;
alter table capacity_tasks add column if not exists permalink_url text;
alter table capacity_tasks add column if not exists project_gids text[] not null default '{}';
alter table capacity_tasks add column if not exists project_names text[] not null default '{}';
alter table capacity_tasks add column if not exists private_only boolean not null default false;
alter table capacity_tasks add column if not exists estimated_minutes integer;
alter table capacity_tasks add column if not exists estimate_read_at timestamptz;
alter table capacity_tasks add column if not exists team text;
alter table capacity_tasks add column if not exists sweep_id text;

alter table capacity_tasks drop constraint if exists capacity_tasks_kind_known;
alter table capacity_tasks add constraint capacity_tasks_kind_known
  check (kind is null or kind in ('overdue', 'due_today', 'due_soon', 'due_later', 'no_due_date'));

-- Lowercase or absent. Same reason as the weekly tables: "Nicole@" and "nicole@"
-- becoming two people with half a book each is PLAN section 7's failure with a
-- different cause.
alter table capacity_tasks drop constraint if exists capacity_tasks_email_lower;
alter table capacity_tasks add constraint capacity_tasks_email_lower
  check (assignee_email is null or assignee_email = lower(assignee_email));

alter table capacity_tasks drop constraint if exists capacity_tasks_estimate_stamped;
alter table capacity_tasks add constraint capacity_tasks_estimate_stamped
  check (estimated_minutes is null or estimate_read_at is not null);

-- The drill-down's read: one person's open work, worst first.
create index if not exists capacity_tasks_assignee
  on capacity_tasks (assignee_email, due_date);
-- The prune's read: everything older than this run.
create index if not exists capacity_tasks_swept
  on capacity_tasks (swept_at);
-- The client drill-down: every task on one board. GIN because project_gids is an
-- array and the query is a containment test.
create index if not exists capacity_tasks_projects
  on capacity_tasks using gin (project_gids);

alter table capacity_tasks enable row level security;
revoke all on capacity_tasks from anon, authenticated;

-- ---------------------------------------------------------------------------------
-- capacity_person_load: the live per-person aggregate. Current state.
-- ---------------------------------------------------------------------------------
-- Every Asana ASSIGNEE, not every board member. It deliberately includes the nine
-- engineering and management logins PLAN section 7 keeps off the capacity board,
-- because that is what makes this table useful as a registry check: a busy email in
-- here with no capacity_people row is a new hire nobody registered, and there is no
-- other place that shows up.
create table if not exists capacity_person_load (
  -- Empty string is the unassigned bucket. The writer folds unassigned work under
  -- '' rather than dropping it, because hiding it makes the whole team look lighter
  -- than it is, and PLAN 8c says err toward showing more load, never less. It is a
  -- key value rather than NULL so the upsert's onConflict actually matches: NULL is
  -- not equal to NULL in a unique index, so a NULL key would insert a new unassigned
  -- row every thirty minutes forever.
  assignee_email        text primary key,
  assignee_name         text,
  assignee_gid          text,

  open_tasks            integer not null default 0,
  overdue               integer not null default 0,
  due_today             integer not null default 0,
  due_soon              integer not null default 0,
  due_later             integer not null default 0,
  no_due_date           integer not null default 0,

  -- Stored derived, unlike the weekly tables, and the difference is deliberate.
  -- PLAN 8b's no-derived-values rule protects the HISTORY, because a stored proxy
  -- weight cannot be recomputed in hours later. This table is overwritten every
  -- thirty minutes and calibrated against by nothing, so there is no history to
  -- protect and the shares are just the aggregate the sweep already computed.
  overdue_share         numeric not null default 0,
  due_date_coverage     numeric not null default 0,
  with_estimate         integer not null default 0,
  estimate_coverage     numeric not null default 0,
  estimated_minutes     integer not null default 0,

  oldest_overdue_date   date,
  project_gids          text[] not null default '{}',

  -- Stamped on every row so no read path can render a partial sweep as a healthy
  -- team by forgetting to join the ledger.
  truncated             boolean not null default false,
  swept_at              timestamptz not null,
  sweep_id              text
);

alter table capacity_person_load add column if not exists assignee_name text;
alter table capacity_person_load add column if not exists assignee_gid text;
alter table capacity_person_load add column if not exists open_tasks integer not null default 0;
alter table capacity_person_load add column if not exists overdue integer not null default 0;
alter table capacity_person_load add column if not exists due_today integer not null default 0;
alter table capacity_person_load add column if not exists due_soon integer not null default 0;
alter table capacity_person_load add column if not exists due_later integer not null default 0;
alter table capacity_person_load add column if not exists no_due_date integer not null default 0;
alter table capacity_person_load add column if not exists overdue_share numeric not null default 0;
alter table capacity_person_load add column if not exists due_date_coverage numeric not null default 0;
alter table capacity_person_load add column if not exists with_estimate integer not null default 0;
alter table capacity_person_load add column if not exists estimate_coverage numeric not null default 0;
alter table capacity_person_load add column if not exists estimated_minutes integer not null default 0;
alter table capacity_person_load add column if not exists oldest_overdue_date date;
alter table capacity_person_load add column if not exists project_gids text[] not null default '{}';
alter table capacity_person_load add column if not exists truncated boolean not null default false;
alter table capacity_person_load add column if not exists sweep_id text;

alter table capacity_person_load drop constraint if exists capacity_person_load_email_lower;
alter table capacity_person_load add constraint capacity_person_load_email_lower
  check (assignee_email = lower(assignee_email));

-- The same nesting rule the weekly tables enforce, in the shape this table stores.
-- The five due buckets partition the open tasks exactly, so anything else means the
-- aggregation dropped or double-counted a task and the shares below are unreadable.
alter table capacity_person_load drop constraint if exists capacity_person_load_buckets_partition;
alter table capacity_person_load add constraint capacity_person_load_buckets_partition
  check (
    open_tasks >= 0 and overdue >= 0 and due_today >= 0 and due_soon >= 0
    and due_later >= 0 and no_due_date >= 0
    and overdue + due_today + due_soon + due_later + no_due_date = open_tasks
    and with_estimate >= 0 and with_estimate <= open_tasks
  );

create index if not exists capacity_person_load_swept
  on capacity_person_load (swept_at);

alter table capacity_person_load enable row level security;
revoke all on capacity_person_load from anon, authenticated;

-- ---------------------------------------------------------------------------------
-- capacity_client_map: Asana project -> client. Starts EMPTY, and that is the point.
-- ---------------------------------------------------------------------------------
-- An Asana project has no stored link to a client. There is no asana_project_gid
-- column on tenants and there was no mapping table anywhere in supabase/ before this
-- one, confirmed by grep across every migration.
--
-- The obvious shortcut is to match a project's title against tenants.name. That is a
-- NAME JOIN, and PLAN section 7 documents precisely what a name join costs one table
-- over: Anna on our client records is Ananya Arora in Asana, and joining by name
-- produced two rows that both looked fine and were both wrong. A client-side version
-- of that mistake is not better for being about a company rather than a person.
--
-- So the sweep does not guess. Unmapped work gets client_key 'asana:<project gid>'
-- and the project's own name, which is true, safe and not very useful, and it shows
-- up on the board as work against a project rather than against a client. Filling
-- this table in is what turns that into a client book, and it is a human's job.
create table if not exists capacity_client_map (
  asana_project_gid     text primary key,
  -- Set when the project belongs to a known tenant. ON DELETE CASCADE is wrong here
  -- and SET NULL is right: deleting a client should not silently un-map a project
  -- and start it reporting under a bare gid again with no trace of why.
  tenant_id             uuid references tenants(id) on delete set null,
  -- Overrides the derived key when set. Lets a project map to a client that has no
  -- tenants row at all, which PLAN 8c says exists and still carries load.
  client_key            text,
  client_name           text,
  -- Who decided this and why. A mapping with no author is a mapping nobody will dare
  -- change later.
  note                  text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table capacity_client_map add column if not exists tenant_id uuid references tenants(id) on delete set null;
alter table capacity_client_map add column if not exists client_key text;
alter table capacity_client_map add column if not exists client_name text;
alter table capacity_client_map add column if not exists note text;
alter table capacity_client_map add column if not exists created_at timestamptz not null default now();
alter table capacity_client_map add column if not exists updated_at timestamptz not null default now();

-- A row that names neither a tenant nor a key maps nothing and would read as a
-- deliberate "this project has no client", which is a claim it is not making.
alter table capacity_client_map drop constraint if exists capacity_client_map_resolves;
alter table capacity_client_map add constraint capacity_client_map_resolves
  check (tenant_id is not null or (client_key is not null and length(client_key) > 0));

alter table capacity_client_map enable row level security;
revoke all on capacity_client_map from anon, authenticated;
