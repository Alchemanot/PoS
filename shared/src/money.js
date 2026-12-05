// shared/src/money.js: integer money in minor units (denars). The only file allowed to round. Owned by shared.
// Tax-part rounding is not here yet: it depends on the fiscal printer producer (reference §8) and lands in Phase 7.

/** A DB BIGINT (string) or a number as a safe integer of minor units; throws on floats, overflow or junk. @param {string|number} v @returns {number} */
export function toMinor(v) {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n)) throw new RangeError(`not a safe integer amount: ${v}`);
  return n;
}

/** Sum of amounts, checked after every step. @param {...(string|number)} xs @returns {number} */
export const sumMinor = (...xs) => xs.reduce((a, x) => toMinor(a + toMinor(x)), 0);

/** Unit price × quantity, checked. @param {string|number} unit @param {number} qty @returns {number} */
export const mulMinor = (unit, qty) => toMinor(toMinor(unit) * toMinor(qty));
