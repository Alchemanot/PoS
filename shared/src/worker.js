// shared/src/worker.js: run one named worker loop, at most one copy per database, with backoff. Owned by shared.
import { setTimeout as sleep } from 'node:timers/promises'; // abortable sleep

/**
 * Loop until signal aborts: take the lock, process one batch, sleep longer when idle or failing.
 * shortcut: if the lock's connection dies, MySQL frees the lock and a second copy could start; re-check the lock each loop if that is ever seen.
 * @param {import('mysql2/promise').Pool} pool
 * @param {string} name
 * @param {() => Promise<number>} processBatch returns the number of items handled
 * @param {{idleMs?: number, maxBackoffMs?: number, signal?: AbortSignal}} [opts]
 */
export async function runWorker(pool, name, processBatch, { idleMs = 1000, maxBackoffMs = 60_000, signal } = {}) {
  const lock = `pos_worker_${name}`;
  const conn = await pool.getConnection();                                   // the lock lives on this session
  try {
    // Take the named lock without waiting. GET_LOCK returns BIGINT, which arrives as the string '0' or '1'.
    const [[{ got }]] = await conn.query('SELECT GET_LOCK(:lock, 0) AS got', { lock });
    if (Number(got) !== 1) throw new Error(`worker ${name} is already running`); // a second copy would break ordering
    let wait = idleMs;                                                       // current sleep
    while (!signal?.aborted) {
      try {
        const handled = await processBatch();                                // returns the number of items done
        wait = handled ? 0 : idleMs;                                         // busy: go again now; idle: poll later
      } catch (err) {
        console.error(JSON.stringify({ worker: name, err: err.message }));   // structured line, easy to grep
        wait = Math.min(Math.max(wait * 2, idleMs), maxBackoffMs);           // back off exponentially on errors
      }
      await sleep(wait, undefined, { signal }).catch(() => {});              // an abort ends the sleep early
    }
    await conn.query('SELECT RELEASE_LOCK(:lock)', { lock });               // let a replacement start at once
  } finally {
    conn.release();
  }
}
