// hub/src/modules/devices/repo.js: SQL for the device registry, one function per statement. Owned by devices.

const COLUMNS = 'id, venue_id, kind, name, enrolment_cert_fingerprint, app_version, protocol_version, status, last_seen_at';

/**
 * The device whose client certificate has this SHA-256 fingerprint (unique key), or undefined.
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} conn
 * @param {string} fingerprint
 */
export async function findByFingerprint(conn, fingerprint) {
  // One indexed lookup per request: cheap enough to skip a cache, so a revoke applies to the very next request.
  const [[row]] = await conn.query(`SELECT ${COLUMNS} FROM device WHERE enrolment_cert_fingerprint = :fingerprint`, { fingerprint });
  return row;
}

/**
 * A device by id, locked for the rest of the transaction, or undefined.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} id
 */
export async function lockById(conn, id) {
  // Row lock: enrol retries and revokes on one device run one after the other.
  const [[row]] = await conn.query(`SELECT ${COLUMNS} FROM device WHERE id = :id FOR UPDATE`, { id });
  return row;
}

/**
 * Register an enrolled device.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{id: string, venueId: string, kind: string, name: string, fingerprint: string, appVersion: string, protocolVersion: number}} d
 */
export async function insert(conn, d) {
  // New devices start active and seen now.
  await conn.query(
    `INSERT INTO device (id, venue_id, kind, name, enrolment_cert_fingerprint, app_version, protocol_version, status, last_seen_at)
     VALUES (:id, :venueId, :kind, :name, :fingerprint, :appVersion, :protocolVersion, 'active', UTC_TIMESTAMP(6))`, d);
}

/**
 * Heartbeat: record when the device was last seen and what it runs.
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} conn
 * @param {{id: string, appVersion: string, protocolVersion: number}} d
 */
export async function touch(conn, d) {
  // Last seen, app and protocol version.
  await conn.query('UPDATE device SET last_seen_at = UTC_TIMESTAMP(6), app_version = :appVersion, protocol_version = :protocolVersion WHERE id = :id', d);
}

/**
 * Change a device's status (active / revoked).
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{id: string, status: string}} d
 */
export async function setStatus(conn, d) {
  // Status only.
  await conn.query('UPDATE device SET status = :status WHERE id = :id', d);
}
