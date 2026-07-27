-- Add GHL stats columns to existing email_campaigns table.
-- Existing columns (from Google Sheet): open_rate, ctr, ctor, audience_size, email_link, etc.
-- New columns: GHL delivery + engagement metrics not tracked in the sheet.
ALTER TABLE public.email_campaigns
  ADD COLUMN IF NOT EXISTS campaign_id       text,
  ADD COLUMN IF NOT EXISTS location_id       text,
  ADD COLUMN IF NOT EXISTS bulk_request_id   text,
  ADD COLUMN IF NOT EXISTS campaign_name     text,
  ADD COLUMN IF NOT EXISTS sent_timestamp    bigint,
  ADD COLUMN IF NOT EXISTS delivered         integer,
  ADD COLUMN IF NOT EXISTS opened            integer,
  ADD COLUMN IF NOT EXISTS clicked           integer,
  ADD COLUMN IF NOT EXISTS unsubscribed      integer,
  ADD COLUMN IF NOT EXISTS complained        integer,
  ADD COLUMN IF NOT EXISTS failed            integer,
  ADD COLUMN IF NOT EXISTS click_rate        numeric(6,2),
  ADD COLUMN IF NOT EXISTS unsubscribe_rate  numeric(6,2),
  ADD COLUMN IF NOT EXISTS bounce_rate       numeric(6,2),
  ADD COLUMN IF NOT EXISTS complaint_rate    numeric(6,2),
  ADD COLUMN IF NOT EXISTS reply_rate        numeric(6,2),
  ADD COLUMN IF NOT EXISTS template_type     text,
  ADD COLUMN IF NOT EXISTS ghl_status        text;

-- Index for fast GHL campaign lookups
CREATE UNIQUE INDEX IF NOT EXISTS email_campaigns_tenant_campaign_id
  ON public.email_campaigns (tenant_id, campaign_id)
  WHERE campaign_id IS NOT NULL;
