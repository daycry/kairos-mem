// Sync of the local memory with Kairos, against the simulated server, with the formats from the
// Kairos code (remember {event}, event_status, delete events).
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startFakeKairos } from './helpers/fake-kairos.mjs';
import { openStore } from '../lib/store.mjs';
import { eventOf, keyOf, syncPass, uuid } from '../lib/memory/sync.mjs';
import { correct, forget, validate } from '../lib/memory/curation.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';
import { serverFor } from '../lib/memory/server.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');
const SCHEMA = JSON.parse(readFileSync(new URL('../vendor/kairos/session-summary.v1.schema.json', import.meta.url), 'utf8'));
let kairos, home, env, repo, store;

const accepted = () => ({ result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } });
const remembered = () => kairos.toolCalls().filter(call => call.body.params.name === 'remember').map(call => call.body.params.arguments.event);
const session = (sid, journal = {}) => store.put({ kind: 'session', title: 'Sesión sin iniciativa: 2 turno(s)', body: 'b', session_id: sid, source: sessionSource(sid),
  data: { journal: { fecha: '2026-12-17', runtime: 'claude', turnos: 2, decisiones: ['Decidimos A.'], pendientes: ['Queda B.'], ficheros_tocados: [{ path: 'app.js', change: 'M' }], ...journal } } }).entry;
const save = (id, extra = {}) => store.put({ kind: 'milestone', title: 'Hito', body: 'T-1 toca a.js', category: 'hito', source: { plugin: 'custom-agents', id },
  refs: [{ type: 'initiative', id: 'demo' }], relations: [{ predicate: 'toca', subject: 'T-1', object: 'a.js', evidence_quote: 'T-1 toca a.js' }], ...extra }).entry;
const server = () => serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } });
const pass = (options = {}) => syncPass(store, server(), options);

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-sync-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  spawnSync('git', ['-C', repo, 'init', '-q']);
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' }));
  store = openStore(repo, { env });
  kairos.reset();
  kairos.state.initialize = () => null;
  kairos.state.tool = accepted;
});

describe('events', () => {
  test('a session goes up as a summary with a valid session-summary.v1 and deterministic ids', async () => {
    const entry = session('s1');
    assert.equal((await pass()).sent, 1);
    const [event] = remembered();
    const key = keyOf(entry, 'my-project');
    assert.deepEqual([event.event_id, event.item_id, event.version], [uuid(`kairos:event:${key}`), uuid(`kairos:item:${key}`), 1]);
    assert.deepEqual([event.event_type, event.agent_id, event.session_id, event.project_id, event.generate], ['summary', 'claude', 's1', 'my-project', false]);
    assert.deepEqual(event.capture.mode, 'summary');
    assert.equal(event.payload.category, 'agent-session');
    assert.deepEqual(event.payload.tags, ['runtime:claude', 'capture:summary']);
    const structured = event.payload.structured;
    assert.deepEqual(Object.keys(structured).sort(), [...SCHEMA.required].sort());
    for (const field of SCHEMA.required.filter(name => name !== 'schema_version')) assert.ok(structured[field].length >= 1 && structured[field].length <= 4000, field);
    assert.equal(structured.next_steps, 'Queda B.');
    assert.equal(store.get(entry.id).sync.state, 'synced');
  });

  test('a saved entry uses the real agent session when the saver gave one, else memory:<plugin>', async () => {
    save('h1', { session_id: 'ses-real' }); save('h2');
    await pass();
    assert.deepEqual(remembered().map(event => event.session_id).sort(), ['memory:custom-agents', 'ses-real']);
  });

  test('a saved milestone carries category, tags from refs and facts quoting its content', async () => {
    save('h1');
    await pass();
    const [event] = remembered();
    assert.deepEqual([event.event_type, event.payload.category, event.payload.tags], ['note', 'hito', ['iniciativa:demo']]);
    assert.deepEqual(event.payload.facts, [{ subject: 'T-1', predicate: 'toca', object: 'a.js', evidence_quote: 'T-1 toca a.js' }]);
  });

  test('nothing twice; a later change goes up as the next version of the same item', async () => {
    const entry = session('s1');
    await pass();
    assert.equal((await pass()).sent, 0);
    validate(store, entry.id);
    await pass();
    const events = remembered();
    assert.equal(events.length, 2);
    assert.deepEqual([events[1].item_id, events[1].version], [events[0].item_id, 2]);
    assert.notEqual(events[1].event_id, events[0].event_id);
  });

  test('a correction or a new save of the same source goes up as the next version, not as a duplicate', async () => {
    const entry = save('h1', { body: 'T-1 toca a.js', relations: [] });
    await pass();
    correct(store, entry.id, { body: 'T-1 toca b.js' });
    await pass();
    save('h1', { body: 'T-1 toca c.js', relations: [] });
    await pass();
    const events = remembered();
    assert.deepEqual(events.map(event => event.version), [1, 2, 3]);
    assert.equal(new Set(events.map(event => event.item_id)).size, 1);
    assert.equal(new Set(events.map(event => event.event_id)).size, 3);
    assert.match(events[2].payload.content, /c\.js/);
  });

  test('a tool-level refusal (isError) is a rejection, never a success', async () => {
    const entry = save('h1');
    kairos.state.tool = () => ({ result: { content: [{ type: 'text', text: 'invalid event' }], isError: true } });
    const report = await pass();
    assert.deepEqual([report.sent, report.rejected, store.get(entry.id).sync.state], [0, 1, 'rejected']);
  });

  test('a duplicate answer is counted, not resent', async () => {
    kairos.state.tool = () => ({ result: { content: [], structuredContent: { receipt: { status: 'duplicate' } }, isError: false } });
    session('s1');
    assert.equal((await pass()).duplicates, 1);
  });
});

describe('failures', () => {
  test('a cut after sending is uncertain; event_status decides, and only the same event is resent', async () => {
    session('s1');
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    assert.equal((await pass()).uncertain, 1);
    const first = remembered()[0];
    kairos.reset();
    kairos.state.tool = name => name === 'event_status' ? { result: { content: [], structuredContent: { found: false, event_id: first.event_id }, isError: false } } : accepted();
    assert.equal((await pass()).sent, 1);
    assert.equal(remembered()[0].event_id, first.event_id);
  });

  test('an uncertain upload resends exactly the same event, even after a local change', async () => {
    const entry = save('h1', { body: 'T-1 toca a.js', relations: [] });
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    assert.equal((await pass()).uncertain, 1);
    const first = remembered()[0];
    correct(store, entry.id, { body: 'T-1 toca z.js' });
    kairos.reset();
    kairos.state.tool = name => name === 'event_status' ? { result: { content: [], structuredContent: { found: false, event_id: first.event_id }, isError: false } } : accepted();
    await pass();
    await pass();
    const [resent, next] = remembered();
    assert.deepEqual(resent, first);
    assert.deepEqual([next.version, next.item_id], [2, first.item_id]);  // the change follows as the next version
    assert.match(next.payload.content, /z\.js/);
  });

  test('a receipt found by event_status reconciles without sending again', async () => {
    session('s1');
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    await pass();
    kairos.reset();
    kairos.state.tool = name => name === 'event_status' ? { result: { content: [], structuredContent: { receipt: { status: 'accepted' }, jobs: [], complete: true }, isError: false } } : accepted();
    assert.equal((await pass()).reconciled, 1);
    assert.equal(remembered().length, 0);
  });

  test('a lost project (404) stays local, marked, and is not retried until asked', async () => {
    const entry = session('s1');
    kairos.state.tool = () => ({ status: 404, body: { error: { code: 'not_found' } } });
    assert.equal((await pass()).rejected, 1);
    assert.deepEqual([store.get(entry.id).sync.state, store.get(entry.id).sync.server_code], ['rejected', 'not_found']);
    kairos.reset();
    kairos.state.tool = accepted;
    assert.equal((await pass()).sent, 0);
  });

  test('a 429 with Retry-After makes the background sync wait until then', async () => {
    session('s1');
    kairos.state.tool = () => ({ status: 429, body: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '120' } });
    const report = await pass();
    assert.deepEqual([report.stopped.code, report.stopped.retry_after], ['transient', 120]);
    const { readSyncState } = await import('../lib/memory/sync.mjs');
    assert.ok(Date.parse(readSyncState(store).retry_until) > Date.now() + 100000);
  });

  test('a transient failure stops the pass and keeps the rest pending', async () => {
    session('s1'); session('s2');
    kairos.state.tool = () => ({ status: 503, body: {} });
    const report = await pass();
    assert.equal(report.stopped.code, 'transient');
    assert.equal(report.pending, 2);
  });

  test('capture off keeps sessions local and still uploads saved entries', async () => {
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project', capture: 'off' }));
    session('s1'); save('h1');
    await pass({ captureOn: false });
    assert.deepEqual(remembered().map(event => event.event_type), ['note']);
  });
});

describe('forgetting what was uploaded', () => {
  test('goes up as a delete of the same item, next version, without the text', async () => {
    const entry = save('h1', { body: 'texto que se olvida', relations: [] });
    await pass();
    const uploaded = remembered()[0];
    forget(store, entry.id);
    kairos.reset();
    await pass();
    const [deletion] = remembered();
    assert.deepEqual([deletion.event_type, deletion.item_id, deletion.version, deletion.payload.content], ['delete', uploaded.item_id, 2, '']);
    assert.equal(JSON.stringify(deletion).includes('texto que se olvida'), false);
    kairos.reset();
    await pass();
    assert.equal(remembered().length, 0);  // sent once
  });
});

describe('forgetting what changed after the upload', () => {
  test('a forget after a local change, or of an uncertain entry, still sends the delete', async () => {
    const changed = save('h1', { body: 'primera', relations: [] });
    const cut = save('h2', { body: 'segunda', relations: [] });
    await pass();
    kairos.reset();
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    correct(store, cut.id, { body: 'segunda corregida' });
    await pass();
    assert.equal(store.get(cut.id).sync.state, 'uncertain');
    correct(store, changed.id, { body: 'primera corregida' });
    forget(store, changed.id);
    forget(store, cut.id);
    kairos.reset();
    kairos.state.tool = accepted;
    await pass();
    const deletes = remembered().filter(event => event.event_type === 'delete');
    assert.equal(deletes.length, 2);
    assert.ok(deletes.every(event => event.payload.content === ''));
  });
});

describe('as commands', () => {
  const cli = async (args, extraEnv = {}) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, ...extraEnv } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    const [code] = await once(child, 'close');
    return { code, json: out ? JSON.parse(out) : undefined };
  };

  test('sync uploads; memory status shows the sync; without a session or binding it says why', async () => {
    session('s1');
    const ci = { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url };
    const before = await cli(['memory', 'status', '--json'], ci);
    assert.deepEqual([before.json.sync.enabled, before.json.sync.logged_in, before.json.sync.pending], [true, true, 1]);
    const synced = await cli(['sync', '--json'], ci);
    assert.deepEqual([synced.code, synced.json.sent], [0, 1]);
    assert.equal((await cli(['memory', 'status', '--json'], ci)).json.sync.pending, 0);
    assert.equal((await cli(['sync', '--json'])).code, 2);
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1 }));
    assert.equal((await cli(['sync', '--json'], ci)).code, 64);
    assert.equal((await cli(['memory', 'status', '--json'])).json.sync, null);
  });
});

describe('automatic sync', () => {
  const run = (args, extraEnv = {}) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: repo,
      KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url, ...extraEnv } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stdin.end('{"session_id":"s9","reason":"exit"}');
    return once(child, 'close').then(([code]) => ({ code, out }));
  };
  const waitFor = async (check, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (check()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };

  test('the SessionEnd hook starts a background sync that uploads, without waiting for it', async () => {
    session('s1');
    assert.equal((await run(['hook', '--runtime', 'claude', '--event', 'SessionEnd'])).code, 0);
    assert.ok(await waitFor(() => remembered().length >= 1), 'the background sync did not upload');
  });

  test('a background sync right after another one skips; KAIROS_MEM_NO_AUTOSYNC turns it off', async () => {
    session('s1');
    assert.deepEqual(JSON.parse((await run(['sync', '--background', '--json'])).out).sent, 1);
    assert.deepEqual(JSON.parse((await run(['sync', '--background', '--json'])).out), { skipped: 'recent' });
    kairos.reset();
    session('s2');
    await run(['hook', '--runtime', 'claude', '--event', 'SessionEnd'], { KAIROS_MEM_NO_AUTOSYNC: '1' });
    await new Promise(r => setTimeout(r, 1500));
    assert.equal(remembered().length, 0);
  });
});


test('T33 D1 corrections strip secrets and obsolete evidence', () => {
  const entry = save('private');
  const updated = correct(store, entry.id, { title: 'ok <private>hidden', body: 'clave=abcdefgh12' });
  assert.deepEqual([updated.title, updated.body, updated.relations], ['ok', '', []]);
  correct(store, entry.id, { title: 'clave=abcdefgh12', body: 'clave=abcdefgh12 <private>hidden</private>' });
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /hidden|abcdefgh12/);
});
test('T33 D2 metadata and nested data are sanitized on disk', () => {
  const secret = 'x<private>hidden</private>';
  save('meta', { area: secret, tags: [secret], files: [secret], category: secret, refs: [{ type: secret, id: secret }],
    relations: [{ predicate: 'toca', subject: secret, object: secret, evidence_quote: 'T-1' }], data: { nested: [secret, 'clave=abcdefgh12'] } });
  store.list();
  for (const file of [store.file, store.indexFile]) assert.doesNotMatch(readFileSync(file, 'utf8'), /hidden|abcdefgh12/);
});
test('T33 D3 forget during accepted upload', async () => {
  const entry = save('race');
  kairos.state.tool = () => { forget(store, entry.id); return accepted(); };
  assert.equal((await pass()).sent, 1);
  kairos.state.tool = accepted;
  assert.equal((await pass()).deleted, 1);
});
test('T33 D4 forget during delete', async () => {
  const a = save('a'), b = save('b');
  await pass();
  forget(store, a.id);
  kairos.state.tool = () => { forget(store, b.id); return accepted(); };
  await pass();
  kairos.state.tool = accepted;
  assert.equal((await pass()).deleted, 1);
});
test('T33 D5 rejected update retains remote version', async () => {
  const { retryRejected } = await import('../lib/memory/sync.mjs');
  const entry = save('retry');
  await pass();
  correct(store, entry.id, { title: 'new' });
  store.patch(entry.id, { sync: { ...store.get(entry.id).sync, state: 'rejected', http_status: 403 } });
  retryRejected(store);
  await pass();
  assert.equal(remembered()[1].version, 2);
});
test('T33 D6 runtime changes preserve session identity', async () => {
  const entry = session('runtime', { runtime: 'unknown' });
  await pass();
  session('runtime');
  await pass();
  assert.equal(remembered()[1].item_id, remembered()[0].item_id);
  assert.equal(store.get(entry.id).sync.key, keyOf(entry, 'my-project'));
});

test('T33 R4 forget during uncertain upload deletes the event that was sent', async () => {
  const entry = save('uncertain-race');
  kairos.state.tool = () => { forget(store, entry.id); return 'destroy'; };
  assert.equal((await pass()).uncertain, 1);
  const sent = remembered()[0];
  kairos.state.tool = accepted;
  assert.equal((await pass()).deleted, 1);
  const deletion = remembered().at(-1);
  assert.deepEqual([deletion.event_type, deletion.item_id, deletion.version], ['delete', sent.item_id, sent.version + 1]);
});

test('T33 R6 unreadable tombstones survive sync and are counted in status and doctor', async () => {
  const { providerStatus } = await import('../lib/memory/provider.mjs');
  const { doctor } = await import('../lib/doctor.mjs');
  const entry = save('repair');
  await pass();
  forget(store, entry.id);
  const path = join(store.dir, 'forgotten.jsonl');
  const broken = '{broken\r\n';
  writeFileSync(path, broken + readFileSync(path, 'utf8') + 'partial');
  assert.equal((await pass()).deleted, 1);
  assert.equal(readFileSync(path, 'utf8'), broken + 'partial');
  for (const report of [providerStatus(store, repo, env), await doctor(repo, { env })]) {
    assert.match(report.warnings.join(' '), /forgotten\.jsonl: 2 /);
  }
  const next = save('after-partial');
  await pass();
  forget(store, next.id);
  assert.equal((await pass()).deleted, 1);
  assert.equal(readFileSync(path, 'utf8'), broken + 'partial\n');
});
