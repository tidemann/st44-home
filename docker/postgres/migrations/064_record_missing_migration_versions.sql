-- Migration: 064_record_missing_migration_versions
-- Description: 021 and 046-049 re-ran on every deploy because their version row never
--              matched. 046-049 record their version as an integer (46, not '046'), and
--              021 aborts on a database that already has task_assignments.date (psql -f
--              reports no error, so its row is never written). Record the rows the runner
--              looks for and drop the stray two-digit ones. Schema is unchanged.
-- Date: 2026-12-05
-- Related Issue: ST-3456

BEGIN;

INSERT INTO schema_migrations (version, name, applied_at)
VALUES
  ('021', 'rename_due_date_to_date', NOW()),
  ('046', 'fix_child_household_mismatches', NOW()),
  ('047', 'add_child_household_consistency_check', NOW()),
  ('048', 'fix_multi_household_child_assignments', NOW()),
  ('049', 'cleanup_orphaned_child_memberships', NOW())
ON CONFLICT (version) DO NOTHING;

DELETE FROM schema_migrations WHERE version IN ('46', '47', '48', '49');

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('064', 'record_missing_migration_versions', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;
