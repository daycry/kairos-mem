// ULID (https://github.com/ulid/spec): 48 bits of milliseconds and 80 random bits in Crockford
// base32. Sortable by creation time, so the store keeps entries in a stable order.
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function ulid(now = Date.now()) {
  let time = '';
  let value = Math.floor(now);
  for (let index = 0; index < 10; index++) { time = ALPHABET[value % 32] + time; value = Math.floor(value / 32); }
  const bytes = randomBytes(10);
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let random = '';
  for (let index = 0; index < 16; index++) { random = ALPHABET[Number(bits & 31n)] + random; bits >>= 5n; }
  return time + random;
}

export const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
