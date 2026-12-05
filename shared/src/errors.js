// shared/src/errors.js: one error shape for every client, and MySQL refusals mapped to HTTP statuses. Owned by shared.

// A domain error that the HTTP layer turns into a clean response (details: e.g. sold-out alternatives).
export class AppError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {unknown} [details] */
  constructor(status, code, message, details) { super(message); Object.assign(this, { status, code, details }); }
}

// MySQL error code → HTTP status. Anything unlisted is a 500 and is logged with its stack.
export const MYSQL_STATUS = {
  ER_DUP_ENTRY: 409,                 // unique key, e.g. a second open session on the same table
  ER_NO_REFERENCED_ROW_2: 422,       // FK target missing
  ER_ROW_IS_REFERENCED_2: 409,       // delete blocked by children
  ER_CHECK_CONSTRAINT_VIOLATED: 422, // CHECK rule, e.g. change on a card payment
  ER_BAD_NULL_ERROR: 422,            // required value missing
  ER_DATA_TOO_LONG: 422,             // text longer than the column
  ER_LOCK_DEADLOCK: 503,             // still deadlocked after retries: the client may retry with the same key
};
