-- NULL subject_line defeats UNIQUE(tenant_id, date_sent, subject_line): Postgres
-- treats NULLs as distinct, so the 4-hour cron re-inserted the same placeholder
-- row on every run (22 copies for Three Suns Cabins on 2025-07-24). Normalize
-- subjects to '' and lock the column down so the sync upsert's conflict key
-- always matches.

-- 1) Remove duplicate NULL-subject rows, keeping the most recently synced one
--    per (tenant_id, date_sent).
DELETE FROM email_campaigns a
WHERE a.subject_line IS NULL
  AND EXISTS (
    SELECT 1 FROM email_campaigns b
    WHERE b.tenant_id = a.tenant_id
      AND b.date_sent = a.date_sent
      AND b.subject_line IS NULL
      AND b.id <> a.id
      AND (COALESCE(b.synced_at, 'epoch'::timestamptz), b.id) >
          (COALESCE(a.synced_at, 'epoch'::timestamptz), a.id)
  );

-- 2) Guard: drop NULL-subject rows that would collide with an existing
--    ''-subject row for the same (tenant_id, date_sent) once coalesced.
--    (None exist in prod today; defensive for reruns.)
DELETE FROM email_campaigns a
WHERE a.subject_line IS NULL
  AND EXISTS (
    SELECT 1 FROM email_campaigns b
    WHERE b.tenant_id = a.tenant_id
      AND b.date_sent = a.date_sent
      AND b.subject_line = ''
  );

-- 3) Coalesce and lock down so future upserts always hit the unique key.
UPDATE email_campaigns SET subject_line = '' WHERE subject_line IS NULL;
ALTER TABLE email_campaigns ALTER COLUMN subject_line SET DEFAULT '';
ALTER TABLE email_campaigns ALTER COLUMN subject_line SET NOT NULL;
