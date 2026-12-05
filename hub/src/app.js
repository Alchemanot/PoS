// hub/src/app.js: builds the hub's Fastify app: device and protocol check, staff sessions, error shape, module routes. Owned by hub.
// server.js runs it over HTTPS with client certificates; tests build it the same way on a random port.
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { AppError, MYSQL_STATUS } from 'shared/errors';
import { PROTOCOL_VERSION, protocolSupported } from 'shared/protocol';
import { identify } from './modules/devices/service.js';
import { session } from './modules/staff/service.js';
import { syncState } from './modules/sync/service.js';
import devicesRoutes from './modules/devices/routes.js';
import staffRoutes from './modules/staff/routes.js';
import venueRoutes from './modules/venue/routes.js';

/**
 * Build the hub app. Routes opt out of checks with config: { device: 'enrolling' } (certificate needed, not yet known)
 * and opt in to a staff session with config: { staff: true }.
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {{https?: import('node:https').ServerOptions, logger?: boolean | object}} [opts]
 */
export function buildApp(config, { https, logger = { level: config.logLevel } } = {}) {
  const app = Fastify({
    https,
    // Never log the session or approval token (CLAUDE.md §9).
    logger: logger && { ...logger, redact: ['req.headers.authorization', 'req.headers["x-approval-token"]'] },
    genReqId: () => randomUUID(),                                    // correlation id in every log line
  });
  app.decorate('config', config);
  app.decorateRequest('device', null);
  app.decorateRequest('session', null);
  app.decorateRequest('fingerprint', null);

  // Every request: supported protocol version, then the device behind the client certificate, then the staff session.
  app.addHook('onRequest', async (req) => {
    const mode = req.routeOptions.config?.device ?? 'enrolled';
    const version = Number(req.headers['x-protocol-version']);
    if (!protocolSupported(version, config.protocolMin))
      throw new AppError(426, 'PROTOCOL_UNSUPPORTED', 'update the app', { current: PROTOCOL_VERSION, min: Math.max(PROTOCOL_VERSION - 2, config.protocolMin) });
    req.fingerprint = req.raw.socket.getPeerCertificate?.()?.fingerprint256 ?? null;
    if (!req.fingerprint) throw new AppError(401, 'DEVICE_CERT_REQUIRED', 'a device certificate is required');
    if (mode === 'enrolling') return;
    // Looked up on every request, so a revoked device is refused from its very next one.
    const device = await identify(req.fingerprint);
    if (!device || device.venue_id !== config.venueId) throw new AppError(401, 'DEVICE_UNKNOWN', 'this device is not enrolled here');
    if (device.status !== 'active') throw new AppError(401, 'DEVICE_REVOKED', 'this device has been revoked');
    req.device = device;
    if (!req.routeOptions.config?.staff) return;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    req.session = session(config, device.id, bearer);
    if (!req.session) throw new AppError(401, 'SESSION_INVALID', 'log in again');
  });

  // Every successful answer to a device carries the sync state for the offline banner (reference §7).
  app.addHook('preSerialization', async (req, reply, payload) =>
    req.fingerprint && reply.statusCode < 400 && payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { ...payload, sync: await syncState() } : payload);

  // One error shape for every client: { error: { code, message, details } }.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    if (err.validation) return reply.code(400).send({ error: { code: 'VALIDATION', message: err.message } });
    // A database refusal (unique key, foreign key, CHECK): the code only, never the SQL text.
    if (MYSQL_STATUS[err.code]) return reply.code(MYSQL_STATUS[err.code]).send({ error: { code: err.code, message: 'refused by the database' } });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: err.code ?? 'BAD_REQUEST', message: err.message } });
    req.log.error(err);                                                 // unexpected: logged with its stack
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'internal error', requestId: req.id } });
  });

  // Module routes.
  app.register(devicesRoutes);
  app.register(staffRoutes);
  app.register(venueRoutes);
  return app;
}
