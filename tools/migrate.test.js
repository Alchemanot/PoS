// tools/migrate.test.js: the migration runner against pos_hub_test, with throwaway migration files. Owned by tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mysql from 'mysql2/promise';
import { migrate } from './migrate.js';

// Applies pending files in order for its target, skips the other side, is a no-op on rerun, and refuses an edited file.
test('migrate: applies in order once, per target, and refuses edited files', async () => {
  const conn = await mysql.createConnection({ uri: process.env.MIGRATE_DATABASE_URL, multipleStatements: true });
  const dir = await mkdtemp(join(tmpdir(), 'pos-mig-'));
  const tag = Date.now().toString(36), table = `zz_mig_${tag}`;
  const v = [`9001_${tag}_create`, `9002_${tag}_alter`, `9003_${tag}_cloud`];
  try {
    await writeFile(join(dir, `${v[0]}.sql`), `CREATE TABLE ${table} (id INT PRIMARY KEY);`);
    await writeFile(join(dir, `${v[1]}.hub.sql`), `ALTER TABLE ${table} ADD COLUMN note VARCHAR(10); INSERT INTO ${table} VALUES (1, 'x');`);
    await writeFile(join(dir, `${v[2]}.cloud.sql`), 'THIS IS NOT SQL;');
    await writeFile(join(dir, 'README.md'), 'not a migration');

    assert.deepEqual(await migrate(conn, dir, 'hub'), [v[0], v[1]]);
    assert.deepEqual(await migrate(conn, dir, 'hub'), []);
    const [[row]] = await conn.query(`SELECT note FROM ${table}`);
    assert.equal(row.note, 'x');

    await writeFile(join(dir, `${v[0]}.sql`), `CREATE TABLE ${table} (id BIGINT PRIMARY KEY);`);
    await assert.rejects(migrate(conn, dir, 'hub'), /changed after it was applied/);
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${table}`);
    await conn.query('DELETE FROM schema_migrations WHERE version IN (?)', [v]);
    await conn.end();
  }
});
