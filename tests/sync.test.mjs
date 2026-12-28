// Sync of the local memory with Kairos, against the simulated server, with the formats from the
// Kairos code (remember {event}, event_status, delete events).
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AUTH_ME, observationReply, startFakeKairos, toolError } from './helpers/fake-kairos.mjs';
import { fetchAuthMe } from '../lib/authme.mjs';
import { run } from '../lib/cli.mjs';
import { memoryContext } from '../lib/memory/context.mjs';
import { search } from '../lib/memory/search.mjs';
import { openStore } from '../lib/store.mjs';
import { eventOf, keyOf, pendingEntries, retryRejected, syncPass, syncStatus, uuid } from '../lib/memory/sync.mjs';
import { correct, forget, validate } from '../lib/memory/curation.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';
import { selectEntries } from '../lib/journal/select.mjs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { serverFor } from '../lib/memory/server.mjs';
import { fetcherWith } from '../lib/connect.mjs';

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
  kairos.state.authMe = () => ({ status: 200, body: AUTH_ME });
  kairos.state.initialize = () => null;
  kairos.state.tool = accepted;
});

describe('remember refusals', () => {
  const command = async (...args) => (await run([...args, '--json'], { cwd: repo,
    env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } })).stdout;

  test('scrubs the literal session credential before clipping a refusal', async () => {
    const token = 'opaque.+value-123';
    const entry = save('echo');
    const connection = serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: token, KAIROS_MEM_RESOURCE: kairos.url } });
    kairos.state.tool = () => toolError(`echo ${token} ${'x'.repeat(170)} ${token}`);
    const report = await syncPass(store, connection);
    const status = await command('memory', 'status');
    assert.equal(store.get(entry.id).sync.reason, `echo [REDACTED] ${'x'.repeat(170)} [REDACTED]`);
    assert.ok(!JSON.stringify([report, status]).includes(token));
    assert.ok(!readFileSync(join(store.dir, 'sync-state.json'), 'utf8').includes(token));
  });

  test('a validated entry goes up with its evidence, also one that an earlier version could not send', async () => {
    const [fresh, sent, refused] = ['fresh', 'sent', 'refused'].map(id => save(id));
    const key = keyOf(sent, 'my-project');
    store.patch(sent.id, { sync: { state: 'synced', key, item_id: uuid('x'), version: 1, event_id: uuid(`kairos:event:${key}`), hash: sent.hash, validation: 'observed' } });
    for (const { id } of [fresh, sent, refused]) validate(store, id);
    store.patch(refused.id, { sync: { state: 'rejected', server_code: 'evidence_required', reason: 'Validation requires evidence', http_status: null } });
    const report = await pass();
    assert.deepEqual([report.sent, report.rejected, report.pending], [3, 0, 0]);
    for (const { payload } of remembered()) assert.deepEqual([payload.validation_status, payload.evidence], ['validated', ['Marked as validated in kairos-mem']]);
    assert.deepEqual(remembered().map(event => event.version).sort(), [1, 1, 2]);
    assert.equal(store.get(refused.id).sync.reason, undefined);
    assert.equal((await pass()).sent, 0);
    validate(store, fresh.id, 'observed');
    await pass();
    assert.deepEqual([remembered().at(-1).payload.validation_status, remembered().at(-1).payload.evidence], ['observed', undefined]);
  });

  test('without the permission to validate it is refused once, and doctor says why', async () => {
    validate(store, save('no').id);
    kairos.state.tool = () => toolError('Operation not permitted: this key does not have the "validate" permission', { error: { code: 'forbidden' } });
    assert.equal((await pass()).rejected, 1);
    const calls = remembered().length;
    for (let i = 0; i < 2; i++) assert.deepEqual([(await pass()).rejected, remembered().length], [0, calls]);
    assert.match((await command('doctor')).warnings.join(' '), /does not have the "validate" permission.*--retry-rejected/);
    kairos.state.tool = accepted;
    assert.equal((await command('sync', '--retry-rejected')).sent, 1);
  });

  test('redacts before clipping, explains permanent refusals and clears them on retry', async () => {
    const entry = save('bad');
    kairos.state.tool = () => toolError('invalid clave=Secret1234 ' + 'extra '.repeat(50), { error: { code: 'invalid_event' } });
    const report = await command('sync');
    const { reason, server_code, rejected_at } = store.get(entry.id).sync;
    assert.match(reason, /^invalid clave=\[REDACTED\]/);
    assert.equal(reason.length, 200);
    assert.equal(server_code, 'invalid_event');
    assert.deepEqual(report.rejections, [{ id: entry.id, reason, server_code, count: 1 }]);
    assert.doesNotMatch(readFileSync(join(store.dir, 'sync-state.json'), 'utf8'), /Secret1234/);
    assert.equal((await pass()).rejected, 0);
    const status = await command('memory', 'status');
    assert.equal(status.sync.rejected, 1);
    assert.deepEqual(status.sync.last_rejection, { reason, server_code, at: rejected_at });
    assert.ok(Number.isFinite(Date.parse(rejected_at)));
    const warning = status.warnings.find(w => w.includes(reason));
    assert.match(warning, /kairos-mem sync --retry-rejected/);
    assert.ok((await command('doctor')).warnings.includes(warning));
    kairos.state.tool = accepted;
    const retry = await command('sync', '--retry-rejected');
    assert.deepEqual([retry.retried_rejected, retry.sent], [1, 1]);
    assert.equal(store.get(entry.id).sync.reason, undefined);
    assert.equal((await command('memory', 'status')).sync.last_rejection, null);
  });

  test('limits groups to five while counting later matches', async () => {
    for (let i = 0; i < 7; i++) save(String(i));
    let n = 0;
    kairos.state.tool = () => toolError('reason ' + (n++ % 6), { code: 'bad' });
    const report = await pass();
    assert.equal(report.rejected, 7);
    assert.equal(report.rejections.length, 5);
    assert.deepEqual(report.rejections.map(r => r.count), [2, 1, 1, 1, 1]);
    assert.equal(report.rejections[0].server_code, 'bad');
  });

  test('a structured tool refusal keeps the delete queued and supersedes a stale capture warning', async () => {
    const entry = save('remove');
    await pass();
    forget(store, entry.id);
    kairos.state.tool = () => toolError();
    await pass();
    assert.match((await command('doctor')).warnings.join(' '), /Capture is disabled/);
    kairos.state.tool = () => toolError('invalid delete', { code: 'invalid_delete' });
    assert.equal((await pass()).rejections[0].server_code, 'invalid_delete');
    assert.doesNotMatch((await command('doctor')).warnings.join(' '), /Capture is disabled/);
    kairos.state.tool = accepted;
    assert.equal((await pass()).deleted, 1);
  });

  test('legacy rejections still offer a retry without inventing a timestamp', async () => {
    const entry = save('legacy');
    store.patch(entry.id, { sync: { state: 'rejected', server_code: 'tool_error', http_status: null } });
    const status = await command('memory', 'status');
    assert.deepEqual(status.sync.last_rejection, { reason: 'tool_error', server_code: 'tool_error', at: null });
    assert.match(status.warnings.join(' '), /1 entrada.*--retry-rejected/);
  });

  test('forgetting the only unsent entry hides and then clears disabled capture', async () => {
    const marker = () => JSON.parse(readFileSync(join(store.dir, 'sync-state.json'), 'utf8')).capture_disabled;
    const entry = save('unsent');
    kairos.state.tool = () => toolError();
    await pass();
    assert.ok(marker());
    forget(store, entry.id);
    const before = await command('memory', 'status');
    kairos.state.tool = accepted;
    await pass();
    const after = await command('memory', 'status');
    assert.equal(marker(), undefined);
    for (const status of [before, after]) {
      assert.deepEqual([status.sync.pending, status.sync.last_rejection], [0, null]);
      assert.doesNotMatch(status.warnings.join(' '), /activa la captura/i);
    }
  });

  for (const first of ['note', 'session']) test('disabled capture probes once per pass, starting with ' + first, async () => {
    const entries = first === 'note' ? [save('a'), session('b'), save('c')] : [session('a'), save('b'), session('c')];
    kairos.state.tool = () => toolError();
    for (let i = 1; i <= 2; i++) {
      const report = await pass();
      assert.deepEqual([report.pending, report.rejected, remembered().length], [3, 0, i]);
      assert.match(report.rejections[0].reason, /Capture is disabled/);
      assert.ok(entries.every(e => store.get(e.id).sync.state === 'pending'));
      const status = await command('memory', 'status');
      assert.deepEqual([status.sync.pending, status.sync.rejected], [3, 0]);
      assert.equal(status.sync.last_rejection.server_code, 'capture_disabled');
      assert.ok(Number.isFinite(Date.parse(status.sync.last_rejection.at)));
      const warning = status.warnings.find(w => w.includes('Capture is disabled'));
      assert.match(warning, /activa la captura del proyecto en Kairos/i);
      assert.ok((await command('doctor')).warnings.includes(warning));
    }
    kairos.state.tool = accepted;
    assert.equal((await pass()).sent, 3);
    const status = await command('memory', 'status');
    assert.deepEqual([status.sync.pending, status.sync.last_rejection], [0, null]);
    assert.doesNotMatch(status.warnings.join(' '), /Capture is disabled/);
  });
});

describe('a session that cannot write', () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const loggedIn = async scope => {
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    const { writeToken } = await import('../lib/tokens.mjs');
    writeToken({ resource: kairos.url, token: TOKEN, expires_at: '2099-01-01T00:00:00Z', scope });
    return serverFor(repo, { env });
  };
  const grant = projects => { kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, projects } } }); };
  const refuse = text => { kairos.state.tool = name => name === 'remember' ? toolError(`Error executing tool remember: ${text}`) : accepted(); };

  test('read only: nothing is sent, the entries and the deletes wait, and they go up after a login that can write', async () => {
    const gone = save('gone');
    await pass();
    forget(store, gone.id);
    const entry = save('a');
    kairos.reset();
    const report = await syncPass(store, await loggedIn('read'));
    assert.deepEqual([report.sent, report.rejected, report.pending, report.stopped.code, remembered()], [0, 0, 1, 'insufficient_scope', []]);
    assert.equal(store.get(entry.id).sync?.state === 'rejected', false);
    const after = await syncPass(store, await loggedIn('read write'));
    assert.deepEqual([after.sent, after.deleted, after.pending, after.stopped], [1, 1, 0, null]);
    // With nothing to upload there is nothing to say.
    assert.equal((await syncPass(store, await loggedIn('read'))).stopped, null);
  });

  for (const [name, projects, text] of [['the project was not shared with it', { other: { permissions: ['read', 'write'] } }, 'Resource not found'],
    ['its user can only read there', { 'my-project': { permissions: ['read'] } }, 'Operation not permitted'], ['it reaches no project', {}, 'Resource not found']]) {
    test(`${name}: one refusal is enough, and the entries wait`, async () => {
      const entries = [save('a'), save('b')];
      refuse(text); grant(projects);
      const own = await loggedIn('read write'), report = await syncPass(store, own);
      assert.deepEqual([report.rejected, report.pending, report.stopped.code, remembered().length], [0, 2, 'insufficient_scope', 1]);
      assert.equal(entries.some(entry => store.get(entry.id).sync?.state === 'rejected'), false);
      kairos.state.tool = accepted;
      assert.equal((await syncPass(store, own)).sent, 2);
    });
  }

  test('a refusal of one entry by a session that can write is still a rejection, asked once in each pass', async () => {
    save('a'); save('b');
    refuse('Bad content');
    const report = await syncPass(store, await loggedIn('read write'));
    assert.deepEqual([report.rejected, report.pending, report.stopped], [2, 0, null]);
    assert.equal(kairos.requests.filter(request => request.url === '/v1/auth/me').length, 1);
  });

  test('while the server cannot say whether it can write, the entries and the deletes wait', async () => {
    const gone = save('gone');
    await pass();
    forget(store, gone.id);
    save('a');
    kairos.state.authMe = () => ({ status: 503, body: {} });
    for (const answer of [toolError('Error executing tool remember: Resource not found'), { status: 404, body: {} }]) {
      kairos.state.tool = () => answer;
      const report = await syncPass(store, await loggedIn('read write'));
      assert.deepEqual([report.rejected, report.deleted, report.pending, report.stopped.code], [0, 0, 1, 'transient']);
    }
    kairos.state.tool = accepted;
    const after = await syncPass(store, await loggedIn('read write'));
    assert.deepEqual([after.sent, after.deleted], [1, 1]);
  });

  test('a delete refused because the session lost the project waits too', async () => {
    const gone = save('gone');
    await pass();
    forget(store, gone.id);
    grant({});
    kairos.state.tool = () => ({ status: 404, body: {} });
    const report = await syncPass(store, await loggedIn('read write'));
    assert.deepEqual([report.rejected, report.deleted, report.stopped.code], [0, 0, 'insufficient_scope']);
    const doctor = await run(['doctor', '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
    assert.match(doctor.stdout.warnings.join('\n'), /insufficient_scope.*dale escritura en este proyecto/);
    kairos.state.tool = accepted;
    assert.equal((await syncPass(store, await loggedIn('read write'))).deleted, 1);
  });

  test('admin includes writing: one bad entry does not stop the others', async () => {
    save('bad'); save('b'); save('c');
    grant({ 'my-project': { permissions: ['admin'] } });
    kairos.state.tool = (name, args) => args.event?.payload.source.uri.endsWith('/bad') ? toolError('Error executing tool remember: Bad content') : accepted();
    const report = await syncPass(store, await loggedIn('read write'));
    assert.deepEqual([report.rejected, report.sent, report.pending, report.stopped], [1, 2, 0, null]);
  });

  test('a key without write in a project that gives it: the entries wait', async () => {
    save('a'); save('b');
    refuse('Operation not permitted');
    kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, key: { ...AUTH_ME.key, kind: 'ci', scopes: ['read'] } } });
    const report = await syncPass(store, server());
    assert.deepEqual([report.rejected, report.pending, report.stopped.code], [0, 2, 'insufficient_scope']);
  });

  test('a 403 for the scope still brings the changes of the portal', async () => {
    kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, observation_state: true } } } });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const old = save('old');
    await pass();
    save('new');
    kairos.state.tool = (name, args) => name === 'remember' ? { status: 403, body: {}, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } }
      : observationReply(args, () => ({ state: 'live', version: 1, deleted: false, superseded_by: null, validation_status: 'validated', updated_at: '2026-12-23T10:00:00Z' }));
    const report = await pass();
    assert.deepEqual([report.pending, report.stopped.code, store.get(old.id).validation_status], [1, 'insufficient_scope', 'validated']);
  });

  test('what it could not upload anyway is not counted: sessions with the capture off', async () => {
    session('s1');
    const report = await syncPass(store, await loggedIn('read'), { captureOn: false });
    assert.deepEqual([report.pending, report.stopped], [0, null]);
  });

  test('nothing is known when the server does not say it: a rejection, as before', async () => {
    save('a');
    refuse('Resource not found');
    for (const answer of [{ status: 404, body: {} }, { status: 200, body: { key: { kind: 'legacy' } } }]) {
      kairos.state.authMe = () => answer;
      assert.equal((await syncPass(store, server())).rejected, 1);
      const { retryRejected } = await import('../lib/memory/sync.mjs');
      retryRejected(store);
    }
  });

  test('a search in Kairos without the read permission says so, instead of finding nothing', async () => {
    save('a');
    const own = await loggedIn('write');
    await assert.rejects(search(store, { query: 'T-1', scope: 'server' }, { server: own }), error => error.code === 'insufficient_scope' && /read permission/.test(error.message));
    const all = await search(store, { query: 'T-1', scope: 'all' }, { server: own });
    assert.deepEqual([all.items.length, all.partial, all.server], [1, true, 'insufficient_scope']);
    assert.deepEqual(kairos.toolCalls(), []);
    // A key, whose scopes are not known here: what Kairos answers.
    kairos.state.tool = () => toolError('Error executing tool search: Operation not permitted');
    await assert.rejects(search(store, { query: 'T-1', scope: 'server' }, { server: server() }), error => error.code === 'rejected' && /Operation not permitted/.test(error.message));
    // Whatever the shape of the credential, the message never shows it.
    const opaque = 'opaque.+value-123', key = serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: opaque, KAIROS_MEM_RESOURCE: kairos.url } });
    for (const answer of [toolError(`bad token ${opaque}`), { rpcError: { code: -32000, message: `bad token ${opaque}` } }]) {
      kairos.state.tool = () => answer;
      await assert.rejects(search(store, { query: 'T-1', scope: 'server' }, { server: key }), error => /bad token/.test(error.message) && !error.message.includes(opaque));
    }
  });
});

describe('the same source from two computers', () => {
  const remote = { state: 'live', version: 1, deleted: false, superseded_by: null, validation_status: 'observed', updated_at: '2026-12-23T10:00:00Z' };
  // The version 1 of this source is of the other computer.
  const occupied = () => { kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, () => remote, { items: args.ids.map(id => ({ id, title: 'De otro equipo', content: 'Texto del otro equipo' })) })
    : args.event?.version === 1 ? toolError('Error executing tool remember: Conflicting event or version') : accepted(); };
  const capable = { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, observation_state: true } } };
  const contested = async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const entry = save('shared');
    occupied();
    const report = await pass();
    assert.deepEqual([report.rejected, report.pending, report.state.conflicts, store.get(entry.id).sync.conflict?.remote_version], [0, 0, 1, 1]);
    return entry;
  };

  test('is a conflict: keep-local goes up as the next version', async () => {
    const entry = await contested();
    assert.deepEqual([(await pass()).sent, store.get(entry.id).body], [0, 'T-1 toca a.js']);
    kairos.requests.length = 0;
    assert.equal((await pass({ resolution: { id: entry.id, choice: 'keep-local' } })).sent, 1);
    assert.deepEqual([remembered().map(event => event.version), store.get(entry.id).sync.state], [[2], 'synced']);
  });

  test('take-remote brings the other text and sends nothing', async () => {
    const entry = await contested();
    kairos.requests.length = 0;
    await pass({ resolution: { id: entry.id, choice: 'take-remote' } });
    const { body, sync } = store.get(entry.id);
    assert.deepEqual([body, sync.state, sync.conflict, remembered()], ['Texto del otro equipo', 'synced', undefined, []]);
    assert.equal((await pass()).sent, 0);
  });

  test('forgetting it here does not delete the one of the other computer', async () => {
    forget(store, (await contested()).id);
    kairos.requests.length = 0;
    assert.equal((await pass()).deleted, 0);
    assert.deepEqual(remembered(), []);
  });

  test('the refusal as a JSON-RPC error is the same conflict', async () => {
    const tool = kairos.state.tool;
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    save('shared');
    occupied();
    const { tool: answer } = kairos.state;
    kairos.state.tool = (name, args) => args.event?.version === 1 ? { rpcError: { code: -32000, message: 'Conflicting event or version' } } : answer(name, args);
    const report = await pass();
    assert.deepEqual([report.rejected, report.state.conflicts], [0, 1]);
    kairos.state.tool = tool;
  });

  test('the same text in both is adopted without asking', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const entry = save('shared');
    occupied();
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => name === 'get_observations'
      ? observationReply(args, () => ({ ...remote, version: 3 }), { items: args.include_content ? args.ids.map(id => ({ id, title: 'Hito', content: 'T-1 toca a.js' })) : [] }) : tool(name, args);
    const report = await pass();
    const { sync } = store.get(entry.id);
    assert.deepEqual([report.rejected, report.pending, report.state.conflicts, sync.state, sync.version], [0, 0, 0, 'synced', 3]);
    assert.equal((await pass()).sent, 0);
  });

  test('a field of the state that brings back the credential is not stored', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const entry = save('shared');
    occupied();
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, () => ({ ...remote, version: 3, updated_at: TOKEN }), { items: args.ids.map(id => ({ id, title: 'Otro', content: 'Otro texto' })) }) : tool(name, args);
    await pass();
    assert.equal(store.get(entry.id).sync.conflict.remote_updated_at, '[REDACTED]');
    assert.equal(readFileSync(join(store.dir, 'entries.jsonl'), 'utf8').includes(TOKEN), false);
  });

  for (const [name, other] of [['another text', { content: 'Otro texto' }], ['another title', { title: 'Otro' }], ['another validation', { local: 'validated' }]]) {
    test(`${name}: a conflict, never adopted`, async () => {
      kairos.state.authMe = () => ({ status: 200, body: capable });
      await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
      const entry = save('shared');
      if (other.local) store.patch(entry.id, { validation_status: other.local });
      occupied();
      const { tool } = kairos.state;
      kairos.state.tool = (name, args) => name === 'get_observations'
        ? observationReply(args, () => remote, { items: args.ids.map(id => ({ id, title: 'Hito', content: 'T-1 toca a.js', ...other })) }) : tool(name, args);
      assert.equal((await pass()).state.conflicts, 1);
      assert.ok(store.get(entry.id).sync.conflict);
      // With nothing else to upload, a session that can only read has nothing to say.
      const own = server(), report = await syncPass(store, { ...own, outOfScope: () => Object.assign(new Error('read only'), { code: 'insufficient_scope' }) });
      assert.deepEqual([report.pending, report.stopped], [0, null]);
    });
  }

  test('the same texts are adopted also when they do not fit in one answer', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const body = 'T-1 toca a.js ' + 'texto '.repeat(500).trim(), entries = Array.from({ length: 12 }, (_, i) => save(`shared-${i}`, { body }));
    occupied();
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => name === 'get_observations'
      ? observationReply(args, () => remote, { items: args.ids.map(id => ({ id, title: 'Hito', content: body })), maxBytes: 20000 }) : tool(name, args);
    const report = await pass();
    assert.deepEqual([report.state.conflicts, report.pending, entries.filter(entry => store.get(entry.id).sync.state === 'synced').length], [0, 0, 12]);
  });

  test('a second version that was cut, when the other computer uploaded its own: a conflict over the version 1', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const entry = save('shared');
    kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, () => remote) : accepted();
    await pass();
    correct(store, entry.id, { body: 'T-1 toca b.js' });
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => name === 'remember' ? 'destroy' : tool(name, args);
    assert.equal((await pass()).uncertain, 1);
    kairos.state.tool = (name, args) => name === 'remember' ? toolError('Error executing tool remember: Conflicting event or version')
      : name === 'get_observations' ? observationReply(args, () => ({ ...remote, version: 2 })) : accepted();
    await pass();
    const { sync, body } = store.get(entry.id);
    assert.deepEqual([sync.version, sync.conflict?.remote_version, body], [1, 2, 'T-1 toca b.js']);
  });

  test('a first upload that was cut does not adopt the entry of the other computer', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const entry = save('shared');
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    assert.equal((await pass()).uncertain, 1);
    // Kairos gives the receipt of that event id, which is the one of the other computer.
    occupied();
    const report = await pass();
    assert.deepEqual([report.reconciled, report.state.conflicts, store.get(entry.id).sync.conflict?.remote_version], [0, 1, 1]);
    forget(store, entry.id);
    kairos.requests.length = 0;
    await pass();
    assert.deepEqual(remembered(), []);
  });

  test('while Kairos does not show the other one, it is pending and doctor says what to do', async () => {
    kairos.state.authMe = () => ({ status: 200, body: capable });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    save('shared');
    occupied();
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, () => null) : tool(name, args);
    const report = await pass();
    assert.deepEqual([report.pending, report.rejected, report.state.conflicts], [1, 0, 0]);
    const doctor = await run(['doctor', '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
    assert.match(doctor.stdout.warnings.join('\n'), /ya usa su source/);
  });

  test('a Kairos that does not give the state of the entries: a rejection, as before', async () => {
    save('shared');
    occupied();
    assert.equal((await pass()).rejected, 1);
  });
});

describe('portal curation', () => {
  const calls = () => kairos.toolCalls().filter(c => c.body.params.name === 'get_observations').map(c => c.body.params.arguments);
  const command = (...args) => run([...args, '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
  const live = { state: 'live', version: 1, validation_status: 'observed', deleted: false, superseded_by: null, updated_at: '2026-12-20T12:00:00Z' };
  const item = entry => store.get(entry.id).sync.item_id;
  async function enable(lookup, permissions = ['read', 'write'], scopes = AUTH_ME.key.scopes) {
    kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, key: { ...AUTH_ME.key, scopes }, capabilities: { ...AUTH_ME.capabilities,
      projects: { 'my-project': { permissions } },
      features: { ...AUTH_ME.capabilities.features, observation_state: true } } } });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, lookup) : accepted();
    kairos.reset();
  }

  test('no capability means uploads only and an informational diagnosis', async () => {
    save('legacy');
    assert.equal((await pass()).state, 'unsupported');
    assert.deepEqual(calls(), []);
    assert.ok((await command('doctor')).stdout.info.some(line => /T-108/.test(line)));
    assert.equal((await command('memory', 'status')).stdout.sync.state_supported, null);
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    assert.equal((await command('memory', 'status')).stdout.sync.state_supported, false);
  });

  test('validation, correction and inaccessible items', async () => {
    const a = save('a'), b = save('b'), c = save('c');
    correct(store, b.id, { body: 'corregido' });
    await pass();
    const before = store.get(c.id);
    await enable(id => id === item(c) ? null : { ...live, version: 2, validation_status: id === item(a) ? 'validated' : 'observed' });
    assert.deepEqual((await pass()).state, { checked: 3, updated: 2, unknown: 1, omitted: 0, conflicts: 0 });
    assert.equal(store.get(a.id).validation_status, 'validated');
    assert.equal(store.get(b.id).validation_status, 'corrected');
    assert.deepEqual(store.get(c.id), before);
    assert.deepEqual(pendingEntries(store), []);
    assert.equal((await pass()).state.updated, 0);
    assert.equal(remembered().length, 0);
  });

  test('supersession maps local ids and preserves external references', async () => {
    const a = save('a'), b = save('b'), c = save('c');
    await pass();
    await enable(id => id === item(c) ? live : { ...live, state: 'superseded', superseded_by: id === item(a) ? item(c) : uuid('external') });
    await pass();
    assert.equal(store.get(a.id).superseded_by, c.id);
    assert.equal(store.get(b.id).superseded_by, null);
    assert.equal(store.get(b.id).sync.remote_superseded_by, uuid('external'));
    assert.deepEqual(pendingEntries(store), []);
  });

  test('deleted entries remain inspectable but disappear from search and context', async () => {
    const a = save('a');
    validate(store, a.id, 'validated');
    const history = session('history', { iniciativa: 'demo', regla_iniciativa: 'vigente' });
    await pass();
    assert.equal(memoryContext(store).items.length, 2);
    await enable(() => ({ ...live, state: 'deleted', deleted: true, validation_status: null }));
    await pass();
    assert.equal(store.get(a.id).sync.remote_deleted, true);
    assert.deepEqual(memoryContext(store).items, []);
    assert.equal(memoryContext(store, { initiative: 'demo' }).text, '');
    assert.equal(selectEntries(store).entries[0]?.entry, history.id);
    for (const selector of [{ entry: history.id }, { sessionId: 'history' }])
      assert.equal(selectEntries(store, selector).entries[0]?.entry, history.id);
    assert.deepEqual((await search(store, { query: 'Hito' })).items, []);
    const [hit] = (await command('memory', 'search', 'Hito', '--include-superseded')).stdout.items;
    assert.deepEqual([hit.id, hit.remote_deleted], [a.id, true]);
    assert.deepEqual(pendingEntries(store), []);
  });

  // The trash of Kairos 0.12.0: withdrawn is the version N+1, and recovered the N+2.
  const gone = { ...live, state: 'deleted', version: 2, deleted: true, validation_status: null };
  const shown = async () => (await search(store, { query: 'Hito' })).items.map(hit => hit.id);

  test('what is recovered in Kairos comes back here as it was, and nothing goes up', async () => {
    const a = save('a');
    session('history');
    validate(store, a.id, 'validated');
    await pass();
    await enable(() => gone);
    await pass();
    assert.deepEqual([await shown(), memoryContext(store).items], [[], []]);
    kairos.reset();
    await enable(() => ({ ...live, version: 3, validation_status: 'validated' }));
    assert.equal((await pass()).state.updated, 2);
    const { sync, ...entry } = store.get(a.id);
    assert.deepEqual([sync.state, sync.version, 'remote_deleted' in sync], ['synced', 3, false]);
    assert.deepEqual([entry.title, entry.body, entry.validation_status], [a.title, a.body, 'validated']);
    assert.deepEqual(await shown(), [a.id]);
    assert.equal(memoryContext(store).items.length, 2);
    assert.equal((await pass()).state.updated, 0);
    assert.deepEqual([pendingEntries(store), remembered()], [[], []]);
  });

  test('only live brings it back: unknown, another state, an error or a cut change nothing', async () => {
    const a = save('a');
    await pass();
    await enable(() => gone);
    await pass();
    const before = store.get(a.id);
    await enable(() => null);
    await pass();
    assert.deepEqual(store.get(a.id), before);
    await enable(() => ({ ...live, version: 1 }));  // an answer from before the deletion
    await pass();
    assert.deepEqual(store.get(a.id), before);
    for (const answer of [toolError('no'), { status: 503, body: {} }, { status: 403, body: {} }, 'destroy']) {
      kairos.state.tool = () => answer;
      await pass();
      assert.deepEqual(store.get(a.id), before);
    }
    await enable(() => ({ ...live, state: 'superseded', version: 3, superseded_by: uuid('external') }));
    await pass();
    assert.deepEqual(await shown(), []);
  });

  test('what was forgotten here does not come back, although it is recovered in Kairos', async () => {
    const a = save('a');
    await pass();
    const id = item(a);
    forget(store, a.id);
    await enable(() => ({ ...live, version: 3 }));
    await pass();
    await pass();
    assert.equal(remembered().filter(event => event.event_type === 'delete').length, 1);
    assert.deepEqual([store.stats().entries, await shown()], [0, []]);
    assert.ok(!calls().some(call => call.ids.includes(id)));
  });

  test('changed here and recovered there: a conflict, to decide as any other', async () => {
    const a = save('a'), b = save('b');
    await pass();
    await enable(() => gone);
    await pass();
    for (const entry of [a, b]) correct(store, entry.id, { body: `corregido ${entry.id}` });
    await enable(id => id === item(a) ? { ...live, version: 3 } : gone);
    assert.equal((await pass()).state.conflicts, 2);
    assert.deepEqual([a, b].map(entry => store.get(entry.id).sync.conflict.kind), ['live', 'deleted']);
    assert.deepEqual(await shown(), [a.id]);  // the one that is there again can be seen while the user decides
    await enable(() => ({ ...live, version: 3 }));
    await pass();
    assert.equal(store.get(b.id).sync.conflict.kind, 'live');
    assert.equal(remembered().length, 0);
    await pass({ resolution: { id: a.id, choice: 'keep-local' } });
    const [event] = remembered();
    assert.deepEqual([event.version, event.payload.content], [4, `corregido ${a.id}`]);
    assert.equal(store.get(a.id).sync.state, 'synced');
  });

  test('archived in Kairos: hidden here, found with the option, and back when it is unarchived', async () => {
    const a = save('a'), history = session('history');
    validate(store, a.id, 'validated');
    await pass();
    const before = store.get(a.id), state = { ...live, validation_status: 'validated' };
    await enable(() => ({ ...state, archived: true }));
    await pass();
    assert.deepEqual([await shown(), memoryContext(store).items], [[], []]);
    const [hit] = (await command('memory', 'search', 'Hito', '--include-superseded')).stdout.items;
    assert.deepEqual([hit.id, hit.archived, 'remote_deleted' in hit], [a.id, true, false]);
    assert.equal(selectEntries(store).entries[0]?.entry, history.id);
    assert.equal((await pass()).state.updated, 0);
    // It is not an edit: a change of here goes up, and Kairos keeps the new version archived.
    correct(store, a.id, { body: 'corregido' });
    validate(store, a.id, 'validated');
    kairos.reset();
    const report = await pass();
    assert.deepEqual([report.sent, report.state.conflicts], [1, 0]);
    assert.deepEqual([store.get(a.id).sync.remote_archived, await shown()], [true, []]);
    await enable(() => ({ ...state, version: 2 }));
    await pass();
    const { sync, ...entry } = store.get(a.id);
    assert.deepEqual([entry.body, entry.validation_status, sync.remote_archived], ['corregido', before.validation_status, undefined]);
    assert.deepEqual(await shown(), [a.id]);
    assert.deepEqual(pendingEntries(store), []);
  });

  test('an archived one stays hidden while its upload is cut, and follows Kairos after another one replaced it there', async () => {
    const a = save('a');
    await pass();
    await enable(() => ({ ...live, archived: true }));
    await pass();
    correct(store, a.id, { body: 'corregido' });
    const tool = kairos.state.tool;
    kairos.state.tool = (name, args) => name === 'remember' ? 'destroy' : tool(name, args);
    for (let at = 0; at < 2; at++) {
      await pass();
      assert.deepEqual([store.get(a.id).sync.state, await shown()], ['uncertain', []]);
    }
    kairos.state.tool = tool;
    await pass();
    assert.deepEqual([store.get(a.id).sync.state, await shown()], ['synced', []]);
    const replaced = { state: 'superseded', version: 2, superseded_by: '632240c9-7726-4476-821f-b8196f4ad4b7' };
    await enable(() => ({ ...live, ...replaced, archived: true }));
    await pass();
    assert.deepEqual(await shown(), []);
    await enable(() => ({ ...live, ...replaced }));
    await pass();
    assert.deepEqual(await shown(), [a.id]);
  });

  test('write-only project disables checks and parks edits', async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    save('new');
    await enable(() => live, ['write']);
    assert.equal(server().observationState, false);
    assert.equal((await pass()).sent, 1);
    assert.deepEqual(calls(), []);
    assert.equal((await command('memory', 'status')).stdout.sync.state_supported, false);
  });

  for (const status of [403, 503]) test('failed preflight still sends new items ' + status, async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    const fresh = save('new');
    await enable(() => live);
    kairos.state.tool = name => name === 'remember' ? accepted() : { status, body: {} };
    const report = await pass();
    assert.equal(report.sent, 1);
    assert.equal(remembered()[0].item_id, item(fresh));
    assert.equal(calls().length, 1);
    if (status === 403) assert.deepEqual([report.state, report.stopped], ['unsupported', null]);
    else assert.equal(report.stopped.code, 'transient');
  });

  test('write-only key parks edits across three passes and doctor explains why', async () => {
    await enable(() => live, undefined, ['write']);
    const a = save('a');
    assert.equal((await pass()).sent, 1);
    validate(store, a.id);
    for (let i = 0; i < 3; i++) assert.equal((await pass()).pending, 1);
    assert.deepEqual(calls(), []);
    assert.equal(remembered().length, 1);
    assert.equal((await command('memory', 'status')).stdout.sync.state_reason, 'read_rejected');
    assert.match((await command('doctor')).stdout.warnings.join(' '), /permiso de lectura.*token.*login.*read.*ediciones/);
    await enable(() => live, undefined, []);
    assert.equal((await pass()).sent, 1);
  });

  const rejection = () => JSON.parse(readFileSync(join(store.dir, 'sync-state.json'), 'utf8')).state_check_rejected;
  async function rejectedEdit() {
    const a = save('a');
    await pass();
    validate(store, a.id);
    await enable(() => live);
    kairos.state.tool = () => ({ status: 403, body: {} });
    await pass();
    assert.equal(rejection().http_status, 403);
    return a;
  }

  test('a real 403 overrides cached read access until a successful check', async () => {
    await rejectedEdit();
    await pass({ max: 0 });
    const status = (await command('memory', 'status')).stdout.sync;
    assert.deepEqual([status.state_supported, status.state_reason], [false, 'read_rejected']);
    const diagnosis = (await command('doctor', '--online')).stdout;
    assert.equal(diagnosis.sync.state_supported, false);
    assert.match(diagnosis.warnings.join(' '), /permiso de lectura.*login.*read/);
    await enable(() => live);
    assert.equal((await pass()).sent, 1);
    assert.equal(rejection(), undefined);
    assert.equal((await command('memory', 'status')).stdout.sync.state_supported, true);
  });

  test('forget after a 403 clears the rejection without another observation lookup', async () => {
    const a = await rejectedEdit();
    forget(store, a.id);
    await enable(() => live);
    await pass();
    assert.deepEqual(calls(), []);
    assert.equal(rejection(), undefined);
    assert.equal((await command('memory', 'status')).stdout.sync.state_reason, undefined);
  });

  test('only a newer read grant clears a 403 with checks still pending', async () => {
    await rejectedEdit();
    const at = Date.parse(rejection().at);
    for (const [permissions, scopes, remains] of [
      [['write'], ['read'], true],
      [['read'], ['write'], true],
      [['read'], [], false],
    ]) {
      await enable(() => live, permissions, scopes);
      await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env, now: () => new Date(at + 1000) });
      await pass({ max: 0 });
      assert.equal(Boolean(rejection()), remains);
    }
    assert.deepEqual(calls(), []);
  });

  test('a server without observation_state takes precedence over an old 403', async () => {
    await rejectedEdit();
    kairos.state.authMe = () => ({ status: 200, body: AUTH_ME });
    await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
    const status = (await command('memory', 'status')).stdout.sync;
    assert.deepEqual([status.state_supported, status.state_reason], [false, undefined]);
    assert.doesNotMatch((await command('doctor')).stdout.warnings.join(' '), /permiso de lectura/);
  });

  test('forgetting every checked entry prunes the checks even with an empty sweep', async () => {
    await enable(() => live);
    const entries = Array.from({ length: 5 }, (_, i) => save(String(i)));
    assert.equal((await pass()).state.checked, 5);
    const ids = () => Object.keys(JSON.parse(readFileSync(join(store.dir, 'state-checks.json'), 'utf8'))).sort();
    assert.deepEqual(ids(), entries.map(item).sort());
    for (const entry of entries) forget(store, entry.id);
    assert.equal((await pass()).deleted, 5);
    assert.deepEqual(ids(), []);
  });

  test('forget during a check removes only the forgotten stamp', async () => {
    const a = save('a'), b = save('b');
    await enable(() => live);
    await pass();
    const tool = kairos.state.tool;
    kairos.state.tool = (name, args) => {
      forget(store, a.id);
      return tool(name, args);
    };
    await pass();
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(store.dir, 'state-checks.json'), 'utf8'))), [item(b)]);
  });

  test('stale states cannot roll back validation or reuse an event version', async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    await pass();
    const before = store.get(a.id);
    await enable(() => live);
    await pass();
    assert.deepEqual(store.get(a.id), before);
    validate(store, a.id, 'unverified');
    await pass();
    assert.deepEqual(remembered(), []);
    await enable(() => ({ ...live, version: 2, validation_status: 'validated' }));
    await pass();
    assert.equal(remembered()[0].version, 3);
  });

  test('legacy omission proves read access but keeps an edit pending with a diagnosis', async () => {
    const a = await rejectedEdit();
    kairos.state.tool = (_, args) => observationReply(args, () => live, { legacy: true, maxBytes: 1 });
    const report = await pass();
    assert.equal(rejection(), undefined);
    assert.deepEqual([report.sent, report.pending, report.state.omitted], [0, 1, 1]);
    assert.equal(pendingEntries(store)[0].id, a.id);
    for (const result of [await command('memory', 'status'), await command('doctor')]) {
      assert.deepEqual([result.stdout.sync.pending, result.stdout.sync.omitted], [1, 1]);
      assert.match(result.stdout.warnings.join(' '), /Kairos no puede devolver su estado.*T-108 fix3.*portal/);
    }
    await enable(() => live);
    assert.equal((await pass()).sent, 1);
    assert.equal((await command('doctor')).stdout.sync.omitted, 0);
  });

  test('fix3 defaults to content and preserves states and trust metadata when oversized', () => {
    const items = [{ id: 'a', content: 'remote' }];
    const reply = (args, maxBytes) => observationReply({ ids: ['a'], ...args }, () => live, { items, maxBytes }).result.structuredContent;
    const full = reply({});
    assert.deepEqual(full.items, items);
    assert.equal(full.states, undefined);
    const routine = reply({ include_state: true, include_content: false });
    assert.deepEqual(routine.items, []);
    assert.deepEqual(routine.states, [{ id: 'a', ...live }]);
    const omitted = reply({ include_state: true }, 1);
    assert.equal(omitted.structured_omitted, true);
    assert.equal(omitted.items, undefined);
    assert.deepEqual(omitted.states, routine.states);
    assert.equal(omitted.untrusted, true);
    assert.ok(omitted.warning && omitted.warning === full.warning);
  });

  test('fix3 applies states even when items are omitted', async () => {
    const a = save('a');
    await pass();
    await enable(() => live);
    kairos.state.tool = (_, args) => observationReply(args, () => ({ ...live, version: 2, validation_status: 'validated' }), { maxBytes: 1 });
    const report = await pass();
    assert.deepEqual([report.state.updated, report.state.omitted], [1, 0]);
    assert.equal(store.get(a.id).validation_status, 'validated');
  });

  test('structured_omitted rotates a single oversized id without touching the entry', async () => {
    save('a'); save('b');
    await pass();
    const bytes = readFileSync(store.file);
    await enable(() => live);
    const oversized = item(store.list()[0]);
    kairos.state.tool = (_, args) => observationReply(args, () => live, {
      legacy: true, items: args.ids.includes(oversized) ? [{ id: oversized, content: 'x'.repeat(2000) }] : [], maxBytes: 1000 });
    const report = await pass({ max: 1 });
    assert.equal(report.stopped, null);
    assert.deepEqual(report.state, { checked: 1, updated: 0, unknown: 0, omitted: 1, conflicts: 0 });
    assert.ok(JSON.parse(readFileSync(join(store.dir, 'state-checks.json')))[oversized].at);
    assert.equal((await pass({ max: 1 })).state.omitted, 0);
    assert.notEqual(calls()[0].ids[0], calls()[1].ids[0]);
    assert.deepEqual(readFileSync(store.file), bytes);
  });

  test('every entry whose text only fits alone gets its turn', async () => {
    const all = Array.from({ length: 30 }, (_, at) => save(`c${at}`));
    await pass();
    for (const { id } of all) store.patch(id, { sync: { ...store.get(id).sync, remote_secret: 'changed' } });
    const read = new Set();
    await enable(() => live);
    kairos.state.tool = (_, args) => {
      if (args.include_content && args.ids.length === 1) read.add(args.ids[0]);
      return observationReply(args, () => live, { legacy: true, items: args.include_content ? args.ids.map(id => ({ id, title: 'x', content: 'x'.repeat(2000) })) : [], maxBytes: 3000 });
    };
    for (let at = 0; at < 5; at++) await pass();
    assert.equal(read.size, 30);
  });

  test('unknown and unchanged checks rotate without appending any bytes', async () => {
    save('a'); save('b');
    await pass();
    const bytes = readFileSync(store.file);
    await enable(() => null);
    await pass({ max: 1 });
    await pass({ max: 1 });
    assert.notEqual(calls()[0].ids[0], calls()[1].ids[0]);
    await enable(() => live);
    await pass();
    assert.deepEqual(readFileSync(store.file), bytes);
  });

  test('unchanged checks leave the JSONL untouched', async () => {
    save('a');
    await pass();
    const size = fs.statSync(store.file).size;
    await enable(() => live);
    await pass();
    assert.equal(fs.statSync(store.file).size, size);
  });

  test('pending retries with an item id check the portal before writing', async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    store.patch(a.id, { sync: { ...store.get(a.id).sync, state: 'pending' } });
    await enable(() => ({ ...live, version: 4 }));
    assert.equal((await pass()).state.conflicts, 1);
    assert.deepEqual(remembered(), []);
  });

  for (const mode of ['live', 'missing', 'deleted', 'unknown', 'offline', 'omitted']) test('resolve content ' + mode, async () => {
    const a = save('a');
    await pass();
    correct(store, a.id, { body: 'local' });
    await enable(() => ({ ...live, version: 2 }));
    await pass();
    const before = store.get(a.id);
    kairos.state.tool = (_, args) => {
      if (mode === 'offline') return { status: 503, body: {} };
      return observationReply(args, () => ({ ...live, version: 2, state: ['missing', 'omitted'].includes(mode) ? 'live' : mode }), {
        maxBytes: mode === 'omitted' ? 1 : Infinity,
        items: mode === 'missing' ? [] : [{ id: item(a), title: ' Portal ', content: 'remote<private>secret</private>' }] });
    };
    const result = await command('memory', 'sync', '--resolve', a.id, 'take-remote');
    assert.equal(result.exit, mode === 'live' ? 0 : mode === 'offline' ? 5 : 64, JSON.stringify(result.stdout));
    assert.deepEqual(calls().map(c => [c.ids, c.include_state, c.include_content]), [[[item(a)], true, false], [[item(a)], true, true]]);
    if (mode === 'omitted') {
      assert.equal(result.stdout.error.code, 'usage');
      assert.match(result.stdout.error.message, /too large.*keep-local.*portal/);
    }
    const after = store.get(a.id);
    if (mode !== 'live') return assert.deepEqual(after, before);
    assert.equal(calls().length, 2);
    assert.equal(after.title, 'Portal');
    assert.match(after.body, /^remote/);
    assert.doesNotMatch(after.body, /secret/);
    assert.equal(after.hash, after.sync.hash);
    assert.equal(store.put(after).replaced, false);
  });

  test('search schemas advertise optional deletion fields', () => {
    const schema = name => JSON.parse(readFileSync(new URL('../contracts/memory/v1/' + name + '.schema.json', import.meta.url)));
    assert.equal(schema('search.input').properties.include_superseded?.type, 'boolean');
    assert.equal(schema('search').properties.items.items.properties.remote_deleted?.type, 'boolean');
  });

  test('an edit waits for read access and then uploads if the portal has not changed', async () => {
    const a = save('edit');
    await pass();
    correct(store, a.id, { body: 'corregido' });
    const before = store.get(a.id);
    let remote = null;
    await enable(() => remote);
    assert.equal((await pass()).state.unknown, 1);
    const status = (await command('memory', 'status')).stdout.sync;
    assert.deepEqual([status.pending, status.unknown], [0, 1]);
    assert.ok((await command('doctor')).stdout.warnings.some(w => /unknown.*read/.test(w)));
    assert.deepEqual(store.get(a.id), before);
    assert.deepEqual(remembered(), []);
    remote = live;
    assert.equal((await pass()).sent, 1);
    assert.equal(remembered()[0].version, 2);
    assert.equal((await command('memory', 'status')).stdout.sync.unknown, 0);
    assert.deepEqual(pendingEntries(store), []);
  });

  test('an edit while the batch is in flight conflicts even at the same remote version', async () => {
    const a = save('race');
    await pass();
    await enable(() => {
      correct(store, a.id, { body: 'edición local' });
      return { ...live, validation_status: 'validated' };
    });
    assert.equal((await pass()).state.conflicts, 1);
    assert.equal(store.get(a.id).body, 'edición local');
    assert.deepEqual(remembered(), []);
  });

  for (const state of ['live', 'deleted', 'superseded']) test('keep-local survives a 503 for ' + state, async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    await enable(() => ({ ...live, version: 4, validation_status: 'unverified', state,
      deleted: state === 'deleted', superseded_by: state === 'superseded' ? uuid('other') : null }));
    assert.equal((await pass()).state.conflicts, 1);
    const tool = kairos.state.tool;
    kairos.state.tool = (name, args) => name === 'remember' ? { status: 503, body: {} } : tool(name, args);
    assert.equal((await pass({ resolution: { id: a.id, choice: 'keep-local' } })).stopped.code, 'transient');
    kairos.state.tool = tool;
    const retry = await pass();
    assert.deepEqual([retry.sent, retry.state.conflicts], [1, 0]);
    assert.deepEqual(remembered().map(e => [e.version, e.payload.validation_status]), [[5, 'validated'], [5, 'validated']]);
  });

  for (const choice of ['keep-local', 'take-remote']) test('protects conflicting edits until ' + choice, async () => {
    const a = save('a');
    await pass();
    validate(store, a.id, 'validated');
    await enable(() => ({ ...live, version: 4, validation_status: 'unverified' }));
    const { title, body: content } = store.get(a.id);
    kairos.state.tool = (name, args) => name === 'get_observations' ? observationReply(args, () => ({ ...live, version: 4, validation_status: 'unverified' }), { items: args.include_content ? [{ id: item(a), title, content }] : [] }) : accepted();
    assert.equal((await pass()).state.conflicts, 1);
    assert.deepEqual(store.get(a.id).sync.conflict, { remote_version: 4, remote_updated_at: live.updated_at, kind: 'live' });
    await pass();
    assert.deepEqual(remembered(), []);
    assert.deepEqual(pendingEntries(store), []);
    const status = (await command('memory', 'status')).stdout.sync;
    assert.deepEqual([status.conflicts, status.state_supported], [1, true]);
    assert.ok((await command('doctor')).stdout.warnings.some(w => w.includes('memory sync --resolve')));
    const result = await command('memory', 'sync', '--resolve', a.id, choice);
    assert.equal(result.exit, 0, JSON.stringify(result.stdout));
    assert.equal(store.get(a.id).sync.conflict, undefined);
    assert.deepEqual(remembered().map(e => e.version), choice === 'keep-local' ? [5] : []);
    assert.equal(store.get(a.id).validation_status, choice === 'keep-local' ? 'validated' : 'unverified');
    assert.deepEqual(pendingEntries(store), []);
  });

  function seedBatch(size) {
    const seed = save('batch');
    store.withLock(() => {
      for (let i = 0; i < size; i++) {
        const id = i ? 'batch-' + i : seed.id;
        store.append({ ...seed, id, source: { ...seed.source, id }, sync: { state: 'synced', key: id, item_id: uuid(id), version: 1, event_id: uuid(`kairos:event:${id}`), hash: seed.hash, validation: seed.validation_status } });
      }
    });
  }

  test('legacy omissions share 16 reads across edits and sweep and rotate deferred ids', async () => {
    await enable(() => live);
    seedBatch(100);
    validate(store, store.list()[0].id);
    kairos.state.tool = (_, args) => observationReply(args, () => live, { legacy: true, maxBytes: 1 });
    const report = await pass();
    assert.equal(calls().length, 16);
    assert.deepEqual([report.state.omitted, report.pending], [100, 1]);
    const isolated = new Set(calls().filter(c => c.ids.length === 1).flatMap(c => c.ids));
    const checks = JSON.parse(readFileSync(join(store.dir, 'state-checks.json'), 'utf8'));
    const deferred = calls()[1].ids.filter(id => !isolated.has(id));
    assert.ok(deferred.length > 0);
    for (const id of deferred) assert.ok(checks[id]?.at, `missing deferred stamp for ${id}`);
    kairos.reset();
    await pass();
    assert.equal(calls().length, 16);
    assert.ok(!isolated.has(calls()[1].ids[0]));
  });

  test('legacy omissions count only isolated ids as checked and include deferred ids in omitted', async () => {
    await enable(() => live);
    seedBatch(100);
    kairos.state.tool = (_, args) => observationReply(args, () => live, { legacy: true, maxBytes: 1 });
    const { state } = await pass();
    const isolated = new Set(calls().filter(c => c.ids.length === 1).flatMap(c => c.ids));
    const deferred = calls()[0].ids.filter(id => !isolated.has(id));
    assert.ok(state.checked < 100);
    assert.equal(state.checked, isolated.size);
    assert.equal(state.omitted, deferred.length + isolated.size);
  });

  test('legacy keep-local cannot overwrite an omitted conflict', async () => {
    const a = save('a');
    await pass();
    validate(store, a.id);
    await enable(() => ({ ...live, version: 2 }));
    await pass();
    const before = store.get(a.id);
    kairos.state.tool = (_, args) => observationReply(args, () => live, { legacy: true, maxBytes: 1 });
    await assert.rejects(pass({ resolution: { id: a.id, choice: 'keep-local' } }), /structured_omitted/);
    assert.deepEqual(store.get(a.id), before);
    assert.deepEqual(remembered(), []);
  });

  test('structured_omitted splits 100 ids until every state fits', async () => {
    await enable(() => live);
    seedBatch(100);
    kairos.state.tool = (_, args) => observationReply(args, () => ({ ...live, version: 2 }), {
      legacy: true, items: args.ids.map(id => ({ id, content: 'x'.repeat(1000) })), maxBytes: 40000 });
    const report = await pass({ max: 100 });
    assert.equal(report.stopped, null);
    assert.deepEqual(report.state, { checked: 100, updated: 100, unknown: 0, omitted: 0, conflicts: 0 });
    assert.deepEqual(calls().map(c => c.ids.length), [100, 50, 25, 25, 50, 25, 25]);
    assert.deepEqual(calls().filter(c => c.ids.length === 25).flatMap(c => c.ids), calls()[0].ids);
  });

  test('checks oldest first in bounded batches and retains progress on a transient failure', async () => {
    await enable(() => live);
    seedBatch(250);
    const initial = await pass();
    assert.equal(initial.stopped, null);
    assert.equal(initial.state.checked, 200);
    assert.deepEqual(calls().map(c => c.ids.length), [100, 100]);
    assert.ok(calls().every(c => c.include_state && c.include_content === false && c.project_id === 'my-project'));
    const first = new Set(calls().flatMap(c => c.ids));
    kairos.reset();
    assert.equal((await pass({ max: 125 })).state.checked, 125);
    assert.deepEqual(calls().map(c => c.ids.length), [100, 25]);
    assert.ok(calls()[0].ids.slice(0, 50).every(id => !first.has(id)));
    kairos.reset();
    const fresh = save('fresh');
    kairos.state.tool = (name, args) => name === 'remember' ? accepted() : calls().length === 2
      ? { status: 503, body: {} } : observationReply(args, () => live);
    const report = await pass();
    assert.equal(report.stopped.code, 'transient');
    assert.deepEqual([report.sent, report.state.checked, calls().length], [1, 100, 2]);
    assert.equal(store.get(fresh.id).sync.state, 'synced');
  });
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

  test('a receipt found by event_status is confirmed with the very same event', async () => {
    session('s1');
    kairos.state.tool = name => name === 'remember' ? 'destroy' : accepted();
    await pass();
    const [first] = remembered();
    kairos.reset();
    kairos.state.tool = name => name === 'event_status' ? { result: { content: [], structuredContent: { receipt: { status: 'accepted' }, jobs: [], complete: true }, isError: false } } : accepted();
    // The very same event again: Kairos accepts it only if what it has is this one.
    assert.equal((await pass()).reconciled, 1);
    assert.deepEqual(remembered(), [first]);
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
test('forget retries a busy rewrite, and never leaves the old index', () => {
  const entry = save('busy', { title: 'Título olvidado' });
  const { renameSync, rmSync } = fs;
  const codes = ['EPERM', 'EBUSY', 'EACCES'];
  try {
    fs.renameSync = (from, to) => {
      if (to === store.file && codes.length === 3) throw Object.assign(new Error('busy'), { code: codes.shift() });
      if (to === store.indexFile) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return renameSync(from, to);
    };
    fs.rmSync = (path, options) => {
      if (path === store.indexFile && codes.length) throw Object.assign(new Error('busy'), { code: codes.shift() });
      return rmSync(path, options);
    };
    syncBuiltinESMExports();
    assert.equal(forget(store, entry.id), true);
    assert.deepEqual(codes, []);
    assert.equal(fs.existsSync(store.indexFile), false);
  } finally {
    Object.assign(fs, { renameSync, rmSync });
    syncBuiltinESMExports();
  }
});
test('T33 D3 forget during accepted upload', async () => {
  const entry = save('race');
  let failure;
  kairos.state.tool = () => {
    try { assert.ok(!store.holding); forget(store, entry.id); }
    catch (error) { failure = error; throw error; }
    return accepted();
  };
  const report = await pass();
  if (failure) assert.fail(failure.stack ?? failure.message);
  assert.equal(report.sent, 1, JSON.stringify(report));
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

describe('one pass', () => {
  const methods = () => kairos.requests.map(item => item.body?.method);
  const count = (list, value) => list.filter(item => item === value).length;

  test('opens one MCP session for all its calls', async () => {
    for (const id of ['a', 'b', 'c']) save(id);
    assert.equal((await pass()).sent, 3);
    assert.deepEqual([count(methods(), 'initialize'), count(methods(), 'tools/call')], [1, 3]);
  });

  test('opens another one when the server has forgotten it, and sends the same event', async () => {
    for (const id of ['a', 'b']) save(id);
    let calls = 0;
    kairos.state.tool = () => ++calls === 2 ? { status: 404, body: { error: { code: 'session_not_found' } } } : accepted();
    const report = await pass();
    assert.deepEqual([report.sent, report.rejected], [2, 0]);
    assert.equal(count(methods(), 'initialize'), 2);
    assert.deepEqual(remembered()[1], remembered()[2]);
  });

  test('a project that answers 404 is a refusal, not a session to open again and again', async () => {
    save('a');
    kairos.state.tool = () => ({ status: 404, body: { error: { code: 'not_found' } } });
    save('b');
    assert.equal((await pass()).rejected, 2);
    assert.deepEqual([count(methods(), 'initialize'), count(methods(), 'tools/call')], [1, 2]);
  });

  test('capture disabled as a JSON-RPC error keeps the entries pending', async () => {
    for (const id of ['a', 'b']) save(id);
    kairos.state.tool = () => ({ rpcError: { code: -32000, message: 'Capture is disabled for this project' } });
    const report = await pass();
    assert.deepEqual([report.rejected, report.pending], [0, 2]);
    kairos.state.tool = accepted;
    assert.equal((await pass()).sent, 2);
    forget(store, store.list()[0].id);
    kairos.state.tool = () => ({ rpcError: { code: -32000, message: 'Capture is disabled for this project' } });
    assert.equal((await pass()).deleted, 0);
    kairos.state.tool = accepted;
    assert.equal((await pass()).deleted, 1, 'the delete waited');
  });

  test('a lock that nobody renews does not stop a manual sync, and a damaged one is named', async () => {
    const env_ = { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN }, lock = join(store.dir, 'sync.lock');
    save('a');
    // The PID of a dead holder may belong to another live program: here, to our parent.
    writeFileSync(lock, JSON.stringify({ pid: process.ppid, host: hostname(), at: Date.now() - 6 * 60000, token: 'x' }));
    assert.equal((await run(['sync', '--json'], { cwd: repo, env: env_ })).stdout.sent, 1);
    mkdirSync(lock);
    const { error } = (await run(['sync', '--json'], { cwd: repo, env: env_ })).stdout;
    assert.equal(error.code, 'transient');
    assert.match(error.message, /damaged lock .*sync\.lock/);
    assert.ok((await run(['doctor', '--json'], { cwd: repo, env: env_ })).stdout.warnings.some(text => text.startsWith('Cerrojo dañado')));
  });

  describe('a secret that an earlier version kept', () => {
    const SECRET = 'password=Fixture-9182x';
    const plant = () => {
      writeFileSync(store.file, readFileSync(store.file, 'utf8').replaceAll('HERE', SECRET));
      fs.rmSync(store.indexFile, { force: true });
      store = openStore(repo, { env });
    };
    const disk = () => readFileSync(store.file, 'utf8');

    const sync = async (...args) => (await run(['sync', '--json', ...args], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } })).stdout;
    // What Kairos has now, for a session that can read.
    const reads = async (row, item) => {
      kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, observation_state: true } } } });
      await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
      kairos.state.tool = (name, args) => name === 'get_observations'
        ? observationReply(args, () => ({ state: 'live', version: 1, validation_status: 'observed', deleted: false, superseded_by: null, updated_at: '2026-12-25T10:00:00Z', ...row }), { items: args.include_content && item ? args.ids.map(id => ({ id, ...item })) : [] })
        : accepted();
    };

    test('leaves the disk, and what is in Kairos is replaced', async () => {
      const entry = save('a', { body: 'HERE', relations: [] });
      await pass();
      plant();
      assert.equal((await sync()).sent, 1);
      assert.doesNotMatch(disk(), /Fixture-9182x/);
      const sent = remembered();
      assert.deepEqual(sent.map(event => [event.version, event.item_id]), [[1, sent[0].item_id], [2, sent[0].item_id]]);
      assert.equal(sent[1].payload.content, 'password=[REDACTED]');
      assert.equal((await sync()).sent, 0);
      const { stdout } = await run(['doctor', '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
      assert.ok(stdout.info.some(text => text.includes(entry.id) && !text.includes('Fixture')), JSON.stringify(stdout.info));
      assert.deepEqual(Object.keys(stdout.memory.cleaned), [entry.id]);
    });

    test('an upload that was cut is repeated as it was, and cleaned after it, also when Kairos refuses it', async () => {
      for (const refused of [false, true]) {
        const entry = save(`a${refused}`, { body: 'HERE', relations: [] });
        const { event, key } = eventOf(entry, { projectId: 'my-project', version: 1 });
        store.patch(entry.id, { sync: { state: 'uncertain', key, event, item_id: event.item_id, hash: entry.hash, validation: 'observed' } });
        plant();
        assert.deepEqual(store.scrub().waiting, [entry.id]);
        assert.match(disk(), /Fixture-9182x/);
        const before = remembered().length;
        if (refused) kairos.state.tool = name => name === 'remember' ? toolError('invalid event', { code: 'invalid_event' }) : accepted();
        await sync();
        assert.equal(remembered()[before].event_id, event.event_id);
        assert.doesNotMatch(disk(), /Fixture-9182x/);
        if (refused) assert.deepEqual(Object.keys(store.get(entry.id).sync.event), ['event_id', 'item_id', 'version', 'occurred_at', 'print']);
        else { await sync(); assert.equal(remembered().at(-1).payload.content, 'password=[REDACTED]'); }
      }
    });

    test('what changed in Kairos meanwhile is not a conflict: nobody edited it here', async () => {
      const cases = [
        ['deleted there', { state: 'deleted', deleted: true }, null, 0],
        ['superseded there', { state: 'superseded', superseded_by: '0b9f3c1e-1111-4222-8333-944455556666' }, null, 0],
        ['validated there', { validation_status: 'validated' }, null, 1],
        ['cleaned by another computer', { version: 2 }, { title: 'Hito', content: 'password=[REDACTED]' }, 0],
        ['another version with the secret', { version: 2 }, { title: 'Hito', content: SECRET }, 1],
        ['something newer', { version: 2 }, { title: 'Hito', content: 'another text' }, 0],
        ['something newer with the secret', { version: 2 }, { title: 'Hito', content: `better words, ${SECRET}` }, 0, 'changed'],
        ['something newer that is too large', { version: 2 }, null, 0, 'changed'],
      ];
      for (const [name, row, item, uploads, stays] of cases) {
        kairos.state.tool = accepted;
        const entry = save(name, { body: 'HERE', relations: [] });
        await pass();
        plant();
        await reads(row, item);
        const before = remembered().length;
        await sync(); await sync(); await sync();
        const { sync: state } = store.get(entry.id);
        assert.deepEqual([name, state.conflict, state.state, state.remote_secret, remembered().length - before], [name, undefined, 'synced', stays, uploads]);
        if (uploads) assert.equal(remembered().at(-1).payload.content, 'password=[REDACTED]');
        assert.equal(pendingEntries(store).length, 0, name);
        forget(store, entry.id);
        kairos.state.tool = accepted;
        await pass();
      }
    });

    test('recovered in Kairos after it was cleaned here: the text with the secret is replaced, and any other stays', async () => {
      const row = { state: 'deleted', version: 2, deleted: true }, clean = 'password=[REDACTED]';
      for (const [name, first, item, uploads, stays] of [
        ['cleaned after the deletion was known', 'deletion', { title: 'Hito', content: SECRET }, 1],
        ['cleaned before', 'cleaning', { title: 'Hito', content: SECRET }, 1],
        ['clean there too', 'cleaning', { title: 'Hito', content: clean }, 0],
        ['another text with it', 'deletion', { title: 'Hito', content: `better words, ${SECRET}` }, 0, 'changed'],
        ['too large to come', 'deletion', null, 0, 'changed'],
      ]) {
        kairos.state.tool = accepted;
        const entry = save(name, { body: 'HERE', relations: [] });
        await pass();
        if (first === 'cleaning') plant();
        await reads(row);
        await sync();
        if (first === 'deletion') {  // as with a new filter: the print is the one of the text that went up
          store.patch(entry.id, { sync: { ...store.get(entry.id).sync, base: undefined } });
          fs.rmSync(join(store.dir, 'scrub.json')); plant(); await sync();
        }
        const line = disk().length, before = remembered().length;
        await sync();
        assert.deepEqual([name, store.get(entry.id).body, store.get(entry.id).sync.remote_deleted, disk().length], [name, clean, true, line]);
        await reads({ version: 3 }, item);
        await sync(); await sync(); await sync();
        const { sync: state } = store.get(entry.id);
        assert.deepEqual([name, state.conflict, state.state, state.remote_secret, state.remote_deleted, remembered().length - before], [name, undefined, 'synced', stays, undefined, uploads]);
        if (uploads) assert.deepEqual([remembered().at(-1).version, remembered().at(-1).payload.content], [4, clean]);
        assert.equal(pendingEntries(store).length, 0, name);
        forget(store, entry.id);
        kairos.state.tool = accepted;
        await pass();
      }
    });

    test('recovered in Kairos: a text that the filter cannot analyse is never replaced, and what doctor said is not lost', async () => {
      const entry = save('u', { title: 'Hito HERE', body: 'una decisión STRAY con detalles', relations: [] });
      await pass();
      await reads({ state: 'deleted', version: 2, deleted: true });
      await sync();
      fs.rmSync(join(store.dir, 'scrub.json'));
      writeFileSync(store.file, readFileSync(store.file, 'utf8').replaceAll('STRAY', '</private>'));
      plant();
      await sync();
      assert.deepEqual(syncStatus(store).remote_secrets, []);
      const before = remembered().length;
      for (const [version, content] of [[3, 'una decisión </private> con detalles'], [5, 'el texto </private> de otra persona']]) {
        await reads({ version }, { title: `Hito ${SECRET}`, content });
        await sync(); await sync();
        assert.deepEqual([remembered().length - before, store.get(entry.id).sync.conflict, syncStatus(store).remote_secrets], [0, undefined, [entry.id]]);
        await reads({ state: 'deleted', version: version + 1, deleted: true });
        await sync();
        assert.deepEqual(syncStatus(store).remote_secrets, []);
      }
    });

    test('recovered in Kairos: without a note that it was cleaned here, nothing goes up over what is there, and doctor says it', async () => {
      for (const note of [{ scrubbed: undefined }, { scrubbed: undefined, remote_secret: 'refused', server_code: 'forbidden' }]) {
        kairos.state.tool = accepted;
        const entry = save(JSON.stringify(note), { body: 'HERE', relations: [] });
        await pass();
        await reads({ state: 'deleted', version: 2, deleted: true });
        await sync();
        fs.rmSync(join(store.dir, 'scrub.json'));
        plant();
        await sync();
        store.patch(entry.id, { sync: { ...store.get(entry.id).sync, ...note } });  // as 1.11.0 left it
        const before = remembered().length;
        await sync('--retry-rejected');
        await reads({ version: 3 }, { title: 'Hito', content: SECRET });
        await sync(); await sync();
        assert.deepEqual([remembered().length - before, store.get(entry.id).sync.remote_deleted, syncStatus(store).remote_secrets], [0, undefined, [entry.id]]);
        forget(store, entry.id);
        kairos.state.tool = accepted;
        await pass();
      }
    });

    test('recovered in Kairos with the text of another person: a mark in the one of here does not make them the same', async () => {
      for (const [name, mine, theirs, cleaned] of [
        ['typed so', 'La clave: [REDACTED] es la sala', 'La clave: Reunion2024 es la sala'],
        ['hidden when it was saved', 'La clave: Sala9281x es la sala', 'La clave: Reunion2024 es la sala'],
        ['hidden whole', 'HERE', 'Texto de otra persona. -----BEGIN RSA PRIVATE KEY----- Fixture', '-----BEGIN RSA PRIVATE KEY----- FixtureKeyBody'],
      ]) {
        kairos.state.tool = accepted;
        const entry = save(name, { body: mine, relations: [] });
        await pass();
        if (cleaned) {
          fs.rmSync(join(store.dir, 'scrub.json'), { force: true });
          writeFileSync(store.file, readFileSync(store.file, 'utf8').replaceAll('HERE', cleaned));
          fs.rmSync(store.indexFile, { force: true });
          store = openStore(repo, { env });
        }
        await reads({ state: 'deleted', version: 3, deleted: true });
        await sync();
        const before = remembered().length;
        await reads({ version: 4 }, { title: 'Hito', content: theirs });
        await sync(); await sync(); await sync();
        const { sync: state } = store.get(entry.id);
        assert.deepEqual([name, remembered().length - before, state.remote_deleted, state.conflict], [name, 0, undefined, undefined]);
        forget(store, entry.id);
        kairos.state.tool = accepted;
        await pass();
      }
    });

    test('recovered in Kairos with a text that does not fit in an answer: it comes back all the same', async () => {
      const entry = save('big', { body: 'HERE', relations: [] });
      await pass();
      plant();
      await reads({ state: 'deleted', version: 2, deleted: true });
      await sync();
      const row = { state: 'live', version: 3, validation_status: 'observed', deleted: false, superseded_by: null, updated_at: '2026-12-25T10:00:00Z' };
      kairos.state.tool = (name, args) => name === 'get_observations'
        ? observationReply(args, () => row, { items: args.include_content ? args.ids.map(id => ({ id, title: 'Hito', content: 'x'.repeat(5000) })) : [], maxBytes: 3000, legacy: true })
        : accepted();
      const before = remembered().length;
      assert.equal((await sync()).stopped, null);
      assert.deepEqual([store.get(entry.id).sync.remote_deleted, remembered().length - before, syncStatus(store).remote_secrets], [undefined, 0, [entry.id]]);
    });

    test('one that this session cannot replace is not a rejection: doctor says that Kairos still has it', async () => {
      const entry = save('a', { body: 'HERE', relations: [] });
      await pass();
      plant();
      kairos.state.tool = name => name === 'remember' ? toolError('validate permission is required', { code: 'forbidden' }) : accepted();
      assert.equal((await sync()).rejected, 0);
      assert.equal((await sync()).pending, 0);
      const { stdout } = await run(['doctor', '--json'], { cwd: repo, env: { ...env, KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } });
      assert.deepEqual(stdout.memory.remote_secrets, [entry.id]);
      assert.equal(stdout.info.filter(text => /Kairos puede tener aún el secreto/.test(text)).length, 1);
    });

    test('the warning about Kairos stays until its text is clean, and a retry with more permissions replaces it', async () => {
      const entry = save('a', { body: 'HERE', relations: [] }), flag = () => store.get(entry.id).sync.remote_secret;
      await pass();
      plant();
      store.scrub();
      kairos.state.tool = name => name === 'remember' ? toolError('validate permission is required', { code: 'forbidden' }) : accepted();
      await pass();
      assert.equal(flag(), 'refused');
      const { retryRejected } = await import('../lib/memory/sync.mjs');
      assert.equal(retryRejected(store), 1);
      kairos.state.tool = accepted;
      assert.equal((await pass()).sent, 1);
      assert.deepEqual([flag(), remembered().at(-1).payload.content], [undefined, 'password=[REDACTED]']);
      // Someone changes it there: with the secret, more times, and at last without it.
      store.patch(entry.id, { sync: { ...store.get(entry.id).sync, remote_secret: 'refused' } });
      for (const [version, row, content, expected] of [[3, { validation_status: 'validated' }, SECRET, 'changed'], [4, {}, `again ${SECRET}`, 'changed'], [5, {}, 'clean', undefined]]) {
        await reads({ version, ...row }, { title: 'Hito', content });
        await pass();
        assert.equal(flag(), expected, content);
      }
    });

    test('changed there between the read and the upload: it waits for the next read', async () => {
      const entry = save('a', { body: 'HERE', relations: [] });
      await pass();
      plant();
      store.scrub();
      await reads({}, null);
      const { tool } = kairos.state;
      kairos.state.tool = (name, args) => name === 'remember' ? toolError('Conflicting event or version', { code: 'conflict' }) : tool(name, args);
      assert.equal((await pass()).pending, 1);
      assert.equal(store.get(entry.id).sync.remote_secret, undefined);
      await reads({ version: 2 }, { title: 'Hito', content: SECRET });
      await pass(); await pass();
      assert.equal(remembered().at(-1).payload.content, 'password=[REDACTED]');
      assert.equal(remembered().at(-1).version, 3);
    });

    test('a second filter before it goes up keeps the mark, and a session keeps the validation of the portal', async () => {
      const entry = session('s1', { decisiones: ['HERE'] });
      await pass();
      store.patch(entry.id, { validation_status: 'validated', sync: { ...store.get(entry.id).sync, validation: 'validated' } });
      plant();
      store.scrub({ filter: 'one' });
      writeFileSync(store.file, readFileSync(store.file, 'utf8').replaceAll('password=[REDACTED]', SECRET));
      fs.rmSync(store.indexFile, { force: true });
      store = openStore(repo, { env });
      store.scrub({ filter: 'two' });
      assert.equal(store.get(entry.id).sync.scrubbed, store.get(entry.id).hash);
      const { sent } = await sync(), { payload } = remembered().at(-1);
      assert.deepEqual([sent, payload.validation_status, payload.evidence], [1, 'validated', ['Already validated in version 1 of this entry']]);
    });

    test('without a project in Kairos, sync cleans too before it says that there is nothing to sync with', async () => {
      save('a', { body: 'HERE', relations: [] });
      fs.rmSync(join(repo, '.kairos'), { recursive: true });
      const own = openStore(repo, { env });
      fs.mkdirSync(own.dir, { recursive: true });
      fs.copyFileSync(store.file, own.file);
      store = own;
      plant();
      assert.equal((await sync()).error.code, 'usage');
      assert.doesNotMatch(disk(), /Fixture-9182x/);
    });

    test('an edit of the user after the cleaning is still a conflict', async () => {
      save('a', { body: 'HERE', relations: [] });
      await pass();
      plant();
      store.scrub();
      const { entry } = store.put({ kind: 'milestone', title: 'Hito', body: 'edited', category: 'hito', source: { plugin: 'custom-agents', id: 'a' }, refs: [{ type: 'initiative', id: 'demo' }] });
      await reads({ version: 2 }, { title: 'Hito', content: 'another text' });
      await sync();
      assert.ok(store.get(entry.id).sync.conflict);
    });

    test('one that only this computer superseded is replaced in Kairos too', async () => {
      const entry = save('a', { body: 'HERE', relations: [] }), newer = save('b', { relations: [] });
      await pass();
      store.patch(entry.id, { superseded_by: newer.id });
      plant();
      await sync();
      assert.equal(remembered().at(-1).payload.content, 'password=[REDACTED]');
    });

    test('a deletion that waits does not keep it, and a hook starts the cleaning without a session', async () => {
      const entry = save('HERE');
      await pass();
      plant();
      forget(store, entry.id);
      assert.doesNotMatch(readFileSync(join(store.dir, 'forgotten.jsonl'), 'utf8'), /Fixture-9182x/);
      save('b', { body: 'HERE', relations: [] });
      plant();
      const { startBackgroundSync } = await import('../lib/background.mjs');
      await startBackgroundSync(repo, { ...process.env, ...env, KAIROS_HOME: join(home, 'kairos'), KAIROS_MEM_TOKEN: '', KAIROS_MEM_NO_AUTOSYNC: '' });
      for (let i = 0; i < 100 && disk().includes('Fixture-9182x'); i++) await new Promise(done => setTimeout(done, 200));
      assert.doesNotMatch(disk(), /Fixture-9182x/);
    });
  });

  test('rewrites a store whose old versions are more than half of it', () => {
    const entry = save('a', { body: 'T-1 toca a.js ' + 'x'.repeat(2000) });
    save('b');
    assert.equal(store.compactIfWasted(), false, 'a small store is left alone');
    for (let index = 0; index < 4; index++) store.patch(entry.id, { validation_status: index % 2 ? 'observed' : 'validated' });
    const before = store.list();
    assert.equal(store.compactIfWasted({ minBytes: 0 }), true);
    assert.equal(readFileSync(store.file, 'utf8').trim().split('\n').length, 3, 'the header and two entries');
    assert.deepEqual(store.list().map(({ id, version, hash }) => ({ id, version, hash })), before.map(({ id, version, hash }) => ({ id, version, hash })));
    assert.equal(store.get(entry.id).version, 5);
    assert.equal(store.compactIfWasted({ minBytes: 0 }), false);
    for (let index = 0; index < 4; index++) store.patch(entry.id, { promoted: index % 2 ? null : 'rule' });
    writeFileSync(store.file, readFileSync(store.file, 'utf8') + '{"id":"km_broken", \n');
    assert.equal(store.compactIfWasted({ minBytes: 0 }), false, 'a damaged line may still be repaired');
  });
});

test('an address that is refused leaves what was waiting to go up as it was, and it goes up later', async () => {
  const entry = save('refused'), asked = kairos.toolCalls().length;
  const lookup = (name, options, callback) => setImmediate(() => callback(null, [{ address: '169.254.169.254', family: 4 }]));
  const url = kairos.url.replace('127.0.0.1', 'kairos.example'), project = join(repo, '.kairos', 'project.json'), binding = JSON.parse(readFileSync(project, 'utf8'));
  writeFileSync(project, JSON.stringify({ ...binding, url }));
  const away = serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: url }, fetcher: fetcherWith({ lookup }) });
  const report = await syncPass(store, away);
  assert.deepEqual([report.sent, report.rejected, report.uncertain, report.stopped.code], [0, 0, 0, 'transient']);
  assert.equal(kairos.toolCalls().length, asked);
  assert.ok(!['rejected', 'uncertain', 'sent'].includes(store.get(entry.id).sync?.state));
  assert.equal(syncStatus(store).last_error.code, 'transient');
  writeFileSync(project, JSON.stringify(binding));
  assert.equal((await pass()).sent, 1);
});

describe('what goes up of a session', () => {
  const everything = { iniciativa: 'demo', reason: 'other', resumen_por: null, idioma: 'en', captura_hasta: 'abc123', resultado: 'La caja azul ya se usa.', resumen_previo: 'Antes.',
    commits: [{ hash: 'abc1234', titulo: 'Usa la caja azul' }], continuidad: { modo: 'x' }, turnos: 3, avisos: ['Un aviso'],
    tareas_cambiadas: [{ iniciativa: 'demo', id: 'T-1', titulo: 'La caja', antes: 'pendiente', ahora: 'hecha' }, { texto: 'T-2 hecha' }, {}] };
  const refusedAsBefore = id => store.patch(id, { sync: { state: 'rejected', http_status: null, server_code: 'invalid_capture_summary',
    reason: 'Error executing tool remember: Raw automatic input requires full consent', rejected_at: '2026-12-20T10:00:00Z' } });

  test('is only what Kairos takes, and the rest stays here', async () => {
    const entry = session('all', everything), report = await pass();
    assert.deepEqual([report.sent, report.rejected], [1, 0]);
    const [{ payload }] = remembered(), content = JSON.parse(payload.content);
    assert.deepEqual(['idioma', 'captura_hasta', 'resultado', 'resumen_previo', 'commits', 'continuidad'].filter(key => key in content), []);
    assert.deepEqual([content.decisiones, content.turnos, content.resumen_por, content.avisos], [['Decidimos A.'], 3, null, ['Un aviso']]);
    assert.deepEqual(content.tareas_cambiadas, [{ texto: 'La caja', iniciativa: 'demo', id: 'T-1', antes: 'pendiente', ahora: 'hecha' }, { texto: 'T-2 hecha' }]);
    assert.match(payload.title, /^Session /);
    assert.match(payload.structured.completed, /La caja azul ya se usa/);
    assert.equal(store.get(entry.id).data.journal.captura_hasta, 'abc123');
    assert.equal((await pass()).sent, 0);
  });

  test('an old one without some of the fields goes up too', async () => {
    store.put({ kind: 'session', title: 'Antigua', body: 'b', session_id: 'old', source: sessionSource('old'), data: { journal: { turnos: null } } });
    assert.deepEqual([(await pass()).rejected, JSON.parse(remembered()[0].payload.content).runtime], [0, 'unknown']);
  });

  test('the ones that Kairos refused before go up on their own', async () => {
    const entry = session('all', everything);
    refusedAsBefore(entry.id);
    assert.equal(syncStatus(store).rejected, 0);
    assert.equal((await pass()).sent, 1);
    assert.equal(store.get(entry.id).sync.state, 'synced');
  });

  test('one refused again waits for the user, and is not sent each time', async () => {
    const entry = session('all', everything);
    refusedAsBefore(entry.id);
    kairos.state.tool = name => name === 'remember' ? toolError('Error executing tool remember: Raw automatic input requires full consent', { error: { code: 'invalid_capture_summary' } }) : accepted();
    assert.equal((await pass()).rejected, 1);
    const calls = remembered().length;
    assert.deepEqual([(await pass()).rejected, remembered().length, store.get(entry.id).sync.trimmed], [0, calls, true]);
    assert.equal(retryRejected(store), 1);
    await pass();
    assert.equal(remembered().length, calls + 1);
  });

  // The first sync after an update can find months of them.
  for (const [name, busy] of [['429', { status: 429, body: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '30' } }], ['503', { status: 503, body: {}, headers: { 'Retry-After': '30' } }],
    ['a 429 inside the answer', toolError('Error executing tool remember: Too many requests [code=rate_limited retry_after=30]')]]) {
    test('many of them go up by batches, and wait when Kairos says so: ' + name, async () => {
      const ids = Array.from({ length: 70 }, (_, i) => session('s' + i, everything).id);
      ids.forEach(refusedAsBefore);
      const taken = [];
      let left = 0, passes = 0, waits = 0;
      kairos.state.tool = (tool, args) => {
        if (tool !== 'remember') return accepted();
        if (left-- <= 0) return busy;
        taken.push(args.event.item_id);
        return accepted();
      };
      while (taken.length < 70 && passes++ < 20) {
        left = passes % 2 ? 20 : 1000;
        const before = taken.length, report = await pass();
        assert.ok(taken.length - before <= 50, 'more than one batch');
        assert.deepEqual([report.rejected, report.uncertain], [0, 0]);
        if (report.stopped) { waits++; assert.deepEqual([report.stopped.code, report.stopped.retry_after], ['transient', 30]); }
      }
      assert.ok(waits > 0);
      assert.deepEqual([taken.length, new Set(taken).size], [70, 70]);  // each one once
      assert.ok(ids.every(id => store.get(id).sync.state === 'synced'));
      assert.equal((await pass()).sent, 0);
    });
  }

  test('a note refused with that code is not touched', async () => {
    const entry = save('note');
    refusedAsBefore(entry.id);
    assert.deepEqual([(await pass()).sent, store.get(entry.id).sync.state], [0, 'rejected']);
  });
});
