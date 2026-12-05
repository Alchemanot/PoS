// shared/src/ids.js: UUIDv7 for rows the server creates (RFC 9562). Devices generate their own. Owned by shared.
import { randomBytes } from 'node:crypto'; // node has no built-in v7, only v4

/** New UUIDv7: 48-bit Unix-ms timestamp then random bits, so InnoDB primary keys insert roughly in order. @returns {string} */
export function uuidv7() {
  const b = randomBytes(16);
  b.writeUIntBE(Date.now(), 0, 6);  // bytes 0-5: milliseconds since 1970
  b[6] = (b[6] & 0x0f) | 0x70;      // version 7
  b[8] = (b[8] & 0x3f) | 0x80;      // RFC variant (10xx)
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
