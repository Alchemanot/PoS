// hub/src/config.js: every hub setting, read from the environment and checked once at startup (CLAUDE.md §11). Owned by hub.

// A whole number from the environment, or the default (decision D4 defaults).
const int = (env, key, fallback) => {
  const v = env[key] === undefined || env[key] === '' ? fallback : Number(env[key]);
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${key} must be a whole number, got "${env[key]}"`);
  return v;
};

/**
 * The hub's settings. Throws with a clear message when a required key is missing, so the hub never starts half-configured.
 * @param {Record<string, string | undefined>} env
 */
export function loadConfig(env = process.env) {
  // Required keys first: the session secret and the venue this hub serves.
  if (!env.POS_SECRET || Buffer.byteLength(env.POS_SECRET) < 32) throw new Error('POS_SECRET must be set to at least 32 random bytes (see .env.example)');
  if (!/^[0-9a-f-]{36}$/.test(env.VENUE_ID ?? '')) throw new Error('VENUE_ID must be the UUID of the venue this hub serves');
  return {
    venueId: env.VENUE_ID,
    secret: env.POS_SECRET,
    port: int(env, 'HUB_PORT', 8443),
    sessionTtlMs: int(env, 'SESSION_TTL_H', 12) * 3_600_000,
    approvalTtlMs: int(env, 'APPROVAL_TTL_S', 60) * 1000,
    pinMaxAttempts: int(env, 'PIN_MAX_ATTEMPTS', 5),
    pinLockoutMs: int(env, 'PIN_LOCKOUT_MIN', 5) * 60_000,
    protocolMin: int(env, 'PROTOCOL_MIN', 1),            // emergency floor: refuse device versions below it
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
