#!/usr/bin/env node
// Node 20.12 does not expand test globs. Run privacy separately and serially so its CPU
// oracles never compete with the other tests or each other.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// The tests compare the Spanish messages; tests/lang.test.mjs checks the language itself.
process.env.KAIROS_MEM_LANG ??= 'es';
// Raise these minima as the suites grow. Never lower them without a reason.
const blocks = [
  { dir: 'tests', minimum: 580, flags: [] },
  { dir: join('tests', 'privacy'), minimum: 1300, flags: ['--test-concurrency=1'] },
];

export function checkMinimum(dir, minimum, tap) {
  // A successful run's pass count excludes skipped and TODO tests.
  const passed = /^# pass (\d+)\r?$/m.exec(tap);
  if (!passed) throw new Error(`${dir}: missing TAP summary`);
  const executed = Number(passed[1]);
  if (executed < minimum) throw new Error(`${dir}: expected at least ${minimum} tests, executed ${executed}`);
}

export function selectTests(args) {
  let filtered = false;
  const files = [];
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-') && /\.[cm]?js$/i.test(arg)) {
      files.push(arg);
      continue;
    }
    options.push(arg);
    if (arg === '--test-only' || arg.startsWith('--test-name-pattern=')) filtered = true;
    if (arg === '--test-name-pattern') {
      filtered = true;
      if (i + 1 < args.length) options.push(args[++i]);
    }
  }
  return { options, files, enforceMinimum: !filtered && !files.length };
}

function runTests() {
  const { options, files: selected, enforceMinimum } = selectTests(process.argv.slice(2));
  const temp = mkdtempSync(join(tmpdir(), 'kairos-tests-'));
  try {
    for (const { dir, minimum, flags } of blocks) {
      const files = selected.length ? selected.filter(file =>
        /(^|[\\/])tests[\\/]privacy[\\/]/.test(file) === (dir !== 'tests'))
        : readdirSync(join(root, dir)).filter(name => name.endsWith('.test.mjs')).sort().map(name => join(dir, name));
      if (!files.length) continue;
      const report = join(temp, `${minimum}.tap`);
      const run = spawnSync(process.execPath, ['--test', ...flags,
        '--test-reporter=spec', '--test-reporter-destination=stdout',
        '--test-reporter=tap', '--test-reporter-destination=' + report,
        ...options, ...files], { cwd: root, stdio: 'inherit' });
      if (run.error) throw run.error;
      if (run.status !== 0) return run.status ?? 1;
      if (enforceMinimum) checkMinimum(dir, minimum, readFileSync(report, 'utf8'));
    }
    return 0;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = runTests();
