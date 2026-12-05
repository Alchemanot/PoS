// hub/src/modules/venue/service.js: open and close the business day, and staff clock-in / clock-out. Owned by venue.
import { pool, tx } from 'shared/db';
import { AppError } from 'shared/errors';
import { uuidv7 } from 'shared/ids';
import { once } from 'shared/idempotency';
import { audit } from 'shared/audit';
import { enqueue } from 'shared/outbox';
import { businessDate } from 'shared/time';
import { requirePermission } from '../staff/service.js';
import * as repo from './repo.js';

// The business day and the shift as clients see them.
const dayView = (d) => ({ id: d.id, businessDate: d.business_date, status: d.status, openedAt: d.opened_at, closedAt: d.closed_at });
const shiftView = (s) => ({ id: s.id, businessDayId: s.business_day_id, clockIn: s.clock_in, clockOut: s.clock_out });

/**
 * The venue's open business day, or null.
 * @param {string} venueId
 */
export async function currentDay(venueId) {
  const d = await repo.openDay(pool, venueId);
  return d ? dayView(d) : null;
}

/**
 * Open the business day. Its date follows the venue's cut-off: at 02:00 with a 05:00 cut-off it is yesterday (ORD-E-02).
 * shortcut: FIS-E-02 (refuse while yesterday's Z report is missing) is not checked until the fiscal module exists, add it in Phase 7.
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {{key: string}} req
 */
export async function openBusinessDay(ctx, { key }) {
  const { approverId } = await requirePermission(ctx, 'day.open');
  return once(tx, { key, endpoint: 'POST /business-days/open' }, async (conn) => {
    if (await repo.openDay(conn, ctx.venueId, true)) throw new AppError(409, 'DAY_ALREADY_OPEN', 'a business day is already open');
    const date = businessDate(new Date(), await repo.cutoff(conn, ctx.venueId));
    if (await repo.dayExists(conn, { venueId: ctx.venueId, date })) throw new AppError(409, 'DAY_ALREADY_CLOSED', `business day ${date} was already closed`);
    // The day, its audit record and its upward event in one transaction.
    const id = uuidv7();
    await repo.insertDay(conn, { id, venueId: ctx.venueId, date });
    await audit(conn, { venueId: ctx.venueId, action: 'day.opened', entityType: 'business_day', entityId: id,
      employeeId: ctx.employeeId, deviceId: ctx.deviceId, approverId, details: { requestId: ctx.requestId, businessDate: date } });
    const day = dayView(await repo.day(conn, id));
    await enqueue(conn, { entityType: 'business_day', entityId: id, payload: { venueId: ctx.venueId, ...day } });
    return day;
  });
}

/**
 * Close the business day. Refused while card payments are pending or unknown, or sales are not yet fiscalised (REC-N-01).
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {{key: string}} req
 */
export async function closeBusinessDay(ctx, { key }) {
  const { approverId } = await requirePermission(ctx, 'day.close');
  return once(tx, { key, endpoint: 'POST /business-days/current/close' }, async (conn) => {
    const day = await repo.openDay(conn, ctx.venueId, true);
    if (!day) throw new AppError(409, 'NO_OPEN_DAY', 'no business day is open');
    const pending = await repo.unsettled(conn, day.id);
    if (pending.payments || pending.sales) throw new AppError(409, 'DAY_HAS_UNSETTLED_MONEY', 'finish pending payments and fiscal receipts first', pending);
    // Close it, with the audit record and the upward event.
    await repo.closeDay(conn, day.id);
    await audit(conn, { venueId: ctx.venueId, action: 'day.closed', entityType: 'business_day', entityId: day.id,
      employeeId: ctx.employeeId, deviceId: ctx.deviceId, approverId, details: { requestId: ctx.requestId } });
    const closed = dayView(await repo.day(conn, day.id));
    await enqueue(conn, { entityType: 'business_day', entityId: day.id, payload: { venueId: ctx.venueId, ...closed } });
    return closed;
  });
}

/**
 * Clock the logged-in employee in, on the open business day.
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {{key: string}} req
 */
export async function clockIn(ctx, { key }) {
  return once(tx, { key, endpoint: 'POST /shifts/clock-in' }, async (conn) => {
    const day = await repo.openDay(conn, ctx.venueId);
    if (!day) throw new AppError(409, 'NO_OPEN_DAY', 'no business day is open');
    if (await repo.openShift(conn, ctx.employeeId)) throw new AppError(409, 'ALREADY_CLOCKED_IN', 'already clocked in');
    // The shift and its upward event.
    const id = uuidv7();
    await repo.insertShift(conn, { id, employeeId: ctx.employeeId, dayId: day.id });
    const s = shiftView(await repo.shift(conn, id));
    await enqueue(conn, { entityType: 'shift', entityId: id, payload: { venueId: ctx.venueId, employeeId: ctx.employeeId, ...s } });
    return s;
  });
}

/**
 * Clock the logged-in employee out.
 * @param {import('../staff/service.js').Ctx} ctx
 * @param {{key: string}} req
 */
export async function clockOut(ctx, { key }) {
  return once(tx, { key, endpoint: 'POST /shifts/clock-out' }, async (conn) => {
    const open = await repo.openShift(conn, ctx.employeeId);
    if (!open) throw new AppError(409, 'NOT_CLOCKED_IN', 'not clocked in');
    // End the shift and send the change up.
    await repo.closeShift(conn, open.id);
    const s = shiftView(await repo.shift(conn, open.id));
    await enqueue(conn, { entityType: 'shift', entityId: open.id, payload: { venueId: ctx.venueId, employeeId: ctx.employeeId, ...s } });
    return s;
  });
}
