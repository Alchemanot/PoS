// hub/src/modules/devices/routes.js: HTTP routes for enrolment, heartbeat and revoke. Owned by devices.
import { ctx } from '../../http.js';
import * as service from './service.js';
import * as s from './schemas.js';

/** @param {import('fastify').FastifyInstance} app */
export default async function routes(app) {
  // A manager makes a QR enrolment code for a new device.
  app.post('/devices/enrolment-codes', { schema: s.createCode, config: { staff: true } },
    (req) => service.createEnrolmentCode(ctx(req), app.config, req.body));

  // A new device enrols with its code; its certificate is not known yet, so the device check only requires one.
  app.post('/devices/enrol', { schema: s.enrol, config: { device: 'enrolling' } }, async (req, reply) => reply.code(201).send(
    await service.enrol(app.config, { code: req.body.code, appVersion: req.body.appVersion, fingerprint: req.fingerprint,
      protocolVersion: Number(req.headers['x-protocol-version']) })));

  // An enrolled device reports it is alive.
  app.post('/devices/heartbeat', { schema: s.heartbeat },
    (req) => service.heartbeat(req.device, { appVersion: req.body.appVersion, protocolVersion: Number(req.headers['x-protocol-version']) }));

  // A manager revokes a device; it is refused from its next request.
  app.post('/devices/:id/revoke', { schema: s.revoke, config: { staff: true } },
    (req) => service.revoke(ctx(req), { key: req.headers['idempotency-key'], deviceId: req.params.id }));
}
