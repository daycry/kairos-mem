#!/usr/bin/env node
// Runs the suite with node --test on Node 20.12, whose test runner does not expand globs (Node 21
// added that): the files are listed here. The privacy suite runs as its own step, because its CPU
// oracles must not compete with the rest.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const filesIn = dir => readdirSync(join(root, dir)).filter(name => name.endsWith('.test.mjs')).sort().map(name => join(dir, name));
for (const dir of ['tests', join('tests', 'privacy')]) {
  const run = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...filesIn(dir)], { cwd: root, stdio: 'inherit' });
  if (run.status !== 0) process.exit(run.status ?? 1);
}
