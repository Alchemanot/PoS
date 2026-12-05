// hub/src/modules/staff/repo.js: SQL for the PIN roster and permissions, one function per statement. Owned by staff.

/**
 * An employee's roster row, locked so concurrent PIN attempts count one by one. Only staff of this venue.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{employeeId: string, venueId: string}} q
 */
export async function lockRosterEntry(conn, { employeeId, venueId }) {
  // Roster row plus venue membership; FOR UPDATE serialises the failure counter.
  const [[row]] = await conn.query(
    `SELECT r.employee_id, r.pin_hash, r.role_ids, r.failed_pin_count, r.locked_until
       FROM hub_cached_roster r JOIN employee_venue ev ON ev.employee_id = r.employee_id AND ev.venue_id = :venueId
      WHERE r.employee_id = :employeeId FOR UPDATE`, { employeeId, venueId });
  return row;
}

/**
 * Store the PIN failure counter and lockout end (G3: kept in the table, so a restart doesn't reset it).
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{employeeId: string, failed: number, lockedUntil: Date | null}} v
 */
export async function setPinState(conn, { employeeId, failed, lockedUntil }) {
  // Counter and lockout together.
  await conn.query('UPDATE hub_cached_roster SET failed_pin_count = :failed, locked_until = :lockedUntil WHERE employee_id = :employeeId',
    { employeeId, failed, lockedUntil });
}

/**
 * The amount limits under which any of these roles holds the permission: one row per granting role, limit NULL = unlimited.
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} conn
 * @param {{roleIds: string[], code: string}} q
 * @returns {Promise<{limit_minor: string | null}[]>}
 */
export async function permissionLimits(conn, { roleIds, code }) {
  if (!roleIds.length) return [];
  // Grants of this permission code to the caller's roles.
  const [rows] = await conn.query(
    `SELECT rp.limit_minor FROM role_permission rp JOIN permission p ON p.id = rp.permission_id
      WHERE p.code = :code AND rp.role_id IN (:roleIds)`, { code, roleIds });
  return rows;
}
