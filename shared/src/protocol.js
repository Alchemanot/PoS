// shared/src/protocol.js: the device ↔ hub ↔ cloud protocol version (CLAUDE.md §7.2). Owned by shared.
// Bump on any breaking change to a request or response shape; peers up to two versions behind are still served.

/** The protocol version this build speaks. */
export const PROTOCOL_VERSION = 1;

/**
 * Is a peer's protocol version served? Range: [max(current - 2, min), current].
 * @param {unknown} version the peer's X-Protocol-Version
 * @param {number} min the server-set emergency minimum (config)
 */
export const protocolSupported = (version, min = 1) =>
  Number.isSafeInteger(version) && version <= PROTOCOL_VERSION && version >= Math.max(PROTOCOL_VERSION - 2, min);
