-- GHL email-campaign delivery/engagement stats, synced daily from the GHL
-- stats API. Kept in its own table (NOT mixed into email_campaigns, which is
-- the Google-Sheet-sourced dataset with a different natural key) so each source
-- has a single, unambiguous identity and neither sync can break the other.
--
-- Identity: (tenant_id, campaign_id) - a FULL unique constraint (not partial),
-- so the daily upsert's ON CONFLICT can infer it. PostgREST cannot use a
-- partial index as an ON CONFLICT arbiter (see 00027 -> 00028 for the same
-- lesson), which is why this is a plain UNIQUE.

create table if not exists ghl_email_campaigns (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants(id) on delete cascade,
  campaign_id       text not null,
  location_id       text,
  bulk_request_id   text,
  campaign_name     text,
  subject_line      text,
  date_sent         date not null,
  sent_timestamp    bigint,
  ghl_status        text,
  audience_size     integer,
  audience_segment  text,
  delivered         integer,
  opened            integer,
  clicked           integer,
  unsubscribed      integer,
  complained        integer,
  failed            integer,
  open_rate         numeric(6,2),
  click_rate        numeric(6,2),
  ctr               numeric(6,2),
  ctor              numeric(6,2),
  unsubscribe_rate  numeric(6,2),
  bounce_rate       numeric(6,2),
  complaint_rate    numeric(6,2),
  reply_rate        numeric(6,2),
  email_link        text,
  template_type     text,
  synced_at         timestamptz,
  created_at        timestamptz not null default now(),
  constraint ghl_email_campaigns_tenant_campaign_key unique (tenant_id, campaign_id)
);

-- Read pattern: newest-first per tenant.
create index if not exists ghl_email_campaigns_tenant_date
  on ghl_email_campaigns (tenant_id, date_sent desc);

alter table ghl_email_campaigns enable row level security;
-- Service role bypasses RLS; anon/authenticated get no policy => denied.
revoke all on ghl_email_campaigns from anon, authenticated;
