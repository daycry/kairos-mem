import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export function checkContents(files) {
  for (const name of [
    'bin/kairos-mem.mjs', 'contracts/cli/v1/exit-codes.json',
    'vendor/kairos/mcp-write-tools.json', 'vendor/kairos/mcp-tool-permissions.json',
    'index.mjs', 'opencode/kairos-mem.mjs', 'opencode/text.mjs', 'lib/privacy.mjs',
  ]) assert.ok(files.includes('package/' + name), `Missing from package: ${name}`);
  for (const file of files) assert.doesNotMatch(file, /^package\/(?:(?:tests|docs|\.github)\/|vendor\/kairos\/kairos-it\.)/);
}

function checkRelease() {
  const work = mkdtempSync(join(tmpdir(), 'kairos-release-'));
  const prefix = join(work, 'prefix');
  const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: root, stdio: 'inherit' });
  function output(command, args, cwd) {
    const file = join(work, 'stdout');
    const fd = openSync(file, 'w');
    try { execFileSync(command, args, { cwd, stdio: ['ignore', fd, 'inherit'] }); }
    finally { closeSync(fd); }
    return readFileSync(file, 'utf8').trim();
  }
  try {
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    npm('pack', '--loglevel=error', '--cache', join(work, 'pack-cache'), '--pack-destination', work);
    const tarball = `daycry-kairos-mem-${version}.tgz`;
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    checkContents(output(tar, ['-tzf', tarball], work).split(/\r?\n/));
    npm('install', '--global', '--prefix', prefix, '--cache', join(work, 'cache'),
      '--offline', '--no-audit', '--no-fund', join(work, tarball));
    const result = process.platform === 'win32'
      ? output('cmd.exe', ['/d', '/c', '.\\kairos-mem.cmd', 'version', '--json'], prefix)
      : output(join(prefix, 'bin', 'kairos-mem'), ['version', '--json'], prefix);
    console.log(result);
    const cli = JSON.parse(result);
    assert.equal(cli.contract, '1');
    assert.equal(cli.version, version);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) checkRelease();
