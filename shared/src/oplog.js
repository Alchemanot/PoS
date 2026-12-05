// shared/src/oplog.js: wrap every call to an outside system so it is timed, bounded and logged (hard rule 9). Owned by shared.
import { uuidv7 } from './ids.js'; // row IDs follow the UUIDv7 rule

/**
 * Run fn with a timeout and write one operation_log row per attempt, whatever the outcome.
 * @template T
 * @param {{query: Function}} pool the pool, not a transaction: the trace must survive a rollback
 * @param {{venueId: string, kind: string, refType?: string, refId?: string, attemptNo: number, timeoutMs?: number}} op
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withOplog(pool, { venueId, kind, refType = null, refId = null, attemptNo, timeoutMs = 30_000 }, fn) {
  const started = Date.now();                                       // for duration_ms
  let outcome = 'success', error, timer;                            // default: it worked
  // Reject after timeoutMs with a recognisable code.
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('device timeout'), { code: 'ETIMEOUT' })), timeoutMs);
  });
  try {
    return await Promise.race([fn(), timedOut]);                    // never wait forever on hardware
  } catch (err) {
    outcome = err.code === 'ETIMEOUT' ? 'timeout' : 'fail';         // timeout = state unknown, ask the device later
    error = err; throw err;
  } finally {
    clearTimeout(timer);                                            // a pending timer would keep the process alive
    // Write the trace. A failed write is reported but never replaces the device's real answer (e.g. an approved card).
    await pool.query(
      `INSERT INTO operation_log (id, venue_id, kind, ref_type, ref_id, attempt_no, outcome, error_code, error_message, duration_ms, created_at)
       VALUES (:id, :venueId, :kind, :refType, :refId, :attemptNo, :outcome, :code, :msg, :ms, UTC_TIMESTAMP(6))`,
      { id: uuidv7(), venueId, kind, refType, refId, attemptNo, outcome, code: error?.code ?? null, msg: error?.message ?? null, ms: Date.now() - started },
    ).catch((err) => console.error(JSON.stringify({ oplog: 'write failed', kind, refId, err: err.message })));
  }
}
