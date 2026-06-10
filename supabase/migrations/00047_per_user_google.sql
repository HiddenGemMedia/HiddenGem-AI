-- Per-user Google connections for agents: each user connects THEIR OWN
-- Google account; Jarvis acts with the requester's tokens (calendar, inbox,
-- sends). Rows are keyed by the verified login email (stored lowercase).
-- user_email NULL = legacy shared row (none exist in practice).
ALTER TABLE ops_google_tokens ADD COLUMN IF NOT EXISTS user_email text;
CREATE UNIQUE INDEX IF NOT EXISTS ops_google_tokens_user_email_uidx
  ON ops_google_tokens (user_email);
