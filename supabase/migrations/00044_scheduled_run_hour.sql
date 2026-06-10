-- Optional run-hour anchor (UTC, 0-23) for daily/weekdays scheduled tasks.
-- Without it the 23h re-run threshold drifts ~1h earlier per day; with it a
-- task runs on the first hourly tick at/after the anchor each day. Replaces
-- the fixed-time system crons (ops-morning-brief 8:30, ops-deadline-check)
-- which delivered only to OPS_MANAGER_EMAIL.
alter table ops_scheduled_tasks
  add column if not exists run_hour int check (run_hour between 0 and 23);

-- Daily Operations Brief takes over the morning-brief + deadline-check duty:
-- anchored at 12:00 UTC (8am ET) and explicitly covering next-24h deadlines.
update ops_scheduled_tasks
set run_hour = 12,
    prompt = 'Produce my morning Operations brief. Using your tools (tasks, team_workload, Google Calendar, Gmail): 1) overdue tasks, tasks due today, and tasks due within the next 24 hours - with assignees; 2) anything urgent or high-priority needing escalation - create a task for anything urgent that lacks one; 3) a short summary of today''s calendar; 4) any recent important emails needing a response; 5) team workload by assignee, flagging anyone overloaded. Lead with the 3 most important things. If a data source is not connected, note it briefly rather than guessing.'
where title = 'Daily Operations Brief';

-- Health scan anchored to the same morning window
update ops_scheduled_tasks set run_hour = 12 where title = 'Daily Client Health Scan';
