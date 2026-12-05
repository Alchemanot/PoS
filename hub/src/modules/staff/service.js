// hub/src/modules/staff/service.js: PIN login, manager approval, and the permission check every command calls. Owned by staff.
// Works with the internet down: everything reads hub_cached_roster and the local permission tables (reference §5).
import { pool, tx } from 'shared/db';
import { AppError } from 'shared/errors';
import { signToken, verifyToken } from 'shared/tokens';
import { toMinor } from 'shared/money';
import { checkPin } from './pin.js';
import * as repo from './repo.js';

/**
 * @typedef {object} Ctx the caller of a command, built by app.js from the device certificate and the session token
 * @property {string} venueId
 * @property {string} deviceId
 * @property {string} employeeId
 * @property {string[]} roleIds
 * @property {string} requestId correlation ID for logs, audit and outbox
 * @property {string} [approval] a manager approval token from the X-Approval-Token header
 * @property {string} secret POS_SECRET, to verify that approval token
 */

/**
 * Check a PIN against the roster, counting failures and locking out after too many (G3).
 * Unknown employee and wrong PIN give the same answer, so the PIN screen reveals nothing.
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {{employeeId: string, pin: string}} req
 * @returns {Promise<{employeeId: string, roleIds: string[]}>}
 */
async function verifyPin(config, { employeeId, pin }) {
  // The row stays locked while scrypt runs, so parallel guesses can't beat the counter.
  const outcome = await tx(async (conn) => {
    const entry = await repo.lockRosterEntry(conn, { employeeId, venueId: config.venueId });
    if (!entry) return { error: 'PIN_WRONG' };
    if (entry.locked_until && entry.locked_until > new Date()) return { error: 'PIN_LOCKED', until: entry.locked_until };
    if (await checkPin(pin, entry.pin_hash)) {
      if (entry.failed_pin_count || entry.locked_until) await repo.setPinState(conn, { employeeId, failed: 0, lockedUntil: null });
      return { employeeId, roleIds: entry.role_ids };
    }
    // Wrong PIN: count it; the last allowed miss locks the employee and restarts the count.
    const failed = entry.failed_pin_count + 1, until = failed >= config.pinMaxAttempts ? new Date(Date.now() + config.pinLockoutMs) : null;
    await repo.setPinState(conn, { employeeId, failed: until ? 0 : failed, lockedUntil: until });
    return { error: until ? 'PIN_LOCKED' : 'PIN_WRONG', until };
  });
  // Thrown after the commit, so the failure count is kept.
  if (outcome.error === 'PIN_LOCKED') throw new AppError(423, 'PIN_LOCKED', 'too many wrong PINs, try again later', { lockedUntil: outcome.until });
  if (outcome.error) throw new AppError(401, 'PIN_WRONG', 'wrong employee or PIN');
  return outcome;
}

/**
 * Log an employee in on this device and return a session token bound to the device.
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {string} deviceId
 * @param {{employeeId: string, pin: string}} req
 */
export async function login(config, deviceId, req) {
  const { employeeId, roleIds } = await verifyPin(config, req);
  const expiresAt = Date.now() + config.sessionTtlMs;
  const token = signToken({ type: 'session', employeeId, deviceId, roleIds, exp: expiresAt }, config.secret);
  return { token, employeeId, roleIds, expiresAt: new Date(expiresAt) };
}

/**
 * The session claims if the token is genuine, unexpired and was issued to this device; otherwise null.
 * shortcut: tokens are stateless, so revoking one employee waits for expiry; add a revoked-token table if a venue needs instant revoke.
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {string} deviceId
 * @param {string | undefined} token
 */
export function session(config, deviceId, token) {
  const claims = verifyToken(token, config.secret, 'session');
  return claims && claims.deviceId === deviceId ? claims : null; // a token copied to another device is refused
}

/**
 * Does any of the roles hold the permission for this amount? limit_minor NULL means no limit.
 * @param {string[]} roleIds
 * @param {string} code
 * @param {number} amountMinor
 */
async function allowed(roleIds, code, amountMinor) {
  const grants = await repo.permissionLimits(pool, { roleIds, code });
  return grants.some((g) => g.limit_minor === null || toMinor(g.limit_minor) >= amountMinor);
}

/**
 * A manager approves one action on this device: PIN plus permission check, then a short-lived token (PRM-N-02).
 * @param {ReturnType<import('../../config.js').loadConfig>} config
 * @param {string} deviceId
 * @param {{employeeId: string, pin: string, action: string, refId?: string | null, amountMinor?: number}} req
 */
export async function approve(config, deviceId, { employeeId, pin, action, refId = null, amountMinor = 0 }) {
  const approver = await verifyPin(config, { employeeId, pin });
  if (!(await allowed(approver.roleIds, action, amountMinor))) throw new AppError(403, 'APPROVER_NOT_ALLOWED', 'this employee may not approve that');
  const expiresAt = Date.now() + config.approvalTtlMs;
  const approvalToken = signToken({ type: 'approval', approverId: employeeId, action, refId, amountMinor, deviceId, exp: expiresAt }, config.secret);
  return { approvalToken, approverId: employeeId, expiresAt: new Date(expiresAt) };
}

/**
 * The permission check every command runs in the service layer, never only in routes or UI (Phase 2 "done when").
 * Without the permission, or over its limit, the caller needs a manager approval token for this action, device, ref and amount.
 * @param {Ctx} ctx
 * @param {string} code permission.code
 * @param {{amountMinor?: number, refId?: string | null}} [opts]
 * @returns {Promise<{approverId: string | null}>} who approved, for audit_event.approver_id
 */
export async function requirePermission(ctx, code, { amountMinor = 0, refId = null } = {}) {
  if (await allowed(ctx.roleIds, code, amountMinor)) return { approverId: null };
  // Not allowed alone: accept a matching approval token, signed by this hub within the last minute.
  const a = ctx.approval && verifyToken(ctx.approval, ctx.secret, 'approval');
  if (a && a.action === code && a.deviceId === ctx.deviceId && a.refId === refId && a.amountMinor >= amountMinor) return { approverId: a.approverId };
  throw new AppError(403, 'APPROVAL_REQUIRED', 'a manager must approve this', { permission: code, amountMinor, refId });
}
