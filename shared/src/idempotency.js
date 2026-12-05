// shared/src/idempotency.js: run a command once per key and replay the stored response on retries. Owned by shared.
import { createHash } from 'node:crypto'; // request fingerprint
import { AppError } from './errors.js'; // clean 422 for a reused key

/**
 * Wrap a service command. The work and the stored response commit together.
 * A concurrent duplicate deadlocks or hits ER_DUP_ENTRY; tx() retries it and it then replays the stored answer.
 * @template T
 * @param {typeof import('./db.js').tx} tx
 * @param {{key: string, endpoint: string, body?: unknown}} req body is the request as received; a retry must send the same one
 * @param {(conn: import('mysql2/promise').PoolConnection) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function once(tx, { key, endpoint, body = null }, work) {
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex'); // same key + other body = client bug (G4)
  return tx(async (conn) => {
    // Seen before? Return the original answer (another endpoint or body with the same key is a client bug).
    const [[prev]] = await conn.query('SELECT endpoint, request_hash, response FROM idempotency_record WHERE `key` = :key FOR UPDATE', { key });
    if (prev) {
      if (prev.endpoint !== endpoint || prev.request_hash !== hash) throw new AppError(422, 'KEY_REUSED', 'idempotency key used for another request');
      return prev.response;
    }
    const stored = JSON.stringify(await work(conn)); // first time: do the work on this transaction
    // Store the answer in the same transaction as the work.
    await conn.query('INSERT INTO idempotency_record (`key`, endpoint, request_hash, response, created_at) VALUES (:key, :endpoint, :hash, :stored, UTC_TIMESTAMP(6))',
      { key, endpoint, hash, stored });
    return JSON.parse(stored); // same shape the replay will return
  });
}
