-- Rollback: 065_monthly_rule_type.sql
-- Description: Removes the 'monthly' rule type. Monthly chores are switched off (active = false)
--   and kept as 'repeating' on their weekday so the old check holds; their rule_config is kept.
--   Every-other-week chores need no change: the old code ignores intervalWeeks and startWeek,
--   so they run every week until the new code is back.

BEGIN;

UPDATE tasks
SET active = false,
    rule_type = 'repeating',
    rule_config = COALESCE(rule_config, '{}'::jsonb) || '{"repeatDays":[1]}'::jsonb
WHERE rule_type = 'monthly';

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_rule_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_rule_type_check
  CHECK (rule_type IN ('daily', 'repeating', 'weekly_rotation', 'single', 'next_in_line'));

DELETE FROM schema_migrations WHERE version = '065';

COMMIT;
