// `status --session-id`: whether kairos-mem's hooks ran in one session (CLI contract v1). «No»
// must mean that it is known, because another plugin writes its own entry when it hears it.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextJustGiven, markContextGiven, recordTrace, sessionCaptured, traceName, tracesDir } from '../lib/journal/trace.mjs';
import { sessionSource } from '../lib/journal/paths.mjs';
import { CONTEXT_MAX_CHARS, sessionStartContext } from '../lib/journal/context.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { openStore } from '../lib/store.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const DAY = 86400000, T0 = Date.parse('2026-12-01T10:00:00Z');
let home, env, repo;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-trace-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
});
const ask = (sid, options = {}, root = repo) => sessionCaptured(root, sid, { env, ...options });
const trace = (sid, now, captureOn = true) => recordTrace(sid, { env, now, captureOn });
const project = data => { mkdirSync(join(repo, '.kairos'), { recursive: true }); writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify(data)); };
const start = sid => sessionStartContext({ session_id: sid, source: 'startup' }, { root: repo, env });
const close = (sid, options = {}) => captureEnd({ session_id: sid, reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 0, ...options });

test('unknown without any trace, yes with one, and no only when it can be known', () => {
  assert.equal(ask('s1', { at: T0, now: T0 }), null);
  trace('s1', T0);
  assert.equal(ask('s1', { now: T0 }), true);
  assert.equal(ask('other', { now: T0 + DAY }), null, 'no moment given');
  assert.equal(ask('other', { at: T0 + DAY, now: T0 + 2 * DAY }), false);
  assert.equal(ask('other', { at: T0 - DAY, now: T0 + 2 * DAY }), null, 'before the record began');
  assert.equal(ask('other', { at: T0 + 3 * DAY, now: T0 + 2 * DAY }), null, 'in the future');
  assert.equal(ask('other', { at: T0 + DAY, now: T0 + 60 * DAY }), null, 'older than the retention');
});

test('a trace lasts 45 days from the last start of the session', () => {
  trace('old', T0);
  trace('resumed', T0);
  trace('resumed', T0 + 30 * DAY);
  assert.equal(ask('old', { now: T0 + 30 * DAY }), true);
  trace('new', T0 + 46 * DAY);
  assert.equal(ask('old', { now: T0 + 46 * DAY }), null);
  assert.equal(ask('resumed', { now: T0 + 46 * DAY }), true);
  assert.equal(ask('never', { at: T0 + 10 * DAY, now: T0 + 46 * DAY }), false);
});

test('a clock that jumps ahead and removes traces never turns a captured session into a no', () => {
  trace('first', T0);
  trace('captured', T0 + 2 * DAY);
  trace('jump', T0 + 200 * DAY);  // removes both
  assert.equal(ask('captured', { at: T0 + 2 * DAY, now: T0 + 3 * DAY }), null);
});

test('a start and a close leave the file, never the id', async () => {
  await start('start-secret');
  close('close-secret');
  const names = readdirSync(tracesDir(env));
  assert.deepEqual(names.sort(), ['since', traceName('start-secret'), traceName('close-secret')].sort());
  assert.deepEqual([ask('start-secret'), ask('close-secret')], [true, true]);
});

test('a close too slow to publish leaves its trace, and the waiting file counts by itself', () => {
  assert.equal(close('slow', { elapsed: () => 1000 }).pending, true);
  assert.ok(existsSync(join(tracesDir(env), traceName('slow'))));
  rmSync(join(tracesDir(env), traceName('slow')));
  assert.equal(ask('slow'), true);
});

test('a session with the capture off is unknown, not a no, also after turning it on again', async () => {
  await start('before');
  project({ schema: 1, capture: 'off' });
  await start('off');
  close('off');
  project({ schema: 1, capture: 'summary' });
  await start('after');
  const at = Date.now();
  assert.equal(ask('off', { at, now: at + 1000 }), null);
  assert.equal(ask('nobody', { at, now: at + 1000 }), false);
});

test('a project that gets its Kairos binding keeps answering for its older sessions', async () => {
  await start('s1');
  project({ schema: 1, url: 'https://kairos.example.test', project_id: 'demo' });
  await start('s2');
  assert.equal(ask('s1', { at: Date.now(), now: Date.now() + 1000 }), true);
});

test('when a trace cannot be written the record starts again: unknown, never a wrong no', () => {
  trace('fine', T0);
  mkdirSync(join(tracesDir(env), traceName('broken')));  // takes its name
  trace('broken', T0 + DAY);
  assert.equal(ask('broken', { at: T0 + DAY, now: T0 + 2 * DAY }), null);
  trace('later', T0 + 3 * DAY);
  assert.equal(ask('other', { at: T0 + 2 * DAY, now: T0 + 4 * DAY }), null);
  assert.equal(ask('other', { at: T0 + 3.5 * DAY, now: T0 + 4 * DAY }), false);
});

test('a linked folder is neither written nor read', () => {
  const outside = join(home, 'outside');
  mkdirSync(outside);
  mkdirSync(join(tracesDir(env), '..'), { recursive: true });
  symlinkSync(outside, tracesDir(env), 'junction');
  trace('s1', T0);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(ask('s1', { at: T0, now: T0 }), null);
});

test('the queued close and the stored entry count for sessions without their file', () => {
  close('queued');
  const store = openStore(repo, { env });
  store.put({ kind: 'session', title: 't', session_id: 'stored', source: sessionSource('stored') });
  rmSync(join(tracesDir(env), traceName('queued')));
  assert.deepEqual([ask('queued'), ask('stored', { store }), ask('neither', { store })], [true, true, null]);
});

test('the context of a start never passes its cap', async () => {
  const store = openStore(repo, { env });
  const many = (text, n) => Array.from({ length: n }, (_, i) => `${text} ${i} ${'x'.repeat(150)}`);
  for (let i = 0; i < 3; i++) store.put({ kind: 'session', title: 'T'.repeat(240), session_id: `s${i}`, source: sessionSource(`s${i}`),
    data: { journal: { fecha: `2026-12-1${i}`, iniciativa: 'demo', cierre: 'materializado', decisiones: many('Decidimos', 5), pendientes: many('Queda', 5), tareas_cambiadas: [],
      ficheros_tocados: many('lib', 5).map(path => ({ path })), marcadores_cerrados: [] } } });
  for (let i = 0; i < 9; i++) store.patch(store.put({ kind: 'decision', title: `R${i} ${'y'.repeat(200)}`, body: 'b', source: { plugin: 'p', id: `r${i}` } }).entry.id, { validation_status: 'validated' });
  const text = await start('new');
  assert.ok(text.length <= CONTEXT_MAX_CHARS, String(text.length));
  assert.equal(text.match(/^- Queda/gm).length, 5);  // the five different ones, whole
});

test('status answers it only when asked, and validates its options', () => {
  const status = (...args) => { const r = spawnSync(process.execPath, [BIN, 'status', '--json', '--root', repo, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' }); return { exit: r.status, json: JSON.parse(r.stdout) }; };
  trace('s1', Date.now() - DAY);
  assert.equal(Object.hasOwn(status().json, 'session_captured'), false);
  assert.equal(status('--session-id', 's1').json.session_captured, true);
  assert.equal(status('--session-id', 'x').json.session_captured, null);
  assert.equal(status('--session-id', 'x', '--session-at', new Date(Date.now() - 3600000).toISOString()).json.session_captured, false);
  for (const args of [['--session-at', '2026-12-22T10:00:00Z'], ['--session-id', 'x', '--session-at', '2026-12-22'], ['--session-id', 'x'.repeat(201)]]) {
    const result = status(...args);
    assert.deepEqual([result.exit, result.json.error.code], [64, 'usage'], args.join(' '));
  }
});

test('a project.json with a BOM (PowerShell writes it) captures and counts as any other', async () => {
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), '\uFEFF' + JSON.stringify({ schema: 1, url: 'https://kairos.example.com', project_id: 'demo', capture: 'summary', context: 'auto' }));
  assert.equal((await start('b1')).includes('no es válido'), false);
  assert.ok(close('b1'));
  assert.equal(ask('b1'), true);
});

test('a broken project.json captures nothing, says so and never claims the session', async () => {
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema": 1, "url": ');
  assert.match(await start('r1'), /project\.json no es válido/);
  assert.equal(close('r1'), null);
  rmSync(join(repo, '.kairos', 'project.json'));  // once fixed, the lost session is still not ours
  assert.notEqual(ask('r1'), true);
});

test('two starts of a session in a row give the context once, and a later one gives it again', () => {
  const at = Date.now();
  assert.equal(contextJustGiven('twice', { env, started: at }), false);
  recordTrace('twice', { env });
  markContextGiven('twice', { env, now: at });
  assert.equal(contextJustGiven('twice', { env, started: at + 500 }), true);
  assert.equal(contextJustGiven('other', { env, started: at + 500 }), false);
  assert.equal(contextJustGiven('twice', { env, started: at + 5000 }), false);
});
