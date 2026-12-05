// shared/src/tokens.js: signed, expiring tokens (staff sessions, manager approvals, enrolment codes). Owned by shared.
// Format "<base64url JSON claims>.<base64url HMAC-SHA256>", built on node:crypto (design: no JWT library).
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Sign claims. claims.exp (ms since epoch) is required, so no token lives forever.
 * @param {{exp: number} & Record<string, unknown>} claims
 * @param {string} secret POS_SECRET
 * @returns {string}
 */
export function signToken(claims, secret) {
  if (!Number.isSafeInteger(claims.exp)) throw new TypeError('token claims need exp');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/**
 * The claims of a genuine, unexpired token of the given type, or null.
 * @param {unknown} token
 * @param {string} secret
 * @param {string} type the claims' `type`, so a session token can never pass as an approval
 * @returns {Record<string, any> | null}
 */
export function verifyToken(token, secret, type) {
  const [body, sig, extra] = String(token ?? '').split('.');
  if (!body || !sig || extra !== undefined) return null;                    // malformed
  // Compare signatures in constant time, so timing reveals nothing about the right one.
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());    // signed by us, so it parses
  return claims.type === type && claims.exp > Date.now() ? claims : null;
}
