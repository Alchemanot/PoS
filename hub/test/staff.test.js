// hub/test/staff.test.js: PIN login offline, lockout, session binding, manager approval and permissions. Owned by staff.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from 'shared/db';
import { uuidv7 } from 'shared/ids';
import { startHub, tablet, retire, ROLE } from './helpers.js';

const D = tablet('tablet-d'), E = tablet('tablet-e');
let hub;
before(async () => { await retire([D, E]); hub = await startHub(); await hub.enrol(D); await hub.enrol(E); });
after(async () => { await hub.close(); await pool.end(); });

// Phase 2 "done when": a waiter logs in with a PIN, and it works with the cloud disconnected.
// The hub makes no cloud call at all to log in: the roster and permissions are local (reference §5).
test('PHASE2 a waiter logs in with a PIN with no cloud configured', async () => {
  const waiter = await hub.employee(ROLE.waiter, '3141');
  const res = await hub.call(D, 'POST', '/auth/pin-login', { body: { employeeId: waiter, pin: '3141' } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.roleIds, [ROLE.waiter]);
  const day = await hub.call(D, 'GET', '/business-days/current', { token: res.body.token });
  assert.equal(day.status, 200);
  assert.equal(day.body.day, null);
});

// Wrong PINs lock the employee out; the lock lives in the database, so a hub restart doesn't clear it (G3).
test('PIN lockout after 5 wrong PINs, stored in the roster', async () => {
  const waiter = await hub.employee(ROLE.waiter, '2718');
  const tryPin = (pin) => hub.call(D, 'POST', '/auth/pin-login', { body: { employeeId: waiter, pin } });
  for (let i = 1; i <= 4; i++) assert.equal((await tryPin('0000')).body.error.code, 'PIN_WRONG');
  const fifth = await tryPin('0000');
  assert.equal(fifth.status, 423);
  assert.equal((await tryPin('2718')).body.error.code, 'PIN_LOCKED');   // even the right PIN, while locked
  const [[row]] = await pool.query('SELECT failed_pin_count, locked_until FROM hub_cached_roster WHERE employee_id = ?', [waiter]);
  assert.ok(row.locked_until > new Date());
  // When the lock has passed, the right PIN works and clears it.
  await pool.query('UPDATE hub_cached_roster SET locked_until = UTC_TIMESTAMP(6) - INTERVAL 1 SECOND WHERE employee_id = ?', [waiter]);
  assert.equal((await tryPin('2718')).status, 200);
  const [[cleared]] = await pool.query('SELECT failed_pin_count, locked_until FROM hub_cached_roster WHERE employee_id = ?', [waiter]);
  assert.deepEqual(cleared, { failed_pin_count: 0, locked_until: null });
});

// Unknown employees look exactly like wrong PINs.
test('PIN login: an unknown employee gets the same answer as a wrong PIN', async () => {
  const res = await hub.call(D, 'POST', '/auth/pin-login', { body: { employeeId: uuidv7(), pin: '1234' } });
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'PIN_WRONG');
});

// A session token works only on the device it was issued to; a missing or forged one is refused.
test('session: bound to its device; missing or forged tokens are refused', async () => {
  const waiter = await hub.employee(ROLE.waiter, '1618');
  const token = await hub.login(D, waiter, '1618');
  for (const [as, t] of [[E, token], [D, undefined], [D, `${token.split('.')[0]}.forged`]]) {
    const res = await hub.call(as, 'GET', '/business-days/current', { token: t });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'SESSION_INVALID');
  }
});

// Phase 2 "done when": permissions are enforced on the hub. PRM-N-02: a manager approval is tied to device and time.
test('PRM-N-02 a waiter needs a manager approval token, valid on that device only', async () => {
  const waiter = await hub.employee(ROLE.waiter, '1111'), manager = await hub.employee(ROLE.manager, '9999');
  const token = await hub.login(D, waiter, '1111');
  const denied = await hub.call(D, 'POST', '/business-days/open', { token, key: uuidv7() });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'APPROVAL_REQUIRED');

  // A waiter can't approve; a manager can, but the token is for that device and action only.
  const notManager = await hub.call(D, 'POST', '/auth/approve', { body: { employeeId: waiter, pin: '1111', action: 'day.open' } });
  assert.equal(notManager.body.error.code, 'APPROVER_NOT_ALLOWED');
  const onE = (await hub.call(E, 'POST', '/auth/approve', { body: { employeeId: manager, pin: '9999', action: 'day.open' } })).body.approvalToken;
  assert.equal((await hub.call(D, 'POST', '/business-days/open', { token, key: uuidv7(), approval: onE })).status, 403);
  const wrongAction = (await hub.call(D, 'POST', '/auth/approve', { body: { employeeId: manager, pin: '9999', action: 'day.close' } })).body.approvalToken;
  assert.equal((await hub.call(D, 'POST', '/business-days/open', { token, key: uuidv7(), approval: wrongAction })).status, 403);

  const approval = (await hub.call(D, 'POST', '/auth/approve', { body: { employeeId: manager, pin: '9999', action: 'day.open' } })).body.approvalToken;
  const opened = await hub.call(D, 'POST', '/business-days/open', { token, key: uuidv7(), approval });
  assert.equal(opened.status, 200);
  const [[row]] = await pool.query("SELECT employee_id, approver_id FROM audit_event WHERE action = 'day.opened' AND entity_id = ?", [opened.body.id]);
  assert.deepEqual(row, { employee_id: waiter, approver_id: manager });
});
