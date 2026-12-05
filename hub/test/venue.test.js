// hub/test/venue.test.js: business day open/close with the cut-off, REC-N-01, and clock-in / clock-out. Owned by venue.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from 'shared/db';
import { uuidv7 } from 'shared/ids';
import { businessDate } from 'shared/time';
import { startHub, tablet, retire, ROLE } from './helpers.js';

const F = tablet('tablet-f');
let hub, token, manager;
before(async () => {
  await retire([F]); hub = await startHub(); await hub.enrol(F, 'cashier');
  manager = await hub.employee(ROLE.manager, '4242');
  token = await hub.login(F, manager, '4242');
});
after(async () => { await hub.close(); await pool.end(); });

const post = (path, key = uuidv7()) => hub.call(F, 'POST', path, { token, key });

// No day, no shift.
test('shift: clock-in needs an open business day', async () => {
  const res = await post('/shifts/clock-in');
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'NO_OPEN_DAY');
});

// ORD-E-02: the day's date follows the venue's 05:00 cut-off. Opening twice is refused; a retry replays.
test('ORD-E-02 business day opens on the cut-off date, once', async () => {
  const key = uuidv7();
  const opened = await post('/business-days/open', key);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.businessDate, businessDate(new Date(), '05:00:00'));
  assert.equal(opened.body.status, 'open');
  assert.equal((await post('/business-days/open', key)).body.id, opened.body.id);    // same key: replay
  const twice = await post('/business-days/open');
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'DAY_ALREADY_OPEN');
  // The day goes up to the cloud through the outbox.
  const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM hub_outbox_event WHERE entity_type = 'business_day' AND entity_id = ?", [opened.body.id]);
  assert.equal(Number(n), 1);
});

// Clock in once, out once.
test('shift: clock in and out once each', async () => {
  const inRes = await post('/shifts/clock-in');
  assert.equal(inRes.status, 200);
  assert.equal(inRes.body.clockOut, null);
  assert.equal((await post('/shifts/clock-in')).body.error.code, 'ALREADY_CLOCKED_IN');
  const outRes = await post('/shifts/clock-out');
  assert.equal(outRes.status, 200);
  assert.ok(outRes.body.clockOut);
  assert.equal((await post('/shifts/clock-out')).body.error.code, 'NOT_CLOCKED_IN');
});

// REC-N-01: the day can't close while a card payment is still pending; once settled it closes, and can't reopen.
test('REC-N-01 day close is blocked while a payment is pending', async () => {
  const day = (await hub.call(F, 'GET', '/business-days/current', { token })).body.day;
  const order = uuidv7(), check = uuidv7(), payment = uuidv7();
  // A minimal order → check → pending card payment on today's business day.
  await pool.query(`INSERT INTO orders (id, venue_id, business_day_id, dining_table_id, owner_employee_id, source, dining_option, status, version, idempotency_key, opened_at)
                    VALUES (?, ?, ?, NULL, ?, 'pos', 'dine_in', 'open', 1, ?, UTC_TIMESTAMP(6))`, [order, hub.venueId, day.id, manager, uuidv7()]);
  await pool.query("INSERT INTO order_check (id, order_id, number, status, locked_for_payment, total_minor, version) VALUES (?, ?, 1, 'open', 1, 500, 1)", [check, order]);
  await pool.query(`INSERT INTO payment (id, check_id, tender_type, amount_minor, tip_minor, change_minor, status, is_offline, employee_id, idempotency_key, created_at)
                    VALUES (?, ?, 'card', 500, 0, 0, 'pending', 0, ?, ?, UTC_TIMESTAMP(6))`, [payment, check, manager, uuidv7()]);

  const blocked = await post('/business-days/current/close');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, 'DAY_HAS_UNSETTLED_MONEY');
  assert.deepEqual(blocked.body.error.details, { payments: 1, sales: 0 });

  await pool.query("UPDATE payment SET status = 'approved' WHERE id = ?", [payment]);
  const closed = await post('/business-days/current/close');
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'closed');
  const reopen = await post('/business-days/open');
  assert.equal(reopen.body.error.code, 'DAY_ALREADY_CLOSED');
});
