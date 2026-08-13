-- Capacity: the email-keyed staff registry (PLAN section 7, "Join people by
-- identity, never by name").
--
-- APPLY THIS BY HAND before deploying anything that reads it. Migrations in
-- this project are NOT applied by the deploy (the Netlify build is just
-- `npm run build`), so paste this file into the Supabase SQL editor yourself.
-- Until you do, src/lib/capacity/people.ts throws on every read and the admin
-- screen at /admin/capacity-people shows the error instead of an empty list.
-- See MIGRATION_RUNBOOK.md, "Schema migration ordering".
--
-- WHY THIS TABLE EXISTS, in one measured fact: Asana calls her Ananya Arora
-- (gid 1210381119159015, ananya@hiddengem.media) and our client records call
-- her Anna. A name join produces two rows that both look fine and are both
-- wrong - Anna with clients and no work, Ananya with work and no clients.
-- Every join between Asana and the CRM sheet goes through the email in this
-- table, and a name that is not in it resolves to nothing rather than to a
-- guess.
--
-- Re-running the whole file is safe. The seed is `on conflict do nothing`, so
-- a second paste never overwrites a hand-entered alias, a corrected display
-- name or a deactivation. That is the point: the aliases are the one thing
-- here that no API can supply, so they must survive re-application.

create table if not exists capacity_people (
  -- The identity. Lowercased on write by src/lib/capacity/people.ts; the check
  -- constraint is the backstop, because leshan@ and Leshan@ arriving as two
  -- rows is exactly the split-identity failure this table exists to prevent.
  email text primary key check (email = lower(btrim(email)) and email like '%@%'),

  -- What a human is called on screen. Display names stay as they are (PLAN 7);
  -- nothing joins on this column.
  display_name text not null check (btrim(display_name) <> ''),

  -- Asana user gid, as a string: Asana gids exceed 2^53 and must never touch a
  -- JS number. Nullable because someone can be in the CRM sheet before they
  -- have an Asana seat. Unique so two rows cannot claim the same Asana user.
  asana_gid text unique,

  -- How this person is spelled in the CRM sheet, when it differs from
  -- display_name. Stored lowercased and whitespace-collapsed by people.ts,
  -- which also matches display_name implicitly, so the common case needs no
  -- alias at all. HAND-ENTERED: the sheet spelling cannot be derived from any
  -- API, which is why /admin/capacity-people exists.
  --
  -- Uniqueness across rows is enforced in the API route, not here: Postgres
  -- exclusion constraints do not support GIN, and `&&` overlap on text[] has
  -- no btree/GiST opclass without an extension. The resolver treats a
  -- collision that reaches the table anyway as ambiguous and unresolved - it
  -- never picks one. Two defences, neither of them a guess.
  sheet_aliases text[] not null default '{}',

  -- Title OVERRIDE, normally empty. PLAN 7a: titles come from the CRM sheet
  -- (a name in its Account Manager column is an account manager, a name in its
  -- Marketing Assistant column is a marketing assistant), gated by this
  -- registry so that the six client-side contacts sitting in that column
  -- cannot be titled as staff. Exactly two people are hardcoded, seeded below
  -- and re-asserted in people.ts, because neither carries clients and so
  -- neither appears in the sheet at all: Dustin is CEO, Gillian is Operations
  -- Manager. An unknown title is blank. It is never guessed.
  role_title text,

  -- Still with the company. Inactive people keep resolving - last quarter's
  -- Asana tasks still carry their gid and must still attribute correctly - but
  -- callers filter them off the live board.
  active boolean not null default true,

  -- Whether this person appears on the client-capacity board. PLAN 7: Aidan,
  -- AnhTuan, Brandon, Dustin, Gillian, Kyle, Pooja, Shawal and Leshan are
  -- engineering and management and do not belong on a client-capacity view.
  -- They are still IN the registry, because their Asana gids appear on tasks
  -- and because 7a needs Dustin and Gillian titled wherever they are named.
  -- Defaults false: a person added to the registry must be put on the board
  -- deliberately, never by arriving.
  --
  -- WHAT SETTING THIS TO false ACTUALLY DOES, because it is more than it looks:
  -- capacity_person_weeks keeps that person's historical rows for ever (nothing
  -- deletes them; the snapshot writer simply stops adding new ones), so
  -- loadFleet in src/components/capacity/read.ts filters the week's rows against
  -- this column on every read, and it must remove them from the FRESHNESS
  -- arithmetic as well as from the chart. The board's header is dated by the
  -- OLDEST captured_at among the rows it is showing, so an abandoned row taken
  -- off the board on Monday made Thursday's board announce "Read 3 days ago"
  -- over figures that were thirty minutes old - with no warning anywhere,
  -- because the sweep that wrote that row had completed successfully.
  --
  -- The filter stands down when capacity_people cannot be read at all, so an
  -- unapplied migration degrades to a named banner rather than to a board with
  -- nobody on it. Both halves are asserted in
  -- scripts/capacity-registry-proof.ts, section C.
  on_capacity_board boolean not null default false,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Service-role only, matching every other ops table here (00077 and after).
-- RLS on with no policies means PostgREST's anon and authenticated roles see
-- nothing; this table is staff email addresses and is read server-side only.
alter table capacity_people enable row level security;

-- The fleet sweep reads the board in one shot.
create index if not exists capacity_people_board_idx
  on capacity_people (on_capacity_board, active);

-- Seed: every current Asana workspace member, read from the Asana users
-- endpoint on 13 Aug 2026. Emails, display names and gids are all API-verified
-- - not one of them is typed from memory. What is NOT seeded is the alias
-- column, because no API knows how the CRM sheet spells anyone.
--
-- The single exception is Anna, which PLAN section 7 records as a checked fact
-- rather than an inference. Everyone else starts with no alias, so a sheet
-- lookup for them returns "unresolved" until a human enters the spelling at
-- /admin/capacity-people. Unresolved is the correct starting state. A seeded
-- guess would be the failure this table was built to prevent.
--
-- on_capacity_board follows PLAN 7 exactly: the nine names it lists as
-- engineering and management are false, the remaining ten are true.
insert into capacity_people
  (email, display_name, asana_gid, sheet_aliases, role_title, active, on_capacity_board)
values
  -- On the board: the ten who carry clients.
  ('alicia@hiddengem.media',   'Alicia Morin',       '1208693487812253', '{}',       null, true, true),
  ('ananya@hiddengem.media',   'Ananya Arora',       '1210381119159015', '{"anna"}', null, true, true),
  ('charlotte@hiddengem.media','Charlotte Pickering','1209071921335447', '{}',       null, true, true),
  ('chiara@hiddengem.media',   'Chiara Henry',       '1212990093555478', '{}',       null, true, true),
  ('kristal@hiddengem.media',  'Kristal Mae Puguan', '1213441027222360', '{}',       null, true, true),
  ('lily@hiddengem.media',     'Lily Phanthavong',   '1211757526788575', '{}',       null, true, true),
  ('lucca@hiddengem.media',    'Lucca Maggiolo',     '1215503958153915', '{}',       null, true, true),
  ('makenna@hiddengem.media',  'Makenna Moran',      '1208671892851206', '{}',       null, true, true),
  ('nicole@hiddengem.media',   'Nicole Araya',       '1210864107154407', '{}',       null, true, true),
  ('vicky@hiddengem.media',    'Vicky Si',           '1211757087004862', '{}',       null, true, true),

  -- Off the board: engineering and management. Registered so their Asana gids
  -- resolve to a name instead of showing up as unknown assignees.
  ('dustin@hiddengem.media',   'Dustin Baker',       '1207475826416954', '{}', 'CEO',                true, false),
  ('gillian@hiddengem.media',  'Gillian Conley',     '1207475789006758', '{}', 'Operations Manager', true, false),
  ('aidan@hiddengem.media',    'Aidan Peet',         '1208850936881906', '{}', null, true, false),
  ('anhtuan@hiddengem.media',  'AnhTuan Bui',        '1207045074636326', '{}', null, true, false),
  ('brandon@hiddengem.media',  'Brandon Nguyen',     '1210329971733279', '{}', null, true, false),
  ('kyle@hiddengem.media',     'Kyle Zinger',        '1210336644440935', '{}', null, true, false),
  ('leshan@hiddengem.media',   'Leshan Patterson',   '1210381262529346', '{}', null, true, false),
  ('pooja@hiddengem.media',    'Pooja Murugavel',    '1211931977574978', '{}', null, true, false),
  ('shawal@hiddengem.media',   'Shawal Nazir',       '1209468747398139', '{}', null, true, false)
on conflict (email) do nothing;

-- Read this back after pasting. Expect 19 rows, 10 on the board, and exactly
-- one alias ("anna" against ananya@hiddengem.media):
--
--   select count(*) as people,
--          count(*) filter (where on_capacity_board) as on_board,
--          count(*) filter (where cardinality(sheet_aliases) > 0) as with_alias
--   from capacity_people;
