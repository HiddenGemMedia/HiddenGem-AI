-- Meta ad-account security monitor state.
--
-- meta_security_baseline: the known-good set per ad account (businesses/users
-- with access, the last-seen account status). The monitor diffs the live Graph
-- API against this to detect a new principal or a status flip. The first scan
-- of an account records its current state here (marked with a '_init' row) and
-- does NOT alert; later changes alert.
--
-- meta_security_alerts: append-only log of detected anomalies (audit trail).
-- dedup_key is unique so re-detecting the same anomaly is a no-op and only
-- genuinely-new findings get paged to Google Chat.
--
-- Both are internal tables read/written only by server-side service-role code,
-- so they get the same deny-all RLS as the other credential/internal tables.

create table if not exists meta_security_baseline (
  ad_account_id text not null,
  kind          text not null,   -- 'agency' | 'user' | 'status' | '_init'
  item_id       text not null,   -- business id / user id / status code / 'init'
  label         text,            -- human label (business name, user name, status)
  first_seen_at timestamptz not null default now(),
  primary key (ad_account_id, kind, item_id)
);

create table if not exists meta_security_alerts (
  id            uuid primary key default gen_random_uuid(),
  ad_account_id text,
  account_name  text,
  kind          text not null,   -- new_agency | new_user | status_change | spend_spike | new_campaign
  severity      text not null,   -- critical | high | info
  title         text not null,
  detail        jsonb,
  dedup_key     text not null unique,
  detected_at   timestamptz not null default now(),
  notified_at   timestamptz
);

create index if not exists idx_meta_security_alerts_detected on meta_security_alerts (detected_at desc);

-- Internal tables: deny all direct anon/authenticated access (service-role,
-- which the monitor uses, bypasses RLS).
do $$
declare t text;
begin
  foreach t in array array['meta_security_baseline','meta_security_alerts']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists no_anon_access on public.%I', t);
    execute format('create policy no_anon_access on public.%I for all to anon using (false)', t);
    execute format('drop policy if exists no_auth_direct_access on public.%I', t);
    execute format('create policy no_auth_direct_access on public.%I for all to authenticated using (false)', t);
  end loop;
end $$;
