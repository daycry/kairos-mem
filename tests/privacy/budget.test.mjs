import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sanitizePayload, sanitizeText } from '../../lib/privacy.mjs';

// Texts nested in JSON layers that Kairos accepts, or refuses because reading them costs too much
// (docs/contracts/privacy-budget-cases.json). kairos-mem has to decide the same.
const cases = JSON.parse(readFileSync(new URL('../../vendor/kairos/privacy-budget-cases.json', import.meta.url), 'utf8'));

const ascii = json => json.replace(/[\u0080-\uffff]/g, unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
function budgetText({ fill, repeat, layers, padding }) {
  let value = fill.repeat(repeat);
  for (const layer of layers) {
    if (layer === 'object' || layer === 'ascii-object') value = { body: value, status: 200 };
    else if (layer === 'padded-object') value = { body: value, pad: padding[0].repeat(padding[1]) };
    else if (layer === 'key') value = { [value]: null };
    else if (layer === 'capture') value = { input: { command: 'ls' }, result: value, status: 'completed', tool: 'bash' };
    else assert.equal(layer, 'string');
    value = JSON.stringify(value);
    if (layer === 'ascii-object') value = ascii(value);
  }
  return value;
}

test('the shared budget cases are accepted or refused as in Kairos', () => {
  assert.equal(cases.length, 14);
  for (const item of cases) {
    const text = budgetText(item), payload = { content: text, title: 'unrelated'.repeat(10000) };
    if (item.accept) {
      assert.equal(sanitizeText(text, 2 ** 21).value, text, item.name);
      assert.deepEqual(sanitizePayload(payload).value, payload, item.name);
    } else {
      assert.throws(() => sanitizeText(text, 2 ** 21), { code: 'invalid_capture_text' }, item.name);
      assert.throws(() => sanitizePayload(payload), { code: 'invalid_capture_text' }, item.name);
    }
  }
});
