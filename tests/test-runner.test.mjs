import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMinimum, selectTests } from '../scripts/test.mjs';

test('only filtered runs bypass the suite minimum', () => {
  for (const args of [[], ['--test-concurrency=2']]) {
    assert.equal(selectTests(args).enforceMinimum, true);
  }
  for (const options of [['--test-only'], ['--test-name-pattern=foo'], ['--test-name-pattern', 'foo.mjs']]) {
    assert.deepEqual(selectTests(options), { options, files: [], enforceMinimum: false });
  }
  const files = ['tests/test-runner.test.mjs', 'tests/privacy/corpus.test.mjs'];
  assert.deepEqual(selectTests(files), { options: [], files, enforceMinimum: false });
});

test('the minimum accepts an exact match and excludes skipped and TODO tests', () => {
  const tap = '# tests 1302\n# pass 1300\n# fail 0\n# skipped 1\n# todo 1\n';
  checkMinimum('privacy', 1300, tap);
  assert.throws(() => checkMinimum('general', 1301, tap), /general: expected at least 1301 tests, executed 1300/);
  assert.throws(() => checkMinimum('privacy', 1300, '# tests 1300'), /missing TAP summary/);
});
