// shared/src/audit.js: append-only audit trail (who, what, when, why, approver), written in the caller's transaction. Owned by shared.
import { uuidv7 } from './ids.js';

/**
 * Record one audited action (void, discount, refund, comp, no-sale, reopen, price override, drawer open).
 * Put the request's correlation id in details.requestId (CLAUDE.md §9).
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{venueId: string, action: string, entityType: string, entityId: string, employeeId: string,
 *          deviceId: string, approverId?: string|null, reasonCodeId?: string|null, details?: object}} e
 * @returns {Promise<string>} the audit_event id
 */
export async function audit(conn, { venueId, action, entityType, entityId, employeeId, deviceId, approverId = null, reasonCodeId = null, details = {} }) {
  const id = uuidv7();
  // Insert the record; hub time is the reference clock (NET-E-01).
  await conn.query(
    `INSERT INTO audit_event (id, venue_id, action, entity_type, entity_id, employee_id, approver_id, reason_code_id, device_id, details, occurred_at)
     VALUES (:id, :venueId, :action, :entityType, :entityId, :employeeId, :approverId, :reasonCodeId, :deviceId, :details, UTC_TIMESTAMP(6))`,
    { id, venueId, action, entityType, entityId, employeeId, approverId, reasonCodeId, deviceId, details: JSON.stringify(details) });
  return id;
}
