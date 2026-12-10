import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { entropySecret, sanitizeText, validateSerializedCapture } from '../lib/privacy.mjs';

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/redaction-cases.json', import.meta.url), 'utf8'));

test('provider prefix preserves the right dash and Unicode boundaries and stops at newline', () => {
  const token = 'hf_' + 'F'.repeat(30);
  for (const suffix of ['-', '𐐀']) {
    const value = token + suffix;
    assert.deepEqual(sanitizeText(value), { value, redacted: false });
  }
  const value = 'sk_' + 'live_' + 'F'.repeat(24) + '\npublic';
  assert.deepEqual(sanitizeText(value), { value: '[REDACTED]\npublic', redacted: true });
});

test('entropy includes equality and excludes hex, UUID and ULID before scoring', () => {
  assert.equal(entropySecret('Ab3dE6gH9jK2mN5pQ8sT1vW4', 1), true);
  assert.equal(entropySecret('0123456789ABCDEFabcdef01', 0), false);
  assert.equal(entropySecret('6b2a1c87-5da9-4e15-ab18-e3d704987cc5', 0), false);
  assert.equal(entropySecret('01K742SG00P7V9NBQX4FWE9J2F', 0), false);
});

test('budget validation still visits members redacted by entropy', () => {
  const token = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.repeat(8);
  let wire = { key: token };
  for (let layer = 0; layer < 5; layer++) wire = JSON.stringify(wire);
  assert.throws(() => validateSerializedCapture(wire), { code: 'invalid_capture_text' });
});

test('shared token boundaries', () => {
  for (const [prefix, parts] of contract.token_boundaries.tokens) {
    const token = parts.join('');
    for (const separator of contract.token_boundaries.separators) {
      const value = 'line' + separator + prefix + token;
      assert.deepEqual(sanitizeText(value), { value: 'line' + separator + prefix + '[REDACTED]', redacted: true },
        JSON.stringify([separator, prefix, parts[0].slice(0, 6)]));
    }
    const value = 'insideWordX' + prefix + token;
    assert.deepEqual(sanitizeText(value), { value, redacted: false });
    if (parts[0] === 'ghp_') {
      const insideUnicodeWord = '\u00e9' + token;
      assert.deepEqual(sanitizeText(insideUnicodeWord), { value: insideUnicodeWord, redacted: false });
    }
    if (parts[0] === 'AKIA') {
      assert.deepEqual(sanitizeText('x' + token), { value: 'x[REDACTED]', redacted: true });
    }
  }
});

test('rejects unclosed triple and escaped assignments and non-ASCII tag whitespace', () => {
  for (const value of ['password="""example-value', 'password=\\"""']) {
    assert.throws(() => sanitizeText(value), { code: 'invalid_secret_assignment' });
  }
  assert.throws(() => sanitizeText('<private\u00a0>hidden</private>'), { code: 'invalid_private_block' });
});

test('shared redaction cases', async t => {
  assert.deepEqual(Object.keys(contract).sort(), ['cases', 'schema', 'token_boundaries']);
  assert.equal(contract.schema, 'kairos/redaction-cases/v1');
  assert.ok(Array.isArray(contract.cases) && contract.cases.length >= 40);
  const seen = new Set();
  let unchanged = 0;
  for (const sample of contract.cases) {
    const fields = ['id', 'input', 'must_keep', 'must_remove'];
    if (Object.hasOwn(sample, 'expect')) fields.push('expect');
    assert.deepEqual(Object.keys(sample).sort(), fields.sort());
    assert.ok(typeof sample.id === 'string' && sample.id && !seen.has(sample.id));
    seen.add(sample.id);
    assert.ok(typeof sample.input === 'string' && sample.input);
    for (const parts of [sample.must_remove, sample.must_keep]) {
      assert.ok(Array.isArray(parts));
      for (const part of parts) assert.ok(typeof part === 'string' && part && sample.input.includes(part));
    }
    if (Object.hasOwn(sample, 'expect')) assert.equal(typeof sample.expect, 'string');
    if (!sample.must_remove.length) {
      assert.equal(sample.expect, sample.input);
      unchanged++;
    }
    await t.test(sample.id, () => {
      const { value, redacted } = sanitizeText(sample.input);
      assert.equal(redacted, sample.must_remove.length > 0);
      for (const part of sample.must_remove) assert.ok(!value.includes(part), 'forbidden substring survived');
      for (const part of sample.must_keep) assert.ok(value.includes(part), 'required substring was removed');
      if (Object.hasOwn(sample, 'expect')) assert.equal(value, sample.expect);
    });
  }
  assert.ok(unchanged >= 15);
});
