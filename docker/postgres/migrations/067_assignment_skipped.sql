-- Migration: 067_assignment_skipped
-- Description: ST-4043. «Fjern denne gangen»: a parent removes one occurrence of a chore.
--   New task_assignments status 'skipped' (no points, not overdue, not missed), and who removed
--   it and when. Only widens the status check and adds columns. Safe to run more than once.
-- Date: 2026-12-22
-- Related Task: ST-4043
-- Author: Patt

BEGIN;

ALTER TABLE task_assignments DROP CONSTRAINT IF EXISTS task_assignments_status_check;
ALTER TABLE task_assignments ADD CONSTRAINT task_assignments_status_check
  CHECK (status IN ('pending', 'completed', 'overdue', 'expired', 'skipped'));

ALTER TABLE task_assignments
  ADD COLUMN IF NOT EXISTS skipped_by UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE task_assignments
  ADD COLUMN IF NOT EXISTS skipped_at TIMESTAMP WITH TIME ZONE;

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('067', 'assignment_skipped', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;
