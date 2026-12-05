-- Rollback: 063_add_adult_profiles.sql
-- Description: Removes the adult profiles and the is_adult column
-- WARNING: deletes adult profiles; their assignments and completions cascade with them

BEGIN;

DELETE FROM children WHERE is_adult;

ALTER TABLE children DROP COLUMN IF EXISTS is_adult;

DELETE FROM schema_migrations WHERE version = '063';

COMMIT;
