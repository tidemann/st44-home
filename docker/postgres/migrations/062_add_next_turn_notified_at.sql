-- Migration: 062_add_next_turn_notified_at
-- Description: «Etter tur» chores: remember that the "det er din tur neste gang" push
--              for a finished turn has been sent (or claimed for sending), so undoing
--              and finishing the same turn again never sends it twice
-- Date: 2026-12-04
-- Related Issue: ST-3396
-- Author: Eirik

BEGIN;

ALTER TABLE task_assignments
ADD COLUMN IF NOT EXISTS next_turn_notified_at TIMESTAMP WITH TIME ZONE;

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('062', 'add_next_turn_notified_at', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- ROLLBACK NOTES (for reference, not executed):
-- ALTER TABLE task_assignments DROP COLUMN IF EXISTS next_turn_notified_at;
