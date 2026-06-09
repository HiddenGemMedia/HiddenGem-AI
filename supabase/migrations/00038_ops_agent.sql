-- Ops Agent tables — internal Operations Manager AI assistant

-- Task tracking
create table if not exists ops_tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  description text,
  status      text not null default 'todo' check (status in ('todo','in_progress','done','cancelled')),
  priority    text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  due_date    date,
  assignee    text,
  tags        text[] default '{}',
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists ops_tasks_status_idx   on ops_tasks (status);
create index if not exists ops_tasks_due_date_idx on ops_tasks (due_date);

create or replace function update_ops_tasks_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger ops_tasks_updated_at
  before update on ops_tasks
  for each row execute function update_ops_tasks_updated_at();

-- Conversation sessions
create table if not exists ops_sessions (
  id         uuid primary key default gen_random_uuid(),
  title      text,
  created_at timestamptz not null default now()
);

create table if not exists ops_messages (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references ops_sessions(id) on delete cascade,
  role       text not null check (role in ('user','assistant')),
  content    text not null,
  created_at timestamptz not null default now()
);

create index if not exists ops_messages_session_idx on ops_messages (session_id, created_at);

-- Long-term memory for the ops agent
create table if not exists ops_memories (
  id         uuid primary key default gen_random_uuid(),
  content    text not null,
  category   text not null default 'general',
  created_at timestamptz not null default now()
);

-- Google OAuth tokens for ops agent (calendar + gmail + drive scopes)
create table if not exists ops_google_tokens (
  id            uuid primary key default gen_random_uuid(),
  access_token  text not null,
  refresh_token text not null,
  token_expiry  timestamptz not null,
  scopes        text[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create or replace function update_ops_google_tokens_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger ops_google_tokens_updated_at
  before update on ops_google_tokens
  for each row execute function update_ops_google_tokens_updated_at();
