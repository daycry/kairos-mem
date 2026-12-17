// ULID (https://github.com/ulid/spec): 48 bits of milliseconds and 80 random bits in Crockford
// base32. Sortable by creation time, so the store keeps entries in a stable order. Monotonic
// within one process: two ids in the same millisecond get the previous random part plus one, so
// entries created back to back keep their order (the spec's monotonic variant).
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_RANDOM = (1n << 80n) - 1n;
let lastTime = -1, lastRandom = 0n;

export function ulid(now = Date.now()) {
  const ms = Math.floor(now);
  let random;
  if (ms === lastTime && lastRandom < MAX_RANDOM) random = lastRandom + 1n;
  else {
    random = 0n;
    for (const byte of randomBytes(10)) random = (random << 8n) | BigInt(byte);
  }
  lastTime = ms; lastRandom = random;
  let time = '';
  let value = ms;
  for (let index = 0; index < 10; index++) { time = ALPHABET[value % 32] + time; value = Math.floor(value / 32); }
  let text = '', bits = random;
  for (let index = 0; index < 16; index++) { text = ALPHABET[Number(bits & 31n)] + text; bits >>= 5n; }
  return time + text;
}

export const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
