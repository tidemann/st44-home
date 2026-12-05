-- Migration: 065_monthly_rule_type
-- Description: ST-3467. Chores every other week and every month. A new rule type 'monthly'
--   (rule_config.dayOfMonth 1-31, startMonth 'YYYY-MM'). Every other week needs no schema
--   change: 'repeating' chores get rule_config.intervalWeeks (1 or 2) and startWeek (a Monday);
--   a chore without them stays every week. Safe to run more than once.
-- Date: 2026-12-05
-- Related Task: ST-3467
-- Author: Eirik

BEGIN;

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_rule_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_rule_type_check
  CHECK (rule_type IN ('daily', 'repeating', 'weekly_rotation', 'single', 'next_in_line', 'monthly'));

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('065', 'monthly_rule_type', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;
