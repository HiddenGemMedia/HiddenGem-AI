-- Add send_day, send_time, and notes columns pulled from the email Google Sheet
ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS send_day  TEXT;
ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS send_time TEXT;
ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS notes     TEXT;
