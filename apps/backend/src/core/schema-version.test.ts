import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { build } from '../server.ts';
import { missingLatestMigration, newestMigrationVersion } from './schema-version.ts';

/**
 * ST-3456: on the #750 deploy the runner also ran rollback/063_down.sql, which deletes
 * the 063 row, and /health still said ok. /health/database now fails when the newest
 * migration file has no schema_migrations row, and the deploy reads it.
 */

const ROOT = new URL('../../../../', import.meta.url);
const MIGRATION_064 = readFileSync(
  new URL('docker/postgres/migrations/064_record_missing_migration_versions.sql', ROOT),
  'utf8',
);

const SCHEMA = 'st3456_schema_version_test';

describe('newestMigrationVersion', () => {
  test('takes the highest NNN_ file and ignores TEMPLATE.sql and rollback/', () => {
    const dir = mkdtempSync(join(tmpdir(), 'st3456-'));
    try {
      for (const file of ['001_a.sql', '002_b.sql', 'TEMPLATE.sql', 'README.md']) {
        writeFileSync(join(dir, file), '');
      }
      mkdirSync(join(dir, 'rollback'));
      writeFileSync(join(dir, 'rollback', '003_down.sql'), '');
      assert.strictEqual(newestMigrationVersion(dir), '002');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('is null when the directory is missing', () => {
    assert.strictEqual(newestMigrationVersion(join(tmpdir(), 'st3456-no-such-dir')), null);
  });

  test("init.sql records the repo's newest migration, so a fresh database is healthy", () => {
    const newest = newestMigrationVersion();
    assert.ok(newest, 'the repo has migration files');
    const initSql = readFileSync(new URL('docker/postgres/init.sql', ROOT), 'utf8');
    assert.ok(
      initSql.includes(`('${newest}',`),
      `add ('${newest}', ...) to the schema_migrations insert in docker/postgres/init.sql`,
    );
  });
});

describe('missingLatestMigration on a database', () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;

  before(async () => {
    pool = new pg.Pool({
      host: process.env.TEST_DB_HOST || process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.TEST_DB_PORT || '55432'),
      database: process.env.TEST_DB_NAME || 'st44_test',
      user: process.env.TEST_DB_USER || process.env.DB_USER || 'postgres',
      password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD || 'postgres',
    });
    client = await pool.connect();
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    // schema_migrations as live had it: 046-049 under their integer versions, no 021
    await client.query(`
      CREATE TABLE ${SCHEMA}.schema_migrations (LIKE public.schema_migrations INCLUDING ALL);
      INSERT INTO ${SCHEMA}.schema_migrations (version, name) VALUES
        ('020', 'x'), ('46', 'x'), ('47', 'x'), ('48', 'x'), ('49', 'x'), ('063', 'x');
    `);
    await client.query(`SET search_path TO ${SCHEMA}, public`);
  });

  after(async () => {
    await client.query('RESET search_path');
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    client.release();
    await pool.end();
  });

  test('without the newest version row the check fails', async () => {
    assert.strictEqual(await missingLatestMigration(client, '064'), '064');
  });

  test('after migration 064 (run twice) the check passes and 021, 046-049 are recorded', async () => {
    await client.query(MIGRATION_064);
    await client.query(MIGRATION_064);
    assert.strictEqual(await missingLatestMigration(client, '064'), null);

    const { rows } = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    assert.deepStrictEqual(
      rows.map((row) => row.version),
      ['020', '021', '046', '047', '048', '049', '063', '064'],
    );
  });

  test('a down script that deletes the newest row makes the check fail again', async () => {
    await client.query(`DELETE FROM schema_migrations WHERE version = '064'`);
    assert.strictEqual(await missingLatestMigration(client, '064'), '064');
  });
});

describe('GET /health/database', () => {
  let app: FastifyInstance;

  before(async () => {
    app = await build();
    await app.ready();
  });

  after(async () => {
    await app.close();
  });

  test('is healthy on a database at the newest migration', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/database' });
    assert.strictEqual(response.statusCode, 200, response.body);
    assert.strictEqual(JSON.parse(response.body).status, 'healthy');
  });

  test('is 503 while the newest migration row is missing', async () => {
    const newest = newestMigrationVersion();
    const pool = new pg.Pool({
      host: process.env.TEST_DB_HOST || process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.TEST_DB_PORT || '55432'),
      database: process.env.TEST_DB_NAME || 'st44_test',
      user: process.env.TEST_DB_USER || process.env.DB_USER || 'postgres',
      password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD || 'postgres',
    });
    const { rows } = await pool.query(
      'DELETE FROM schema_migrations WHERE version = $1 RETURNING name, applied_at',
      [newest],
    );
    try {
      const response = await app.inject({ method: 'GET', url: '/health/database' });
      assert.strictEqual(response.statusCode, 503, response.body);
      assert.match(JSON.parse(response.body).migrations.warning, new RegExp(`${newest}`));
    } finally {
      for (const row of rows) {
        await pool.query(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)',
          [newest, row.name, row.applied_at],
        );
      }
      await pool.end();
    }
  });
});
