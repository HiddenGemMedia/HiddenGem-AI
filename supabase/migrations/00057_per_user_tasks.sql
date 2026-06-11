-- Tasks and scheduled tasks become per-user: each agent user sees and manages
-- only their own. owner_email is the verified login email (set server-side
-- from the session, never from client input).

ALTER TABLE ops_tasks           ADD COLUMN IF NOT EXISTS owner_email TEXT;
ALTER TABLE ops_scheduled_tasks ADD COLUMN IF NOT EXISTS owner_email TEXT;

-- Backfill: scheduled tasks already record their creator (created_by holds the
-- verified email since 00043; notify_email is the same person). Plain tasks
-- predate any ownership signal - they all belong to the platform owner.
UPDATE ops_scheduled_tasks
SET owner_email = COALESCE(CASE WHEN created_by LIKE '%@%' THEN created_by END, notify_email, 'leshan@hiddengem.media')
WHERE owner_email IS NULL;

UPDATE ops_tasks
SET owner_email = 'leshan@hiddengem.media'
WHERE owner_email IS NULL;

CREATE INDEX IF NOT EXISTS ops_tasks_owner_idx           ON ops_tasks (owner_email, status);
CREATE INDEX IF NOT EXISTS ops_scheduled_tasks_owner_idx ON ops_scheduled_tasks (owner_email);
