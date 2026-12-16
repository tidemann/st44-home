-- Migration: 066_anyone_can_take
-- Description: ST-3957. «Alle kan ta den»: anyone in a chore's rotation may do the open turn.
--   The switch itself lives in tasks.rule_config.anyoneCanTake (no schema change). This adds:
--   task_assignments.completed_by - the child who actually did it, when not the one whose turn
--   it was (NULL = the assigned child, as before); tasks.take_count_since - when the +N/-N count
--   started (switch turned on or «Nullstill»). Only adds columns. Safe to run more than once.
-- Date: 2026-12-16
-- Related Task: ST-3957
-- Author: Eirik

BEGIN;

ALTER TABLE task_assignments
  ADD COLUMN IF NOT EXISTS completed_by UUID REFERENCES children(id) ON DELETE SET NULL;

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS take_count_since TIMESTAMP WITH TIME ZONE;

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('066', 'anyone_can_take', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;
