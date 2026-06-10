-- Per-user notification delivery for scheduled agent tasks.
-- Agents are used by the whole team, so each scheduled task remembers WHO
-- should receive its results: the verified email of the user who created it
-- (or last enabled notify). OPS_MANAGER_EMAIL remains only a system fallback.
alter table ops_scheduled_tasks
  add column if not exists notify_email text;

-- Seed existing automations to the owner so behavior is explicit, not
-- dependent on the env fallback.
update ops_scheduled_tasks
  set notify_email = 'leshan@hiddengem.media'
  where notify_email is null;
