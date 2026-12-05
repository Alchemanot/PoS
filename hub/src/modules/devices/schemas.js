// hub/src/modules/devices/schemas.js: request schemas for the device routes; they also document the API. Owned by devices.
import { schema } from '../../http.js';

const appVersion = { type: 'string', minLength: 1, maxLength: 64 };

/** POST /devices/enrolment-codes */
export const createCode = {
  body: { type: 'object', additionalProperties: false, required: ['kind', 'name'], properties: {
    kind: { enum: ['cashier', 'waiter', 'kds', 'bar', 'printer', 'terminal'] },
    name: { type: 'string', minLength: 1, maxLength: 100 } } },
};

/** POST /devices/enrol */
export const enrol = {
  body: { type: 'object', additionalProperties: false, required: ['code', 'appVersion'], properties: {
    code: { type: 'string', minLength: 1, maxLength: 2048 }, appVersion } },
};

/** POST /devices/heartbeat */
export const heartbeat = {
  body: { type: 'object', additionalProperties: false, required: ['appVersion'], properties: { appVersion } },
};

/** POST /devices/:id/revoke */
export const revoke = {
  headers: schema.idempotent,
  params: { type: 'object', required: ['id'], properties: { id: schema.uuid } },
};
