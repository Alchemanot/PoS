// hub/test/devices.test.js: enrolment by QR code, device identity on every request, revoke, protocol version. Owned by devices.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from 'shared/db';
import { signToken } from 'shared/tokens';
import { uuidv7 } from 'shared/ids';
import { startHub, tablet, retire, ROLE } from './helpers.js';

const A = tablet('tablet-a'), B = tablet('tablet-b'), C = tablet('tablet-c');
let hub;
before(async () => { await retire([A, B, C]); hub = await startHub(); });
after(async () => { await hub.close(); await pool.end(); });

// Phase 2 "done when": a new tablet can be enrolled.
test('PHASE2 a new tablet enrols with a QR code and is then recognised', async () => {
  const { code, deviceId } = hub.code('waiter', 'Waiter tablet 1');
  const res = await hub.call(A, 'POST', '/devices/enrol', { body: { code, appVersion: '1.0.0' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.id, deviceId);
  assert.equal(res.body.status, 'active');
  assert.equal(res.body.sync.online, false);                           // every answer carries the sync state
  const beat = await hub.call(A, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.1' } });
  assert.equal(beat.status, 200);
  const [[row]] = await pool.query('SELECT app_version, enrolment_cert_fingerprint FROM device WHERE id = ?', [deviceId]);
  assert.deepEqual(row, { app_version: '1.0.1', enrolment_cert_fingerprint: A.fingerprint });
  // The same tablet retrying the same code gets the same device; another tablet with it is refused.
  const retry = await hub.call(A, 'POST', '/devices/enrol', { body: { code, appVersion: '1.0.0' } });
  assert.equal(retry.body.id, deviceId);
  const other = await hub.call(B, 'POST', '/devices/enrol', { body: { code, appVersion: '1.0.0' } });
  assert.equal(other.status, 409);
  assert.equal(other.body.error.code, 'ENROL_CODE_USED');
});

// Forged, expired or other-venue codes never enrol a device.
test('enrolment: a forged or expired code is refused', async () => {
  const claims = { type: 'enrol', deviceId: uuidv7(), venueId: hub.venueId, kind: 'waiter', name: 'x', issuedBy: uuidv7() };
  const forged = signToken({ ...claims, exp: Date.now() + 60_000 }, 'another-secret-another-secret-another');
  const expired = signToken({ ...claims, exp: Date.now() - 1 }, hub.config.secret);
  for (const code of [forged, expired, 'junk']) {
    const res = await hub.call(C, 'POST', '/devices/enrol', { body: { code, appVersion: '1.0.0' } });
    assert.equal(res.body.error.code, 'ENROL_CODE_INVALID', code);
  }
});

// Unknown devices and requests without a certificate are refused.
test('identity: an unknown certificate or none at all is refused', async () => {
  const unknown = await hub.call(C, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.0' } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error.code, 'DEVICE_UNKNOWN');
  const none = await hub.call(null, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.0' } });
  assert.equal(none.body.error.code, 'DEVICE_CERT_REQUIRED');
});

// Unsupported app versions are told to update.
test('protocol: a missing or unsupported version gets 426', async () => {
  for (const protocol of [null, 99, 0]) {
    const res = await hub.call(A, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.0' }, protocol });
    assert.equal(res.status, 426);
    assert.equal(res.body.error.code, 'PROTOCOL_UNSUPPORTED');
  }
});

// Phase 2 "done when": a revoked device is refused on its next request. Permission checked on the hub.
test('PHASE2 a revoked device is refused on its next request; only a manager may revoke', async () => {
  const b = await hub.enrol(B);
  const manager = await hub.employee(ROLE.manager, '2468'), waiter = await hub.employee(ROLE.waiter, '1357');
  const waiterToken = await hub.login(A, waiter, '1357');
  const denied = await hub.call(A, 'POST', `/devices/${b.id}/revoke`, { token: waiterToken, key: uuidv7() });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'APPROVAL_REQUIRED');
  assert.equal((await hub.call(B, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.0' } })).status, 200);

  const token = await hub.login(A, manager, '2468'), key = uuidv7();
  const revoked = await hub.call(A, 'POST', `/devices/${b.id}/revoke`, { token, key });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.status, 'revoked');
  const next = await hub.call(B, 'POST', '/devices/heartbeat', { body: { appVersion: '1.0.0' } });
  assert.equal(next.status, 401);
  assert.equal(next.body.error.code, 'DEVICE_REVOKED');
  // A retry with the same key replays the answer; the audit trail has exactly one revoke.
  const again = await hub.call(A, 'POST', `/devices/${b.id}/revoke`, { token, key });
  assert.equal(again.body.id, b.id);
  const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM audit_event WHERE action = 'device.revoked' AND entity_id = ?", [b.id]);
  assert.equal(Number(n), 1);
});

// A revoke needs the Idempotency-Key header.
test('revoke: a missing Idempotency-Key is a validation error', async () => {
  const manager = await hub.employee(ROLE.manager, '1122');
  const res = await hub.call(A, 'POST', `/devices/${uuidv7()}/revoke`, { token: await hub.login(A, manager, '1122') });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION');
});
