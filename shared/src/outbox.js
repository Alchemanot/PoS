// shared/src/outbox.js: write an upward sync event inside the caller's transaction (CLAUDE.md §7.2). Owned by shared.
import { uuidv7 } from './ids.js';

/**
 * Append the next event for one entity. Must be called with the same conn as the business change.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{entityType: string, entityId: string, payload: unknown}} event
 * @returns {Promise<{eventId: string, seq: number}>}
 */
export async function enqueue(conn, { entityType, entityId, payload }) {
  // Next per-entity sequence number; FOR UPDATE serialises writers for this entity only.
  const [[{ next }]] = await conn.query(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM hub_outbox_event WHERE entity_type = :entityType AND entity_id = :entityId FOR UPDATE',
    { entityType, entityId });
  const eventId = uuidv7(), seq = Number(next); // BIGINT arrives as a string
  // Insert the event; it becomes visible to the sender only when the caller commits.
  await conn.query(
    `INSERT INTO hub_outbox_event (event_id, entity_type, entity_id, seq, payload, status, attempts, next_attempt_at, created_at)
     VALUES (:eventId, :entityType, :entityId, :seq, :payload, 'pending', 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
    { eventId, entityType, entityId, seq, payload: JSON.stringify(payload) });
  return { eventId, seq };
}
