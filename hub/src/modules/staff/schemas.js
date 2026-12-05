// hub/src/modules/staff/schemas.js: request schemas for login and approval; they also document the API. Owned by staff.
import { schema } from '../../http.js';

const pin = { type: 'string', pattern: '^[0-9]{4}$' }; // 4-digit PIN (reference §5)

/** POST /auth/pin-login */
export const login = {
  body: { type: 'object', additionalProperties: false, required: ['employeeId', 'pin'], properties: { employeeId: schema.uuid, pin } },
};

/** POST /auth/approve: a manager's PIN for one action, ref and amount. */
export const approve = {
  body: { type: 'object', additionalProperties: false, required: ['employeeId', 'pin', 'action'], properties: {
    employeeId: schema.uuid, pin,
    action: { type: 'string', pattern: '^[a-z_]+[.][a-z_]+$' },
    refId: { anyOf: [schema.uuid, { type: 'null' }] },
    amountMinor: { type: 'integer', minimum: 0 } } },
};
