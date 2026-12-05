// hub/src/modules/staff/pin.js: hash and check 4-digit staff PINs with scrypt (ported from the prototype). Owned by staff.
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt); // async, so a login never blocks other requests

/**
 * Hash a PIN for storage as "scrypt$<salt>$<hex hash>".
 * @param {string} pin
 */
export async function hashPin(pin) {
  const salt = randomBytes(16).toString('hex');                    // fresh salt per employee
  return `scrypt$${salt}$${(await scryptAsync(String(pin), salt, 32)).toString('hex')}`;
}

/**
 * Does the PIN match the stored hash? Constant-time compare; an unknown format never matches.
 * @param {string} pin
 * @param {string} stored
 */
export async function checkPin(pin, stored) {
  const [algo, salt, hash] = String(stored).split('$');
  const expected = Buffer.from(hash ?? '', 'hex');
  if (algo !== 'scrypt' || !salt || expected.length !== 32) return false;
  return timingSafeEqual(expected, await scryptAsync(String(pin), salt, 32));
}
