/**
 * Adult profiles (ST-3442): chores for parents.
 *
 * A member has at most one row in `children` per household (unique index on
 * (user_id, household_id)), and its is_adult follows the membership role: a
 * parent/admin's row has is_adult = TRUE, a child's row is_adult = FALSE. Chores can
 * then be assigned to the parent with the existing chore logic. Adults earn no points
 * and are left out of points, rankings, rewards, stats and QR child login.
 *
 * The ONE authoritative role check is the SQL below on household_members.role.
 * Callers do not pre-check the role; they call these after writing the membership,
 * in the same transaction.
 */

import type { Pool, PoolClient } from 'pg';

type Queryable = Pool | PoolClient;

export function isAdultRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'parent';
}

/**
 * Give a parent/admin their adult profile in a household: convert their existing
 * linked row to is_adult = TRUE, or insert the adult profile when there is none.
 * Idempotent, and a no-op unless household_members says the user is admin/parent.
 * The household_members row must exist first (trigger check_child_household_consistency).
 */
export async function ensureAdultProfile(
  db: Queryable,
  householdId: string,
  userId: string,
): Promise<void> {
  await db.query(
    `UPDATE children c SET is_adult = TRUE, updated_at = NOW()
     FROM household_members hm
     WHERE c.household_id = $1 AND c.user_id = $2
       AND hm.household_id = c.household_id AND hm.user_id = c.user_id
       AND hm.role IN ('admin', 'parent')
       AND c.is_adult = FALSE`,
    [householdId, userId],
  );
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
 * A member whose role became 'child': their linked row becomes a child profile
 * again. The chores stay and now earn points. No-op unless household_members says
 * the user is a child.
 */
export async function convertProfileToChild(
  db: Queryable,
  householdId: string,
  userId: string,
): Promise<void> {
  await db.query(
    `UPDATE children c SET is_adult = FALSE, updated_at = NOW()
     FROM household_members hm
     WHERE c.household_id = $1 AND c.user_id = $2
       AND hm.household_id = c.household_id AND hm.user_id = c.user_id
       AND hm.role = 'child'
       AND c.is_adult = TRUE`,
    [householdId, userId],
  );
}

/**
 * Make the member's profile follow their (already written) membership role.
 * Use after a role change.
 */
export async function syncProfileWithRole(
  db: Queryable,
  householdId: string,
  userId: string,
): Promise<void> {
  await convertProfileToChild(db, householdId, userId);
  await ensureAdultProfile(db, householdId, userId);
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

/**
 * Run `work` in one transaction. A Pool gets its own client with BEGIN/COMMIT; a
 * PoolClient is assumed to be inside the caller's transaction already (see
 * HouseholdRepository.withClient) and is used as is.
 */
export async function inTransaction<T>(
  db: Queryable,
  work: (client: Queryable) => Promise<T>,
): Promise<T> {
  if ('release' in db) {
    return work(db);
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
