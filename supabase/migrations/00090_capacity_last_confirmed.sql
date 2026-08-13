-- Capacity: the confirmation stamp, and the end of weekly deletion.
--
-- THE CONTRACT FOR EVERY CAPACITY TABLE IS supabase/migrations/CAPACITY_SCHEMA.md.
-- Read it before editing this file.
--
-- MUST BE PASTED BY HAND into the Supabase SQL editor, after 00085. Migrations in
-- this project are NOT applied on deploy, and until this runs the snapshot writer
-- cannot write at all: it emits last_confirmed_at on every row, PostgREST rejects an
-- unknown column with PGRST204, and persistSnapshot reports that as an error rather
-- than dropping the column and carrying on. That is deliberate and it is the loud
-- direction: a half-pasted migration must stop the week being written, not write a
-- week that quietly cannot be told apart from a fresh one.
--
-- Idempotent. Safe to paste repeatedly.
--
-- ---------------------------------------------------------------------------------
-- WHY THIS EXISTS: NOTHING IS EVER DELETED FROM THE WEEKLY TABLES
-- ---------------------------------------------------------------------------------
-- Two rounds ago the writer gained a RETRACTION: a complete sweep deleted stored
-- client rows it no longer emitted, so that a client moving between managers mid-week
-- did not end up counted under both of them. The trade was wrong and it has been
-- withdrawn. A stale row OVERSTATES load, which PLAN 8c calls the safe direction. A
-- deleted row UNDERSTATES it, which 8c forbids in those words, and it understates it
-- PERMANENTLY, because nothing re-reads a past week and PLAN 4f's calibration reads
-- these two tables and nothing else.
--
-- Deletion produced three measured losses, all of them from ordinary events:
-- one retyped name in tenants.account_manager (PLAN 7a counts six wrong values in
-- that column in production today) deleted a client's whole week; an Asana board that
-- simply stopped being listed, inside the sweep's own vanished-board tolerance, was
-- read as "the work finished" and deleted; and a client key that came back stripped of
-- its attributes flipped an on-sheet row to off-sheet in place, which converted a
-- protected row into a deletable one.
--
-- So the writer no longer deletes. It CONFIRMS. A row a sweep re-reads and re-writes
-- gets a fresh last_confirmed_at; a row it no longer emits keeps its values and keeps
-- its old stamp, and src/components/capacity/read.ts renders it as stale rather than
-- as current. The double-count that retraction existed to prevent is resolved on the
-- READ side instead: when one week holds one client under two people, the row with the
-- newer stamp is the current assignment and the older one is reported as superseded.
--
-- ---------------------------------------------------------------------------------
-- last_confirmed_at, AND HOW IT DIFFERS FROM captured_at
-- ---------------------------------------------------------------------------------
-- captured_at   when the sweep behind this row READ Asana. It is what the page's
--               freshness line states, and buildSnapshot lets a backfill override it
--               so that a backfilled week states its own capture time.
-- last_confirmed_at
--               when a sweep last asserted THIS ROW IS STILL TRUE. It is what decides
--               whether the row counts as current.
--
-- Today every confirmed write sets both from the same value, so a row's two stamps are
-- equal. That is stated rather than hidden: the columns are separate because the two
-- questions are separate, and the reader must ask the second one. A future writer that
-- re-confirms a row without recapturing it, or a backfill that states an old capture
-- time for a row it has just confirmed, makes them diverge; a reader written against
-- captured_at would then silently answer the wrong question.
--
-- Backfilled from captured_at rather than from now(): a row already in the table was
-- confirmed when it was captured, and stamping every historical row with the moment
-- somebody pasted this file would erase exactly the distinction the column is for.

alter table capacity_client_weeks add column if not exists last_confirmed_at timestamptz;
update capacity_client_weeks set last_confirmed_at = captured_at where last_confirmed_at is null;
alter table capacity_client_weeks alter column last_confirmed_at set default now();
alter table capacity_client_weeks alter column last_confirmed_at set not null;

alter table capacity_person_weeks add column if not exists last_confirmed_at timestamptz;
update capacity_person_weeks set last_confirmed_at = captured_at where last_confirmed_at is null;
alter table capacity_person_weeks alter column last_confirmed_at set default now();
alter table capacity_person_weeks alter column last_confirmed_at set not null;

-- The read pattern staleness needs: one week, every row, newest stamp per client. The
-- existing capacity_client_weeks_week index leads with week_start and serves it; this
-- adds the stamp so the supersession comparison does not re-sort the week.
create index if not exists capacity_client_weeks_week_confirmed
  on capacity_client_weeks (week_start desc, last_confirmed_at desc);

-- ---------------------------------------------------------------------------------
-- THE SWEEP LEDGER LEARNS WHAT THE WEEKLY WRITE DID
-- ---------------------------------------------------------------------------------
-- The retraction counters were written by persistSnapshot and read by NOTHING outside
-- its own proof script. A sweep that deleted three client weeks logged the same line
-- as a healthy one and stamped capacity_sweeps 'succeeded'. Deletion is gone, but the
-- lesson is not: a counter with no reader is not a trace. These four columns are
-- written by netlify/functions/capacity-sweep-bg-background.mts on every run, and
-- rows_attributeless additionally stamps the run 'partial', because a client whose
-- attributes stopped arriving is the loader failure that used to be invisible.
alter table capacity_sweeps add column if not exists snapshot_rows_written integer;
alter table capacity_sweeps add column if not exists snapshot_person_weeks_written integer;
alter table capacity_sweeps add column if not exists snapshot_rows_unconfirmed integer;
alter table capacity_sweeps add column if not exists snapshot_rows_attributeless integer;
