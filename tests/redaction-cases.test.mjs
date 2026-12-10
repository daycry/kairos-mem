import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sanitizeText } from '../lib/privacy.mjs';

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/redaction-cases.json', import.meta.url), 'utf8'));

test('shared redaction cases', async t => {
  assert.deepEqual(Object.keys(contract).sort(), ['cases', 'schema']);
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
