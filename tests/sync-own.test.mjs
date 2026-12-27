// Nothing goes up over a text in Kairos that is not known to be the one that went up from here.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AUTH_ME, observationReply, startFakeKairos } from './helpers/fake-kairos.mjs';
import { fetchAuthMe } from '../lib/authme.mjs';
import { run } from '../lib/cli.mjs';
import { correct, forget, validate } from '../lib/memory/curation.mjs';
import { eventOf, syncStatus, tombstoneStatus } from '../lib/memory/sync.mjs';
import { openStore } from '../lib/store.mjs';

const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex'), SECRET = 'password=Fixture-9182x', THEIRS = 'El texto de otra persona';
let kairos, repo, env, store, there;

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(async () => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-own-'));
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(join(repo, '.kairos'));
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project', capture: 'summary' }));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state'), KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN };
  store = openStore(repo, { env });
  kairos.reset();
  there = new Map();
  kairos.state.notes = () => [];
  kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, observation_state: true } } } });
  // A Kairos that keeps what goes up: the next version, or a refusal.
  kairos.state.tool = (name, args) => {
    if (name === 'get_observations') return observationReply(args, id => there.has(id) ? { state: there.get(id).deleted ? 'deleted' : 'live', version: there.get(id).version, validation_status: there.get(id).validation, deleted: Boolean(there.get(id).deleted), ...(there.get(id).archived ? { archived: true } : {}), superseded_by: null, updated_at: '2026-12-25T10:00:00Z' } : null,
      { items: args.include_content ? args.ids.filter(id => there.has(id) && !there.get(id).deleted).map(id => ({ id, title: there.get(id).title, content: there.get(id).content, occurred_at: there.get(id).at })) : [], ...there.limits });
    if (name === 'event_status') return { result: { content: [], structuredContent: there.receipts ? { receipt: { status: 'accepted' } } : { found: false }, isError: false } };
    if (args.event?.event_type === 'delete') there.delete(args.event.item_id);
    else if (name === 'remember') there.set(args.event.item_id, { version: args.event.version, title: args.event.payload.title, content: args.event.payload.content, validation: args.event.payload.validation_status, at: args.event.occurred_at });
    return { result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } };
  };
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
});

const sync = async (...args) => (await run(['sync', '--json', ...args], { cwd: repo, env })).stdout;
const save = (extra = {}) => store.put({ kind: 'decision', title: 'Hito', body: 'mi texto', source: { plugin: 'p', id: 'x' }, ...extra }).entry;
const state = id => store.get(id).sync;
const remote = id => there.get(state(id).item_id);
const edit = (id, changes) => { const item = remote(id); there.set(state(id).item_id, { ...item, ...changes, version: item.version + 1 }); };
// What an earlier filter let through.
const older = (from, to) => {
  writeFileSync(store.file, readFileSync(store.file, 'utf8').replaceAll(from, JSON.stringify(to).slice(1, -1)));
  for (const file of [store.indexFile, join(store.dir, 'scrub.json')]) rmSync(file, { force: true });
  store = openStore(repo, { env });
};

test('only the text that went up from here is replaced: with another one the user decides', async () => {
  for (const [name, change] of [['corrected', id => correct(store, id, { body: 'mi corrección' })], ['validated', id => validate(store, id, 'validated')]]) {
    const { id } = save({ source: { plugin: 'p', id: name } });
    await sync();
    edit(id, { content: THEIRS });
    await sync();
    assert.equal(state(id).conflict, undefined);
    change(id);
    await sync(); await sync();
    assert.deepEqual([name, remote(id).content, remote(id).version, state(id).conflict?.remote_version], [name, THEIRS, 2, 2]);
    await sync('--resolve', id, 'take-remote');
    assert.deepEqual([store.get(id).body, state(id).conflict], [THEIRS, undefined]);
    // What was taken is known: the next change goes up.
    correct(store, id, { body: 'otra corrección' });
    await sync();
    assert.deepEqual([remote(id).content, state(id).conflict], ['otra corrección', undefined]);
  }
});

test('the user can still choose the one of here, and it goes up once', async () => {
  const { id } = save();
  await sync();
  edit(id, { content: THEIRS });
  await sync();
  correct(store, id, { body: 'mi corrección' });
  await sync();
  await sync('--resolve', id, 'keep-local');
  await sync();
  assert.deepEqual([remote(id).content, remote(id).version, state(id).conflict], ['mi corrección', 3, undefined]);
  correct(store, id, { body: 'otra' });
  await sync();
  assert.deepEqual([remote(id).content, state(id).conflict], ['otra', undefined]);
});

test('a new version there with the same text is not a conflict, also after an update of kairos-mem', async () => {
  for (const legacy of [false, true]) {
    const { id } = save({ source: { plugin: 'p', id: String(legacy) } });
    await sync();
    edit(id, { validation: 'validated' });
    await sync();
    if (legacy) { const { base, ...rest } = state(id); store.patch(id, { sync: rest }); await sync(); }
    correct(store, id, { body: 'mi corrección' });
    validate(store, id, 'validated');
    await sync();
    assert.deepEqual([legacy, remote(id).content, state(id).conflict], [legacy, 'mi corrección', undefined]);
  }
});

test('without a note of what went up, the user decides', async () => {
  const { id } = save();
  await sync();
  edit(id, { content: THEIRS });
  await sync();
  const { base, ...rest } = state(id);
  store.patch(id, { sync: rest });
  correct(store, id, { body: 'mi corrección' });
  await sync();
  assert.deepEqual([remote(id).content, state(id).conflict?.kind], [THEIRS, 'live']);
});

test('a session that goes on does not replace a text edited there, and does replace its own', async () => {
  const { id } = session('uno');
  await sync();
  edit(id, { validation: 'validated' });
  await sync();
  session('dos');
  await sync();
  assert.match(remote(id).content, /dos/);
  edit(id, { content: THEIRS });
  await sync();
  session('tres');
  await sync();
  assert.deepEqual([remote(id).content, Boolean(state(id).conflict)], [THEIRS, true]);
});

test('what only the filter changed here replaces the text that went up from here, and no other', async () => {
  const KEY = '-----BEGIN RSA PRIVATE KEY----- FixtureKeyBody';
  for (const [name, mine, text, seen, goes] of [
    ['the same text, first time', SECRET, null, false, true],
    ['the same text, again', SECRET, null, true, true],
    ['another text', SECRET, THEIRS, false, false],
    ['another text, again', SECRET, THEIRS, true, false],
    ['another secret', SECRET, 'password=Otra-7777y', false, false],
    ['hidden whole here', KEY, `${THEIRS}. ${KEY}`, false, false],
    ['not possible to analyse there', KEY, `${THEIRS} </private> fin`, false, false],
  ]) {
    const { id } = save({ body: 'HERE', source: { plugin: 'p', id: name } });
    await sync();
    const item = remote(id);
    there.set(state(id).item_id, { ...item, content: mine });
    if (seen) {
      edit(id, { content: text ?? mine });
      await sync();
      const { base, ...rest } = state(id);  // the version that let it through did not keep it
      store.patch(id, { sync: rest });
    }
    older('HERE', mine);
    if (!seen) edit(id, { content: text ?? mine });
    await sync(); await sync(); await sync();
    assert.deepEqual([name, remote(id).content, state(id).conflict], [name, goes ? store.get(id).body : text, undefined]);
    assert.deepEqual([name, syncStatus(store).remote_secrets.includes(id)], [name, !goes && text !== THEIRS]);
    assert.ok(!readFileSync(store.file, 'utf8').includes('Fixture'));
  }
});

test('a text there that does not fit in an answer is for the user to decide, and the rest goes on', async () => {
  const big = save(), other = save({ source: { plugin: 'p', id: 'y' } });
  await sync();
  edit(big.id, { content: 'x'.repeat(5000) });
  await sync();
  there.limits = { maxBytes: 3000, legacy: true };
  correct(store, big.id, { body: 'mi corrección' });
  correct(store, other.id, { body: 'la otra' });
  await sync();
  assert.deepEqual([remote(big.id).version, Boolean(state(big.id).conflict), remote(other.id).content], [2, true, 'la otra']);
});

test('the print of what went up does not stay once it is replaced', async () => {
  const { id } = save({ body: 'HERE' });
  await sync();
  older('HERE', SECRET);
  await sync();
  assert.deepEqual([state(id).base, state(id).event_id], [undefined, eventOf(store.get(id), { projectId: 'my-project', version: 2 }).event.event_id]);
});

const session = text => store.put({ kind: 'session', title: 'Sesión', body: text, session_id: 's1', source: { plugin: 'kairos-mem', id: 'session/s1' }, data: { journal: { runtime: 'claude', fecha: '2026-12-20', decisiones: [text] } } }).entry;

test('a session with the text of Kairos keeps it there when it goes on, until the user decides', async () => {
  for (const next of [() => session('tres'), id => validate(store, id, 'validated')]) {
    const { id } = session('uno');
    await sync();
    edit(id, { content: THEIRS });
    session('dos');
    await sync();
    await sync('--resolve', id, 'take-remote');
    assert.deepEqual([store.get(id).body, state(id).conflict], [THEIRS, undefined]);
    await sync();
    next(id);
    await sync(); await sync();
    assert.deepEqual([remote(id).content, Boolean(state(id).conflict)], [THEIRS, true]);
    await sync('--resolve', id, 'keep-local');
    await sync();
    assert.equal(state(id).conflict, undefined);
    store.forget(id); there.clear();
  }
});

test('take-remote always brings the text of Kairos, or says that it cannot', async () => {
  const { id } = save();
  await sync();
  edit(id, { content: THEIRS });
  validate(store, id, 'validated');
  await sync();
  assert.ok(state(id).conflict);
  there.limits = { maxBytes: 200 };
  assert.equal((await run(['sync', '--json', '--resolve', id, 'take-remote'], { cwd: repo, env })).exit, 64);
  assert.ok(state(id).conflict);
  there.limits = {};
  await sync('--resolve', id, 'take-remote');
  assert.deepEqual([store.get(id).body, state(id).conflict], [THEIRS, undefined]);
});

test('a deletion takes away the text that went up from here, and no other', async () => {
  for (const [name, changes, before, goes] of [
    ['as it went up', null, null, true],
    ['validated there', { validation: 'validated' }, null, true],
    ['another text', { content: THEIRS }, null, false],
    ['another text, in conflict', { content: THEIRS }, id => correct(store, id, { body: 'mi corrección' }), false],
    ['chosen', { content: THEIRS }, 'keep-local', true],
  ]) {
    const { id } = save({ source: { plugin: 'p', id: name } }), item = () => there.get(key);
    await sync();
    const key = state(id).item_id;
    if (changes) { edit(id, changes); await sync(); }
    if (before) { correct(store, id, { body: 'mi corrección' }); await sync(); }
    if (before === 'keep-local') { await sync('--resolve', id, before); }
    forget(store, id);
    assert.ok(!readFileSync(join(store.dir, 'forgotten.jsonl'), 'utf8').includes('texto'));
    const report = await sync();
    assert.deepEqual([name, item()?.content, report.deleted, report.rejections.length], [name, goes ? undefined : THEIRS, goes ? 1 : 0, goes ? 0 : 1]);
    assert.equal(tombstoneStatus(store).pending, goes ? 0 : 1);
    writeFileSync(join(store.dir, 'forgotten.jsonl'), '');
  }
});

test('a deletion that an earlier version left asks Kairos whose version it is', async () => {
  for (const receipts of [true, false]) {
    const { id } = save({ source: { plugin: 'p', id: String(receipts) } }), file = join(store.dir, 'forgotten.jsonl');
    await sync();
    edit(id, { validation: 'validated' });
    await sync();
    const key = state(id).item_id;
    forget(store, id);
    const { own, print, ...left } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify(left) + '\n');
    there.receipts = receipts;
    assert.deepEqual([(await sync()).deleted, there.has(key)], receipts ? [1, false] : [0, true]);
    writeFileSync(file, '');
  }
});

// An upload that was cut, as `checked` or as an earlier version left it.
const cut = (id, version, extra = {}) => {
  const entry = store.get(id), { event, key } = eventOf(entry, { projectId: 'my-project', version });
  store.patch(id, { sync: { state: 'uncertain', key, event, item_id: event.item_id, version: version > 1 ? version - 1 : undefined, hash: entry.hash, validation: entry.validation_status, ...extra } });
  return event;
};

test('a cut upload that an earlier version left is compared with the text there', async () => {
  for (const [name, content, goes] of [['another text', THEIRS, false], ['it arrived', 'mi corrección', true]]) {
    const { id } = save({ source: { plugin: 'p', id: name } });
    await sync();
    edit(id, { content });
    correct(store, id, { body: 'mi corrección' });
    cut(id, 3);
    await sync(); await sync();
    assert.deepEqual([name, remote(id).content, Boolean(state(id).conflict)], [name, content, !goes]);
    if (goes) { correct(store, id, { body: 'otra' }); await sync(); assert.equal(remote(id).content, 'otra'); }
  }
});

test('the deletion of a cut upload knows its text, also within the same second', async () => {
  for (const [content, stays] of [[THEIRS, true], ['mi texto', false]]) {
    const { id } = save(), { item_id: item, occurred_at: at } = cut(id, 1, { checked: true });
    there.set(item, { version: 1, title: 'Hito', content, validation: 'observed', at });
    forget(store, id);
    await sync();
    assert.equal(there.has(item), stays);
    there.clear();
  }
});

test('without the state of the entries, one with a version of others waits, and the sync asks when it has no answer', async () => {
  const { id } = save(), other = save({ source: { plugin: 'p', id: 'y' } }), known = kairos.state.authMe;
  await sync();
  edit(id, { content: THEIRS });
  await sync();
  correct(store, id, { body: 'mi corrección' }); correct(store, other.id, { body: 'la otra' });
  kairos.state.authMe = () => ({ status: 200, body: AUTH_ME });
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
  const report = await sync();
  assert.deepEqual([report.state, report.sent, report.pending, remote(id).content, remote(other.id).content], ['unsupported', 1, 1, THEIRS, 'la otra']);
  kairos.state.authMe = known;
  for (const name of ['local', 'state']) rmSync(join(repo, '..', name, 'kairos-mem', 'auth-me'), { recursive: true, force: true });
  await sync();
  assert.deepEqual([remote(id).content, Boolean(state(id).conflict)], [THEIRS, true]);
});

test('one that changes here while Kairos answers waits for the next sync, without a conflict', async () => {
  const { id } = session('uno');
  await sync();
  edit(id, { validation: 'validated' });
  await sync();
  const { tool } = kairos.state;
  kairos.state.tool = (name, args) => { if (name === 'get_observations') { kairos.state.tool = tool; session('dos'); } return tool(name, args); };
  await sync();
  assert.equal(state(id).conflict, undefined);
  await sync();
  assert.match(remote(id).content, /dos/);
});

test('the mark of a compared upload ends with that upload', async () => {
  const { id } = save({ body: 'HERE' }), { tool } = kairos.state;
  await sync();
  older('HERE', SECRET);
  // The upload of what the filter cleaned was cut, and then refused.
  store.scrub();
  cut(id, 2, { ...state(id), state: 'uncertain', checked: true });
  kairos.state.tool = (name, args) => name === 'remember' ? { result: { content: [], structuredContent: { error: { code: 'forbidden' } }, isError: true } } : tool(name, args);
  await sync();
  assert.deepEqual([state(id).remote_secret, state(id).checked], ['refused', undefined]);
  kairos.state.tool = tool;
  edit(id, { content: THEIRS });
  await sync();
  const key = state(id).item_id;
  forget(store, id);
  assert.deepEqual([(await sync()).deleted, there.get(key).content], [0, THEIRS]);
});

test('if Kairos does not show whose text is there, the deletion of a cut upload waits', async () => {
  const { id } = save(), { item_id: item } = cut(id, 1, { checked: true });
  there.set(item, { version: 1, title: 'Hito', content: THEIRS, validation: 'observed', at: '2026-12-01T10:00:00Z' });
  Object.assign(there, { receipts: true, limits: { maxBytes: 1, legacy: true } });
  forget(store, id);
  const report = await sync();
  assert.deepEqual([report.deleted, report.rejections.length, there.get(item).content, tombstoneStatus(store).pending], [0, 1, THEIRS, 1]);
});

test('a cut upload of an earlier version over the version 1 ends, also without the state of the entries', async () => {
  for (const states of [true, false]) {
    if (!states) { kairos.state.authMe = () => ({ status: 200, body: AUTH_ME }); await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env }); }
    const { id } = save({ source: { plugin: 'p', id: String(states) } });
    await sync();
    correct(store, id, { body: 'mi corrección' });
    cut(id, 2);
    await sync();
    assert.deepEqual([states, remote(id).content, state(id).state, state(id).conflict], [states, 'mi corrección', 'synced', undefined]);
    correct(store, id, { body: 'otra' });
    await sync();
    assert.equal(remote(id).content, 'otra');
  }
});

test('a cut upload of an earlier version waits if its text was seen there, and ends in a Kairos that never gave states', async () => {
  const known = kairos.state.authMe, plain = () => ({ status: 200, body: AUTH_ME });
  const { id } = save();
  await sync();
  edit(id, { content: THEIRS });
  await sync();
  correct(store, id, { body: 'mi corrección' });
  cut(id, 3);
  kairos.state.authMe = plain;
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
  assert.deepEqual([(await sync()).pending, remote(id).content], [1, THEIRS]);
  kairos.state.authMe = known;
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
  await sync();
  assert.deepEqual([remote(id).content, Boolean(state(id).conflict)], [THEIRS, true]);

  kairos.state.authMe = plain;
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
  const other = save({ source: { plugin: 'p', id: 'y' } }).id;
  await sync();
  correct(store, other, { body: 'dos' });
  await sync();
  correct(store, other, { body: 'tres' });
  const { payload, ...event } = cut(other, 3);
  store.patch(other, { sync: { ...state(other), event, state: 'rejected', server_code: 'forbidden', reason: 'no', rejected_at: '2026-12-26T10:00:00Z' } });
  await sync('--retry-rejected');
  assert.deepEqual([remote(other).content, remote(other).version, state(other).state], ['tres', 3, 'synced']);
});

test('what is recovered in Kairos is replaced only if it is the text that went up from here', async () => {
  // Without a new version: how Kairos brings back a memory with its origin.
  for (const [name, back, goes] of [['its text', {}, true], ['its text, archived', { archived: true }, true], ['another text', { content: THEIRS }, false], ['without a new version', null, true]]) {
    const { id } = save({ source: { plugin: 'p', id: name } });
    await sync();
    const key = state(id).item_id;
    if (back) edit(id, { deleted: true }); else there.set(key, { ...there.get(key), deleted: true });
    await sync();
    assert.equal(state(id).remote_deleted, true);
    if (back) edit(id, { deleted: false, ...back }); else there.set(key, { ...there.get(key), deleted: false });
    await sync();
    assert.deepEqual([name, state(id).remote_deleted, state(id).remote_archived, state(id).conflict], [name, undefined, back?.archived, undefined]);
    correct(store, id, { body: 'mi corrección' });
    await sync(); await sync();
    assert.deepEqual([name, remote(id).content, Boolean(state(id).conflict)], [name, goes ? 'mi corrección' : THEIRS, !goes]);
  }
});

test('what was cleaned while it was deleted in Kairos: its text is asked for only when it is back, and doctor says what may stay', async () => {
  const withText = () => kairos.toolCalls().filter(call => call.body.params.arguments.include_content).length;
  for (const fits of [true, false]) {
    const { id } = save({ body: 'HERE', source: { plugin: 'p', id: String(fits) } });
    await sync();
    const key = state(id).item_id;
    there.set(key, { ...there.get(key), content: SECRET });
    edit(id, { deleted: true });
    await sync();
    const { base, ...rest } = state(id);
    store.patch(id, { sync: rest });  // the print is the one of the text that went up, which the next line changes
    older('HERE', SECRET);
    await sync();
    const before = withText();
    await sync(); await sync();
    assert.equal(withText(), before);
    if (!fits) there.limits = { maxBytes: 400 };
    edit(id, { deleted: false });
    await sync(); await sync();
    there.limits = {};
    await sync();
    assert.deepEqual([fits, remote(id).content, syncStatus(store).remote_secrets.includes(id)], [fits, fits ? store.get(id).body : SECRET, !fits]);
  }
});

test('a clean text that Kairos refused can be tried again after the entry is deleted and recovered there', async () => {
  const { id } = save({ body: 'HERE' }), { tool } = kairos.state;
  await sync();
  there.set(state(id).item_id, { ...remote(id), content: SECRET });
  older('HERE', SECRET);
  kairos.state.tool = (name, args) => name === 'remember' ? { result: { content: [], structuredContent: { error: { code: 'forbidden' } }, isError: true } } : tool(name, args);
  await sync();
  assert.equal(state(id).remote_secret, 'refused');
  kairos.state.tool = tool;
  edit(id, { deleted: true });
  await sync();
  edit(id, { deleted: false });
  await sync();
  assert.deepEqual([state(id).remote_secret, remote(id).content], ['refused', SECRET]);
  await sync('--retry-rejected'); await sync();
  assert.deepEqual([remote(id).content, state(id).remote_secret], [store.get(id).body, undefined]);
});
