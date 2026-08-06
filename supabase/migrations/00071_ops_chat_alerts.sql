-- Google Chat user directory + Asana due-ticket alert ledger (Jarvis alerts).
-- Both are service-role-only: RLS is enabled with NO policies (deny-all for
-- anon/authenticated), matching revenue_snapshots.

-- Chat user ids ("users/123...") captured from verified inbound Chat events,
-- so Jarvis can @mention teammates without new OAuth scopes.
create table if not exists ops_chat_directory (
  email text primary key,
  chat_user_id text not null,
  display_name text,
  updated_at timestamptz not null default now()
);
alter table ops_chat_directory enable row level security;

-- One alert per Asana task per kind ('overdue' | 'due_today' | 'due_soon');
-- escalation (due_today -> overdue) is a new pair, so it re-alerts by design.
create table if not exists asana_alert_ledger (
  task_gid text not null,
  kind text not null,
  alerted_at timestamptz not null default now(),
  primary key (task_gid, kind)
);
alter table asana_alert_ledger enable row level security;
