-- Migration: 063_add_adult_profiles
-- Description: Chores for parents. Every parent/admin of a household gets one adult
--              profile in children (is_adult = TRUE, user_id = the parent), so the
--              existing chore logic (assign, «Etter tur», complete, undo, push) works
--              for adults. Adults earn no points and are left out of points, rankings,
--              rewards, stats and QR child login.
-- Date: 2026-12-05
-- Related Issue: ST-3442

BEGIN;

ALTER TABLE children
ADD COLUMN IF NOT EXISTS is_adult BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill: one adult profile for every existing parent/admin membership
INSERT INTO children (household_id, user_id, name, is_adult)
SELECT
  hm.household_id,
  hm.user_id,
  COALESCE(NULLIF(u.first_name, ''), NULLIF(u.name, ''), split_part(u.email, '@', 1)),
  TRUE
FROM household_members hm
JOIN users u ON u.id = hm.user_id
WHERE hm.role IN ('admin', 'parent')
  AND NOT EXISTS (
    SELECT 1 FROM children c
    WHERE c.user_id = hm.user_id
      AND c.household_id = hm.household_id
  );

INSERT INTO schema_migrations (version, name, applied_at)
VALUES ('063', 'add_adult_profiles', NOW())
ON CONFLICT (version) DO NOTHING;

COMMIT;
