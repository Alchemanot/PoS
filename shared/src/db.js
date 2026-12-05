// shared/src/db.js: one MySQL pool per process plus the transaction helper. Owned by shared.
import mysql from 'mysql2/promise'; // MySQL driver with a promise API

// Fail at startup with a clear message rather than connecting to a default database (CLAUDE.md §11).
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set; copy .env.example to .env');

// Create the pool. Every setting here exists to keep money and time exact.
export const pool = mysql.createPool({
  uri: process.env.DATABASE_URL,      // mysql://pos_hub_app:***@localhost:3306/pos_hub
  connectionLimit: Number(process.env.DB_POOL_SIZE ?? 10), // hub: 10 is plenty for one venue
  charset: 'utf8mb4_0900_ai_ci',      // Cyrillic menu names arrive intact
  timezone: 'Z',                      // DATETIME values are read and written as UTC
  supportBigNumbers: true,            // BIGINT money...
  bigNumberStrings: true,             // ...arrives as a string; money.js converts it and checks it is safe
  dateStrings: ['DATE'],              // business dates stay 'YYYY-MM-DD', never shifted by the timezone
  namedPlaceholders: true,            // SQL uses :name, which is readable in logs
});

// Pin every new connection's session to UTC, so NOW() and DATETIME agree with the app.
// Queued on the connection before any caller's query, so it always runs first.
pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']); // safe to re-run the whole transaction

/**
 * Run fn(conn) in one transaction, retrying deadlocks up to `attempts` times. Everything commits or nothing does.
 * @template T
 * @param {(conn: import('mysql2/promise').PoolConnection) => Promise<T>} fn
 * @param {{attempts?: number}} [opts]
 * @returns {Promise<T>}
 */
export async function tx(fn, { attempts = 3 } = {}) {
  for (let i = 1; ; i++) {                       // loop only to retry deadlocks
    const conn = await pool.getConnection();    // borrow a connection
    try {
      await conn.beginTransaction();            // start
      const result = await fn(conn);            // the command's work, all on this conn
      await conn.commit();                      // keep it
      return result;
    } catch (err) {
      await conn.rollback().catch(() => {});    // undo; ignore a dead connection
      if (!RETRYABLE.has(err.code) || i >= attempts) throw err; // not retryable: let the error handler answer
    } finally {
      conn.release();                           // always return the connection to the pool
    }
  }
}
