// tools/migrate.js: apply the numbered migrations in db/mysql/migrations that schema_migrations doesn't list yet. Owned by tools.
// A file applies to both databases unless it is named NNNN_name.hub.sql or NNNN_name.cloud.sql.
// A database built from the full scripts by tools/load_db.ps1 already has every existing migration stamped as applied.
// Run: npm run migrate   (reads MIGRATE_DATABASE_URL and MIGRATE_TARGET=hub|cloud from .env)
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import mysql from 'mysql2/promise';

const NAME = /^(\d{4}_[\w-]+?)(?:\.(hub|cloud))?\.sql$/; // version, optional scope

/**
 * Apply pending migrations for one target, in file-name order. Refuses to run if an applied file has changed.
 * @param {import('mysql2/promise').Connection} conn a connection opened with multipleStatements: true
 * @param {string} dir the migrations folder
 * @param {'hub'|'cloud'} target
 * @returns {Promise<string[]>} the versions applied
 */
export async function migrate(conn, dir, target) {
  // Files for this target, sorted, with their checksums.
  const files = [];
  for (const name of (await readdir(dir)).sort()) {
    const m = NAME.exec(name);
    if (!m || (m[2] && m[2] !== target)) continue;                       // not a migration, or for the other side
    const sql = await readFile(join(dir, name), 'utf8');
    files.push({ version: m[1], sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  // What this database already has.
  const [rows] = await conn.query('SELECT version, checksum FROM schema_migrations');
  const applied = new Map(rows.map((r) => [r.version, r.checksum]));
  // An applied file must never change: the change would silently never run on existing databases.
  for (const f of files) {
    if (applied.has(f.version) && applied.get(f.version) !== f.checksum)
      throw new Error(`migration ${f.version} changed after it was applied; add a new migration instead`);
  }
  const done = [];
  for (const f of files.filter((f) => !applied.has(f.version))) {
    // MySQL commits DDL implicitly, so a failing file can leave part of it applied: the error names the file to fix by hand.
    try { await conn.query(f.sql); } catch (err) { throw new Error(`migration ${f.version} failed: ${err.message}`); }
    // Record it only after it ran.
    await conn.query('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?, ?, UTC_TIMESTAMP(6))', [f.version, f.checksum]);
    done.push(f.version);
  }
  return done;
}

// CLI: connect as the migration user and migrate the configured target.
if (import.meta.main) {
  const target = process.env.MIGRATE_TARGET;
  if (!process.env.MIGRATE_DATABASE_URL || !['hub', 'cloud'].includes(target)) {
    console.error('Set MIGRATE_DATABASE_URL and MIGRATE_TARGET=hub|cloud (see .env.example)');
    process.exit(1);
  }
  const conn = await mysql.createConnection({ uri: process.env.MIGRATE_DATABASE_URL, multipleStatements: true });
  try {
    await conn.query("SET time_zone = '+00:00'");                       // same session rule as the app
    const done = await migrate(conn, join(import.meta.dirname, '..', 'db', 'mysql', 'migrations'), target);
    console.log(done.length ? `applied: ${done.join(', ')}` : 'up to date');
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
}
