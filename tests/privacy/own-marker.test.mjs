import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizePayload, sanitizeText } from '../../lib/privacy.mjs';

// The server's marker is [REDACTADO], so for it [REDACTED]"x" is a string glued to someone else's marker. Here
// [REDACTED] is our own, and a second pass over our own output must change nothing.
const stable = (input, expected) => {
  const once = sanitizeText(input);
  assert.equal(once.value, expected, JSON.stringify(input));
  assert.deepEqual(sanitizeText(once.value), { value: expected, redacted: false }, JSON.stringify(input));
};

test('a string glued to our marker that closes is part of the value, as on the server', () => {
  stable('password=[REDACTED]"hunter2xyz"', 'password=[REDACTED]');
  stable('password=[REDACTED]\'hunter2xyz\' y', 'password=[REDACTED] y');
});

test('our marker stays clean before a quoted name, an escaped quote and a quote that never closes', () => {
  stable('password=abc"token": 1', 'password=[REDACTED]"token": [REDACTED]');
  stable('{password=abc"user":"bob"}', '{password=[REDACTED]"user":"bob"}');
  stable('password=x:\\"\u00a0next', 'password=[REDACTED]\\"\u00a0next');
  stable('password=[REDACTED]"note', 'password=[REDACTED]"note');
});

test('an escaped quote that ends an outer string keeps its escape, as on the server', () => {
  // Without it, [REDACTED]"def" y would be reread as a string glued to the marker.
  stable('x "password=abc\\"def" y', 'x "password=[REDACTED]\\"def" y');
  stable("x 'password=abc\\'def' y", "x 'password=[REDACTED]\\'def' y");
});

test('the credentials of a Basic header keep a quote after our marker', () => {
  stable('Authorization: Basic abc"x"', 'Authorization: Basic [REDACTED]"x"');
  stable("Authorization: Basic abc'x' y", "Authorization: Basic [REDACTED]'x' y");
});

test('a marker that is not ours followed by a glued string is part of the value', () => {
  stable('password=[REDACTADO]"hunter2xyz" y', 'password=[REDACTED] y');
  stable('password=${X}"hunter2xyz" y', 'password=[REDACTED] y');
});

test('a scan that meets an error nobody foresaw refuses the text, as the server fails closed', () => {
  assert.throws(() => sanitizePayload(null), { code: 'invalid_capture_text' });
});
