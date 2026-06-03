-- Track how many times each API key has been used
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS requests_count INTEGER NOT NULL DEFAULT 0;
