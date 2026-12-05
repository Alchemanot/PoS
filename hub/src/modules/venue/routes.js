// hub/src/modules/venue/routes.js: HTTP routes for the business day and shifts. Owned by venue.
import { ctx, schema } from '../../http.js';
import * as service from './service.js';

// Commands with no body: only the Idempotency-Key header is checked.
const command = { schema: { headers: schema.idempotent }, config: { staff: true } };
const key = (req) => ({ key: req.headers['idempotency-key'] });

/** @param {import('fastify').FastifyInstance} app */
export default async function routes(app) {
  // The open business day, or null.
  app.get('/business-days/current', { config: { staff: true } }, async (req) => ({ day: await service.currentDay(app.config.venueId) }));

  // Open and close the business day (permissions day.open / day.close, or a manager's approval token).
  app.post('/business-days/open', command, (req) => service.openBusinessDay(ctx(req), key(req)));
  app.post('/business-days/current/close', command, (req) => service.closeBusinessDay(ctx(req), key(req)));

  // The logged-in employee clocks in and out.
  app.post('/shifts/clock-in', command, (req) => service.clockIn(ctx(req), key(req)));
  app.post('/shifts/clock-out', command, (req) => service.clockOut(ctx(req), key(req)));
}
