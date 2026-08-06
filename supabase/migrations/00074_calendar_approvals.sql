-- create_calendar_event joins the approvals whitelist: calendar bookings now
-- follow the same draft/confirm + autonomous-staging discipline as email,
-- chat, and asana writes.
alter table ops_approvals drop constraint if exists ops_approvals_action_type_check;
alter table ops_approvals add constraint ops_approvals_action_type_check
  check (action_type in ('send_email', 'send_chat_message', 'asana_create_task', 'asana_update_task', 'asana_comment', 'create_calendar_event'));
