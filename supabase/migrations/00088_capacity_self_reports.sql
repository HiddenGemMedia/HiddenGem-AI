-- Capacity dashboard, PLAN section 5: the weekly self-declaration.
--
-- THE CONTRACT FOR EVERY CAPACITY TABLE IS supabase/migrations/CAPACITY_SCHEMA.md.
--
-- MUST BE PASTED BY HAND. Migrations are NOT applied on deploy in this project.
--
-- src/components/capacity/self-report-action.ts has been upserting this table since
-- it was written and no migration defined it. Same class of failure as the sweep's
-- three tables, and it was slightly better hidden: the action already special-cases
-- Postgres 42P01 and tells her in plain words that "the capacity_self_reports table
-- has not been created in this project yet". A good error message for a condition
-- that should not have been reachable is still an unshipped feature.
--
-- PLAN section 5 is the reason it matters more than its size suggests. Section 4b
-- found real variance the data does not explain - Nicole at load 32 and 65% overdue
-- against Alicia at 38 and 11% - and this is the only place the unquantified half of
-- that gets recorded. When her answer and the calculated band disagree, PLAN 5 says
-- that disagreement is the most useful thing on the page, so both are shown rather
-- than averaged. That only works if the answer is stored.
--
-- Idempotent.

create table if not exists capacity_self_reports (
  id                    uuid primary key default gen_random_uuid(),

  -- The Monday of the ISO week, UTC, matching how the snapshot writer keys a week.
  -- Both sides compute it in UTC so a server in another timezone cannot file her
  -- answer against a week the snapshot does not have.
  week_start            date not null,

  -- The registry key, per PLAN section 7. It is NOT a parameter of the server
  -- action: the action writes the email it proved from the session cookie, so there
  -- is no argument anywhere that can name a different person. Deliberately not a
  -- foreign key to capacity_people, for the same reason the weekly tables are not: a
  -- person who leaves must not take her answers with her when her registry row is
  -- deleted.
  person_email          text not null,

  -- room | about_right | underwater. PLAN section 5's three answers, constrained
  -- here as well as in the action. The action is one writer; a backfill or a fix-up
  -- script is another, and a fourth value would silently render as no answer at all
  -- rather than as a bad one.
  value                 text not null,

  -- What she wrote, if anything. PLAN section 5's "log unquantified work": a short
  -- note for escalations, client calls, firefighting - the work that never became an
  -- Asana task.
  note                  text,

  -- The rough weight she put on that work, in proxy points. Feeds PersonLoadInput's
  -- unquantifiedWeight in src/lib/capacity/weight.ts, which keeps it visible as its
  -- own contribution rather than folding it into a total.
  unquantified_weight   numeric,

  reported_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),

  constraint capacity_self_reports_week_person_key unique (week_start, person_email)
);

alter table capacity_self_reports add column if not exists note text;
alter table capacity_self_reports add column if not exists unquantified_weight numeric;
alter table capacity_self_reports add column if not exists reported_at timestamptz not null default now();
alter table capacity_self_reports add column if not exists created_at timestamptz not null default now();

alter table capacity_self_reports drop constraint if exists capacity_self_reports_value_known;
alter table capacity_self_reports add constraint capacity_self_reports_value_known
  check (value in ('room', 'about_right', 'underwater'));

alter table capacity_self_reports drop constraint if exists capacity_self_reports_email_lower;
alter table capacity_self_reports add constraint capacity_self_reports_email_lower
  check (person_email = lower(person_email) and length(person_email) > 0);

-- Negative unquantified work is not a thing, and a negative here would SUBTRACT from
-- her load, which is the one direction PLAN 8c says never to err in.
alter table capacity_self_reports drop constraint if exists capacity_self_reports_weight_sane;
alter table capacity_self_reports add constraint capacity_self_reports_weight_sane
  check (unquantified_weight is null or unquantified_weight >= 0);

-- The fleet read: everybody's answer for one week, joined onto the week's rows.
create index if not exists capacity_self_reports_week
  on capacity_self_reports (week_start desc);

alter table capacity_self_reports enable row level security;
revoke all on capacity_self_reports from anon, authenticated;
