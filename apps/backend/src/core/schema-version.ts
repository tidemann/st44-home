import { readdirSync } from 'node:fs';
import type { Pool, PoolClient } from 'pg';

// The migration files ship in the backend image at the same place relative to this
// module as in the repo (src/core and dist/core are both four levels under the root).
const MIGRATIONS_DIR = new URL('../../../../docker/postgres/migrations/', import.meta.url);

/**
 * Version of the newest migration file (the NNN prefix, as the runner reads it), or
 * null when the files are not there. rollback/ is not read: readdirSync is not recursive.
 */
export function newestMigrationVersion(dir: URL | string = MIGRATIONS_DIR): string | null {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return null;
  }
  const versions = files
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .map((file) => file.split('_')[0])
    .sort((a, b) => Number(a) - Number(b));
  return versions.at(-1) ?? null;
}

/**
 * The newest migration version when it has no schema_migrations row (the runner skipped
 * or undid it: ST-3453 ran 063_down on deploy while /health said ok), else null.
 */
export async function missingLatestMigration(
  db: Pick<Pool, 'query'> | Pick<PoolClient, 'query'>,
  expected: string | null = newestMigrationVersion(),
): Promise<string | null> {
  if (expected === null) return null;
  const result = await db.query('SELECT 1 FROM schema_migrations WHERE version = $1', [expected]);
  return result.rowCount ? null : expected;
}
