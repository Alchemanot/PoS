// hub/test/helpers.js: start a real HTTPS hub for a fresh venue, and call it as a given test tablet. Owned by hub tests.
// Each test file gets its own venue and its own tablets, so files run in parallel and reruns never collide.
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import { pool } from 'shared/db';
import { uuidv7 } from 'shared/ids';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import { issueEnrolmentCode } from '../src/modules/devices/service.js';
import { hashPin } from '../src/modules/staff/pin.js';

export const ROLE = { owner: '00000000-0000-7000-8000-000000000030', manager: '00000000-0000-7000-8000-000000000031',
  waiter: '00000000-0000-7000-8000-000000000032' };                    // seed roles
const ORG = '00000000-0000-7000-8000-000000000001';                    // seed organization
const SEED_MANAGER = '00000000-0000-7000-8000-000000000041';           // issues enrolment codes in tests

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

/** A test tablet's TLS identity and its certificate fingerprint, as the hub sees it. */
export const tablet = (name) => {
  const cert = fixture(`${name}.crt`);
  return { name, cert, key: fixture(`${name}.key`), fingerprint: new X509Certificate(cert).fingerprint256 };
};

/**
 * Free these tablets' certificates from earlier runs: any device that holds one is renamed and revoked.
 * @param {ReturnType<typeof tablet>[]} tablets
 */
export async function retire(tablets) {
  await pool.query("UPDATE device SET enrolment_cert_fingerprint = CONCAT('retired-', id), status = 'revoked' WHERE enrolment_cert_fingerprint IN (?)",
    [tablets.map((t) => t.fingerprint)]);
}

/** Start a hub for a new venue (05:00 business-day cut-off) on a random port. */
export async function startHub() {
  const venueId = uuidv7();
  // The venue row the hub serves.
  await pool.query(`INSERT INTO venue (id, organization_id, name, tax_number, business_day_cutoff, offline_card_policy, offline_card_limit_minor,
                      qr_ordering_enabled, qr_waiter_confirm, qr_hold_over_items, default_language, created_at)
                    VALUES (?, ?, 'Test venue', '4000000000000', '05:00:00', 'cash_only', NULL, 0, 1, 20, 'mk', UTC_TIMESTAMP(6))`, [venueId, ORG]);
  const config = loadConfig({ ...process.env, VENUE_ID: venueId, POS_SECRET: 'test-only-secret-0123456789abcdefghijkl' });
  const app = buildApp(config, { logger: false, https: { cert: fixture('hub.crt'), key: fixture('hub.key'), requestCert: true, rejectUnauthorized: false } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = app.server.address().port;

  /**
   * One HTTPS request as a tablet (null: no client certificate). Returns status and parsed body.
   * @param {ReturnType<typeof tablet> | null} as
   * @param {string} method
   * @param {string} path
   * @param {{body?: object, token?: string, key?: string, approval?: string, protocol?: number | null}} [o]
   */
  const call = (as, method, path, { body, token, key, approval, protocol = 1 } = {}) => new Promise((resolve, reject) => {
    const headers = { ...(body && { 'content-type': 'application/json' }), ...(protocol !== null && { 'x-protocol-version': String(protocol) }),
      ...(token && { authorization: `Bearer ${token}` }), ...(key && { 'idempotency-key': key }), ...(approval && { 'x-approval-token': approval }) };
    const req = https.request({ host: '127.0.0.1', port, method, path, headers, ca: fixture('hub.crt'), agent: false,
      ...(as && { cert: as.cert, key: as.key }) }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });

  return {
    config, venueId, call, close: () => app.close(),
    /** A fresh enrolment code for one device of this venue. */
    code: (kind = 'waiter', name = 'Test tablet') => issueEnrolmentCode(config, { kind, name, issuedBy: SEED_MANAGER }),
    /** Enrol a tablet with a fresh code; returns the device. */
    async enrol(t, kind = 'waiter') {
      const res = await call(t, 'POST', '/devices/enrol', { body: { code: this.code(kind).code, appVersion: '1.0.0' } });
      if (res.status !== 201) throw new Error(`enrol failed: ${JSON.stringify(res)}`);
      return res.body;
    },
    /** A new employee of this venue with one role and a PIN in the hub roster. */
    async employee(roleId, pin) {
      const id = uuidv7(), pinHash = await hashPin(pin);
      await pool.query("INSERT INTO employee (id, organization_id, full_name, pin_hash, language, active, created_at) VALUES (?, ?, 'Test', ?, 'mk', 1, UTC_TIMESTAMP(6))", [id, ORG, pinHash]);
      await pool.query('INSERT INTO employee_role (employee_id, role_id) VALUES (?, ?)', [id, roleId]);
      await pool.query('INSERT INTO employee_venue (employee_id, venue_id) VALUES (?, ?)', [id, venueId]);
      await pool.query('INSERT INTO hub_cached_roster (employee_id, pin_hash, role_ids, failed_pin_count, locked_until, synced_at) VALUES (?, ?, ?, 0, NULL, UTC_TIMESTAMP(6))',
        [id, pinHash, JSON.stringify([roleId])]);
      return id;
    },
    /** Log an employee in on a tablet; returns the session token. */
    async login(t, employeeId, pin) {
      const res = await call(t, 'POST', '/auth/pin-login', { body: { employeeId, pin } });
      if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res)}`);
      return res.body.token;
    },
  };
}
