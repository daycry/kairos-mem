// The tags and the category of an entry can change here and in Kairos: what each side did stays.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AUTH_ME, observationReply, startFakeKairos, toolError } from './helpers/fake-kairos.mjs';
import { fetchAuthMe } from '../lib/authme.mjs';
import { run } from '../lib/cli.mjs';
import { correct, validate } from '../lib/memory/curation.mjs';
import { eventOf } from '../lib/memory/sync.mjs';
import { openStore } from '../lib/store.mjs';

const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');
let kairos, repo, env, store, there;

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(async () => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-tags-'));
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(join(repo, '.kairos'));
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project', capture: 'summary' }));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state'), KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN };
  store = openStore(repo, { env });
  kairos.reset();
  there = new Map();
  there.answer = () => null;
  kairos.state.notes = () => [];
  kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, capabilities: { ...AUTH_ME.capabilities, features: { ...AUTH_ME.capabilities.features, observation_state: true } } } });
  // A Kairos that keeps what goes up, and refuses a version that is not the next one.
  kairos.state.tool = (name, args) => {
    const other = there.answer(name, args);
    if (other) return other;
    if (name === 'get_observations') return observationReply(args, id => there.has(id) ? { state: 'live', version: there.get(id).version, validation_status: there.get(id).payload.validation_status ?? 'observed', deleted: false, superseded_by: null, updated_at: '2026-12-25T10:00:00Z' } : null,
      { items: args.include_content ? args.ids.filter(id => there.has(id)).map(id => ({ ...there.get(id).payload, id, version: there.get(id).version, occurred_at: there.get(id).at })) : [] });
    if (name === 'event_status') return { result: { content: [], structuredContent: { found: false }, isError: false } };
    if (name === 'remember') {
      const { item_id: id, version, payload, occurred_at: at, event_id } = args.event, last = there.get(id);
      if (last?.event_id !== event_id && version !== (last?.version ?? 0) + 1) return toolError('Version conflict', { error: { code: 'conflict' } });
      there.set(id, { version, payload, at, event_id });
    }
    return { result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } };
  };
  await fetchAuthMe({ resource: kairos.url, token: TOKEN }, { env });
});

const sync = async (...args) => (await run(['sync', '--json', ...args], { cwd: repo, env })).stdout;
const save = (extra = {}) => store.put({ kind: 'decision', title: 'Hito', body: 'mi texto', tags: ['uno', 'dos'], source: { plugin: 'p', id: 'x' }, ...extra }).entry;
const session = decision => store.put({ kind: 'session', title: 'Sesión', body: '', source: { plugin: 'kairos-mem', id: 'session/s1' }, session_id: 's1',
  data: { journal: { runtime: 'claude', session_id: 's1', fecha: '2026-12-25', decisiones: [decision] } } }).entry;
const state = id => store.get(id).sync;
const remote = id => there.get(state(id).item_id);
const tags = id => [...(remote(id).payload.tags ?? [])].sort();
// As the portal does it: a new version, with the same text unless it says another.
const edit = (id, changes) => { const item = remote(id); there.set(state(id).item_id, { ...item, event_id: 'portal', version: item.version + 1, payload: { ...item.payload, ...changes } }); };
const clean = id => assert.equal(state(id).conflict, undefined);

test('the tags that changed in Kairos stay when the entry goes up again, every time', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['dos', 'kairos:rule'] });
  await sync();
  for (const body of ['otro', 'y otro', 'y otro más']) {
    correct(store, id, { body });
    await sync();
    clean(id);
    assert.deepEqual([remote(id).payload.content, tags(id)], [body, ['dos', 'kairos:rule']]);
  }
  validate(store, id, 'validated');
  await sync();
  assert.deepEqual([remote(id).payload.validation_status, tags(id)], ['validated', ['dos', 'kairos:rule']]);
});

test('the tags that change here go up with the ones that changed there', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['uno', 'dos', 'suya'] });
  await sync();
  save({ tags: ['uno', 'mía'] });
  await sync();
  clean(id);
  assert.deepEqual(tags(id), ['mía', 'suya', 'uno']);
  save({ tags: ['mía'] });  // only the tags
  await sync();
  assert.deepEqual(tags(id), ['mía', 'suya']);
  // One that was taken away here and comes back is new.
  save({ tags: ['mía', 'uno'] });
  await sync();
  assert.deepEqual(tags(id), ['mía', 'suya', 'uno']);
});

test('without changes there, the ones of here go up as they are', async () => {
  const { id } = save({ refs: [{ type: 'initiative', id: 'i1' }] });
  await sync();
  save({ tags: ['tres'], refs: [] });
  await sync();
  assert.deepEqual(tags(id), ['tres']);
  edit(id, { validation_status: 'validated' });
  await sync();
  save({ tags: [], body: 'otro' });
  await sync();
  assert.deepEqual([tags(id), remote(id).payload.content], [[], 'otro']);
});

test('several changes here before a sync are compared with what went up', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['uno', 'dos', 'suya'] });
  await sync();
  save({ tags: ['uno'] });
  save({ tags: ['tres'] });
  correct(store, id, { body: 'otro' });
  await sync();
  assert.deepEqual(tags(id), ['suya', 'tres']);
});

test('a session keeps the tags of Kairos, and the marks of its capture are the ones of here', async () => {
  const { id } = session('uno');
  await sync();
  edit(id, { tags: ['runtime:claude', 'suya', 'capture:full'] });
  await sync();
  for (const text of ['dos', 'tres']) {
    session(text);
    await sync();
    clean(id);
    assert.match(remote(id).payload.content, new RegExp(text));
    assert.deepEqual(tags(id), ['capture:summary', 'runtime:claude', 'suya']);
  }
});

test('a conflict keeps the tags of there too, whatever the user chooses', async () => {
  for (const choice of ['keep-local', 'take-remote']) {
    const { id } = save({ source: { plugin: 'p', id: choice } });
    await sync();
    edit(id, { content: 'su texto', tags: ['dos', 'suya'] });
    correct(store, id, { body: 'mi corrección' });
    await sync();
    assert.ok(state(id).conflict);
    await sync('--resolve', id, choice);
    await sync();
    clean(id);
    assert.deepEqual([choice, remote(id).payload.content, tags(id)], [choice, choice === 'keep-local' ? 'mi corrección' : 'su texto', ['dos', 'suya']]);
    correct(store, id, { body: 'la última' });
    await sync();
    assert.deepEqual([choice, remote(id).payload.content, tags(id)], [choice, 'la última', ['dos', 'suya']]);
  }
});

test('an upload that was cut keeps them, whether it arrived or not', async () => {
  for (const arrives of [true, false]) {
    const { id } = save({ source: { plugin: 'p', id: String(arrives) } });
    await sync();
    edit(id, { tags: ['dos', 'suya'] });
    await sync();
    correct(store, id, { body: 'cortado' });
    const { tool } = kairos.state;
    kairos.state.tool = (name, args) => { if (name !== 'remember') return tool(name, args); if (arrives) tool(name, args); return 'destroy'; };
    await sync();
    kairos.state.tool = tool;
    assert.equal(state(id).state, 'uncertain');
    save({ source: { plugin: 'p', id: String(arrives) }, tags: ['uno', 'dos', 'mía'], body: 'cambiado mientras' });
    await sync(); await sync();
    clean(id);
    assert.deepEqual([arrives, remote(id).payload.content, tags(id)], [arrives, 'cambiado mientras', ['dos', 'mía', 'suya']]);
  }
});

test('one that changed before this version of kairos-mem loses none of the two', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['uno', 'suya'] });
  await sync();
  save({ tags: ['uno', 'mía'] });
  const { tags: _, ...rest } = state(id);  // nobody wrote down which ones had gone up
  store.patch(id, { sync: rest });
  await sync();
  assert.deepEqual(tags(id), ['mía', 'suya', 'uno']);
});

test('two computers with the same text and other tags: the next change has the ones of both', async () => {
  const entry = { kind: 'decision', title: 'Hito', body: 'mi texto', tags: ['uno', 'mía'], source: { plugin: 'p', id: 'x' } };
  const { id } = store.put(entry).entry, { event } = eventOf(store.get(id), { projectId: 'my-project', version: 1 });
  there.set(event.item_id, { version: 1, event_id: 'other', at: '2026-12-25T10:00:00Z', payload: { ...event.payload, tags: ['uno', 'suya'] } });
  await sync(); await sync();
  clean(id);
  assert.deepEqual(tags(id), ['suya', 'uno']);
  correct(store, id, { body: 'otro' });
  await sync();
  assert.deepEqual(tags(id), ['mía', 'suya', 'uno']);
});

test('a tag of Kairos with a secret does not go up again as it was, nor is it kept here', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['uno', 'dos', 'password=Fixture-9182x'] });
  await sync();
  correct(store, id, { body: 'otro' });
  await sync();
  assert.ok(tags(id).length === 3 && !JSON.stringify(tags(id)).includes('9182x'), tags(id).join());
  assert.ok(!readFileSync(store.file, 'utf8').includes('9182x'));
});

test('no more than Kairos takes: the ones of there first', async () => {
  const { id } = save();
  await sync();
  const many = Array.from({ length: 63 }, (_, at) => `t${at}`);
  edit(id, { tags: ['uno', ...many] });
  await sync();
  save({ tags: ['uno', 'mía', 'otra'] });
  await sync();
  assert.deepEqual([remote(id).payload.tags.length, many.every(tag => tags(id).includes(tag))], [64, true]);
});

test('without the tags of Kairos to read, it waits', async () => {
  const { id } = save();
  await sync();
  edit(id, { tags: ['suya'] });
  await sync();
  correct(store, id, { body: 'otro' });
  await sync();
  correct(store, id, { body: 'y otro' });
  const before = remote(id).version;
  there.answer = name => name === 'get_observations' ? { status: 503, body: {} } : null;
  await sync();
  assert.equal(remote(id).version, before);
  there.answer = () => null;
  await sync();
  assert.deepEqual([remote(id).payload.content, tags(id)], ['y otro', ['suya']]);
});

const category = id => remote(id).payload.category;

test('the category that changed in Kairos stays, until it changes here', async () => {
  const { id } = save({ category: 'interfaz' });
  await sync();
  edit(id, { category: 'seguridad' });
  await sync();
  for (const body of ['otro', 'y otro']) {
    correct(store, id, { body });
    await sync();
    clean(id);
    assert.deepEqual([remote(id).payload.content, category(id)], [body, 'seguridad']);
  }
  validate(store, id, 'validated');
  await sync();
  assert.deepEqual([remote(id).payload.validation_status, category(id)], ['validated', 'seguridad']);
});

test('the category that changes only here goes up, also when it comes from the kind', async () => {
  const { id } = save();
  await sync();
  assert.equal(category(id), 'decision');
  save({ kind: 'lesson' });
  await sync();
  assert.equal(category(id), store.get(id).kind);
  edit(id, { validation_status: 'validated' });
  await sync();
  save({ kind: 'lesson', category: 'interfaz' });
  await sync();
  clean(id);
  assert.equal(category(id), 'interfaz');
});

test('with another category on each side the user decides', async () => {
  for (const [choice, wins] of [['keep-local', 'mía'], ['take-remote', 'suya']]) {
    const source = { plugin: 'p', id: choice }, { id } = save({ source, category: 'interfaz' });
    await sync();
    edit(id, { category: 'suya' });
    await sync();
    save({ source, category: 'mía' });
    await sync(); await sync();
    assert.deepEqual([choice, category(id), Boolean(state(id).conflict)], [choice, 'suya', true]);
    await sync('--resolve', id, choice);
    await sync();
    clean(id);
    assert.deepEqual([choice, category(id)], [choice, wins]);
    correct(store, id, { body: 'la última' });
    await sync();
    clean(id);
    assert.deepEqual([choice, remote(id).payload.content, category(id)], [choice, 'la última', wins]);
  }
});

test('the same new category on both sides is not a conflict', async () => {
  const { id } = save({ category: 'interfaz' });
  await sync();
  edit(id, { category: 'seguridad' });
  await sync();
  save({ category: 'seguridad', body: 'otro' });
  await sync();
  clean(id);
  assert.deepEqual([remote(id).payload.content, category(id)], ['otro', 'seguridad']);
});

test('a session always goes up with its own category', async () => {
  const { id } = session('uno');
  await sync();
  edit(id, { category: 'otra' });
  await sync();
  session('dos');
  await sync();
  clean(id);
  assert.deepEqual([/dos/.test(remote(id).payload.content), category(id)], [true, 'agent-session']);
});

test('an upload that was cut keeps the category of Kairos', async () => {
  const { id } = save({ category: 'interfaz' });
  await sync();
  edit(id, { category: 'seguridad' });
  await sync();
  correct(store, id, { body: 'cortado' });
  const { tool } = kairos.state;
  kairos.state.tool = (name, args) => name === 'remember' ? 'destroy' : tool(name, args);
  await sync();
  kairos.state.tool = tool;
  correct(store, id, { body: 'después' });
  await sync(); await sync();
  clean(id);
  assert.deepEqual([remote(id).payload.content, category(id)], ['después', 'seguridad']);
});
