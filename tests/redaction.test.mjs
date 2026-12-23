// The redaction kairos-mem applies (lib/redact.mjs) against the shared Kairos corpus
// vendor/kairos/redaction-cases.json, plus the Spanish rule the custom-agents journal guaranteed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REDACTED, redact, stripPrivate, withoutOpenPem } from '../lib/redact.mjs';

const corpus = JSON.parse(readFileSync(new URL('../vendor/kairos/redaction-cases.json', import.meta.url), 'utf8'));

test('every case of the shared corpus', () => {
  assert.ok(corpus.cases.length >= 700);
  const failures = [];
  for (const sample of corpus.cases) {
    const out = redact(sample.input);
    if (sample.error) { if (out !== REDACTED) failures.push(`${sample.id}: refused text must be replaced whole`); continue; }
    for (const secret of sample.must_remove) if (out.includes(secret)) failures.push(`${sample.id}: kept ${secret.slice(0, 20)}`);
    for (const keep of sample.must_keep) if (!out.includes(keep)) failures.push(`${sample.id}: lost ${keep.slice(0, 20)}`);
    if (sample.expect !== undefined && out !== sample.expect) failures.push(`${sample.id}: not the expected text`);
  }
  assert.deepEqual(failures, []);
});

// Kairos adds it to the corpus when it starts to issue them (its T-63).
test('a token of kairos-mem login, loose in a text', () => {
  const token = `mpo_${'Ab3-E6_H9'.repeat(5).slice(0, 43)}`;
  for (const text of [`usa ${token} ya`, `(${token})`, `"${token}"`, token]) assert.equal(redact(text), text.replace(token, REDACTED));
  for (const clean of ['mpo_token_prefix', `mpo_${'a'.repeat(20)}`, `tempo_${'Ab3-E6_H9'.repeat(5)}`]) assert.equal(redact(clean), clean);
});

test('Spanish credential names with a mixed value, without false positives', () => {
  assert.equal(redact('clave: Sup3rS3cr3t0!!x'), `clave: ${REDACTED}`);
  assert.equal(redact('contraseña=abcDEF123!'), `contraseña=${REDACTED}`);
  for (const clean of ['clave: FTS5', 'la clave del asunto es importante', 'contraseña olvidada']) assert.equal(redact(clean), clean);
});

test('fail-closed: text the engine refuses is replaced whole', () => {
  assert.equal(redact('<private\u00a0>hidden</private>'), REDACTED);
  assert.equal(redact('x'.repeat(3 * 1024 * 1024)), REDACTED);
  assert.equal(redact(''), '');
});

test('<private> blocks and open private keys', () => {
  assert.equal(stripPrivate('a <private>b</private> c <PRIVATE>d'), 'a  c ');
  assert.equal(withoutOpenPem('x -----BEGIN RSA PRIVATE KEY-----\nAAA'), `x ${REDACTED}`);
});
