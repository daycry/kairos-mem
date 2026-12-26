// What kairos-mem starts, and with which environment: never a program that the project brings (CWE-427), and
// never the credential of CI for a program that has nothing to do with Kairos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { childEnv, programPath, windowsProgram } from '../lib/programs.mjs';
import { nodePath } from '../lib/background.mjs';
import { findKairosMem } from '../lib/discover.mjs';
import { findClaude } from '../lib/journal/ai.mjs';
import { browserCommand } from '../lib/auth/login.mjs';

const WINDOWS = process.platform === 'win32';
const lib = name => pathToFileURL(fileURLToPath(new URL(`../lib/${name}`, import.meta.url))).href;
const folder = name => mkdtempSync(join(tmpdir(), `kairos-mem-${name}-`));

test('Windows: a program of the project never runs instead of the real one', { skip: !WINDOWS }, () => {
  // It is not a program: if it is the one chosen, git fails and there are no files.
  const repo = folder('planted');
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^NoDefaultCurrentDirectoryInExePath$/i.test(name)) delete env[name];  // some shells set it, Windows does not
  const git = (...args) => spawnSync(programPath('git'), ['-C', repo, ...args], { env });
  git('init', '-q');
  writeFileSync(join(repo, 'git.exe'), 'not a program');
  writeFileSync(join(repo, 'work.txt'), 'x');
  const run = code => spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, env, encoding: 'utf8' }).stdout.trim();
  assert.notEqual(run("import { spawnSync } from 'node:child_process'; console.log(spawnSync('git', ['--version']).status)"), '0', 'by its name, the planted one is chosen');
  const found = JSON.parse(run(`const { touchedFiles } = await import('${lib('journal/entry.mjs')}'); console.log(JSON.stringify(touchedFiles(process.cwd())))`));
  assert.deepEqual(found.files.map(item => item.path).sort(), ['git.exe', 'work.txt']);
});

test('Windows: a program is looked for in the whole folders of the PATH only', () => {
  const dir = folder('path');
  writeFileSync(join(dir, 'git.exe'), '');
  if (WINDOWS) {
    assert.equal(programPath('git', { env: { PATH: `;.;sub;"${dir}"` } }), join(dir, 'git.exe'));
    assert.equal(programPath('git', { env: { Path: dir } }), join(dir, 'git.exe'));
  }
  assert.equal(programPath('git', { env: { PATH: '.;;sub' }, platform: 'win32' }), null);
  assert.equal(programPath('git', { env: {}, platform: 'linux' }), 'git');
  assert.ok(win32.isAbsolute(windowsProgram('explorer.exe')));
  assert.ok(win32.isAbsolute(browserCommand('https://kairos.example.test/', 'win32')[0]));
});

test('a relative folder of the PATH, which is the project, gives no program', () => {
  const repo = folder('relative'), names = WINDOWS ? ['kairos-mem.exe', 'claude.exe', 'node.exe'] : ['kairos-mem', 'claude', 'node'];
  mkdirSync(join(repo, 'bin'));
  for (const name of names) writeFileSync(join(repo, 'bin', name), '', { mode: 0o755 });
  const before = process.cwd();
  try {
    process.chdir(repo);
    const env = { PATH: 'bin' };
    assert.deepEqual([findKairosMem({ env, home: join(repo, 'none') }), findClaude(env), nodePath(env, { bun: '1' })], [null, null, null]);
    const found = findClaude({ PATH: join(repo, 'bin') });
    assert.ok(found);
    // An install with npm on Windows only has a .cmd in the PATH: Claude Code says where it is. A Node or a relative path are not it.
    assert.equal(findClaude({ PATH: '', CLAUDE_CODE_EXECPATH: found }), found);
    if (WINDOWS) {
      const bin = join(repo, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
      mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, 'claude.exe'), ''); writeFileSync(join(repo, 'npm', 'claude.cmd'), '');
      assert.equal(findClaude({ PATH: join(repo, 'npm') }), join(bin, 'claude.exe'));
    }
    for (const other of [process.execPath, 'bin/claude', join(repo, 'gone', 'claude')]) assert.equal(findClaude({ PATH: '', CLAUDE_CODE_EXECPATH: other }), null);
  } finally { process.chdir(before); }
});

test('the programs that kairos-mem starts do not get the credential of CI', async () => {
  assert.deepEqual(childEnv({ KAIROS_MEM_TOKEN: 'x', Kairos_Mem_Token: 'y', KAIROS_MEM_RESOURCE: 'https://k.example.test', PATH: 'p' }), { PATH: 'p' });
  assert.equal(browserCommand('https://kairos.example.test/')[2].env.KAIROS_MEM_TOKEN, undefined);
  const { aiSummary } = await import('../lib/journal/ai.mjs');
  let seen;
  aiSummary('', { model: 'haiku', claude: 'claude', env: { ANTHROPIC_API_KEY: 'k', KAIROS_MEM_TOKEN: 'mpo_TEST_env' },
    runner: (command, args, options) => { seen = options.env; return { status: 0, stdout: '{}' }; } });
  assert.deepEqual([seen.KAIROS_MEM_TOKEN, seen.ANTHROPIC_API_KEY], [undefined, 'k']);
  // Whoever starts something passes an environment: a new one without it would inherit everything.
  for (const name of ['journal/enrich.mjs', 'journal/entry.mjs', 'journal/ai.mjs', 'tokens.mjs']) {
    for (const [call] of readFileSync(new URL(`../lib/${name}`, import.meta.url), 'utf8').matchAll(/\b(?:spawn|spawnSync|execFileSync|runner)\((?!\)).{0,420}?\}\)/gs)) assert.match(call, /env: /, `${name}: ${call.slice(0, 80)}`);
  }
});
