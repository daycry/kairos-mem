import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeText } from '../../lib/privacy.mjs';

// The names of one line share what follows them: its anchors and tags, the end of the line and the block below. The
// filter reads each of those once, as the one of Kairos does (test_privacy_cost.py).
const LINES = ['pwd: > #; ', 'pwd: | #; ', 'key: > #; ', 'key: |2 #; ', '&pwd: ', '!pwd: ', '&pwd:', 'pwd:&', ':pwd: &', "'pwd': &", '&token: '];
const SHARED = [
  ['&pwd:', size => ` \${${'A'.repeat(size)}}`],
  ['pwd:|#', size => `\n  \${${'A'.repeat(size)}}`],
  ['&pwd:', size => ` |${' '.repeat(size)}\n  changeme`],
  ['&pwd:', size => ` -${' '.repeat(size)}changeme`],
];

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
  // A unit is repeated over the whole text; a pair is the names of the first half and what they share, in the second.
  const of = (unit, size) => typeof unit === 'string' ? unit.repeat(Math.ceil(size / unit.length))
    : unit[0].repeat(Math.ceil(size / 2 / unit[0].length)) + unit[1](size / 2);
  best(of(LINES[0], 8192), 3);
  const slow = [];
  for (const unit of [...LINES, ...SHARED]) {
    const growth = samples => best(of(unit, 65536), samples) / Math.max(best(of(unit, 8192), samples + 2), 1);
    if (growth(1) > 30) {
      const again = growth(3);
      if (again > 30) slow.push([String(unit), Math.round(again)]);
    }
  }
  assert.deepEqual(slow, []);
});

test('names that share a block keep the indentation of their own line', () => {
  assert.equal(sanitizeText('  pwd:\n> # pwd: > # x\n Hunter2\nnext', 2 ** 21).value,
    '  pwd:\n[REDACTED] # pwd: > # x\n [REDACTED]\nnext');
  assert.equal(sanitizeText('a: 1 pwd: | # note\n  Hunter2\nnext: b', 2 ** 21).value, 'a: 1 pwd: | # note\n  [REDACTED]\nnext: b');
  assert.equal(sanitizeText('pwd: &a !str |\r\n  Hunter2\r\nnext: b', 2 ** 21).value, 'pwd: &a !str |\r\n  [REDACTED]\r\nnext: b');
  // Each block is its own: a placeholder in the first says nothing of the second.
  assert.equal(sanitizeText('pwd: |\n  changeme\ntoken: |\n  Hunter2\n', 2 ** 21).value, 'pwd: |\n  changeme\ntoken: |\n  [REDACTED]\n');
  assert.equal(sanitizeText('pwd: &a changeme\ntoken: &a Hunter2\npwd: - changeme\ntoken: - Hunter2', 2 ** 21).value,
    'pwd: &a changeme\ntoken: &a [REDACTED]\npwd: - changeme\ntoken: - [REDACTED]');
  assert.equal(sanitizeText('pwd: &a ${X}\ntoken: &a Hunter2', 2 ** 21).value, 'pwd: &a ${X}\ntoken: &a [REDACTED]');
  assert.equal(sanitizeText('pwd: |\n  changeme\ntoken: Hunter2', 2 ** 21).value, 'pwd: |\n  changeme\ntoken: [REDACTED]');
  // Two headers on one line keep their own explicit indentation.
  assert.equal(sanitizeText('pwd: | # token: |4 # x\n  Hunter2\n', 2 ** 21).value, 'pwd: | # token: [REDACTED] # x\n  [REDACTED]\n');
  assert.equal(sanitizeText('pwd: |1 # token: |3 # x\n  Hunter2\n   b', 2 ** 21).value, 'pwd: |1 # token: [REDACTED] # x\n  [REDACTED]');
  // A lone carriage return after the comment of a header opens no block.
  assert.equal(sanitizeText('|2 # c\n # pwd: \n  > # x\r  pwd: ', 2 ** 21).value, '|2 # c\n # pwd: \n  [REDACTED] # x\r  pwd: ');
  assert.equal(sanitizeText('pwd: &a\n- Hunter2\nnext: b', 2 ** 21).value, 'pwd: &a\n- [REDACTED]\nnext: b');
});
