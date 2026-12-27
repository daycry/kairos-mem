// T-32: kairos-mem doctor, read-only, with a remedy for every warning and never the token.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AUTH_ME, startFakeKairos } from './helpers/fake-kairos.mjs';
import { doctor as diagnose } from '../lib/doctor.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');
let kairos, home, env, repo;

const bind = (project_id = 'my-project') => { mkdirSync(join(repo, '.kairos'), { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id })); };
async function withHome(action) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  try { return await action(); }
  finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
async function login(expiresAt) {
  const { writeToken } = await import('../lib/tokens.mjs');
  return withHome(() => writeToken({ resource: kairos.url, token: TOKEN, expires_at: expiresAt, scope: 'read write' }));
}
const doctor = async (...args) => {
  const child = spawn(process.execPath, [BIN, 'doctor', ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, PATH: '' } });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(out.includes(TOKEN) || err.includes(TOKEN), false, 'doctor printed the token');
  return { code, out };
};
const iso = days => new Date(Date.now() + days * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-doctor-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
  kairos.reset();
  kairos.state.authMe = () => ({ status: 200, body: AUTH_ME });
});

test('a local-only project is healthy apart from discovery, and says so in text and JSON', async () => {
  const text = await doctor();
  assert.equal(text.code, 0);
  assert.match(text.out, /solo local/);
  const { json } = { json: JSON.parse((await doctor('--json')).out) };
  assert.equal(json.project.capture, 'summary');
  assert.ok(json.warnings.some(item => item.includes('no se encuentra para otros plugins')));
});

test('a bound project without a session works locally and says how to sync', async () => {
  bind();
  const json = JSON.parse((await doctor('--json')).out);
  assert.equal(json.session.logged_in, false);
  assert.ok(json.warnings.some(item => item.startsWith(`sin sesión con ${kairos.url}`)));
});

test('it says in which clients that capture the MCP of this Kairos is not seen, and it is not a warning', async () => {
  bind();
  const claude = join(home, 'claude'), codex = join(home, 'codex'), xdg = join(home, 'xdg');
  const url = `${kairos.url}/mcp/`, clients = { ...env, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, XDG_CONFIG_HOME: xdg, HOME: home, USERPROFILE: home };
  const write = (path, value) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  const seen = async () => {
    const report = await withHome(() => diagnose(repo, { env: clients }));
    assert.equal(report.warnings.some(item => item.includes('MCP')), false);
    return /en: (.*?)\. La memoria/.exec(report.info?.[0] ?? '')?.[1] ?? null;
  };
  assert.equal(await seen(), null, 'no client captures here');
  // The plugin of Claude Code and Codex, and the hooks or the plugin that setup registers in the other two.
  write(join(claude, 'settings.json'), { enabledPlugins: { 'kairos-mem@kairos-mem': true } });
  write(join(codex, 'config.toml'), '[plugins."kairos-mem@kairos-mem"]\nenabled = true\n');
  write(join(xdg, 'opencode', 'opencode.json'), { plugins: ['@daycry/kairos-mem'] });
  write(join(home, '.cursor', 'hooks.json'), { hooks: { sessionStart: [{ command: '"node" "/x/kairos-mem.mjs" hook --runtime cursor --event SessionStart' }] } });
  assert.equal(await seen(), 'claude, codex, opencode, cursor');
  // The old bridge, another server, a comment and another project do not count.
  write(join(repo, '.mcp.json'), { mcpServers: { kairos: { command: 'node', args: ['kairos.mjs', 'mcp', '--url', kairos.url] } } });
  write(join(claude, '.claude.json'), { mcpServers: { kairos: { url: 'https://other.example/mcp/' } }, projects: { [join(home, 'another')]: { mcpServers: { kairos: { url } } } } });
  write(join(codex, 'config.toml'), `[plugins."kairos-mem@kairos-mem"]\n[mcp_servers.kairos]\n# url = "${url}"\n`);
  assert.equal(await seen(), 'claude, codex, opencode, cursor');
  // By address, with any name and with or without the final slash.
  write(join(claude, '.claude.json'), { projects: { [realpathSync.native(repo)]: { mcpServers: { memoria: { type: 'http', url } } } } });
  write(join(codex, 'config.toml'), `[plugins."kairos-mem@kairos-mem"]\n[mcp_servers.kairos]\nurl = "${url.slice(0, -1)}"\n`);
  assert.equal(await seen(), 'opencode, cursor');
  write(join(xdg, 'opencode', 'opencode.json'), { plugins: ['@daycry/kairos-mem'], mcp: { servers: { kairos: { type: 'remote', url } } } });
  write(join(home, '.cursor', 'mcp.json'), { mcpServers: { kairos: { url } } });
  assert.equal(await seen(), null);
  // The address as a person writes it, a worktree of the repository and an OpenCode file with comments.
  const { clientsWithoutMcp } = await import('../lib/register.mjs');
  const missing = (root, resource) => withHome(() => clientsWithoutMcp(root, resource, clients));
  write(join(codex, 'config.toml'), '[plugins."kairos-mem@kairos-mem"]\n[mcp_servers.kairos]\nurl = "https://Kairos.Example.com:443/base/mcp/"\n');
  assert.equal((await missing(repo, 'https://kairos.example.com/base')).includes('codex'), false);
  const tree = join(home, 'tree');
  spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one']);
  assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', tree]).status, 0);
  assert.deepEqual(await missing(tree, kairos.url), ['codex']);
  write(join(xdg, 'opencode', 'opencode.json'), {});
  write(join(xdg, 'opencode', 'opencode.jsonc'), `{ // mine\n "plugins": ["@daycry/kairos-mem"],\n // "url": "${url}"\n}`);
  assert.deepEqual(await missing(tree, kairos.url), ['codex', 'opencode']);
  write(join(tree, 'opencode.jsonc'), `{ // mine\n "mcp": { "kairos": { "type": "remote", "url": "${url}" } } }`);
  assert.deepEqual(await missing(tree, kairos.url), ['codex']);
  write(join(codex, 'config.toml'), `[plugins."kairos-mem@kairos-mem"]\n[mcp_servers.kairos]\nurl = "${url}"\n`);
  // What setup writes without the plugin, and files that cannot be read.
  write(join(claude, 'settings.json'), { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '"node" "/x/kairos-mem.mjs" hook --runtime claude --event SessionStart' }] }] } });
  write(join(claude, '.claude.json'), '{broken');
  assert.equal(await seen(), 'claude, opencode');
});

test('it warns 14 days before the token expires, and says «token caducado» after', async () => {
  bind();
  const now = Date.parse('2026-01-01T00:00:00Z');
  async function warningsAt(expiresAt) {
    await login(expiresAt);
    const report = await withHome(() => diagnose(repo, { env, now }));
    assert.equal(report.session.expires_at, expiresAt);
    assert.equal(JSON.stringify(report).includes(TOKEN), false);
    return report.warnings;
  }
  assert.ok((await warningsAt('2026-01-15T00:00:00Z')).some(item => item.startsWith('el token caduca el')));
  assert.equal((await warningsAt('2026-01-15T00:00:01Z')).some(item => item.includes('caduca')), false);
  assert.ok((await warningsAt('2025-12-31T00:00:00Z')).includes('token caducado: ejecuta `kairos-mem login`'));
});

test('--online checks /v1/auth/me and the MCP, and tells when the token no longer reaches the project', async () => {
  bind('other-project');
  await login(iso(90));
  const json = JSON.parse((await doctor('--online', '--json')).out);
  assert.deepEqual([json.online.auth_me.kind, json.online.mcp], ['oauth', 'ok']);
  assert.ok(json.warnings.some(item => item.startsWith('el token no llega al proyecto other-project')));
});

test('--online with a refused token says to log in again', async () => {
  bind();
  await login(iso(90));
  kairos.state.authMe = () => ({ status: 401, body: { error: { code: 'unauthorized' } }, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } });
  const json = JSON.parse((await doctor('--online', '--json')).out);
  assert.ok(json.warnings.includes('Kairos rechaza el token (caducado o revocado): ejecuta `kairos-mem login`'));
});

test('a broken binding is a finding, not a crash, and doctor writes nothing', async () => {
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema": 1, "url": 42}');
  const result = await doctor('--json');
  assert.equal(result.code, 0);
  const json = JSON.parse(result.out);
  assert.ok(Array.isArray(json.warnings) && json.warnings.length > 0);
  assert.equal(existsSync(join(home, 'local', 'kairos-mem')) || existsSync(join(home, 'state', 'kairos-mem')), false);
});

test('T33 E1 synced state warns with a remedy', async () => {
  const { doctor: diagnose } = await import('../lib/doctor.mjs');
  for (const dir of ['Dropbox', 'Google Drive', 'iCloud', 'OneDrive - Work', 'custom']) {
    const path = join(home, dir);
    const report = await diagnose(repo, { env: { LOCALAPPDATA: path, XDG_STATE_HOME: path, OneDriveCommercial: join(home, 'custom') } });
    assert.match(report.warnings.join(' '), /key_file_synced.*mueve/i);
  }
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const cloud = join(home, 'Dropbox');
    Object.assign(process.env, { HOME: cloud, USERPROFILE: cloud });
    const report = await diagnose(repo, { env });
    assert.match(report.warnings.join(' '), /key_file_synced.*tokens/);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
test('T33 D8 doctor identifies old locks', async () => {
  const { doctor: diagnose } = await import('../lib/doctor.mjs');
  const { openStore } = await import('../lib/store.mjs');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const store = openStore(repo, { env });
  store.ensure();
  writeFileSync(store.lockFile, JSON.stringify({ at: 1, pid: process.pid }));
  assert.match((await diagnose(repo, { env })).warnings.join(' '), /store.lock/);
});

test('--online tells that the project does not take captures in Kairos', async () => {
  bind();
  await login(iso(90));
  kairos.state.tool = () => ({ result: { content: [], structuredContent: { project_id: 'my-project', capture_mode: 'off', capture_allowed: false }, isError: false } });
  const json = JSON.parse((await doctor('--online', '--json')).out);
  assert.equal(json.online.capture_mode, 'off');
  assert.ok(json.warnings.some(text => text.includes('captura apagada en Kairos')));
});

test('a capture that cannot be understood is off, in both files, and says where to look', async () => {
  const settings = join(repo, '.kairos', 'project.json'), user = join(home, '.kairos', 'config.json');
  for (const file of [settings, user]) mkdirSync(join(file, '..'), { recursive: true });
  const project = capture => writeFileSync(settings, JSON.stringify({ schema: 1, capture }));
  const { projectSettings } = await import('../lib/settings.mjs');
  const { sessionStartContext } = await import('../lib/journal/context.mjs');
  const now = () => withHome(() => projectSettings(repo));
  for (const [value, capture, problem] of [['Off', 'off', false], [false, 'off', false], [' SUMMARY ', 'summary', false], ['none', 'off', true], [0, 'off', true]]) {
    project(value);
    const read = await now();
    assert.deepEqual([read.capture, Boolean(read.capture_problem)], [capture, problem], String(value));
  }
  assert.ok(JSON.parse((await doctor('--json')).out).warnings.some(text => text.startsWith('capture de .kairos/project.json')));
  assert.match(await withHome(() => sessionStartContext({ cwd: repo, session_id: 's1' }, { env })), /la captura queda apagada/);
  const { journalDirs } = await import('../lib/journal/paths.mjs');
  const { recover, replay } = await import('../lib/journal/materialize.mjs');
  const { prompts } = journalDirs(repo, env);
  mkdirSync(prompts, { recursive: true });
  await withHome(async () => { await recover(repo, { env }); await replay(repo, { env, conRecover: true }); });
  assert.ok(existsSync(prompts), 'a mistake in the settings deletes nothing');
  writeFileSync(user, '{ "capture": "off", }');
  project('summary');
  assert.equal((await now()).capture, 'summary', 'the project decides first');
  project(undefined);
  assert.equal((await now()).capture, 'off');
  assert.match((await now()).capture_problem, /config\.json no se puede leer/);
  writeFileSync(user, '{}');
  assert.deepEqual([(await now()).capture, (await now()).capture_problem], ['summary', null]);
});

test('it says that the memory from before the binding is hidden', async () => {
  const { openStore } = await import('../lib/store.mjs');
  const local = openStore(repo, { env });
  const hidden = async () => { bind(); return JSON.parse((await doctor('--json')).out).warnings.filter(text => text.includes('antes de enlazar')); };
  local.ensure();
  assert.deepEqual(await hidden(), [], 'a store with nothing in it is not memory');
  const prompts = join(local.dir, '..', '..', 'journal', local.partition.key, 'prompts');
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, 's1.log'), '{}\n');
  assert.equal((await hidden()).length, 1, 'a session still in the queue is');
  rmSync(prompts, { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema":1}');
  local.put({ kind: 'decision', title: 'Antes de enlazar', body: '', source: { plugin: 'kairos-mem', id: 'a' } });
  assert.equal(JSON.parse((await doctor('--json')).out).warnings.some(text => text.includes('antes de enlazar')), false);
  assert.ok((await hidden())[0].includes(local.partition.key));
});

test('help lists the commands and ends well', async () => {
  const { run } = await import('../lib/cli.mjs');
  const { exit, text } = await run(['help']);
  assert.equal(exit, 0);
  for (const command of ['setup', 'login', 'sync', 'doctor', 'memory']) assert.match(text, new RegExp(`\\b${command}\\b`));
});

test('a wrong value of journal leaves the decision to the next file', async () => {
  const { projectSettings } = await import('../lib/settings.mjs');
  const write = (file, journal) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify({ schema: 1, journal })); };
  const read = async (project, user) => {
    write(join(repo, '.kairos', 'project.json'), project); write(join(home, '.kairos', 'config.json'), user);
    return (await withHome(() => projectSettings(repo))).journal;
  };
  assert.equal((await read({ turns: 'off' }, {})).turns, false);
  assert.equal((await read({ turns: 'x' }, { turns: false })).turns, false);
  assert.equal((await read({ turns: true }, { turns: false })).turns, true);
  assert.deepEqual([(await read({}, {})).turns, (await read({}, {})).ai_summary], [true, false]);
  // Only the user turns on what spends their quota; the project can turn it off.
  const ai = async (project, user) => { const { ai_summary: model, ai_problem: problem } = await read({ ai_summary: project }, { ai_summary: user }); return [model, Boolean(problem)]; };
  assert.deepEqual([await ai(undefined, 'haiku'), await ai(false, 'haiku'), await ai('sonnet', 'haiku'), await ai('haiku', undefined), await ai(undefined, true), await ai(true, 'haiku'), await ai(undefined, 'opus'), await ai('no', 'haiku'), await ai(0, 'haiku'), await ai(null, 'haiku')],
    [['haiku', false], [false, false], ['haiku', false], [false, true], [false, true], ['haiku', true], [false, false], [false, false], [false, false], [false, false]]);
  assert.equal((await read({ orphan_window_min: 'x' }, { orphan_window_min: 60 })).orphan_window_min, 60);
});

test('--online says why it did not connect, once', async () => {
  bind();
  const { writeToken } = await import('../lib/tokens.mjs');
  const url = 'http://169.254.169.254';
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url, project_id: 'my-project' }));
  await withHome(() => writeToken({ resource: url, token: TOKEN, expires_at: iso(60), scope: 'read write' }));
  const report = await withHome(() => diagnose(repo, { env: { ...process.env, ...env }, online: true }));
  assert.deepEqual(report.online, { auth_me: { error: 'transient' }, mcp: 'transient' });
  assert.equal(report.warnings.filter(warning => /not connected to Kairos: 169\.254\.169\.254 is a link-local/.test(warning)).length, 1);
  assert.equal(report.warnings.some(warning => /auth\/me|MCP/.test(warning)), false);
});
