-- Rollback: 066_anyone_can_take.sql
-- Description: Removes the «Alle kan ta den» columns. Who did a taken turn is lost; the points
--   stay in task_completions (child_id is the doer). rule_config.anyoneCanTake is kept but the
--   old code ignores it, so only the assigned child can complete again.

BEGIN;

ALTER TABLE task_assignments DROP COLUMN IF EXISTS completed_by;
ALTER TABLE tasks DROP COLUMN IF EXISTS take_count_since;

DELETE FROM schema_migrations WHERE version = '066';

COMMIT;
