// shared/test/pure.test.js: money, ids and business-day rules (no database). Owned by shared.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toMinor, sumMinor, mulMinor } from '../src/money.js';
import { uuidv7 } from '../src/ids.js';
import { businessDate } from '../src/time.js';
import { signToken, verifyToken } from '../src/tokens.js';
import { PROTOCOL_VERSION, protocolSupported } from '../src/protocol.js';

// Tokens: a genuine token of the right type verifies; wrong type, tampering, expiry or another secret never do.
test('tokens: type, signature and expiry are all enforced', () => {
  const secret = 'test-secret-test-secret-test-secret!!', exp = Date.now() + 60_000;
  const t = signToken({ type: 'session', employeeId: 'e1', exp }, secret);
  assert.equal(verifyToken(t, secret, 'session').employeeId, 'e1');
  assert.equal(verifyToken(t, secret, 'approval'), null);                 // a session can't pass as an approval
  assert.equal(verifyToken(t, 'another-secret-another-secret-12345', 'session'), null);
  const [body, sig] = t.split('.');
  const tampered = Buffer.from(JSON.stringify({ type: 'session', employeeId: 'boss', exp })).toString('base64url');
  assert.equal(verifyToken(`${tampered}.${sig}`, secret, 'session'), null);
  assert.equal(verifyToken(`${body}.${sig}.x`, secret, 'session'), null);
  assert.equal(verifyToken(signToken({ type: 'session', exp: Date.now() - 1 }, secret), secret, 'session'), null);
  for (const junk of [undefined, '', 'abc', '.']) assert.equal(verifyToken(junk, secret, 'session'), null);
  assert.throws(() => signToken({ type: 'session' }, secret), TypeError);   // no token without an expiry
});

// Protocol: the current version and two behind are served, never newer, never below the emergency minimum.
test('protocol: supported range is [current - 2, current] above the minimum', () => {
  assert.ok(protocolSupported(PROTOCOL_VERSION));
  assert.equal(protocolSupported(PROTOCOL_VERSION + 1), false);
  assert.equal(protocolSupported(PROTOCOL_VERSION - 3), false);
  assert.equal(protocolSupported(PROTOCOL_VERSION, PROTOCOL_VERSION + 1), false);
  assert.equal(protocolSupported(NaN), false);
});

// Money: DB strings become safe integers; floats and overflow are refused.
test('money: BIGINT strings convert, floats and junk are refused', () => {
  assert.equal(toMinor('12345'), 12345);
  assert.equal(toMinor('-50'), -50);
  for (const bad of [1.5, '1.5', '', 'abc', '9007199254740993', NaN, null]) assert.throws(() => toMinor(bad), RangeError);
});

// Money: sums and products stay exact or throw.
test('money: sum and multiply are checked', () => {
  assert.equal(sumMinor('100', 250, '-30'), 320);
  assert.equal(mulMinor('180', 3), 540);
  assert.throws(() => mulMinor(Number.MAX_SAFE_INTEGER, 2), RangeError);
  assert.throws(() => sumMinor(Number.MAX_SAFE_INTEGER, 1), RangeError);
});

// IDs: RFC 9562 version 7 layout, unique, and later ids sort after earlier ones.
test('ids: uuidv7 format, uniqueness and time order', async () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = Array.from({ length: 10_000 }, uuidv7);
  assert.ok(ids.every((id) => re.test(id)));
  assert.equal(new Set(ids).size, ids.length);
  const a = uuidv7(); await new Promise((r) => setTimeout(r, 2)); const b = uuidv7();
  assert.ok(a < b);
});

// Business day: the 00:00–cut-off window books to the previous day, in winter and summer time (ORD-E-02, REC-E-01).
test('ORD-E-02 business day: after midnight before the cut-off books to the previous day', () => {
  const cut = '05:00:00';
  assert.equal(businessDate(new Date('2026-12-05T23:30:00Z'), cut), '2026-12-05'); // 00:30 CET on the 6th
  assert.equal(businessDate(new Date('2026-12-06T03:59:59Z'), cut), '2026-12-05'); // 04:59:59 CET
  assert.equal(businessDate(new Date('2026-12-06T04:00:00Z'), cut), '2026-12-06'); // 05:00 CET: new day
  assert.equal(businessDate(new Date('2026-07-01T02:59:59Z'), cut), '2026-06-30'); // 04:59:59 CEST
  assert.equal(businessDate(new Date('2026-07-01T03:00:00Z'), cut), '2026-07-01'); // 05:00 CEST
  assert.equal(businessDate(new Date('2027-01-01T01:00:00Z'), cut), '2026-12-31'); // across a year end
  assert.equal(businessDate(new Date('2026-12-05T23:30:00Z'), '00:00:00'), '2026-12-06'); // no cut-off: calendar day
});
