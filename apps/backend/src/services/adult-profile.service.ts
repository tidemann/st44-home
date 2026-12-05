/**
 * Adult profiles (ST-3442): chores for parents.
 *
 * Every parent/admin of a household has exactly one row in `children` with
 * is_adult = TRUE and user_id = the parent. Chores can then be assigned to the
 * parent with the existing chore logic. Adults earn no points and are left out of
 * points, rankings, rewards, stats and QR child login.
 */

import type { Pool, PoolClient } from 'pg';

type Queryable = Pool | PoolClient;

const ADULT_ROLES = new Set(['admin', 'parent']);

export function isAdultRole(role: string | null | undefined): boolean {
  return role !== null && role !== undefined && ADULT_ROLES.has(role);
}

/**
 * Give a parent/admin their adult profile in a household. Idempotent: does nothing
 * when the user already has a profile there. The household_members row must exist
 * first (trigger check_child_household_consistency).
 */
export async function ensureAdultProfile(
  db: Queryable,
  householdId: string,
  userId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO children (household_id, user_id, name, is_adult)
     SELECT hm.household_id, hm.user_id,
            COALESCE(NULLIF(u.first_name, ''), NULLIF(u.name, ''), split_part(u.email, '@', 1)),
            TRUE
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = $1 AND hm.user_id = $2
       AND hm.role IN ('admin', 'parent')
       AND NOT EXISTS (
         SELECT 1 FROM children c WHERE c.user_id = hm.user_id AND c.household_id = hm.household_id
       )
     ON CONFLICT DO NOTHING`,
    [householdId, userId],
  );
}

/**
 * Remove a user's adult profile from a household (when they leave or are removed).
 * Their adult chores go with it (task_assignments cascade).
 */
export async function removeAdultProfile(
  db: Queryable,
  householdId: string,
  userId: string,
): Promise<void> {
  await db.query(
    'DELETE FROM children WHERE household_id = $1 AND user_id = $2 AND is_adult = TRUE',
    [householdId, userId],
  );
}
