// hub/src/modules/venue/repo.js: SQL for the venue, business days and shifts, one function per statement. Owned by venue.

/**
 * The venue's business-day cut-off ('HH:MM:SS', local time).
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} venueId
 */
export async function cutoff(conn, venueId) {
  // One column of the venue row.
  const [[row]] = await conn.query('SELECT business_day_cutoff FROM venue WHERE id = :venueId', { venueId });
  return row?.business_day_cutoff;
}

/**
 * The venue's open business day, locked, or undefined.
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} conn
 * @param {string} venueId
 * @param {boolean} [lock]
 */
export async function openDay(conn, venueId, lock = false) {
  // At most one day is open per venue; FOR UPDATE when the caller is about to change it.
  const [[row]] = await conn.query(
    `SELECT id, business_date, status, opened_at, closed_at FROM business_day
      WHERE venue_id = :venueId AND status = 'open' ${lock ? 'FOR UPDATE' : ''}`, { venueId });
  return row;
}

/**
 * Does a business day already exist for this date (open or closed)?
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{venueId: string, date: string}} q
 */
export async function dayExists(conn, { venueId, date }) {
  // Unique key (venue_id, business_date).
  const [[row]] = await conn.query('SELECT id FROM business_day WHERE venue_id = :venueId AND business_date = :date', { venueId, date });
  return Boolean(row);
}

/**
 * Open a business day.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{id: string, venueId: string, date: string}} d
 */
export async function insertDay(conn, d) {
  // New day, open now.
  await conn.query(`INSERT INTO business_day (id, venue_id, business_date, status, opened_at)
                    VALUES (:id, :venueId, :date, 'open', UTC_TIMESTAMP(6))`, d);
}

/**
 * Close a business day.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} id
 */
export async function closeDay(conn, id) {
  // Closed now.
  await conn.query("UPDATE business_day SET status = 'closed', closed_at = UTC_TIMESTAMP(6) WHERE id = :id", { id });
}

/**
 * Money still in flight on a business day: card payments not settled and sales not yet fiscalised (REC-N-01).
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} dayId
 */
export async function unsettled(conn, dayId) {
  // Payments pending/unknown and sales fiscal_pending, through check → order → business day.
  const [[row]] = await conn.query(
    `SELECT (SELECT COUNT(*) FROM payment p JOIN order_check c ON c.id = p.check_id JOIN orders o ON o.id = c.order_id
              WHERE o.business_day_id = :dayId AND p.status IN ('pending','unknown')) AS payments,
            (SELECT COUNT(*) FROM sale s JOIN order_check c ON c.id = s.check_id JOIN orders o ON o.id = c.order_id
              WHERE o.business_day_id = :dayId AND s.fiscal_state = 'fiscal_pending') AS sales`, { dayId });
  return { payments: Number(row.payments), sales: Number(row.sales) };
}

/**
 * The employee's open shift, locked, or undefined.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} employeeId
 */
export async function openShift(conn, employeeId) {
  // FOR UPDATE also locks the gap, so two clock-ins for one employee run one after the other.
  const [[row]] = await conn.query(
    'SELECT id, business_day_id, clock_in, clock_out FROM shift WHERE employee_id = :employeeId AND clock_out IS NULL FOR UPDATE', { employeeId });
  return row;
}

/**
 * Clock an employee in.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {{id: string, employeeId: string, dayId: string}} s
 */
export async function insertShift(conn, s) {
  // Shift starts now.
  await conn.query('INSERT INTO shift (id, employee_id, business_day_id, clock_in) VALUES (:id, :employeeId, :dayId, UTC_TIMESTAMP(6))', s);
}

/**
 * Clock an employee out.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} id
 */
export async function closeShift(conn, id) {
  // Shift ends now.
  await conn.query('UPDATE shift SET clock_out = UTC_TIMESTAMP(6) WHERE id = :id', { id });
}

/**
 * One shift row, for the response.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} id
 */
export async function shift(conn, id) {
  // By id.
  const [[row]] = await conn.query('SELECT id, business_day_id, clock_in, clock_out FROM shift WHERE id = :id', { id });
  return row;
}

/**
 * One business day row, for the response.
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} id
 */
export async function day(conn, id) {
  // By id.
  const [[row]] = await conn.query('SELECT id, business_date, status, opened_at, closed_at FROM business_day WHERE id = :id', { id });
  return row;
}
