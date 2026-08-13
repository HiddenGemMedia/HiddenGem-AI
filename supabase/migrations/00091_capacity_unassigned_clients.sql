-- Capacity: the clients that fall outside every figure the board prints.
--
-- THE CONTRACT FOR EVERY CAPACITY TABLE IS supabase/migrations/CAPACITY_SCHEMA.md.
-- Read it before editing this file.
--
-- MUST BE PASTED BY HAND into the Supabase SQL editor, after 00087 and 00090.
-- Migrations in this project are NOT applied on deploy - the Netlify build is
-- `node scripts/build-functions.mjs && next build` and nothing else.
--
-- Idempotent. Safe to paste repeatedly.
--
-- ---------------------------------------------------------------------------------
-- WHY: A TILE THAT COULD NOT RENDER, OVER A LOSS NOTHING COUNTED
-- ---------------------------------------------------------------------------------
-- src/components/capacity/read.ts set `unassignedClients` to the literal null and
-- CAPACITY_SCHEMA.md recorded, correctly, that no source stored it. The consequence
-- was that the fleet view's "outside every figure here" tile was unreachable in every
-- state the route can be in, so the board had no way at all to say how many clients
-- fall outside every number on it.
--
-- The count was not missing. It was being LOOKED AT and discarded. `loadCapacityInputs`
-- in src/lib/capacity/asana-sweep.ts walks every active tenant and skips three kinds:
--
--   clients_owner_blank        nobody is in the client record's account-manager cell.
--   clients_owner_unresolved   the cell names somebody the staff registry cannot
--                              resolve - a misspelling, a client-side contact, or
--                              somebody who has left. PLAN 7a counts six such values
--                              sitting in that column in production today.
--   clients_owner_off_board    it resolves to a real person whose on_capacity_board is
--                              false. src/lib/capacity/people.ts defaults that column
--                              to false for anybody added without the flag, so this is
--                              the ordinary state of a newly registered manager.
--
-- A skipped tenant gets no capacity_client_weeks row. Its load is therefore absent
-- from every weight, every client count and every late figure on the page, and no
-- reader can recover it afterwards, because the row that would prove the client exists
-- is precisely the row that was not written. PLAN 8c: when the sources disagree, err
-- toward showing more load, never less. A client silently dropped at write time is
-- that rule broken in the expensive direction, and the only place it can be counted is
-- where it happens.
--
-- ---------------------------------------------------------------------------------
-- WHY ON THE LEDGER, AND WHY week_start IS PART OF THE FIX RATHER THAN A CONVENIENCE
-- ---------------------------------------------------------------------------------
-- This is a fact about a RUN: the sweep that read the client list is the only thing
-- that saw these tenants. But the page renders a WEEK.
--
-- CAPACITY_SCHEMA.md already states, about capacity_person_load, that joining a live
-- aggregate onto a weekly view is how a figure ends up disagreeing with the chart
-- beside it, and that is exactly the trap this column set would fall into if the
-- reader took "the newest ledger row". On Monday at 00:05 the newest run belongs to
-- the new week while the board still renders last week, and the tile would print the
-- new week's count over the old week's figures with nothing on screen saying so.
--
-- So the ledger records WHICH WEEK the run wrote, the reader filters on it, and the
-- tile states the run's own timestamp in words. Nothing else in read.ts changes: the
-- freshness line and the truncation banner still read the newest run overall, because
-- "has a sweep failed since" is a question about now rather than about the week.
alter table capacity_sweeps add column if not exists week_start date;
alter table capacity_sweeps add column if not exists clients_owner_blank integer;
alter table capacity_sweeps add column if not exists clients_owner_unresolved integer;
alter table capacity_sweeps add column if not exists clients_owner_off_board integer;

-- NULLABLE ON PURPOSE, AND NULL IS NOT ZERO. A run that died before it reached
-- loadCapacityInputs counted nothing, and stamping that as 0 would print "no clients
-- are being dropped" over a week nobody measured - the same class of lie as
-- snapshot_rows_unconfirmed, which 00090 keeps nullable for the same reason. The
-- reader skips a row whose counts are null and takes the most recent run for the week
-- that actually recorded them; when no run did, the tile is omitted rather than shown
-- at zero.

-- The read pattern the tile needs: newest recorded run for one week. The existing
-- capacity_sweeps_started index leads with started_at and cannot serve the week
-- filter, so this leads with the week.
create index if not exists capacity_sweeps_week_started
  on capacity_sweeps (week_start desc, started_at desc);
