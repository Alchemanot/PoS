// hub/src/modules/devices/service.js: device enrolment by QR code, identity per request, heartbeat and revoke. Owned by devices.
// A device proves itself with its TLS client certificate; the hub pins the certificate's SHA-256 fingerprint (design §3).
import { pool, tx } from 'shared/db';
import { AppError } from 'shared/errors';
import { uuidv7 } from 'shared/ids';
import { once } from 'shared/idempotency';
import { audit } from 'shared/audit';
import { enqueue } from 'shared/outbox';
import { signToken, verifyToken } from 'shared/tokens';
import { requirePermission } from '../staff/service.js';
import * as repo from './repo.js';

const ENROL_TTL_MS = 15 * 60_000; // an enrolment QR code is valid for 15 minutes

// The device as clients see it.
const view = (d) => ({ id: d.id, kind: d.kind, name: d.name, status: d.status, appVersion: d.app_version,
  protocolVersion: d.protocol_version, lastSeenAt: d.last_seen_at });

/**
 * The enrolled device behind a certificate fingerprint, or undefined. Called on every request by app.js.
 * @param {string} fingerprint
 */
export const identify = (fingerprint) => repo.findByFingerprint(pool, fingerprint);

/**
 * Sign a one-time enrolment code for one new device, shown as a QR code. The code carries the new device's id,
 * so a second device scanning it collides on the primary key and is refused: no code table is needed.
 * Used by the manager's route below and by the first-device command (src/cli/enrol-code.js).
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {{kind: string, name: string, issuedBy: string}} d issuedBy: the employee answerable for it (audit)
 */
export function issueEnrolmentCode(config, { kind, name, issuedBy }) {
  const deviceId = uuidv7(), exp = Date.now() + ENROL_TTL_MS;
  const code = signToken({ type: 'enrol', deviceId, venueId: config.venueId, kind, name, issuedBy, exp }, config.secret);
  return { code, deviceId, expiresAt: new Date(exp) };
}

/**
 * A manager creates an enrolment code on their own device.
 * Not wrapped in once(): a retry just issues another 15-minute code, and the code must not be stored in idempotency_record.
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {{kind: string, name: string}} d
 */
export async function createEnrolmentCode(ctx, config, { kind, name }) {
  await requirePermission(ctx, 'device.manage');
  return issueEnrolmentCode(config, { kind, name, issuedBy: ctx.employeeId });
}

/**
 * A new device presents its code and certificate. Idempotent by nature: the same device retrying gets the same answer.
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {{code: string, fingerprint: string, appVersion: string, protocolVersion: number}} req
 */
export async function enrol(config, { code, fingerprint, appVersion, protocolVersion }) {
  const c = verifyToken(code, config.secret, 'enrol');
  if (!c || c.venueId !== config.venueId) throw new AppError(401, 'ENROL_CODE_INVALID', 'enrolment code is invalid or expired');
  return tx(async (conn) => {
    // Already used? The same certificate is a retry; any other certificate is a second device on one code.
    const existing = await repo.lockById(conn, c.deviceId);
    if (existing) {
      if (existing.enrolment_cert_fingerprint === fingerprint) return view(existing);
      throw new AppError(409, 'ENROL_CODE_USED', 'this enrolment code was already used by another device');
    }
    if (await repo.findByFingerprint(conn, fingerprint)) throw new AppError(409, 'CERT_ALREADY_ENROLLED', 'this certificate already belongs to an enrolled device');
    // Register it, with the audit record and the upward sync event, in one transaction.
    const d = { id: c.deviceId, venueId: config.venueId, kind: c.kind, name: c.name, fingerprint, appVersion, protocolVersion };
    await repo.insert(conn, d);
    await audit(conn, { venueId: config.venueId, action: 'device.enrolled', entityType: 'device', entityId: d.id,
      employeeId: c.issuedBy, deviceId: d.id, details: { kind: d.kind, name: d.name } });
    const device = view(await repo.lockById(conn, d.id));
    await enqueue(conn, { entityType: 'device', entityId: d.id, payload: { venueId: config.venueId, ...device } });
    return device;
  });
}

/**
 * Heartbeat: the device is alive, and this is the app and protocol version it runs.
 * Not wrapped in once(): it only overwrites "last seen", so a retry changes nothing.
 * @param {{id: string}} device the caller, from app.js
 * @param {{appVersion: string, protocolVersion: number}} req
 */
export async function heartbeat(device, { appVersion, protocolVersion }) {
  await repo.touch(pool, { id: device.id, appVersion, protocolVersion });
  return { deviceId: device.id, status: 'active', serverTime: new Date() };
}

/**
 * Revoke a device: its next request is refused (Phase 2 "done when").
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {{key: string, deviceId: string}} req
 */
export async function revoke(ctx, { key, deviceId }) {
  const { approverId } = await requirePermission(ctx, 'device.manage');
  return once(tx, { key, endpoint: 'POST /devices/:id/revoke', body: { deviceId } }, async (conn) => {
    const d = await repo.lockById(conn, deviceId);
    if (!d || d.venue_id !== ctx.venueId) throw new AppError(404, 'DEVICE_NOT_FOUND', 'no such device at this venue');
    // Revoking twice is harmless: only the first one writes.
    if (d.status !== 'revoked') {
      await repo.setStatus(conn, { id: deviceId, status: 'revoked' });
      await audit(conn, { venueId: ctx.venueId, action: 'device.revoked', entityType: 'device', entityId: deviceId,
        employeeId: ctx.employeeId, deviceId: ctx.deviceId, approverId, details: { requestId: ctx.requestId } });
      await enqueue(conn, { entityType: 'device', entityId: deviceId, payload: { venueId: ctx.venueId, ...view({ ...d, status: 'revoked' }) } });
    }
    return view({ ...d, status: 'revoked' });
  });
}
