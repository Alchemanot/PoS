// tools/schema.test.js: the database guards the generator adds (design G1, G5 and the CHECK lists). Owned by tools.
// Each test runs inside one transaction and rolls back, so seed tables are left as they were.
import test from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { uuidv7 } from '../shared/src/ids.js';

const TABLE = '00000000-0000-7000-8000-000000000010'; // seed table "1"

// Run fn on a fresh connection inside a transaction that is always rolled back.
async function rolledBack(fn) {
  const conn = await mysql.createConnection({ uri: process.env.DATABASE_URL, namedPlaceholders: true });
  try {
    await conn.query('SET SESSION foreign_key_checks = 0'); // test the guard alone, without building a whole order
    await conn.beginTransaction();
    await fn(conn);
  } finally {
    await conn.rollback();
    await conn.end();
  }
}

// G1: a second open session on one table is refused; once the first closes, a new one opens.
test('G1 table_session: one open session per table', () => rolledBack(async (conn) => {
  const open = (id) => conn.query(
    `INSERT INTO table_session (id, dining_table_id, qr_session_token, opened_at) VALUES (:id, :t, :id, UTC_TIMESTAMP(6))`, { id, t: TABLE });
  const first = uuidv7();
  await open(first);
  await assert.rejects(open(uuidv7()), { code: 'ER_DUP_ENTRY' });
  await conn.query('UPDATE table_session SET closed_at = UTC_TIMESTAMP(6) WHERE id = :first', { first });
  await open(uuidv7());
}));

// G5 / PAY-N: while a card attempt is in flight or unknown, the terminal takes no other attempt.
test('G5 hub_terminal_request: one active attempt per terminal', () => rolledBack(async (conn) => {
  const terminal = uuidv7();
  const send = (id) => conn.query(
    `INSERT INTO hub_terminal_request (id, payment_id, terminal_device_id, request_type, status, request_payload, attempts, created_at)
     VALUES (:id, :p, :terminal, 'sale', 'sent', '{}', 1, UTC_TIMESTAMP(6))`, { id, p: uuidv7(), terminal });
  const first = uuidv7();
  await send(first);
  await assert.rejects(send(uuidv7()), { code: 'ER_DUP_ENTRY' });
  await conn.query("UPDATE hub_terminal_request SET status = 'unknown' WHERE id = :first", { first });
  await assert.rejects(send(uuidv7()), { code: 'ER_DUP_ENTRY' }, 'unknown still blocks until a manager checks');
  await conn.query("UPDATE hub_terminal_request SET status = 'approved' WHERE id = :first", { first });
  await send(uuidv7());
}));

// CHECK lists: an unknown status or operation-log kind is refused by the database itself.
test('CHECK lists: unknown status and oplog kind are refused', () => rolledBack(async (conn) => {
  await assert.rejects(conn.query(
    `INSERT INTO hub_outbox_event (event_id, entity_type, entity_id, seq, payload, status, attempts, next_attempt_at, created_at)
     VALUES (:id, 'check', :id, 1, '{}', 'sent', 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`, { id: uuidv7() }),
    { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
  await assert.rejects(conn.query(
    `INSERT INTO operation_log (id, venue_id, kind, attempt_no, outcome, created_at)
     VALUES (:id, :id, 'Terminal.sale', 1, 'success', UTC_TIMESTAMP(6))`, { id: uuidv7() }),
    { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
}));
