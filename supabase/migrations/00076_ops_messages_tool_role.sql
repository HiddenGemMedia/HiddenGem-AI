-- The tool audit trail (role 'tool') was silently rejected by the role CHECK -
-- fire-and-forget inserts swallowed the violation, so the accuracy grader saw
-- zero auditable sessions. Allow the audit role.
alter table ops_messages drop constraint if exists ops_messages_role_check;
alter table ops_messages add constraint ops_messages_role_check
  check (role in ('user', 'assistant', 'tool'));
