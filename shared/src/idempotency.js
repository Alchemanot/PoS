// shared/src/idempotency.js: run a command once per key and replay the stored response on retries. Owned by shared.
import { AppError } from './errors.js'; // clean 422 for a reused key

/**
 * Wrap a service command. The work and the stored response commit together.
 * A concurrent duplicate deadlocks or hits ER_DUP_ENTRY; tx() retries it and it then replays the stored answer.
 * shortcut: a reused key with a different body on the same endpoint replays the old answer, add request_hash (design G4) in Phase 1.
 * @template T
 * @param {typeof import('./db.js').tx} tx
 * @param {{key: string, endpoint: string}} req
 * @param {(conn: import('mysql2/promise').PoolConnection) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function once(tx, { key, endpoint }, work) {
  return tx(async (conn) => {
    // Seen before? Return the original answer (a different endpoint with the same key is a client bug).
    const [[prev]] = await conn.query('SELECT endpoint, response FROM idempotency_record WHERE `key` = :key FOR UPDATE', { key });
    if (prev) {
      if (prev.endpoint !== endpoint) throw new AppError(422, 'KEY_REUSED', 'idempotency key used for another request');
      return prev.response;
    }
    const stored = JSON.stringify(await work(conn)); // first time: do the work on this transaction
    // Store the answer in the same transaction as the work.
    await conn.query('INSERT INTO idempotency_record (`key`, endpoint, response, created_at) VALUES (:key, :endpoint, :stored, UTC_TIMESTAMP(6))',
      { key, endpoint, stored });
    return JSON.parse(stored); // same shape the replay will return
  });
}
