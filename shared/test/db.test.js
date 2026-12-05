// shared/test/db.test.js: transactions, idempotency, outbox, audit, oplog and workers against pos_hub_test. Owned by shared.
// Every test uses fresh ids, so test files can run in parallel without cleaning tables.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pool, tx } from '../src/db.js';
import { once } from '../src/idempotency.js';
import { enqueue } from '../src/outbox.js';
import { audit } from '../src/audit.js';
import { withOplog } from '../src/oplog.js';
import { runWorker } from '../src/worker.js';
import { uuidv7 } from '../src/ids.js';

const VENUE = '00000000-0000-7000-8000-000000000002';    // seed venue
const EMPLOYEE = '00000000-0000-7000-8000-000000000041'; // seed manager
const DEVICE = '00000000-0000-7000-8000-000000000090';   // created below

after(() => pool.end()); // let the test process exit

// Count outbox events for one entity.
const outboxCount = async (entityId) => Number((await pool.query('SELECT COUNT(*) AS n FROM hub_outbox_event WHERE entity_id = ?', [entityId]))[0][0].n);

// Session: UTC, BIGINT as string, Cyrillic intact.
test('db: sessions are UTC and keep BIGINT and Cyrillic exact', async () => {
  const [[r]] = await pool.query("SELECT @@session.time_zone AS tz, CAST(9007199254740993 AS SIGNED) AS big, 'Бистро' AS name");
  assert.deepEqual(r, { tz: '+00:00', big: '9007199254740993', name: 'Бистро' });
});

// tx: a thrown error rolls everything back.
test('db: tx rolls back on error', async () => {
  const id = uuidv7();
  await assert.rejects(tx(async (conn) => { await enqueue(conn, { entityType: 'test', entityId: id, payload: {} }); throw new Error('boom'); }), /boom/);
  assert.equal(await outboxCount(id), 0);
});

// tx: a deadlock is retried and the retry commits once.
test('db: tx retries a deadlock and commits once', async () => {
  const id = uuidv7(); let calls = 0;
  await tx(async (conn) => {
    await enqueue(conn, { entityType: 'test', entityId: id, payload: {} });
    if (++calls === 1) throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
  });
  assert.equal(calls, 2);
  assert.equal(await outboxCount(id), 1);
});

// ORD-N-01: the same key twice runs the work once and returns the same answer.
test('ORD-N-01 idempotency: a retry replays the stored response', async () => {
  const key = uuidv7(), entityId = uuidv7(); let runs = 0;
  const work = async (conn) => { runs++; return { ...(await enqueue(conn, { entityType: 'test', entityId, payload: {} })), at: new Date(0) }; };
  const first = await once(tx, { key, endpoint: 'POST /test' }, work);
  const again = await once(tx, { key, endpoint: 'POST /test' }, work);
  assert.equal(runs, 1);
  assert.deepEqual(again, first);
  assert.equal(await outboxCount(entityId), 1);
});

// A key reused on another endpoint is a client bug.
test('idempotency: a key reused on another endpoint is refused', async () => {
  const key = uuidv7();
  await once(tx, { key, endpoint: 'POST /a' }, async () => ({ ok: true }));
  await assert.rejects(once(tx, { key, endpoint: 'POST /b' }, async () => ({})), { status: 422, code: 'KEY_REUSED' });
});

// G4: the same key with a different body on the same endpoint is refused, not answered with the old response.
test('idempotency: a key reused with another body is refused', async () => {
  const key = uuidv7(), req = { key, endpoint: 'POST /lines' };
  assert.deepEqual(await once(tx, { ...req, body: { qty: 1 } }, async () => ({ ok: 1 })), { ok: 1 });
  assert.deepEqual(await once(tx, { ...req, body: { qty: 1 } }, async () => ({ ok: 2 })), { ok: 1 }); // same body: replay
  await assert.rejects(once(tx, { ...req, body: { qty: 2 } }, async () => ({})), { status: 422, code: 'KEY_REUSED' });
});

// Failed work stores no response, so the client's retry runs it again.
test('idempotency: failed work stores nothing', async () => {
  const key = uuidv7();
  await assert.rejects(once(tx, { key, endpoint: 'POST /t' }, async () => { throw new Error('no'); }));
  assert.deepEqual(await once(tx, { key, endpoint: 'POST /t' }, async () => ({ second: true })), { second: true });
});

// Two concurrent requests with one key (double tap on slow Wi-Fi): one commit, both get the same answer.
test('ORD-N-01 idempotency: concurrent duplicates commit once', async () => {
  const key = uuidv7(), entityId = uuidv7();
  const work = (conn) => enqueue(conn, { entityType: 'test', entityId, payload: {} });
  const results = await Promise.allSettled([once(tx, { key, endpoint: 'POST /c' }, work), once(tx, { key, endpoint: 'POST /c' }, work)]);
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  assert.ok(ok.length >= 1, JSON.stringify(results));
  for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'ER_DUP_ENTRY'); // the client retries this
  for (const v of ok) assert.deepEqual(v, ok[0]);
  assert.equal(await outboxCount(entityId), 1);
});

// Outbox: per-entity sequence 1, 2, 3, independent per entity, invisible after rollback.
test('outbox: per-entity seq increments and is independent per entity', async () => {
  const a = uuidv7(), b = uuidv7();
  const seqs = [];
  for (const id of [a, a, b, a]) seqs.push((await tx((conn) => enqueue(conn, { entityType: 'check', entityId: id, payload: { n: seqs.length } }))).seq);
  assert.deepEqual(seqs, [1, 2, 1, 3]);
});

// Outbox: concurrent writers on one entity never share a seq.
test('outbox: concurrent writers on one entity get distinct seqs', async () => {
  const id = uuidv7();
  const res = await Promise.all(Array.from({ length: 5 }, () => tx((conn) => enqueue(conn, { entityType: 'check', entityId: id, payload: {} }), { attempts: 10 })));
  assert.deepEqual(res.map((r) => r.seq).sort(), [1, 2, 3, 4, 5]);
});

// Audit: who, what, when, why and approver are stored.
test('audit: writes who, what, approver and details', async () => {
  await pool.query(`INSERT IGNORE INTO device (id, venue_id, kind, name, enrolment_cert_fingerprint, app_version, protocol_version, status)
                    VALUES (?, ?, 'cashier', 'Test till', 'test-fingerprint-90', '0.0.0', 1, 'active')`, [DEVICE, VENUE]);
  const entityId = uuidv7();
  const id = await tx((conn) => audit(conn, { venueId: VENUE, action: 'line.void', entityType: 'order_line', entityId,
    employeeId: EMPLOYEE, approverId: EMPLOYEE, deviceId: DEVICE, details: { requestId: 'r-1' } }));
  const [[row]] = await pool.query('SELECT action, approver_id, details FROM audit_event WHERE id = ?', [id]);
  assert.deepEqual(row, { action: 'line.void', approver_id: EMPLOYEE, details: { requestId: 'r-1' } });
});

// Oplog: one row per attempt with the outcome, including timeouts (state unknown).
test('oplog: success, failure and timeout each write one row', async () => {
  const refId = uuidv7(), op = { venueId: VENUE, kind: 'terminal.sale', refType: 'payment', refId };
  assert.equal(await withOplog(pool, { ...op, attemptNo: 1 }, async () => 'approved'), 'approved');
  await assert.rejects(withOplog(pool, { ...op, attemptNo: 2 }, async () => { throw Object.assign(new Error('declined'), { code: 'DECLINED' }); }), /declined/);
  await assert.rejects(withOplog(pool, { ...op, attemptNo: 3, timeoutMs: 20 }, () => new Promise(() => {})), { code: 'ETIMEOUT' });
  const [rows] = await pool.query('SELECT attempt_no, outcome, error_code FROM operation_log WHERE ref_id = ? ORDER BY attempt_no', [refId]);
  assert.deepEqual(rows, [
    { attempt_no: 1, outcome: 'success', error_code: null },
    { attempt_no: 2, outcome: 'fail', error_code: 'DECLINED' },
    { attempt_no: 3, outcome: 'timeout', error_code: 'ETIMEOUT' },
  ]);
});

// Worker: processes batches, refuses a second copy, stops on abort and frees the lock.
test('worker: single instance, backs off, stops cleanly', async () => {
  const name = `test_${uuidv7()}`, stop = new AbortController();
  let batches = 0;
  const running = runWorker(pool, name, async () => { if (++batches === 2) throw new Error('flaky'); return batches < 4 ? 1 : 0; }, { idleMs: 5, signal: stop.signal });
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(runWorker(pool, name, async () => 0), /already running/);
  stop.abort(); await running;
  assert.ok(batches >= 4);
  const again = new AbortController(); again.abort();
  await runWorker(pool, name, async () => 0, { signal: again.signal }); // lock was released, so this starts
});
