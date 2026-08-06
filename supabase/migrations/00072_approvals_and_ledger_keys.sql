-- 1) ops_approvals.action_type only allowed 'send_email' - so staging a
--    send_chat_message approval (pre-existing path) and the new asana_* writes
--    all violated the CHECK. Allow every action the approvals route can execute.
alter table ops_approvals drop constraint if exists ops_approvals_action_type_check;
alter table ops_approvals add constraint ops_approvals_action_type_check
  check (action_type in ('send_email', 'send_chat_message', 'asana_create_task', 'asana_update_task', 'asana_comment'));

-- 2) Alert dedupe must be per deadline: a rescheduled/recurring task gets a new
--    (task, kind, due_date) key and re-alerts for its new deadline, while an
--    unchanged task still alerts only once per kind per missed deadline.
alter table asana_alert_ledger add column if not exists due_date text not null default '';
alter table asana_alert_ledger drop constraint if exists asana_alert_ledger_pkey;
alter table asana_alert_ledger add primary key (task_gid, kind, due_date);
