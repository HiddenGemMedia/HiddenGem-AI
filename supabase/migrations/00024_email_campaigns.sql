CREATE TABLE IF NOT EXISTS email_campaigns (
  id              UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id       UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  date_sent       DATE        NOT NULL,
  subject_line    TEXT,
  audience_segment TEXT,
  audience_size   INTEGER,
  open_rate       NUMERIC(6,2),
  ctr             NUMERIC(6,2),
  ctor            NUMERIC(6,2),
  synced_at       TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(tenant_id, date_sent, subject_line)
);

CREATE INDEX IF NOT EXISTS email_campaigns_tenant_date ON email_campaigns(tenant_id, date_sent DESC);
