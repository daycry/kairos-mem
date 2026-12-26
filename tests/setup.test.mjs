// T-31: kairos-mem setup writes .kairos/project.json (preview by default) and moves the local
// memory into the project partition when the project gets its Kairos binding.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journalDirs } from '../lib/journal/paths.mjs';
import { openStore, partitionFor } from '../lib/store.mjs';
import { applySetup, planSetup } from '../lib/setup.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
let home, env, repo;
const projectFile = () => join(repo, '.kairos', 'project.json');
const usage = fn => assert.throws(fn, error => error instanceof ContractError && error.code === 'usage');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-setup-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
});

test('preview writes nothing; --yes writes the project file once', () => {
  const plan = planSetup(repo, { capture: 'summary', context: 'auto' }, { env });
  assert.deepEqual(plan.changes, [{ path: '.kairos/project.json', action: 'create' }]);
  assert.equal(existsSync(projectFile()), false);
  assert.equal(applySetup(plan, { env }).status, 'applied');
  assert.deepEqual(JSON.parse(readFileSync(projectFile(), 'utf8')), { schema: 1, capture: 'summary', context: 'auto' });
  assert.equal(applySetup(planSetup(repo, { capture: 'summary' }, { env }), { env }).status, 'unchanged');
});

test('the binding needs both url and project, both valid; settings are checked', () => {
  usage(() => planSetup(repo, { url: 'https://kairos.example.com' }, { env }));
  usage(() => planSetup(repo, { url: 'ftp://x', project: 'p' }, { env }));
  usage(() => planSetup(repo, { url: 'https://k.example.com', project: 'Bad Id' }, { env }));
  usage(() => planSetup(repo, { capture: 'all' }, { env }));
  mkdirSync(join(repo, '.kairos'));
  writeFileSync(projectFile(), '{broken');
  usage(() => planSetup(repo, {}, { env }));
});

test('binding a project moves the memory it already had locally into the project partition', () => {
  const before = openStore(repo, { env });
  const entry = before.put({ kind: 'decision', title: 'Antes del enlace', body: 'b', source: { plugin: 'test', id: 'a' } }).entry;
  assert.match(partitionFor(repo, env).key, /^local-/);
  const plan = planSetup(repo, { url: 'https://kairos.example.com/', project: 'my-project' }, { env });
  assert.deepEqual(plan.changes.map(change => change.action), ['create', 'move']);
  applySetup(plan, { env });
  const after = openStore(repo, { env });
  assert.match(after.partition.key, /^my-project--[0-9a-f]{16}$/);
  assert.equal(after.get(entry.id).title, 'Antes del enlace');
  assert.equal(JSON.parse(readFileSync(join(after.dir, 'meta.json'), 'utf8')).project_id, 'my-project');
  assert.deepEqual(JSON.parse(readFileSync(projectFile(), 'utf8')), { schema: 1, url: 'https://kairos.example.com', project_id: 'my-project' });
});

test('a project partition that already has memory is never merged silently', () => {
  openStore(repo, { env }).put({ kind: 'note', title: 'local', source: { plugin: 't', id: '1' } });
  mkdirSync(join(repo, '.kairos'));
  writeFileSync(projectFile(), JSON.stringify({ schema: 1, url: 'https://k.example.com', project_id: 'p' }));
  openStore(repo, { env }).put({ kind: 'note', title: 'project', source: { plugin: 't', id: '2' } });
  writeFileSync(projectFile(), JSON.stringify({ schema: 1 }));  // back to local, which still has its own memory
  usage(() => planSetup(repo, { url: 'https://k.example.com', project: 'p' }, { env }));
});

test('a queue already in the project partition stops the move before it starts', () => {
  const binding = { url: 'https://k.example.com', project: 'p' };
  const local = openStore(repo, { env });
  local.put({ kind: 'note', title: 'local', source: { plugin: 't', id: '1' } });
  mkdirSync(journalDirs(repo, env).queue, { recursive: true });
  mkdirSync(join(repo, '.kairos'));
  writeFileSync(projectFile(), JSON.stringify({ schema: 1, url: binding.url, project_id: 'p' }));
  const { queue } = journalDirs(repo, env);
  mkdirSync(queue, { recursive: true });
  writeFileSync(projectFile(), JSON.stringify({ schema: 1 }));
  assert.throws(() => planSetup(repo, binding, { env }), /already has a queue of sessions/);
  assert.ok(existsSync(local.file), 'the memory is where it was');
  rmSync(join(queue, '..'), { recursive: true });  // the documented way: move both folders aside
  applySetup(planSetup(repo, binding, { env }), { env });
  assert.equal(openStore(repo, { env }).list().length, 1);
});

test('a queue without a store moves too: a session closed before the binding is not left behind', () => {
  const { prompts } = journalDirs(repo, env);
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, 's1.log'), '{}\n');
  applySetup(planSetup(repo, { url: 'https://k.example.com', project: 'p' }, { env }), { env });
  const after = journalDirs(repo, env).prompts;
  assert.notEqual(after, prompts);
  assert.ok(existsSync(join(after, 's1.log')));
  assert.equal(existsSync(prompts), false);
  openStore(repo, { env }).put({ kind: 'note', title: 'x', source: { plugin: 't', id: '1' } });
});

test('as a command: preview, then --yes, then status sees the binding', async () => {
  const cli = async (...args) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    const [code] = await once(child, 'close');
    return { code, json: out ? JSON.parse(out) : undefined };
  };
  const preview = await cli('setup', '--url', 'https://kairos.example.com', '--project', 'my-project');
  assert.deepEqual([preview.code, preview.json.status], [0, 'preview']);
  assert.equal(existsSync(projectFile()), false);
  assert.equal((await cli('setup', '--url', 'https://kairos.example.com', '--project', 'my-project', '--yes')).json.status, 'applied');
  const status = await cli('status', '--json');
  assert.deepEqual([status.json.project_id, status.json.resource, status.json.capture], ['my-project', 'https://kairos.example.com', true]);
  assert.equal((await cli('setup', '--url', 'https://kairos.example.com')).code, 64);
});

test('T33 D12 setup respects the source lock', () => {
  const store = openStore(repo, { env });
  store.ensure();
  const plan = planSetup(repo, { url: 'https://example.test', project: 'demo' }, { env });
  store.withLock(() => assert.throws(() => applySetup(plan, { env }), { code: 'transient' }));
  assert.ok(existsSync(store.file));
  assert.equal(existsSync(projectFile()), false);
});

test('T33 D12 retries a busy rename and releases the moved lock', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const store = openStore(repo, { env });
  store.ensure();
  const plan = planSetup(repo, { url: 'https://example.test', project: 'demo' }, { env });
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === store.dir && !attempts++) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    rename(from, to);
  });
  syncBuiltinESMExports();
  try { applySetup(plan, { env }); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.equal(attempts, 2);
  assert.equal(existsSync(openStore(repo, { env }).lockFile), false);
});
