// T-32: kairos-mem doctor, read-only, with a remedy for every warning and never the token.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
