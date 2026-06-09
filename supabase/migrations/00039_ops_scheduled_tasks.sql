-- Scheduled Tasks for the Ops Agent (Jarvis) — Claude Cowork-style automations.
-- A scheduled task is a saved prompt that Jarvis runs automatically on a cadence.

create table if not exists ops_scheduled_tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  prompt      text not null,
  schedule    text not null default 'daily'
              check (schedule in ('hourly','daily','weekdays','weekly','manual')),
  enabled     boolean not null default true,
  last_run_at timestamptz,
  last_status text check (last_status in ('success','error')),
  last_result text,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists ops_scheduled_tasks_enabled_idx
  on ops_scheduled_tasks (enabled, schedule);

create or replace function update_ops_scheduled_tasks_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger ops_scheduled_tasks_updated_at
  before update on ops_scheduled_tasks
  for each row execute function update_ops_scheduled_tasks_updated_at();

-- Per-run history so users can see what each automation produced over time.
create table if not exists ops_scheduled_runs (
  id         uuid primary key default gen_random_uuid(),
  task_id    uuid not null references ops_scheduled_tasks(id) on delete cascade,
  status     text not null check (status in ('success','error')),
  result     text,
  created_at timestamptz not null default now()
);

create index if not exists ops_scheduled_runs_task_idx
  on ops_scheduled_runs (task_id, created_at desc);
