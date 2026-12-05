// hub/src/cli/enrol-code.js: print an enrolment code for the venue's first device, run on the hub box itself. Owned by devices.
// Later devices get their code from a manager's device (POST /devices/enrolment-codes).
// Run: npm run enrol-code -w hub -- --kind cashier --name "Till 1" --by <employee id of the owner or manager>
import { parseArgs } from 'node:util';
import { pool } from 'shared/db';
import { loadConfig } from '../config.js';
import { issueEnrolmentCode } from '../modules/devices/service.js';

const { values } = parseArgs({ options: { kind: { type: 'string' }, name: { type: 'string' }, by: { type: 'string' } } });
const kinds = ['cashier', 'waiter', 'kds', 'bar', 'printer', 'terminal'];
if (!kinds.includes(values.kind) || !values.name || !values.by) {
  console.error(`Usage: npm run enrol-code -w hub -- --kind ${kinds.join('|')} --name "Till 1" --by <employee id>`);
  process.exit(1);
}
try {
  // The issuer is recorded in the audit trail, so it must be a real employee of this venue.
  const [[known]] = await pool.query('SELECT 1 AS ok FROM employee_venue WHERE employee_id = :by AND venue_id = :venueId',
    { by: values.by, venueId: loadConfig().venueId });
  if (!known) throw new Error(`employee ${values.by} does not work at this venue`);
  const { code, deviceId, expiresAt } = issueEnrolmentCode(loadConfig(), { kind: values.kind, name: values.name, issuedBy: values.by });
  console.log(`Device ${deviceId} (${values.kind}, "${values.name}"), valid until ${expiresAt.toISOString()}. Show this as a QR code or paste it into the app:\n${code}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
