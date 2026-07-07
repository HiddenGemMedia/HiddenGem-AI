-- The chat-events webhook get-or-creates ops_sessions keyed by title
-- ('gchat:<space>:<email>' and 'debug:chat-events'), but title has no unique
-- index, so two concurrent webhooks for the same space can each create a
-- session and split conversation continuity. Enforce uniqueness for exactly
-- those title-keyed sessions; organic user-prompt titles stay free to repeat.

-- Merge any duplicates created before the index existed: keep the newest
-- session (the route resolves by created_at DESC) and re-parent its messages.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT
      (array_agg(id ORDER BY created_at DESC))[1] AS keep_id,
      (array_agg(id ORDER BY created_at DESC))[2:] AS dup_ids
    FROM ops_sessions
    WHERE title LIKE 'gchat:%' OR title = 'debug:chat-events'
    GROUP BY title
    HAVING count(*) > 1
  LOOP
    UPDATE ops_messages SET session_id = r.keep_id WHERE session_id = ANY (r.dup_ids);
    DELETE FROM ops_sessions WHERE id = ANY (r.dup_ids);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS ops_sessions_title_keyed_unique
  ON ops_sessions (title)
  WHERE title LIKE 'gchat:%' OR title = 'debug:chat-events';
