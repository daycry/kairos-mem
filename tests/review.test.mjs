// `memory review`: what Kairos proposes to archive or to look at again, against the simulated server.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { AUTH_ME, startFakeKairos } from './helpers/fake-kairos.mjs';
import { run } from '../lib/cli.mjs';
import { openStore } from '../lib/store.mjs';

const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');
let kairos, repo, env, store;

const command = (...args) => run(['memory', 'review', ...args], { cwd: repo, env });
const json = async (...args) => { const { stdout, exit } = await command(...args, '--json'); return { exit, ...stdout }; };
const can = (permissions = ['read', 'write', 'publish', 'validate'], { review = true, scopes = AUTH_ME.key.scopes } = {}) => {
  kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, key: { ...AUTH_ME.key, scopes }, capabilities: { ...AUTH_ME.capabilities,
    projects: permissions ? { 'my-project': { permissions } } : {}, features: { ...AUTH_ME.capabilities.features, ...(review ? { review } : {}) } } } });
};
const propose = (title, extra = {}) => ({ id: randomUUID(), kind: 'archive', status: 'open', item_id: randomUUID(), title, validation_status: 'observed', reason: 'unused', created_at: '2026-12-20T10:00:00Z', snoozed_until: null, ...extra });
const asked = () => kairos.requests.filter(item => /\/review/.test(item.url));
const decisions = () => asked().filter(item => item.method === 'POST').map(item => item.body);

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-review-'));
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(join(repo, '.kairos'));
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' }));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state'), KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN };
  store = openStore(repo, { env });
  kairos.reset();
  can();
  kairos.state.review = { items: [propose('Los puertos no cambian'), propose('Una regla', { kind: 'review', validation_status: 'validated' })], measured_since: '2026-05-01' };
});

test('it lists what Kairos proposes, with the id of the entry of here, and decides nothing', async () => {
  const [first, second] = kairos.state.review.items;
  const { entry } = store.put({ kind: 'decision', title: 'x', body: 'y', source: { plugin: 'p', id: '1' } });
  store.patch(entry.id, { sync: { state: 'synced', item_id: first.item_id, version: 1 } });
  const { text } = await command();
  assert.match(text, new RegExp(`^- 2026-12-20 · archivarla · Los puertos no cambian\\n  propuesta ${first.id} · memoria ${entry.id}$`, 'm'));
  assert.match(text, new RegExp(`^- 2026-12-20 · ¿sigue valiendo\\? · Una regla · validada\\n  propuesta ${second.id} · memoria ${second.item_id}$`, 'm'));
  assert.match(text, /nada cambia hasta que decidas/);
  const result = await json();
  assert.deepEqual([result.exit, result.next_cursor, result.measured_since], [0, null, '2026-05-01']);
  assert.deepEqual(result.items[0], { id: first.id, kind: 'archive', status: 'open', item_id: first.item_id, entry_id: entry.id, title: first.title, validation_status: 'observed', reason: 'unused', created_at: first.created_at, snoozed_until: null });
  assert.equal(decisions().length, 0);
});

test('page by page, by state, and an empty one says whether Kairos has measured', async () => {
  kairos.state.review.items = Array.from({ length: 5 }, (_, at) => propose(`Nota ${at}`));
  const { text } = await command('--limit', '3');
  assert.match(text, /añade --cursor 3$/m);
  assert.deepEqual((await json('--limit', '3', '--cursor', '3')).items.map(item => item.title), ['Nota 3', 'Nota 4']);
  assert.equal((await command('--status', 'snoozed')).text, 'nada que revisar\n');
  kairos.state.review.measured_since = null;
  assert.match((await command('--status', 'rejected')).text, /aún no ha medido/);
  for (const args of [['--limit', '0'], ['--limit', '101'], ['--status', 'x'], ['--days', '3']]) assert.equal((await json(...args)).error.code, 'usage');
});

test('accept, snooze and reject, each with its id; repeating a reject changes nothing', async () => {
  const items = kairos.state.review.items = [propose('a'), propose('b', { kind: 'review' }), propose('c'), propose('d')];
  assert.match((await command('accept', items[0].id)).text, /archivada en Kairos\. Aquí se oculta en la próxima sincronización/);
  assert.match((await command('accept', items[1].id)).text, /sigue valiendo/);
  assert.match((await command('snooze', items[2].id, '--days', '7')).text, /a partir del \d{4}-\d\d-\d\d/);
  assert.match((await command('reject', items[3].id)).text, /rechazada/);
  assert.deepEqual(decisions(), [{ action: 'accept' }, { action: 'accept' }, { action: 'snooze', snooze_days: 7 }, { action: 'reject' }]);
  const again = await json('reject', items[3].id);
  assert.deepEqual(again, { exit: 0, id: items[3].id, action: 'reject', kind: 'archive', status: 'rejected', snoozed_until: null });
  assert.deepEqual(items.map(item => item.status), ['accepted', 'accepted', 'snoozed', 'rejected']);
});

test('with a Kairos that proposes nothing new, it says that a snoozed one does not come back by itself', async () => {
  const { items } = kairos.state.review, [{ id }] = items;
  assert.equal((await json()).archive_after_days, null);
  for (const [days, says] of [[180, false], [0, true]]) {
    kairos.state.review.days = days;
    assert.equal((await json()).archive_after_days, days);
    assert.equal(/no vuelve solo/.test((await command()).text), says);
    const { text } = await command('snooze', id);
    assert.equal(/^\S+: pospuesta hasta el \d{4}-\d\d-\d\d\. .*no vuelve solo/.test(text), says);
    assert.equal((await json('snooze', id)).archive_after_days, says ? 0 : undefined);
    items[0].status = 'open';
  }
  kairos.state.review.items = [];
  assert.equal((await command()).text, 'nada que revisar: este Kairos no propone nada nuevo ahora\n');
  // Not knowing it does not undo a decision that is already saved.
  kairos.state.review = { items, answer: record => record.method === 'GET' ? { status: 503, body: {} } : null };
  assert.deepEqual([(await json('snooze', id)).exit, items[0].status], [0, 'snoozed']);
});

test('without a valid id nothing is asked for', async () => {
  for (const args of [['accept'], ['accept', '../usage'], ['accept', '--', '-h'], ['accept', 'a', 'b'], ['all'], ['accept', 'a', '--days', '3'], ['snooze', 'a', '--days', '0'], ['snooze', 'a', '--days', '366'], ['reject', 'a', '--status', 'open']]) {
    const { exit, error } = await json(...args);
    assert.deepEqual([args.join(' '), exit, error.code], [args.join(' '), 64, 'usage']);
  }
  assert.equal(kairos.requests.length, 0);
});

test('without the capability, the session or the permission it says which one', async () => {
  const { id } = kairos.state.review.items[0];
  const cases = [
    [() => can(undefined, { review: false }), 7, /needs Kairos 0\.12\.0/],
    [() => can(['read', 'write']), 6, /no validate permission in the project my-project/],
    [() => can(['validate']), 6, /no read permission in the project my-project/, [[]]],
    [() => can(undefined, { scopes: ['read'] }), 6, /no validate permission/],
    [() => can(null), 6, /does not reach the project my-project/],
    [() => { kairos.state.authMe = () => ({ status: 401, body: {} }); }, 3, /kairos-mem login/],
    [() => { env = { LOCALAPPDATA: env.LOCALAPPDATA, XDG_STATE_HOME: env.XDG_STATE_HOME }; }, 2, /there is no session/],
  ];
  for (const [prepare, code, says, commands = [[], ['accept', id]]] of cases) {
    prepare();
    for (const args of commands) {
      const { exit, error } = await json(...args);
      assert.equal(exit, code, String(says));
      assert.match(error.message, says);
    }
  }
  assert.equal(asked().length, 0);
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema":1}');
  assert.deepEqual([(await json()).exit, asked().length], [64, 0]);
});

test('of a kind that it does not know it says that there are more, and never what a decision did', async () => {
  const [other] = kairos.state.review.items = [propose('de otro tipo', { kind: 'merge' }), propose('b'), propose('c')];
  const { text } = await command('--limit', '1');
  assert.match(text, /^1 más de un tipo que esta versión no conoce/);
  assert.match(text, /añade --cursor 1$/m);
  assert.doesNotMatch(text, /nada que revisar|de otro tipo/);
  assert.deepEqual([(await json('--limit', '1')).left_out, (await json()).left_out], [1, 1]);
  assert.match((await command('accept', other.id)).text, /Kairos lo ha anotado como accepted\. Míralo en el portal/);
  kairos.state.review.answer = record => record.method === 'POST' ? { status: 200, body: { id: kairos.state.review.items[1].id, kind: 'archive', status: 'rejected' } } : null;
  assert.doesNotMatch((await command('accept', kairos.state.review.items[1].id)).text, /archivada/);
});

test('to decide, the validate permission is enough', async () => {
  can(['validate']);
  assert.equal((await json('reject', kairos.state.review.items[0].id)).status, 'rejected');
});

test('what Kairos refuses, or a cut, is said as it is', async () => {
  const [stale, decided] = kairos.state.review.items = [propose('a', { stale: true }), propose('b', { status: 'accepted' })];
  const refused = async (...args) => { const { exit, error } = await json(...args); return [exit, error.server_code, error.message]; };
  let [exit, code, message] = await refused('accept', stale.id);
  assert.deepEqual([exit, code], [7, 'review_stale']);
  assert.match(message, /nothing changed/);
  [exit, code, message] = await refused('reject', decided.id);
  assert.deepEqual([exit, code], [7, 'review_conflict']);
  assert.match(message, /already decided/);
  assert.match((await refused('accept', randomUUID()))[2], /no proposal/);
  for (const answer of ['destroy', { status: 500, body: {} }]) {
    kairos.state.review.answer = record => record.method === 'POST' ? answer : null;
    [exit, , message] = await refused('reject', stale.id);
    assert.equal(exit, 8);
    assert.match(message, /run the same command again/);
    // Each snooze counts its days again: it is not repeated without looking.
    [exit, , message] = await refused('snooze', stale.id);
    assert.equal(exit, 8);
    assert.match(message, /--status snoozed before repeating it/);
  }
  kairos.state.review.answer = () => ({ status: 503, body: {}, headers: { 'Retry-After': '3' } });
  assert.deepEqual([(await json()).exit, (await json('accept', stale.id)).error.retry_after], [5, 3]);
  kairos.state.review.answer = () => ({ status: 200, body: { items: 'x' } });
  assert.equal((await json()).exit, 5);
  assert.equal((await json('accept', stale.id)).exit, 8);
});

test('a title cannot write on the terminal, give a secret nor give an order', async () => {
  kairos.state.review.items = [propose(`Uno\u001b[2J\n- 2026-01-01 · falsa password=Fixture-9182x ${TOKEN}\u202e`), propose('dos', { id: '../../x' }), propose('sin id', { id: undefined }), propose('nulo', { id: null }), propose(`${TOKEN.slice(0, 12)}\u200b${TOKEN.slice(12)}`), propose('', { status: 'open', reason: { a: 1 }, created_at: '\u001b[2J' }), propose('de otro tipo', { kind: 'merge' }), propose('tres', { kind: '\u001b[31m' })];
  const { text } = await command(), result = await json();
  assert.equal(result.items.length, 3);
  assert.deepEqual([result.items[2].title, result.items[2].reason, result.items[2].created_at], ['', null, null]);
  assert.match(text, /archivarla · \(sin título\)/);
  assert.doesNotMatch(text, /de otro tipo|tres/);
  for (const out of [text, JSON.stringify(result)]) for (const bad of ['\u001b', '\u202e', 'Fixture-9182x', TOKEN]) assert.ok(!out.includes(bad), JSON.stringify(bad));
  assert.doesNotMatch(text, /^- 2026-01-01/m);
});

test('the skill lets the agent list and explain, and leaves every decision to the person', () => {
  const skill = readFileSync(new URL('../skills/kairos-memory/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /kairos-mem memory review/);
  assert.match(skill, /No ejecutes `accept`, `snooze` ni `reject` por tu cuenta/);
});
