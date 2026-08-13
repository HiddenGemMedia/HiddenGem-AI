-- Capacity: provenance on the Asana-project-to-client map, so it can be filled
-- in by a matcher without a machine ever overwriting a person.
--
-- APPLY THIS BY HAND. Migrations are not applied by the deploy in this project
-- (the Netlify build is `node scripts/build-functions.mjs && next build` and
-- nothing else), so paste this file into the Supabase SQL editor. Re-running the
-- whole file is safe: every statement is idempotent and none of them touches a
-- stored value.
--
-- REQUIRES 00087_capacity_sweep_state.sql, which creates capacity_client_map.
-- This file only adds columns to it, so pasting it first does nothing useful and
-- errors on the missing table.
--
-- ---------------------------------------------------------------------------
-- WHAT CHANGED, AND WHY THE 00087 COMMENT NO LONGER READS THE SAME WAY
-- ---------------------------------------------------------------------------
-- 00087 says of this table: "Written by: A human. Nothing writes it
-- automatically and nothing should." That was the right call while the only
-- alternative on the table was a bare name join, which is the failure PLAN
-- section 7 documents one table over (Anna on our client records is Ananya Arora
-- in Asana; joining by name produced two rows that both looked fine and were both
-- wrong).
--
-- The decision has changed, and the reason it can change is that the matcher is
-- no longer a name join. src/lib/capacity/client-map.ts runs the SAME
-- exact-then-unique-prefix matcher that /api/v1/admin/sync-sheet has been running
-- against this client list for months, and it REFUSES rather than guesses: a
-- board whose name prefix-relates to two clients gets no row at all, and a board
-- that resolves to nothing gets no row at all. An unmapped board keeps reporting
-- under `asana:<project gid>`, exactly as it does today, and shows up at the top
-- of a review queue at /admin/capacity-client-map weighted by the open work
-- riding on it.
--
-- What that costs is the ability to tell a machine's row from a person's, which
-- is what these columns buy. Without manual_override there is no way for a second
-- run to know that somebody already looked at an ambiguous board and decided it,
-- and a matcher that silently reverts last week's human decision is worse than no
-- matcher. src/lib/capacity/client-map.ts REFUSES TO WRITE ANYTHING until the
-- column below exists, rather than guessing that the rows it found are its own.
--
-- The empty state is still honest and still reachable: nothing runs on a
-- schedule, the match runs when a person presses the button on that screen.

-- How the mapping was arrived at.
--   exact  - the board name and the client name normalize to the same key.
--   prefix - one is a prefix of the other and exactly ONE client answered.
--   manual - a person decided it.
-- Null means the row predates this migration, which is a real state: 00087 has
-- been pastable since 13 Aug and any row already in the table was hand-inserted
-- with no column to say so.
alter table capacity_client_map add column if not exists match_confidence text;

alter table capacity_client_map drop constraint if exists capacity_client_map_confidence;
alter table capacity_client_map add constraint capacity_client_map_confidence
  check (match_confidence is null or match_confidence in ('exact', 'prefix', 'manual'));

-- THE FLAG NO RE-RUN MAY TOUCH. True means a person decided this row, and
-- applyProposals in src/lib/capacity/client-map.ts skips it and counts it as
-- preserved rather than overwriting it. Defaults false so a row written by the
-- matcher is auto by arriving, and a row a person writes has to say so.
alter table capacity_client_map add column if not exists manual_override boolean not null default false;

-- When the mapping was last decided. Distinct from updated_at, which moves for
-- any write; this one answers "how old is this decision".
alter table capacity_client_map add column if not exists matched_at timestamptz;

-- The board's name AT THE TIME IT WAS MATCHED, recorded as provenance and never
-- read as an identity. The gid is the identity. This column is what makes an
-- Asana rename visible: a stored name that no longer matches the live board is
-- the signal that a mapping decided against one client is now sitting on a board
-- called something else.
alter table capacity_client_map add column if not exists asana_project_name text;

-- A row a person decided has to say what they decided and why. The CHECK below
-- is deliberately about manual rows only: an auto row's reasoning is its
-- confidence value plus the two names, which the code writes on every pass.
alter table capacity_client_map drop constraint if exists capacity_client_map_manual_is_labelled;
alter table capacity_client_map add constraint capacity_client_map_manual_is_labelled
  check (manual_override = false or match_confidence = 'manual');

-- The review screen asks "which of these did a person decide" on every load, and
-- the sweep reads the whole table in one shot, so the only index worth having is
-- the one that makes the manual subset cheap to find.
create index if not exists capacity_client_map_manual_idx
  on capacity_client_map (manual_override)
  where manual_override = true;

-- Backfill: rows that existed before this migration were, by definition, put
-- there by a person - nothing else could have written them. Marking them manual
-- is what stops the first auto run from treating somebody's hand-entered mapping
-- as its own and overwriting it.
--
-- Guarded on match_confidence being null so re-pasting this file never re-marks
-- a row the matcher has since written.
update capacity_client_map
   set match_confidence = 'manual',
       manual_override  = true,
       matched_at       = coalesce(matched_at, updated_at, created_at, now())
 where match_confidence is null;

-- Read this back after pasting. Expect the four columns to exist, and every row
-- that was already in the table to read as manual:
--
--   select match_confidence,
--          manual_override,
--          count(*)
--     from capacity_client_map
--    group by 1, 2
--    order by 3 desc;
