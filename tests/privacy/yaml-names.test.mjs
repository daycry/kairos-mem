import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeText } from '../../lib/privacy.mjs';

// The names of one line share what follows them: its anchors and tags, the end of the line and the block below. The
// filter reads each of those once, as the one of Kairos does (test_privacy_cost.py).
const LINES = ['pwd: > #; ', 'pwd: | #; ', 'key: > #; ', 'key: |2 #; ', '&pwd: ', '!pwd: ', '&pwd:', 'pwd:&', ':pwd: &', "'pwd': &", '&token: '];

function best(text, samples) {
  let least = Infinity;
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    try { sanitizeText(text, 2 ** 21); } catch { /* the cost is what matters */ }
    least = Math.min(least, performance.now() - start);
  }
  return least;
}

test('many names on one line take a time in proportion to the text', { timeout: 300000 }, () => {
  // With eight times the text, a linear read costs about 8 times more and a quadratic one about 64.
  const of = (unit, size) => unit.repeat(Math.ceil(size / unit.length));
  best(of(LINES[0], 8192), 3);
  const slow = [];
  for (const unit of LINES) {
    const growth = samples => best(of(unit, 65536), samples) / Math.max(best(of(unit, 8192), samples + 2), 1);
    if (growth(1) > 30) {
      const again = growth(3);
      if (again > 30) slow.push([unit, Math.round(again)]);
    }
  }
  assert.deepEqual(slow, []);
});

test('names that share a block keep the indentation of their own line', () => {
  assert.equal(sanitizeText('  pwd:\n> # pwd: > # x\n Hunter2\nnext', 2 ** 21).value,
    '  pwd:\n[REDACTED] # pwd: > # x\n [REDACTED]\nnext');
  assert.equal(sanitizeText('a: 1 pwd: | # note\n  Hunter2\nnext: b', 2 ** 21).value, 'a: 1 pwd: | # note\n  [REDACTED]\nnext: b');
  assert.equal(sanitizeText('pwd: &a !str |\r\n  Hunter2\r\nnext: b', 2 ** 21).value, 'pwd: &a !str |\r\n  [REDACTED]\r\nnext: b');
  assert.equal(sanitizeText('pwd: &a\n- Hunter2\nnext: b', 2 ** 21).value, 'pwd: &a\n- [REDACTED]\nnext: b');
});
