-- "Link to Email" column from the email performance sheet: a GHL preview URL
-- for the sent campaign. Only plain-URL cells survive the CSV export
-- (hyperlinked display text loses its target), so the column is nullable.
ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS email_link TEXT;
