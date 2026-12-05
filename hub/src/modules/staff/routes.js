// hub/src/modules/staff/routes.js: HTTP routes for PIN login and manager approval. Owned by staff.
// Neither takes an Idempotency-Key: their answers are tokens, which must never be stored in idempotency_record,
// and a retry is harmless (it issues a fresh token). CLAUDE.md §7.4 lists these exemptions.
import * as service from './service.js';
import * as s from './schemas.js';

/** @param {import('fastify').FastifyInstance} app */
export default async function routes(app) {
  // Staff log in with their PIN on an enrolled device; works with the cloud unreachable.
  app.post('/auth/pin-login', { schema: s.login }, (req) => service.login(app.config, req.device.id, req.body));

  // A manager approves one action on this device (PRM-N-02).
  app.post('/auth/approve', { schema: s.approve }, (req) => service.approve(app.config, req.device.id, req.body));
}
