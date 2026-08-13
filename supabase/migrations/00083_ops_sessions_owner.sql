-- ops_sessions had no owner column, so every Jarvis transcript was readable by
-- anyone with a dashboard login: the list route handed back the 30 newest
-- titles (the first 80 chars of someone's first message), the messages route
-- returned any transcript in full by id, delete removed anyone's session, and
-- a known id passed as sessionId replayed a colleague's last 20 messages into
-- your own chat as history. Sessions become per-user, exactly as ops_tasks did
-- in 00057: owner_email is the verified login email, set server-side from the
-- middleware header and never from client input.
--
-- APPLY THIS BEFORE DEPLOYING the matching code. Migrations in this project are
-- applied by hand (Netlify build is just `npm run build`), so the code ships
-- first unless someone pastes this in. The routes probe for both columns and
-- degrade rather than 500, but in that window nobody can list, open or resume
-- any session at all. See MIGRATION_RUNBOOK.md, "Schema migration ordering".
--
-- Re-running the whole file is safe, including after a paste that stopped
-- half way. That is not free - it is bought by the two guards on the
-- session_key backfill below (`owner_email is null`, and the `not exists`
-- collision check). Without them the backfill aborts with 23505 the moment any
-- user has typed a live service key as a Jarvis message, and in the Supabase
-- SQL editor a single failing statement rolls the entire paste back, so the
-- documented recovery from a half-applied 00083 would itself stop working.
-- Do not remove those guards on the grounds that they look redundant.
alter table ops_sessions add column if not exists owner_email text;

-- Ownership alone is not enough, and shipping it alone is actively unsafe.
-- Three service callers get-or-create a session under a fixed key, and until
-- now that key WAS the title: 'gchat:<space>:<email>' (the Google Chat bridge),
-- 'debug:chat-events' (webhook verification failures), 'jarvis:accuracy-report'
-- (the nightly grader). The title of a dashboard session is the first 80 chars
-- of whatever the user typed. Same column, two namespaces, one of them
-- attacker-controlled: a user could type a colleague's future Chat session key
-- as their message, own the resulting row, and wait for the bridge to resolve
-- it and write the colleague's transcript into a session they can read. The
-- format is derivable (the space id is visible in the Chat URL), so filtering
-- the string is a guess, not a fix. The namespaces are separated by column
-- instead: service callers resolve ONLY by session_key, and no user-facing
-- path writes that column.
alter table ops_sessions add column if not exists session_key text;

-- Move the existing keys off title so Google Chat conversations keep their
-- continuity across the deploy. Newest row per key only - that is the row the
-- resolvers already picked (order by created_at desc, limit 1). Sessions that
-- the "fresh start" command archived ('<key>:archived:<ts>') gave their key up
-- deliberately and must not reclaim it.
--
-- Two guards, both load-bearing, both about the same fact: `title` is
-- user-typed text, so a dashboard row can carry a title that looks exactly like
-- a service key.
--
--   owner_email is null - a service session has no owner at the moment its key
--     is moved (the column is created empty two statements above, and in a
--     half-applied 00083 the bridge refuses to create anything at all - see
--     titleFallbackAllowed in src/lib/ops-agent/session-schema.ts). So an owned
--     row bearing a service-key title is by construction a user's chat session,
--     and handing it the key would point the Google Chat bridge, the webhook
--     debug log or the nightly grader at a session that user can read.
--   not exists (... x.session_key = c.title) - the key may already be taken,
--     either by a previous run of this file or by live code that keyed the row
--     itself. Writing it again violates ops_sessions_session_key_unique below
--     with SQLSTATE 23505, which in the SQL editor's single-transaction paste
--     rolls back the entire migration. Verified on Postgres 17.6: without this
--     clause, one already-keyed 'jarvis:accuracy-report' row plus one user row
--     titled the same aborts the statement.
--
-- Rows excluded by either guard keep session_key null, which means they are
-- ordinary user sessions and nothing resolves them - the correct outcome, not a
-- degraded one.
with candidate as (
  select id,
         title,
         row_number() over (partition by title order by created_at desc) as rn
  from ops_sessions
  where session_key is null
    and owner_email is null
    and (
      (title like 'gchat:%' and title not like '%:archived:%')
      or title in ('debug:chat-events', 'jarvis:accuracy-report')
    )
)
update ops_sessions s
set session_key = c.title
from candidate c
where s.id = c.id
  and c.rn = 1
  and not exists (select 1 from ops_sessions x where x.session_key = c.title);

-- The two service keys with no human behind them must belong to nobody, and
-- until now nothing in this file or in the code said so out loud.
--
-- The gchat owner backfill below deliberately skips them, so a row that reached
-- the keyed state with an owner already on it - possible before the
-- `owner_email is null` guard above existed, and possible again for any row
-- keyed by live code during a half-applied 00083 - kept that owner forever.
-- What lands in these two sessions is decoded token claims from unverified
-- callers (debug:chat-events) and flagged excerpts from EVERY user's
-- transcripts (jarvis:accuracy-report), so an owner on either is the leak this
-- migration exists to close, wearing the migration's own key.
--
-- Idempotent: on a clean database it matches nothing. The same invariant is
-- enforced in three more places so it does not depend on anyone re-pasting
-- this - getOrCreateServiceSession clears a stray owner on the next webhook or
-- cron run, and the sessions list and transcript routes refuse to serve these
-- keys whatever owner_email says.
update ops_sessions
set owner_email = null
where session_key in ('debug:chat-events', 'jarvis:accuracy-report')
  and owner_email is not null;

-- Give the existing Google Chat sessions their owner. Keying them above is only
-- half of keeping their continuity: getOrCreateServiceSession finds them by
-- session_key from the sender's very next message, so the insert branch that
-- stamps owner_email is never reached again, and without this statement every
-- Chat conversation that predates the migration would keep owner_email null
-- forever - invisible in its own owner's session list, 404 on its own
-- transcript. That is the whole existing Chat population, since the backfill
-- above keys all of it.
--
-- This is NOT the "guess the owner" the block below refuses. The key was built
-- server-side as 'gchat:<space>:<verified sender email>', so the address is
-- already in the row; the tail of the key is read back, not inferred. Only
-- gchat keys qualify - debug:chat-events and jarvis:accuracy-report have no
-- human behind them and must stay null. The tail must look like an email, so a
-- malformed key is skipped rather than written as an owner.
--
-- It overwrites a disagreeing owner rather than only filling nulls, because a
-- gchat row whose owner is not the address in its own key can only have been
-- claimed by someone else - which is the hijack this migration closes - and
-- `is distinct from` makes THIS statement a no-op on re-run (it is the one
-- statement here whose idempotency is unconditional: after the first run every
-- matching row already equals the value, so the predicate matches nothing).
-- Note the non-gchat service keys are handled above, not here: reading an owner
-- out of 'debug:chat-events' or 'jarvis:accuracy-report' is impossible because
-- there is no human in them to read.
update ops_sessions
set owner_email = lower(substring(session_key from '([^:]+)$'))
where session_key like 'gchat:%'
  and session_key ~ ':[^:@[:space:]]+@[^:@[:space:]]+\.[^:@[:space:]]+$'
  and owner_email is distinct from lower(substring(session_key from '([^:]+)$'));

-- One session per service key (the reason 00055 existed), now enforced on the
-- column that actually is the key.
create unique index if not exists ops_sessions_session_key_unique
  on ops_sessions (session_key)
  where session_key is not null;

-- 00055 put that uniqueness on title, back when title was the key. It has to
-- go with it: while it stands, a user whose message text matches a service key
-- gets a duplicate-key error on their OWN session insert, which both denies
-- them the chat and works as an oracle for "is this colleague's Chat session
-- live right now". Titles are free-form user text and are unique to nothing.
drop index if exists ops_sessions_title_keyed_unique;

-- Ownership of the remaining rows that predate this column is NOT guessed.
-- 00057 could hand old ops_tasks to the platform owner because they were his.
-- These are not: they were written by several different people, so any guess
-- would hand one person everyone else's transcripts, which is the leak this
-- migration exists to close. The Google Chat rows above are the one exception
-- and they are not a guess - their verified sender is spelled out inside their
-- own key. Every other pre-00083 row stays null, every route filters on
-- `owner_email = <caller>`, and null matches nothing in Postgres, so those old
-- sessions become invisible to everyone rather than visible to the wrong
-- person. Losing them is the accepted cost; nothing in the UI lists sessions
-- today.
--
-- Going forward null is NOT a leftover state, it is a deliberate one, and only
-- for the two sessions with no human behind them at all:
--   debug:chat-events     - decoded token claims from unverified callers.
--   jarvis:accuracy-report - flagged excerpts from EVERY user's transcripts.
-- Owning either would mean putting other people's content in one person's
-- session list, so both are read from this table or from the function logs,
-- never through the dashboard. Every other path now sets an owner: the Google
-- Chat bridge stamps the verified Chat sender (it is their transcript), and a
-- scheduled run stamps the automation's notify_email, else OPS_MANAGER_EMAIL -
-- the identity the run acts as and mails its result to.

-- Serves the list query: owner's sessions, newest first, capped at 30.
create index if not exists ops_sessions_owner_idx on ops_sessions (owner_email, created_at desc);
