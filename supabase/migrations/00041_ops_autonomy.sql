-- Autonomy layer for Jarvis.
--
-- 1. ops_approvals: outward-facing actions (e.g. emails) that an autonomous run
--    stages instead of executing. A human approves or rejects from /agents.
-- 2. ops_scheduled_tasks.notify: when true, the run result is emailed to
--    OPS_MANAGER_EMAIL after each scheduled execution.

create table if not exists ops_approvals (
  id          uuid primary key default gen_random_uuid(),
  action_type text not null check (action_type in ('send_email')),
  payload     jsonb not null,
  summary     text not null,
  source      text,
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  error       text,
  created_by  text not null default 'Jarvis',
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  executed_at timestamptz
);

create index if not exists ops_approvals_status_idx on ops_approvals (status, created_at desc);

alter table ops_scheduled_tasks
  add column if not exists notify boolean not null default false;
