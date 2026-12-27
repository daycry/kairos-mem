// How often each memory is given, named and opened, and its upload, against a server that follows
// the design of Kairos (docs/roadmap/2026-12-17-memory-learning/design.md, 4.7).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AUTH_ME, startFakeKairos } from './helpers/fake-kairos.mjs';
import { fetchAuthMe } from '../lib/authme.mjs';
import { run } from '../lib/cli.mjs';
import { sessionStartContext } from '../lib/journal/context.mjs';
import { runHook } from '../lib/hook.mjs';
import { forget } from '../lib/memory/curation.mjs';
import { serverFor } from '../lib/memory/server.mjs';
import { noteCited, noteInjected, noteOpened, uploadUsage, usageSummary } from '../lib/memory/usage.mjs';
import { applySetup, planSetup } from '../lib/setup.mjs';
import { openStore } from '../lib/store.mjs';
import { acquire } from '../lib/lockfile.mjs';

const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex'), DAY = 86400000;
const today = (at = 0) => new Date(Date.now() + at * DAY).toISOString().slice(0, 10);
let kairos, home, env, repo, store;

const withUsage = usage => () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, ...(usage ? { usage: true } : {}) } } } });
const link = () => { mkdirSync(join(repo, '.kairos'), { recursive: true }); writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' })); };
const rule = id => store.patch(store.put({ kind: 'decision', title: `Título sembrado ${id}`, body: `Cuerpo sembrado ${id}`, source: { plugin: 'plugin-sembrado', id } }).entry.id, { validation_status: 'validated' });
const command = (...args) => run([...args, '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
const sync = async () => (await command('sync')).stdout;
const syncOnly = async () => { kairos.state.authMe = withUsage(false); await sync(); kairos.state.authMe = withUsage(true); await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env }); };
const server = () => serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } });
const start = (id, source = 'startup') => sessionStartContext({ session_id: id, source }, { root: repo, env });
const answer = (id, text, extra = {}) => noteCited({ session_id: id, last_assistant_message: text, ...extra }, { root: repo, env });
const counts = () => { const { injected, cited, opened } = usageSummary(store); return [injected, cited, opened]; };
const onDisk = () => JSON.parse(readFileSync(join(store.dir, 'usage.json'), 'utf8'));
const inKairos = entry => kairos.usage.counts.get(`${store.get(entry.id).sync.item_id} ${today()}`);

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-usage-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  link();
  store = openStore(repo, { env });
  kairos.reset(); kairos.usage.receipts.clear(); kairos.usage.counts.clear();
  kairos.state.authMe = withUsage(true);
  kairos.state.usage = () => null;
  kairos.state.tool = () => ({ result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } });
});

test('what a session is given, names and opens is counted once, without its text', async () => {
  const [a, b] = [rule('a'), rule('b')];
  await start('sesion-secreta'); await start('sesion-secreta', 'compact');  // the context comes twice in one session
  assert.deepEqual(counts(), [2, 0, 0]);
  await start('s2');
  answer('s2', `Según ${a.id}, seguimos con frase-secreta. Otra vez ${a.id}; km_00000000000000000000000000 no existe y x${b.id} no es un id.`);
  answer('s2', `Y de nuevo ${a.id}.`);
  answer('s2', `Un subagente nombra ${b.id}.`, { agent_id: 'sub' });
  answer('s2', `<private>${b.id}</private>`);
  assert.deepEqual(counts(), [4, 1, 0]);
  await command('memory', 'show', a.id); await command('memory', 'show', a.id);
  assert.deepEqual(counts(), [4, 1, 1]);
  assert.equal(usageSummary(store).rate, 0.25);
  assert.equal(/secreta|sembrad|"s2"/.test(JSON.stringify(onDisk())), false);
});

test('the Stop hook counts, and with the capture off nothing is counted', async () => {
  const a = rule('a');
  const stop = async id => runHook(['--runtime', 'claude', '--event', 'Stop'], { env: { ...env, CLAUDE_PROJECT_DIR: repo },
    stdin: Object.assign((async function* () { yield Buffer.from(JSON.stringify({ session_id: id, last_assistant_message: `Uso ${a.id}` })); })(), { isTTY: false }) });
  await stop('s1');
  assert.deepEqual(counts(), [0, 1, 0]);
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project', capture: 'off' }));
  await stop('s2'); await start('s2'); await command('memory', 'show', a.id);
  assert.deepEqual(counts(), [0, 1, 0]);
});

test('without an account it counts here; after the login it goes up once, with ids, days and numbers only', async () => {
  const [a, b] = [rule('a'), rule('b')];
  await start('sesion-secreta');
  answer('sesion-secreta', `Uso ${a.id}`);
  await command('memory', 'show', b.id);
  assert.equal(kairos.requests.length, 0);
  await sync(); await sync();
  assert.equal(kairos.usageCalls().length, 1);
  const { body } = kairos.usageCalls()[0];
  assert.deepEqual(Object.keys(body), ['event_id', 'items']);
  for (const item of body.items) {
    assert.deepEqual(Object.keys(item), ['item_id', 'day', 'injected', 'cited']);
    assert.match(item.item_id, /^[0-9a-f-]{36}$/); assert.equal(item.day, today());
  }
  assert.equal(/km_|secreta|sembrad|plugin/.test(JSON.stringify(body)), false);
  assert.deepEqual([inKairos(a), inKairos(b)], [{ injected: 1, cited: 1, opened: 0 }, { injected: 1, cited: 0, opened: 0 }]);
  await start('s2'); await sync();
  assert.equal(inKairos(a).injected, 2);
  assert.deepEqual(counts(), [4, 1, 1]);  // what went up is still counted here
});

test('after a cut, the same batch goes again and Kairos counts it once', async () => {
  const a = rule('a');
  await start('s1');
  let cut = true;
  kairos.state.usage = body => { if (cut) { kairos.usage.receipts.add(body.event_id); return 'destroy'; } return null; };  // it arrived, but not its answer
  const report = await sync();
  assert.equal(report.stopped, null);  // the sync did not fail
  await start('s2');  // what comes later is not added to a batch that already went out
  cut = false;
  await sync();
  const [first, second, third] = kairos.usageCalls().map(call => call.body);
  assert.deepEqual(second, first);
  assert.notEqual(third.event_id, first.event_id);
  assert.equal(inKairos(a).injected, 1);
  assert.equal(onDisk().batch, null);
});

test('a Kairos that does not say that it takes the counts gets no call, and they stay here', async () => {
  kairos.state.authMe = withUsage(false);
  rule('a'); await start('s1');
  await sync(); await sync();
  assert.equal(kairos.usageCalls().length, 0);
  // Once by the first sync, which has no answer kept, and once for the counts, which ask again once a day.
  assert.equal(kairos.requests.filter(item => item.url === '/v1/auth/me').length, 2);
  assert.deepEqual(counts(), [1, 0, 0]);
  // It is updated: the next day it is known, and the counts go up.
  kairos.state.authMe = withUsage(true);
  await uploadUsage(store, server(), { now: () => Date.now() + DAY });
  assert.equal(kairos.usageCalls().length, 1);
});

test('a busy Kairos gets the same batch again; a refusal that will not change drops it', async () => {
  rule('a'); await start('s1');
  let busy = 1;
  kairos.state.usage = () => busy-- > 0 ? { status: 503, headers: { 'Retry-After': '1' }, body: { error: { code: 'store_busy' } } } : null;
  await sync();
  const bodies = kairos.usageCalls().map(call => call.body);
  assert.equal(bodies.length, 2); assert.deepEqual(bodies[0], bodies[1]);
  await start('s2');
  kairos.state.usage = () => ({ status: 429, headers: { 'Retry-After': '600' }, body: {} });
  await sync(); await sync();
  assert.equal(kairos.usageCalls().length, 3);  // it waits
  kairos.state.usage = () => ({ status: 422, body: { error: { code: 'invalid_request' } } });
  await uploadUsage(store, server(), { now: () => Date.now() + 700000 });
  assert.equal(kairos.usageCalls().length, 4);
  assert.deepEqual([onDisk().batch, usageSummary(store).dropped_batches], [null, 1]);
  kairos.state.usage = () => ({ status: 404, body: {} });
  await start('s3');
  await uploadUsage(store, server(), { now: () => Date.now() + 700000 });
  const kept = onDisk().batch;
  assert.ok(kept);  // a route that is not there: it waits until Kairos is asked again
  await uploadUsage(store, server(), { now: () => Date.now() + 700000 });
  assert.ok(kairos.usageCalls().length <= 6);
  assert.deepEqual(onDisk().batch, kept);
});

test('forget takes the counts away, also from the batch that waits', async () => {
  const [a, b] = [rule('a'), rule('b')];
  await start('s1');
  kairos.state.usage = () => 'destroy';
  await sync();
  const { event_id: event, items } = onDisk().batch;
  assert.equal(items.length, 2);
  forget(store, a.id);
  assert.equal(JSON.stringify(onDisk()).includes(a.id), false);
  assert.deepEqual([onDisk().batch.event_id, onDisk().batch.items.map(item => item.id)], [event, [b.id]]);
  forget(store, b.id);
  assert.equal(onDisk().batch, null);
  assert.deepEqual(counts(), [0, 0, 0]);
});

test('at most 200 memories in a batch and 100 of each, and nothing older than 30 days', async () => {
  store.ensure();
  const ids = Array.from({ length: 230 }, (_, index) => `km_${String(index).padStart(26, '0')}`);
  // Without `get`, which reads the file once for each entry: with thousands, the counts would be locked for seconds.
  const many = { dir: store.dir, index: () => new Map(ids.map(id => [id, id])), reader: () => id => ({ id, sync: { version: 1, item_id: `item-${Number(id.slice(3))}` } }) };
  noteInjected(many, 'old', [ids[0]], { now: Date.now() - 31 * DAY });
  noteInjected(many, 's', ids);
  const data = onDisk();
  data.days[today()][ids[1]][0] = 121;
  writeFileSync(join(store.dir, 'usage.json'), JSON.stringify(data));
  await uploadUsage(many, server());
  const batches = kairos.usageCalls().map(call => call.body.items);
  assert.deepEqual(batches.map(items => items.length), [200, 31]);
  assert.equal(kairos.usage.counts.get(`item-1 ${today()}`).injected, 121);
  assert.deepEqual([...new Set(batches.flat().map(item => item.day))], [today()]);
});

test('a file that cannot be read now is not taken as empty', async () => {
  const a = rule('a');
  await start('s1');
  kairos.state.usage = () => 'destroy';
  await sync();
  const before = onDisk(), real = fs.readFileSync, warnings = [];
  fs.readFileSync = (path, ...rest) => { if (String(path).endsWith('usage.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return real(path, ...rest); };
  syncBuiltinESMExports();
  try {
    noteOpened(store, a.id); answer('s1', `Uso ${a.id}`);
    forget(store, a.id, { warn: error => warnings.push(error.message) });
  } finally { fs.readFileSync = real; syncBuiltinESMExports(); }
  assert.deepEqual(onDisk(), before);
  assert.ok(before.batch);
  // The entry goes away all the same, and what is left of it is neither shown nor sent.
  assert.match(warnings.join(), /usage\.json cannot be changed now \(busy\)/);
  assert.equal(store.get(a.id), null);
  assert.deepEqual(counts(), [0, 0, 0]);
  kairos.state.usage = () => null;
  const sent = kairos.usageCalls().length;
  await uploadUsage(store, server());
  assert.equal(kairos.usageCalls().length, sent);
  assert.equal(JSON.stringify(onDisk()).includes(a.id), false);
});

test('with the counts locked nothing is written, and forget deletes the entry and says it', async () => {
  const a = rule('a');
  noteOpened(store, a.id);
  const before = onDisk(), release = acquire(join(store.dir, 'usage.lock'), { timeoutMs: 1000 });
  try {
    noteInjected(store, 's1', [a.id]);
    let stderr = '';
    const { stdout } = await run(['memory', 'forget', a.id, '--confirm', '--json'], { cwd: repo, env, stderr: { write: text => { stderr += text; } } });
    assert.equal(stdout.forgotten, true);
    assert.match(stderr, /no sus cuentas de uso.*usage\.json/);
  } finally { release(); }
  assert.deepEqual(onDisk(), before);
  assert.deepEqual([store.get(a.id), counts()], [null, [0, 0, 0]]);
});

test('only 413 and 422 drop a batch: a proxy or a server that fails is not Kairos refusing it', async () => {
  rule('a'); await start('s1');
  kairos.state.usage = () => 'destroy';
  await sync();
  const { batch } = onDisk();
  for (const status of [204, 302, 400, 401, 408, 409, 500, 502]) {
    kairos.state.usage = () => ({ status, headers: status === 302 ? { Location: '/login' } : {}, body: {} });
    await uploadUsage(store, server());
    assert.deepEqual(onDisk().batch, batch, String(status));
  }
  assert.equal(usageSummary(store).dropped_batches, undefined);
  kairos.state.usage = () => ({ status: 413, body: {} });
  await uploadUsage(store, server());
  assert.deepEqual([onDisk().batch, usageSummary(store).dropped_batches], [null, 1]);
});

test('what expired, or is no longer here, leaves the batch that waits; a wrong clock does not stop it', async () => {
  const [a, b, c] = [rule('a'), rule('b'), rule('c')];
  await start('s1');
  kairos.state.usage = () => 'destroy';
  await sync();
  const data = onDisk();
  data.batch.items.find(item => item.id === a.id).day = today(-31);
  data.retry_until = new Date(Date.now() + 25 * DAY).toISOString();
  store.withLock(() => store.forget(b.id));  // without the command, which would have taken it away
  writeFileSync(join(store.dir, 'usage.json'), JSON.stringify(data));
  kairos.state.usage = () => null;
  await uploadUsage(store, server());
  const last = kairos.usageCalls().at(-1).body;
  assert.deepEqual([last.event_id, last.items.map(item => item.item_id)], [data.batch.event_id, [store.get(c.id).sync.item_id]]);
});

test('forget between two attempts takes the memory out of the second one', async () => {
  const [a, b] = [rule('a'), rule('b')];
  await start('s1'); await syncOnly();
  let first = true;
  kairos.state.usage = () => { if (!first) return null; first = false; forget(store, a.id); return { status: 503, headers: { 'Retry-After': '1' }, body: { error: { code: 'store_busy' } } }; };
  await uploadUsage(store, server(), { pause: async () => {} });
  const [one, two] = kairos.usageCalls().map(call => call.body);
  assert.deepEqual([one.items.length, two.items.length, one.event_id === two.event_id], [2, 1, true]);
  assert.equal(two.items[0].item_id, store.get(b.id).sync.item_id);
});

test('the same session counts again the next day', () => {
  const a = rule('a');
  noteInjected(store, 's1', [a.id], { now: Date.now() - DAY });
  noteInjected(store, 's1', [a.id]); noteInjected(store, 's1', [a.id]);
  assert.deepEqual(counts(), [2, 0, 0]);
});

test('doctor counts 30 days with today, as Kairos does', () => {
  const a = rule('a');
  noteInjected(store, 's1', [a.id], { now: Date.now() - 30 * DAY });
  noteInjected(store, 's1', [a.id], { now: Date.now() - 29 * DAY });
  assert.deepEqual(counts(), [1, 0, 0]);
  assert.ok(onDisk().days[today(-30)]);  // it can still go up
});

test('nothing goes up with the capture off, or when the sync stopped', async () => {
  rule('a'); await start('s1'); await syncOnly();  // its counts could go up
  rule('b');
  kairos.state.tool = () => ({ status: 401, body: {} });
  const stopped = JSON.parse(JSON.stringify(await sync()));
  assert.ok(stopped.stopped ?? stopped.error);
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project', capture: 'off' }));
  kairos.state.tool = () => ({ result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } });
  await sync();
  assert.equal(kairos.usageCalls().length, 0);
});

test('doctor says the rate, and that named is a minimum', async () => {
  const a = rule('a');
  const doctor = async (...args) => (await run(['doctor', ...args], { cwd: repo, env })).text;
  noteOpened(store, a.id);
  assert.match(String(await doctor()), /uso: aún sin medir, 1 abierta/);
  noteInjected(store, 's1', [a.id]); noteInjected(store, 's2', [a.id]); answer('s1', a.id);
  assert.match(String(await doctor()), /uso en 30 días: 2 entregada\(s\), 1 nombrada\(s\) en una respuesta \(50 %\), 1 abierta\(s\)\. Lo nombrado es un mínimo/);
});

test('a file changed by hand never reaches the prototype of the objects', async () => {
  const other = join(home, 'other');
  mkdirSync(join(other, '.git'), { recursive: true });
  const local = openStore(other, { env });
  local.put({ kind: 'note', title: 't', body: 'b', source: { plugin: 'p', id: 'x' } });
  writeFileSync(join(local.dir, 'usage.json'), `{"days":{"${today()}":{"__proto__":[1,1,1,0,0]}},"sessions":{"__proto__":{"day":"${today()}","injected":[],"cited":[]}}}`);
  applySetup(planSetup(other, { url: kairos.url, project: 'other', join: true }, { env }), { env });
  assert.equal(Object.prototype[0], undefined);
});

test('a damaged file starts again, and setup --join brings the counts', async () => {
  const a = rule('a');
  writeFileSync(join(store.dir, 'usage.json'), '{"days": {"2026-1');
  noteOpened(store, a.id);
  assert.deepEqual(counts(), [0, 0, 1]);
  const other = join(home, 'other');
  mkdirSync(join(other, '.git'), { recursive: true });
  const local = openStore(other, { env });
  const entry = local.put({ kind: 'note', title: 't', body: 'b', source: { plugin: 'p', id: 'x' } }).entry;
  noteInjected(local, 's', [entry.id]);
  applySetup(planSetup(other, { url: kairos.url, project: 'other', join: true }, { env }), { env });
  const joined = openStore(other, { env });
  assert.equal(usageSummary(joined).injected, 1);
  noteInjected(joined, 's', [entry.id]);  // the same session goes on in the new store
  assert.equal(usageSummary(joined).injected, 1);
  assert.equal(existsSync(join(local.dir, 'usage.json')), false);
});

test('setup --join that cannot change the counts says it, and repeating it does not count twice', () => {
  const other = join(home, 'other');
  mkdirSync(join(other, '.git'), { recursive: true });
  const local = openStore(other, { env });
  const entry = local.put({ kind: 'note', title: 't', body: 'b', source: { plugin: 'p', id: 'x' } }).entry;
  noteInjected(local, 's', [entry.id]);
  mkdirSync(join(other, '.kairos'));
  writeFileSync(join(other, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'other' }));
  const target = openStore(other, { env }), again = () => applySetup(planSetup(other, { join: true }, { env }), { env });
  target.ensure();
  const release = acquire(join(target.dir, 'usage.lock'), { timeoutMs: 1000 });
  try { assert.throws(again, error => error.code === 'transient'); } finally { release(); }
  // The entries first: a sync of another copy would remove the counts of what is not there yet.
  assert.ok(target.get(entry.id));
  assert.ok(local.get(entry.id));
  writeFileSync(join(target.dir, 'usage.json'), readFileSync(join(local.dir, 'usage.json')));  // cut after the counts
  again();
  assert.equal(usageSummary(target).injected, 1);
});
