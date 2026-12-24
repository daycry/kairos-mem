// Why Kairos refused a tool: its stable code when it comes, and the text for the servers without one.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { observationReply, startFakeKairos, toolError } from './helpers/fake-kairos.mjs';
import { refusalOf } from '../lib/refusal.mjs';
import { ContractError } from '../lib/errors.mjs';
import { searchServer } from '../lib/memory/search.mjs';
import { serverFor } from '../lib/memory/server.mjs';
import { syncPass } from '../lib/memory/sync.mjs';
import { forget } from '../lib/memory/curation.mjs';
import { openStore } from '../lib/store.mjs';

const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');
const refused = (code, text = 'a text of tomorrow') => ({ result: { ...toolError(text).result, ...(code ? { _meta: { 'kairos/code': code } } : {}) } });
const accepted = () => ({ result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } });
const DOWN = 'Error executing tool remember: Memory service temporarily unavailable';
let kairos, store, repo, env;

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-refusal-'));
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(join(repo, '.kairos'));
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' }));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  store = openStore(repo, { env });
  kairos.reset();
  kairos.state.tool = accepted;
});
const save = id => store.put({ kind: 'note', title: id, body: 'b', source: { plugin: 'q', id } }).entry;
const pass = () => syncPass(store, serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } }), {});
const calls = name => kairos.toolCalls().filter(call => call.body.params.name === name).map(call => call.body.params.arguments);
const stateOf = entry => store.get(entry.id).sync.state;

test('the code decides, whatever the text says', () => {
  for (const [code, read, write] of [['forbidden', 'rejected', 'rejected'], ['a_code_of_tomorrow', 'rejected', 'rejected'], ['unknown_tool', 'rejected', 'rejected'],
    ['service_unavailable', 'transient', 'uncertain'], ['store_busy', 'transient', 'transient'], ['store_timeout', 'transient', 'transient'], ['rate_limited', 'transient', 'transient']]) {
    for (const text of ['other words', DOWN, 'Capture is disabled for this project']) {
      const { result } = refused(code, text);
      assert.deepEqual([refusalOf(result), refusalOf(result, { write: true })].map(error => [error instanceof ContractError, error.code, error.serverCode]),
        [[true, read, code], [true, write, code]], `${code}: ${text}`);
    }
  }
  assert.equal(refusalOf(refused('rate_limited', 'Slow down [code=rate_limited retry_after=12]').result).retryAfter, 12);
});

test('without a code, the texts of Kairos 0.7.0 say it, and a text that only repeats them does not', () => {
  for (const [text, code, serverCode] of [[DOWN, 'uncertain', 'service_unavailable'], ['Error executing tool remember: The store is busy; retry shortly', 'transient', 'store_busy'],
    ['Error executing tool remember: The store took too long to answer; retry shortly', 'transient', 'store_timeout'], ['Capture is disabled for this project', 'rejected', 'capture_disabled'],
    ["Input validation error: 'Memory service temporarily unavailable' is too long", 'rejected', undefined], ['invalid event', 'rejected', undefined]]) {
    const error = refusalOf(refused(null, text).result, { write: true });
    assert.deepEqual([error.code, error.serverCode], [code, serverCode], text);
  }
});

test('a code that is not one is ignored', () => {
  for (const code of [7, {}, '', TOKEN, 'two words', 'x'.repeat(80)]) assert.deepEqual([refusalOf(refused(code).result).code, refusalOf(refused(code).result).serverCode], ['rejected', undefined]);
});

for (const [name, answer] of [['with a code', () => refused('service_unavailable')], ['with the text of 0.7.0', () => refused(null, DOWN)]]) {
  test(`a Kairos that cannot answer now gives up no entry: ${name}`, async () => {
    const entries = ['a', 'b', 'c', 'd', 'e'].map(save);
    kairos.state.tool = answer;
    const report = await pass();
    assert.deepEqual([report.rejected, report.uncertain, report.pending, report.stopped.code], [0, 3, 2, 'uncertain']);
    assert.equal(calls('remember').length, 3, 'the rest waits');
    kairos.state.tool = accepted;
    await pass();
    assert.deepEqual(entries.map(stateOf), entries.map(() => 'synced'));
    const sent = calls('remember');
    assert.deepEqual(sent.slice(-3), sent.slice(0, 3), 'the very same events, after the others');
  });
}

test('one entry that makes Kairos fail does not stop the others, and is not given up', async () => {
  const entries = ['bad', 'b', 'c', 'd'].map(save);
  for (const code of ['service_unavailable', 'store_timeout']) {
    kairos.state.tool = (name, args) => name === 'remember' && args.event.payload.title === 'bad' ? refused(code) : accepted();
    for (let i = 0; i < 2; i++) {
      const report = await pass();
      assert.deepEqual([report.rejected, report.stopped?.message], [0, 'a text of tomorrow']);
      assert.deepEqual(entries.map(stateOf), ['uncertain', 'synced', 'synced', 'synced']);
    }
  }
  kairos.state.tool = accepted;
  assert.equal((await pass()).stopped, null);
  assert.equal(stateOf(entries[0]), 'synced');
});

test('an outage does not hide that the capture is off', async () => {
  save('a');
  kairos.state.tool = () => refused('capture_disabled');
  await pass();
  kairos.state.tool = () => refused('service_unavailable');
  await pass();
  assert.equal(JSON.parse(readFileSync(join(store.dir, 'sync-state.json'), 'utf8')).capture_disabled.server_code, 'capture_disabled');
});

test('a busy store leaves the entry pending', async () => {
  const entry = save('a');
  kairos.state.tool = () => refused('store_busy');
  const report = await pass();
  assert.deepEqual([report.rejected, report.uncertain, report.pending, report.stopped.code, stateOf(entry)], [0, 0, 1, 'transient', 'pending']);
});

test('the capture that is off is known by its code, and a text that names it is not enough when there is another code', async () => {
  const entry = save('a');
  kairos.state.tool = () => refused('capture_disabled');
  assert.deepEqual([(await pass()).rejected, stateOf(entry)], [0, 'pending']);
  kairos.state.tool = () => refused('invalid_request', "Input validation error: 'Capture is disabled' is too long");
  assert.deepEqual([(await pass()).rejected, stateOf(entry), store.get(entry.id).sync.server_code], [1, 'rejected', 'invalid_request']);
});

test('a check of the states that Kairos cannot answer now is not a Kairos without them', async () => {
  save('a');
  await pass();
  store.put({ kind: 'note', title: 'a', body: 'changed', source: { plugin: 'q', id: 'a' } });
  const server = serverFor(repo, { env: { ...env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } });
  kairos.state.tool = () => refused('store_timeout');
  const report = await syncPass(store, { ...server, observationState: true, requiresStateCheck: true, readGrantedAt: new Date().toISOString() }, {});
  assert.notEqual(report.state, 'unsupported');
  assert.equal(report.stopped.code, 'transient');
});

test('a search says whether it is worth trying again', async () => {
  const ask = answer => searchServer({ limit: 3 }, { projectId: 'p', callTool: async () => answer.result });
  await assert.rejects(ask(refused('store_busy')), error => error.code === 'transient' && error.serverCode === 'store_busy' && error.message.startsWith('Kairos refused the search: '));
  await assert.rejects(ask(refused('forbidden')), error => error.code === 'rejected' && error.serverCode === 'forbidden');
});

// Like Kairos: an event is the same only with all its content, its date included; one version after another; nothing after a deletion.
function versions() {
  const events = new Map(), items = new Map();
  const answer = (name, args) => {
    if (name === 'event_status') return { result: { content: [], structuredContent: events.has(args.event_id) ? { receipt: { status: 'accepted' } } : { found: false }, isError: false } };
    if (name === 'get_observations') return observationReply(args, () => null);
    const { event } = args, before = events.get(event.event_id), current = items.get(event.item_id);
    if (before ? before !== JSON.stringify(event) : event.version !== (current?.version ?? 0) + 1 || current?.event_type === 'delete') return refused(null, 'Conflicting event or version');
    if (!before) { events.set(event.event_id, JSON.stringify(event)); items.set(event.item_id, event); }
    return { result: { content: [], structuredContent: { receipt: { status: before ? 'duplicate' : 'accepted' } }, isError: false } };
  };
  return { answer, items, lost: (name, args) => { answer(name, args); return refused(null, DOWN); } };
}
const waiting = () => readFileSync(join(store.dir, 'forgotten.jsonl'), 'utf8').trim();

test('a deletion whose answer was lost goes up again as the same event', async () => {
  const remote = versions(), entry = save('a');
  kairos.state.tool = remote.answer;
  await pass();
  forget(store, entry.id);
  kairos.state.tool = remote.lost;
  assert.equal((await pass()).deleted, 0);
  assert.notEqual(waiting(), '');
  kairos.state.tool = remote.answer;
  const report = await pass();
  assert.deepEqual([report.deleted, report.rejected, report.stopped, waiting(), calls('event_status').length], [1, 0, null, '', 0]);
  const [first, again] = calls('remember').filter(({ event }) => event.event_type === 'delete');
  assert.deepEqual(again, first);
});

test('a deletion that an older version sent with another date ends', async () => {
  const remote = versions(), entry = save('a');
  kairos.state.tool = remote.answer;
  await pass();
  forget(store, entry.id);
  kairos.state.tool = (name, args) => remote.lost(name, name === 'remember' ? { event: { ...args.event, occurred_at: '2026-01-01T00:00:00.000Z' } } : args);
  await pass();
  kairos.state.tool = (name, args) => name === 'event_status' ? refused('store_busy') : remote.answer(name, args);
  assert.deepEqual([(await pass()).stopped.code, waiting() === ''], ['transient', false], 'it is not known yet');
  kairos.state.tool = remote.answer;
  const report = await pass();
  assert.deepEqual([report.deleted, report.rejected, waiting()], [1, 0, '']);
});

for (const arrived of [true, false]) for (const uploaded of [true, false]) {
  test(`an entry forgotten after an outage does not stay in Kairos (${uploaded ? 'edited' : 'new'}, the upload ${arrived ? 'arrived' : 'did not arrive'})`, async () => {
    const remote = versions();
    let entry = save('a');
    if (uploaded) {
      kairos.state.tool = remote.answer;
      await pass();
      entry = store.put({ kind: 'note', title: 'a', body: 'changed', source: { plugin: 'q', id: 'a' } }).entry;
    }
    kairos.state.tool = arrived ? remote.lost : () => refused(null, DOWN);
    await pass();
    assert.equal(stateOf(entry), 'uncertain');
    forget(store, entry.id);
    kairos.state.tool = remote.answer;
    const report = await pass();
    assert.deepEqual([report.deleted, report.rejected, waiting()], [1, 0, '']);
    assert.deepEqual([...remote.items.values()].map(event => [event.event_type, event.payload.content]), [['delete', '']]);
  });
}

test('several things that always make Kairos fail do not stop the others', async () => {
  const removed = ['bad 1', 'bad 2', 'bad 3', 'bad 4', 'good 0'].map(save);
  await pass();
  const badItems = new Set(removed.slice(0, 4).map(entry => store.get(entry.id).sync.item_id));
  removed.forEach(entry => forget(store, entry.id));
  const entries = ['bad 5', 'bad 6', 'good 1', 'bad 7', 'bad 8', 'bad 9', 'good 2', 'good 3'].map(save);
  for (const code of ['service_unavailable', 'store_timeout']) {
    kairos.state.tool = (name, { event }) => name === 'remember' && (badItems.has(event.item_id) || event.payload.title.startsWith('bad')) ? refused(code) : accepted();
    for (let i = 0; i < 3; i++) assert.notEqual((await pass()).stopped, null);
    assert.deepEqual(entries.filter(entry => stateOf(entry) === 'synced').map(entry => entry.title), ['good 1', 'good 2', 'good 3']);
    assert.equal(waiting().split('\n').length, 4);
  }
  kairos.state.tool = accepted;
  for (let i = 0; i < 2; i++) await pass();
  assert.deepEqual([entries.every(entry => stateOf(entry) === 'synced'), waiting()], [true, '']);
  assert.equal(JSON.parse(readFileSync(join(store.dir, 'sync-state.json'), 'utf8')).set_aside, undefined);
});

test('a deletion that conflicts and never arrived still waits', async () => {
  const entry = save('a');
  await pass();
  forget(store, entry.id);
  kairos.state.tool = name => name === 'event_status' ? { result: { content: [], structuredContent: { found: false }, isError: false } } : refused('conflict');
  const report = await pass();
  assert.deepEqual([report.deleted, report.rejected], [0, 1]);
  assert.match(readFileSync(join(store.dir, 'forgotten.jsonl'), 'utf8'), /item_id/);
});
