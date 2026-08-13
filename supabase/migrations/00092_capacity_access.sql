-- Capacity: who may see the WHOLE TEAM at /capacity (PLAN 7a).
--
-- APPLY THIS BY HAND before deploying anything that reads it. Migrations in
-- this project are NOT applied by the deploy (the Netlify build is just
-- `npm run build`), so paste this file into the Supabase SQL editor yourself.
-- See MIGRATION_RUNBOOK.md, "Schema migration ordering".
--
-- Until it is applied, every read of this table errors, and
-- src/lib/capacity-access.ts answers "own_week" for everybody - including
-- Dustin, Gillian and Leshan. That is the correct direction to be wrong: an
-- outage on the team view, never a disclosure of one account manager's numbers
-- to another. Applying this file restores exactly the behaviour that the
-- hardcoded three-address Set in src/lib/internal-access.ts used to give.
--
-- ===========================================================================
-- WHAT THIS TABLE MEANS, AND THE ONE THING IT MUST NOT COPY FROM agent_access
--
-- agent_access (00040) says: table empty means open to every @hiddengem.media
-- address. That bootstrap rule is why an unreadable allowlist there once had to
-- be taught, at length and after the fact, not to read as an empty one.
--
-- THIS TABLE HAS NO SUCH RULE AND MUST NEVER GROW ONE. There are exactly two
-- levels on /capacity, and PLAN 7a fixes both:
--
--   own_week - your own week and nothing else. This is what EVERY signed-in
--              @hiddengem.media address gets, and it needs no row here. It is
--              the answer to "no row", "empty table", "read failed", "read
--              timed out" and "table does not exist" alike.
--   team     - every account manager. Requires a row in this table that
--              literally says 'team'. Nothing else grants it.
--
-- So permission here is carried only by a row that a successful read produced.
-- An empty table grants nobody the team view; an unreadable table grants nobody
-- the team view. There is no state of this table, and no failure of reading it,
-- that can be mistaken for a grant.
--
-- Re-running the whole file is safe: the table create is `if not exists`, the
-- constraint and trigger installs are drop-then-create, the functions are
-- `create or replace`, and the seed is `on conflict do nothing`, so a second
-- paste never re-grants someone who was deliberately revoked.
--
-- ===========================================================================
-- WHERE THE RULES LIVE: HERE, NOT IN THE APPLICATION.
--
-- Two rules protect this table, and both are enforced by Postgres rather than
-- by a check the application makes before it writes:
--
--   1. The last 'team' row cannot leave 'team'. Somebody always sees the team
--      board.
--   2. Only an @hiddengem.media address can hold 'team'.
--
-- Rule 1 was previously a SELECT in src/lib/capacity-access.ts followed by an
-- UPDATE or DELETE, and that shape cannot be made safe no matter how carefully
-- it is written: two admins revoking two different people at the same moment
-- both read two team viewers, both conclude they are not removing the last one,
-- and both commit. The table ends with none, /capacity sends the whole company
-- to /capacity/me, and SQL is the only way back. The gap is one PostgREST round
-- trip and it is reachable from one browser with two clicks.
--
-- So the count and the write happen inside one transaction here, in
-- capacity_access_set / capacity_access_remove, which the route calls instead
-- of writing to the table directly. The trigger below enforces the same rule on
-- anything that skips those functions - a hand-typed DELETE in the SQL editor
-- included. Rule 2 is a check constraint for the same reason: a rule the caller
-- has to remember is a rule that will be forgotten.
-- ===========================================================================

create table if not exists capacity_access (
  -- The identity. Lowercased on write by src/lib/capacity-access.ts; the check
  -- constraint is the backstop, because leshan@ and Leshan@ arriving as two
  -- rows would let a revoke look done while a second row still granted it.
  email text primary key check (email = lower(btrim(email)) and email like '%@%'),

  -- The capability, not a boolean, because the page already distinguishes two
  -- levels and the column should say which one rather than leave the reader to
  -- infer what "allowed = false" allows. 'own_week' is a real, storable value
  -- and is identical in effect to having no row at all: it exists so that a
  -- revoke leaves an auditable row (who did it, when) instead of vanishing.
  scope text not null check (scope in ('team', 'own_week')),

  created_at timestamptz not null default now(),

  -- Auditing, per the requirement that every change say who and when.
  -- updated_at is maintained by the trigger below on every UPDATE, the same
  -- shape agent_access uses. updated_by is written by the application, from the
  -- middleware-verified X-User-Email of the admin who made the change; it is
  -- null for a change made by a script through the X-Admin-Secret bypass, which
  -- carries no identity, and null therefore means "no identity was presented",
  -- never "nobody".
  updated_at timestamptz not null default now(),
  updated_by text
);

-- No `alter table ... add column if not exists` block here on purpose. This
-- migration is the only one that has ever touched this table, so there is no
-- older shape to repair, and an `add column if not exists scope text` would add
-- the column WITHOUT its not-null and check constraint - a repair that leaves
-- the one column permission depends on able to hold anything. If this table
-- ever gains a column, it gains it in a later numbered file with its
-- constraints attached.

-- Service-role only, matching every other ops table here (00077 and after) and
-- capacity_people in particular. RLS on with no policies means PostgREST's anon
-- and authenticated roles see nothing. This table decides who may read other
-- people's workload, so it is read server-side only.
alter table capacity_access enable row level security;

create or replace function update_capacity_access_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

-- drop-then-create rather than `create or replace trigger`, so the file applies
-- on any Postgres this project might be pasted into, not only 14 and up.
drop trigger if exists capacity_access_updated_at on capacity_access;
create trigger capacity_access_updated_at
  before update on capacity_access
  for each row execute function update_capacity_access_updated_at();

-- ===========================================================================
-- RULE 2: only an internal address can hold 'team'.
--
-- /capacity is an internal ops surface. The hardcoded Set this table replaced
-- had this property structurally - it contained three @hiddengem.media
-- addresses and could not contain anything else - and a table loses it unless
-- the table says so. Without this line a super admin who mistypes a client's
-- address into the Capacity Access box grants that client's login the team
-- view, and POST /api/v1/capacity/sweep gates on nothing but that grant.
--
-- 'own_week' is deliberately unconstrained: it is identical in effect to having
-- no row at all, so a row that revokes an address is allowed to name any
-- address. Only the grant is restricted.
--
-- drop-then-add rather than putting it in `create table`, so that re-pasting
-- this file onto a table that already exists installs it too. The `add` scans
-- the existing rows, so a re-paste onto a table that somehow already holds a
-- non-internal 'team' row fails loudly here instead of leaving the rule off.
alter table capacity_access drop constraint if exists capacity_access_team_is_internal;
alter table capacity_access add constraint capacity_access_team_is_internal
  check (scope <> 'team' or email like '%@hiddengem.media');
-- ===========================================================================

-- ===========================================================================
-- RULE 1: the last team viewer cannot be removed or downgraded.
-- ===========================================================================

-- How many OTHER addresses would still hold 'team' if p_email stopped holding
-- it. The answer has to be true at COMMIT time, not at snapshot time, so this
-- is not a plain count.
--
-- FOR UPDATE IS THE WHOLE POINT OF THIS FUNCTION. Under READ COMMITTED a plain
-- `select count(*) where scope = 'team'` answers from the calling statement's
-- snapshot, which can still show a row that a concurrent transaction has
-- already deleted or downgraded and not yet committed. Counting it means
-- counting a viewer who is about to disappear - which is exactly the overcount
-- that lets two revokes agree they are each leaving somebody behind. FOR UPDATE
-- blocks on that row's lock instead, and when the other transaction commits it
-- re-checks this WHERE clause against the row version that actually landed: a
-- deleted row is gone and a downgraded row no longer matches, so neither is
-- counted.
--
-- The error direction is the safe one. A concurrent INSERT of a new team viewer
-- is invisible to this count, so the answer can be too LOW, and too low means a
-- legitimate revoke is refused and the admin clicks again. It cannot be too
-- high, and too high is the answer that empties the table.
create or replace function capacity_access_team_viewers_besides(p_email text)
returns integer
language plpgsql
as $$
declare
  n integer;
begin
  select count(*) into n from (
    select 1 from capacity_access
     where scope = 'team' and email <> p_email
     for update
  ) s;
  return n;
end;
$$;

-- Set one address's scope. THE ONLY WRITE PATH THE APPLICATION USES.
--
-- pg_advisory_xact_lock serialises every caller of these two functions for the
-- rest of the transaction, so the read and the write below cannot interleave
-- with another admin's. It is taken BEFORE any row is touched, which is what
-- keeps two callers from deadlocking against each other: everybody takes this
-- lock first and the row locks second, in that order, always.
--
-- Refusals raise SQLSTATE HG001 and carry the sentence the admin should read.
-- src/lib/capacity-access.ts turns that one code into CapacityAccessRefused and
-- the route answers 409; every other SQLSTATE is a fault and answers 500. The
-- difference matters on screen: "you cannot do that" invites a different next
-- action from "that failed", and an admin told the second about the first
-- retries until something gives.
create or replace function capacity_access_set(
  p_email text,
  p_scope text,
  p_actor text default null
)
returns void
language plpgsql
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_actor text := nullif(lower(btrim(coalesce(p_actor, ''))), '');
  v_current text;
begin
  if v_email = '' or v_email not like '%@%' then
    raise exception 'A valid email is required' using errcode = 'HG001';
  end if;
  if p_scope is null or p_scope not in ('team', 'own_week') then
    raise exception 'scope must be team or own_week' using errcode = 'HG001';
  end if;
  if p_scope = 'team' and v_email not like '%@hiddengem.media' then
    raise exception
      '% is not an @hiddengem.media address, so it cannot be given the team view - /capacity is internal only',
      v_email using errcode = 'HG001';
  end if;

  perform pg_advisory_xact_lock(hashtext('capacity_access')::bigint);

  select scope into v_current from capacity_access where email = v_email;

  -- Both guards only bite when the target currently holds 'team'. Downgrading
  -- or re-saving somebody who is already own_week changes nothing and is
  -- always allowed.
  if v_current = 'team' and p_scope <> 'team' then
    -- v_actor is null for the X-Admin-Secret script bypass, which presents no
    -- identity. This guard then cannot apply - there is nobody to compare
    -- against - and the last-viewer guard below still does. That asymmetry is
    -- intended: the guard that protects the company survives an anonymous
    -- caller, the one that protects a person from herself needs to know who
    -- she is.
    if v_actor is not null and v_actor = v_email then
      raise exception
        'You cannot remove your own team-wide capacity access - ask another admin to do it if that is really what you want'
        using errcode = 'HG001';
    end if;
    if capacity_access_team_viewers_besides(v_email) = 0 then
      raise exception
        '% is the last person who can see the whole team, so moving them was refused - grant someone else the team view first',
        v_email using errcode = 'HG001';
    end if;
  end if;

  insert into capacity_access (email, scope, updated_by, updated_at)
  values (v_email, p_scope, v_actor, now())
  on conflict (email) do update
    set scope = excluded.scope,
        updated_by = excluded.updated_by,
        updated_at = now();
end;
$$;

-- Delete one row entirely. Identical in effect to setting 'own_week', minus the
-- audit trail, which is why the screen offers the toggle first.
--
-- Deleting an address that has no row is not an error: there is nothing to
-- remove and the end state is the one that was asked for.
create or replace function capacity_access_remove(
  p_email text,
  p_actor text default null
)
returns void
language plpgsql
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_actor text := nullif(lower(btrim(coalesce(p_actor, ''))), '');
  v_current text;
begin
  if v_email = '' then
    raise exception 'A valid email is required' using errcode = 'HG001';
  end if;

  perform pg_advisory_xact_lock(hashtext('capacity_access')::bigint);

  select scope into v_current from capacity_access where email = v_email;
  if v_current is null then
    return;
  end if;

  if v_current = 'team' then
    if v_actor is not null and v_actor = v_email then
      raise exception
        'You cannot remove your own team-wide capacity access - ask another admin to do it if that is really what you want'
        using errcode = 'HG001';
    end if;
    if capacity_access_team_viewers_besides(v_email) = 0 then
      raise exception
        '% is the last person who can see the whole team, so removing them was refused - grant someone else the team view first',
        v_email using errcode = 'HG001';
    end if;
  end if;

  delete from capacity_access where email = v_email;
end;
$$;

-- The same rule for everything that does NOT go through those two functions:
-- a DELETE typed into the SQL editor, a psql session, a future route that
-- forgets. This is what makes "nobody can see the whole team" an unreachable
-- state of the table rather than a state the application merely tries not to
-- create - and it is what lets the admin screen and the read-back below say so.
--
-- No advisory lock here on purpose. A row trigger fires AFTER the row it is
-- attached to has been locked by the statement, so taking the advisory lock at
-- this point would take the two locks in the opposite order from the functions
-- above and invent a deadlock. The FOR UPDATE inside
-- capacity_access_team_viewers_besides is what makes the count correct without
-- it. The remaining case - a hand-typed DELETE racing an admin's click - can
-- still deadlock, and Postgres resolves that by aborting one of them with an
-- error, which is a failed edit and not a lost team view.
create or replace function capacity_access_guard_last_team_viewer()
returns trigger
language plpgsql
as $$
begin
  -- Only losing 'team' can break the rule. Gaining it, or changing anything
  -- about a row that is already own_week, cannot.
  if old.scope = 'team' and not (tg_op = 'UPDATE' and new.scope = 'team') then
    if capacity_access_team_viewers_besides(old.email) = 0 then
      raise exception
        '% is the last person who can see the whole team - grant someone else the team view first',
        old.email using errcode = 'HG001';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists capacity_access_last_team_viewer on capacity_access;
create trigger capacity_access_last_team_viewer
  before update or delete on capacity_access
  for each row execute function capacity_access_guard_last_team_viewer();

-- TRUNCATE fires no row triggers, so without this it is the one statement that
-- can still empty the table. There is no legitimate reason to truncate this
-- table; if you genuinely need to, drop this trigger first and put it back.
create or replace function capacity_access_block_truncate()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'capacity_access cannot be truncated - it would leave nobody able to see the team board'
    using errcode = 'HG001';
end;
$$;

drop trigger if exists capacity_access_no_truncate on capacity_access;
create trigger capacity_access_no_truncate
  before truncate on capacity_access
  for each statement execute function capacity_access_block_truncate();

-- These functions write the table that decides who reads every account
-- manager's workload, so they are callable by the service role and by nobody
-- else. PostgREST grants EXECUTE to PUBLIC on new functions by default, and
-- while RLS with no policies would stop an anon caller's write anyway, "would
-- stop it anyway" is not the same as "cannot be called".
revoke execute on function capacity_access_set(text, text, text) from public;
revoke execute on function capacity_access_remove(text, text) from public;
revoke execute on function capacity_access_team_viewers_besides(text) from public;
grant execute on function capacity_access_set(text, text, text) to service_role;
grant execute on function capacity_access_remove(text, text) to service_role;

-- PostgREST resolves RPC names from a cached schema. Supabase reloads that
-- cache on DDL by itself, but a missed reload here is a 404 from
-- /rest/v1/rpc/capacity_access_set - which is to say the admin screen cannot
-- write at all - so ask for it explicitly.
notify pgrst, 'reload schema';

-- ===========================================================================
-- Seed: the three addresses that were hardcoded in
-- src/lib/internal-access.ts as CAPACITY_MANAGEMENT_EMAILS, copied from that
-- file rather than typed from memory. PLAN 7a: Dustin the CEO, Gillian the
-- operations manager, and Leshan as the owner. Behaviour is therefore identical
-- the moment this is applied - nobody gains the team view and nobody loses it.
--
-- `on conflict do nothing` is load bearing on re-paste: if Gillian has since
-- been moved to own_week from the admin screen, pasting this file again must
-- not silently hand the team view back to her.
-- ===========================================================================
insert into capacity_access (email, scope, updated_by)
values
  ('dustin@hiddengem.media',  'team', 'migration 00092'),
  ('gillian@hiddengem.media', 'team', 'migration 00092'),
  ('leshan@hiddengem.media',  'team', 'migration 00092')
on conflict (email) do nothing;

-- Read this back after pasting. Expect 3 rows, all three of them 'team':
--
--   select scope, count(*) from capacity_access group by scope;
--
-- If the 'team' count is ever 0, nobody can see the team board and the admin
-- screen at /admin (Capacity Access tab) is the place to fix it. Once this file
-- has been applied that count cannot reach 0 through any write - the trigger
-- above refuses the last one, from the application and from the SQL editor
-- alike - so a zero means the guard is not installed: this file was never
-- pasted, or it was pasted before the trigger existed, or the trigger was
-- dropped. Check for it before looking anywhere else:
--
--   select tgname from pg_trigger
--    where tgrelid = 'capacity_access'::regclass and not tgisinternal;
--
-- Expect capacity_access_updated_at, capacity_access_last_team_viewer and
-- capacity_access_no_truncate.
--
-- Worth pasting into the SQL editor once, after applying, to watch it refuse -
-- both of these should error rather than succeed:
--
--   delete from capacity_access;                   -- last one refused
--   insert into capacity_access (email, scope)
--   values ('someone@gmail.com', 'team');          -- constraint refused
