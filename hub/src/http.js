// hub/src/http.js: pieces every module's routes share: the Idempotency-Key header schema and the command context. Owned by hub.

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/** JSON schema fragments reused by the routes. */
export const schema = {
  uuid: { type: 'string', pattern: UUID },
  // Every mutating command takes an Idempotency-Key (CLAUDE.md rule 7).
  idempotent: { type: 'object', required: ['idempotency-key'], properties: { 'idempotency-key': { type: 'string', pattern: UUID } } },
};

/**
 * The caller of a staff command, from the device certificate and the session token (app.js has checked both).
 * @param {import('fastify').FastifyRequest} req
 * @returns {import('./modules/staff/service.js').Ctx}
 */
export const ctx = (req) => ({
  venueId: req.server.config.venueId, deviceId: req.device.id, employeeId: req.session.employeeId,
  roleIds: req.session.roleIds, requestId: req.id, approval: req.headers['x-approval-token'], secret: req.server.config.secret,
});
