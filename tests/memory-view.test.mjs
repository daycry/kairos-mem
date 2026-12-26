// `kairos-mem memory view`: local pages, only to read.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';
import { startView } from '../lib/memory/view.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';
import { run } from '../lib/cli.mjs';

const CLI = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const before = process.env.KAIROS_MEM_LANG;
let env, repo, store, view;
beforeEach(() => {
  process.env.KAIROS_MEM_LANG = 'en';
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-view-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  store = openStore(repo, { env });
});
afterEach(async () => {
  view?.close(); await view?.closed; view = null;
  if (before === undefined) delete process.env.KAIROS_MEM_LANG; else process.env.KAIROS_MEM_LANG = before;
});

const get = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(view.url);
  const sent = request({ hostname, port, path, method, headers, agent: false }, response => {
    let body = '';
    response.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
  });
  sent.on('error', reject).end();
});
const enter = async () => {
  view = await startView(() => openStore(repo, { env }));
  const { pathname, search } = new URL(view.url);
  const answer = await get(pathname + search);
  assert.equal(answer.status, 303);
  return { cookie: answer.headers['set-cookie'][0].split(';')[0], link: pathname + search, answer };
};
const note = (id, extra = {}) => ({ kind: 'decision', title: `Decision ${id}`, body: 'text', source: { plugin: 'test', id }, ...extra });

test('the link works once and becomes a cookie that no script can read', async () => {
  const { cookie, link, answer } = await enter();
  assert.match(answer.headers['set-cookie'][0], /; HttpOnly; SameSite=Strict; Path=\/$/);
  assert.equal((await get(link)).status, 403);
  assert.equal((await get('/')).status, 403);
  assert.equal((await get('/', { headers: { cookie: cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A') } })).status, 403);
  assert.equal((await get('/', { headers: { cookie } })).status, 200);
  assert.equal((await get(link, { headers: { cookie } })).status, 303);  // the same browser may reload it
});

test('a wrong key does not use up the link', async () => {
  view = await startView(() => openStore(repo, { env }));
  assert.equal((await get('/open?key=no')).status, 403);
  const { pathname, search } = new URL(view.url);
  assert.equal((await get(pathname + search)).status, 303);
});

test('it answers neither another host name nor a method that writes', async () => {
  const { cookie } = await enter();
  assert.equal((await get('/', { headers: { cookie, host: 'evil.example' } })).status, 403);
  assert.equal((await get('/', { headers: { cookie, host: `localhost:${new URL(view.url).port}` } })).status, 403);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal((await get('/', { method, headers: { cookie } })).status, 405, method);
});

test('the text of the memory is never markup, and the page allows no script', async () => {
  const attack = '<img src=x onerror=alert(1)>"\'&';
  const { entry } = store.put(note('x', { title: `T ${attack}`, body: `B ${attack}\nsecond line`, area: 'a<b' }));
  const { cookie } = await enter();
  for (const path of ['/', `/entry/${entry.id}`, `/?q=${encodeURIComponent('"><script>x</script>')}`, `/?file=${encodeURIComponent(attack)}`]) {
    const { status, body, headers } = await get(path, { headers: { cookie } });
    assert.equal(status, 200);
    assert.doesNotMatch(body, /<img|<script|a<b/);
    assert.match(headers['content-security-policy'], /^default-src 'none'; style-src 'sha256-/);
    assert.doesNotMatch(headers['content-security-policy'], /unsafe|script-src/);
    assert.equal(headers['cache-control'], 'no-store');
  }
  assert.match((await get(`/entry/${entry.id}`, { headers: { cookie } })).body, /B &#60;img[^\n]*\nsecond line/);
});

test('it lists by pages, filters and searches', async () => {
  for (let n = 0; n < 55; n++) store.put(note(`n${n}`, { title: `Entry number ${n}`, ...(n === 7 ? { kind: 'lesson', body: 'about zebras', files: ['src/zoo.js'] } : {}) }));
  const { cookie } = await enter();
  const count = async path => ((await get(path, { headers: { cookie } })).body.match(/<li><a href="\/entry\//g) ?? []).length;
  assert.equal(await count('/'), 50);
  assert.equal(await count('/?page=1'), 5);
  assert.equal(await count('/?kind=lesson'), 1);
  assert.equal(await count('/?q=zebras'), 1);
  assert.equal(await count('/?file=src/zoo.js'), 1);
  assert.equal(await count('/?since=2999-01-01'), 0);
  const wrong = await get('/?since=yesterday', { headers: { cookie } });
  assert.equal(wrong.status, 200);
  assert.match(wrong.body, /role="status">since must be a date/);
  assert.equal(await count('/?kind=nothing&page=-1'), 50);
});

test('a session shows its lists, and a superseded entry only when asked', async () => {
  const session = store.put({ kind: 'session', title: 'Session about login: 2 turn(s)', body: 'whole text', session_id: 's1', source: sessionSource('s1'),
    data: { journal: { fecha: '2026-12-23', iniciativa: 'login', decisiones: ['We use SQLite.'], pendientes: ['Move the tests.'], ficheros_tocados: [{ path: 'a.js', change: 'M' }],
      commits: [{ hash: 'abc1234', titulo: 'Add login' }], tareas_cambiadas: [], marcadores_cerrados: [], avisos: [] } } }).entry;
  const old = store.put(note('old')).entry, fresh = store.put(note('new')).entry;
  store.patch(old.id, { superseded_by: fresh.id });
  const { cookie } = await enter();
  const { body } = await get(`/entry/${session.id}`, { headers: { cookie } });
  for (const text of ['We use SQLite.', 'Move the tests.', 'abc1234 Add login', 'a.js', 'whole text', `memory forget ${session.id} --confirm`]) assert.ok(body.includes(text), text);
  assert.ok(!(await get('/', { headers: { cookie } })).body.includes(old.id));
  assert.ok((await get('/?all=1', { headers: { cookie } })).body.includes(old.id));
  assert.equal((await get('/entry/km_00000000000000000000000000', { headers: { cookie } })).status, 404);
  assert.equal((await get('/entry/..%2f..%2fx', { headers: { cookie } })).status, 404);
});

test('lists that are not lists do not hide the entry, and no title shows a secret', async () => {
  const { entry } = store.put({ kind: 'session', title: 'Session', body: 'b', session_id: 's2', source: sessionSource('s2'),
    data: { journal: { decisiones: 'only one', commits: [null], ficheros_tocados: { path: 'a.js' }, tareas_cambiadas: null } } });
  const token = 'ghp_' + 'a1B2'.repeat(9);
  const lines = readFileSync(store.file, 'utf8').replace('"title":"Session"', `"title":"Session ${token}"`);
  writeFileSync(store.file, lines);
  rmSync(store.indexFile, { force: true });
  const { cookie } = await enter();
  const { status, body } = await get(`/entry/${entry.id}`, { headers: { cookie } });
  assert.equal(status, 200);
  assert.match(body, /only one[\s\S]*a\.js/);
  assert.ok(!body.includes(token));
});

test('it sees what a session saves while it is open, and writes nothing', async () => {
  store.put(note('first'));
  const { cookie } = await enter();
  const bytes = readFileSync(store.file);
  await get('/', { headers: { cookie } });
  await get('/?q=first', { headers: { cookie } });
  assert.deepEqual(readFileSync(store.file), bytes);
  openStore(repo, { env }).put(note('second'));
  assert.match((await get('/', { headers: { cookie } })).body, /Decision second/);
});

test('a memory that cannot be read gives an error page and not a crash', async () => {
  view = await startView(() => { throw new Error('C:\\secret\\path'); });
  const { pathname, search } = new URL(view.url);
  const cookie = (await get(pathname + search)).headers['set-cookie'][0].split(';')[0];
  const { status, body } = await get('/', { headers: { cookie } });
  assert.equal(status, 500);
  assert.doesNotMatch(body, /secret/);
});

test('it closes by itself without use', async () => {
  view = await startView(() => store, { idleMs: 50 });
  await view.closed;
  await assert.rejects(get('/'));
});

test('the command prints the link on stderr and takes no arguments', async () => {
  assert.notEqual((await run(['memory', 'view', 'extra'], { cwd: repo, env, stderr: { write() {} } })).exit, 0);
  const child = spawn(process.execPath, [CLI, 'memory', 'view', '--no-browser'], { cwd: repo, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    let text = '';
    for await (const part of child.stderr) { text += part; if (/without use/.test(text)) break; }
    view = { url: /http:\S+/.exec(text)[0], close() {}, closed: null };
    const { pathname, search } = new URL(view.url);
    assert.equal((await get(pathname + search)).status, 303);
  } finally { child.kill(); }
});
