// L7 (CA-80): curation of the local memory and lesson candidates (port-journal-spec.md §12).
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';
import { ackCandidate, allCandidates, candidates, categoryOf, correct, dedupe, forget, joinAcks, promote, settleAcks, supersede, validate } from '../lib/memory/curation.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
let home, env, repo, store;
const put = (id, extra = {}) => store.put({ kind: 'decision', title: `Entrada ${id}`, body: 'cuerpo', source: { plugin: 'test', id }, ...extra }).entry;
const session = (sid, fecha, journal) => store.put({ kind: 'session', title: 'Sesión', body: 'b', session_id: sid, source: sessionSource(sid),
  data: { journal: { fecha, decisiones: [], pendientes: [], ...journal } } }).entry;
const usage = fn => assert.throws(fn, error => error instanceof ContractError && error.code === 'usage');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-cur-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  store = openStore(repo, { env });
});

describe('curation (CA-80)', () => {
  test('validate, correct, promote and supersede change the entry, never the canon', () => {
    const a = put('a'), b = put('b');
    assert.equal(validate(store, a.id).validation_status, 'validated');
    const corrected = correct(store, a.id, { body: 'cuerpo corregido' });
    assert.deepEqual([corrected.id, corrected.validation_status, store.get(a.id).body], [a.id, 'corrected', 'cuerpo corregido']);
    assert.equal(promote(store, b.id, 'workflow').promoted, 'workflow');
    assert.equal(supersede(store, a.id, b.id).superseded_by, b.id);
    assert.equal(existsSync(join(repo, 'docs')), false);
    usage(() => validate(store, a.id, 'true'));
    usage(() => promote(store, a.id, 'law'));
    usage(() => validate(store, 'km_missing'));
    usage(() => correct(store, a.id, {}));
  });

  test('forget removes the text for good; a synced entry leaves a tombstone without text for the sync', () => {
    const local = put('local', { body: 'secreto local' });
    assert.equal(forget(store, local.id), true);
    assert.equal(readFileSync(store.file, 'utf8').includes('secreto local'), false);
    const synced = put('synced', { body: 'secreto subido' });
    store.patch(synced.id, { sync: { state: 'synced', event_id: 'e1', item_id: 'i1', version: 1 } });
    forget(store, synced.id);
    const tombstones = readFileSync(join(store.dir, 'forgotten.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(tombstones.map(item => item.id), [synced.id]);
    assert.equal(JSON.stringify(tombstones).includes('secreto'), false);
  });

  test('dedupe finds near-duplicates of the same kind and, with apply, supersedes the older ones', () => {
    const old = put('old', { title: 'Usar JSONL con índice para el almacén local', body: 'porque Node 20.12 no trae sqlite' });
    const fresh = put('new', { title: 'Usar JSONL con índice para el almacén local', body: 'porque Node 20.12 no trae sqlite estable' });
    put('other', { title: 'Tokens por resource canónico', body: 'uno por instancia' });
    put('lesson', { kind: 'lesson', title: 'Usar JSONL con índice para el almacén local', body: 'porque Node 20.12 no trae sqlite' });
    const listed = dedupe(store);
    assert.deepEqual(listed.groups, [{ keep: fresh.id, superseded: [old.id] }]);
    assert.equal(store.get(old.id).superseded_by, null);
    dedupe(store, { apply: true });
    assert.equal(store.get(old.id).superseded_by, fresh.id);
  });
});

describe('lesson candidates', () => {
  // The fingerprints that 1.3.0 gave: it did not see the letters of other alphabets nor signs like µ.
  const EARLIER = { 'Decidimos usar siempre JSONL con índice': 'c_18f5e4de7bb8', '1️⃣ Migrar la base de datos': 'c_a82c21204f3e', 'Queremos ⚠️revisar siempre la caché': 'c_2da6071ff7a9',
    'Decidimos esperar 50µs entre envíos': 'c_9dd4940aea63', 'We use Straße names in Łódź always': 'c_20dee78eaf83', 'Decidimos Δt fijo siempre': 'c_c39bd4b9fd14', 'Usar 数据库 con SQLite y Redis': 'c_f472f319ab83' };
  const titles = () => candidates(store).items.map(item => item.title).sort();
  const decidedBefore = decisions => writeFileSync(join(store.dir, 'candidates-ack.json'), JSON.stringify(decisions));

  test('a candidate decided with 1.3.0 or 1.4.0 does not come back', () => {
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: Object.keys(EARLIER) });
    assert.equal(candidates(store).items.length, Object.keys(EARLIER).length);
    const before = Object.fromEntries(candidates(store).items.map(item => [item.title, item.fingerprint]));
    for (const title of ['Decidimos usar siempre JSONL con índice', '1️⃣ Migrar la base de datos', 'Queremos ⚠️revisar siempre la caché']) assert.equal(before[title], EARLIER[title], 'only words of 1.3');
    decidedBefore(Object.fromEntries(Object.values(EARLIER).map(item => [item, { decision: 'rejected', occurrences: 2 }])));
    assert.deepEqual(candidates(store).items, []);
    decidedBefore(Object.fromEntries(Object.values(EARLIER).map(item => [item, { decision: 'deferred', occurrences: 1 }])));
    assert.equal(candidates(store).items.length, Object.keys(EARLIER).length, 'deferred, with more evidence since');
  });

  test('each candidate has its own fingerprint, whatever others there are, and is decided alone', () => {
    const [signs, plain] = ['Esperar 50µs entre envíos', 'Esperar 50 entre envíos'];
    const all = [signs, plain, 'Usar 数据库索引缓存 con SQLite y Redis', 'Usar SQLite y Redis', 'Usar 缓存表文件夹 con SQLite y Redis', 'øł đß', 'łø ßđ'];
    const of = title => candidates(store, { minSessions: 1 }).items.find(item => item.title === title).fingerprint;
    session('a', '2026-12-10', { decisiones: [signs] });
    const alone = of(signs);
    for (const sid of ['b', 'c']) session(sid, '2026-12-11', { decisiones: all });
    session('older', '2026-12-01', { decisiones: [...all].reverse() });
    assert.equal(of(signs), alone);
    assert.equal(new Set(candidates(store).items.map(item => item.fingerprint)).size, all.length);
    ackCandidate(store, { fingerprint: of(plain), decision: 'rejected' });
    assert.deepEqual(titles(), all.filter(item => item !== plain).sort());
    ackCandidate(store, { fingerprint: alone, decision: 'rejected' });
    assert.deepEqual(titles(), all.filter(item => item !== plain && item !== signs).sort());
  });

  test('an earlier decision is only for the candidate that had that fingerprint', () => {
    const [first, later] = ['使用SQLite和Redis缓存数据', '不要在SQLite里保存Redis的密钥列表'], id = 'c_948c5b93f5d0';
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: [first] });
    for (const sid of ['c', 'd', 'e']) session(sid, '2026-12-11', { decisiones: [later] });
    decidedBefore({ [id]: { decision: 'deferred', occurrences: 2 } });
    assert.deepEqual(titles(), [later], 'the new text is not hidden');
    ackCandidate(store, { fingerprint: id, decision: 'accepted', canon_id: 'LES-2' });  // custom-agents, with the one it proposed
    assert.deepEqual(store.list({ kind: 'session' }).map(record => store.get(record.id)).filter(entry => entry.canon_id).map(entry => entry.session_id).sort(), ['a', 'b']);
    assert.deepEqual(titles(), [later]);
  });

  test('an earlier decision of two candidates stays for the other one when one is decided again, or in a join', () => {
    const [signs, plain, other] = ['Esperar 50µs entre envíos', 'Esperar 50 entre envíos', 'Decidimos usar JSONL con índice'];
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: [signs, plain] });
    const id = candidates(store).items.find(item => item.title === plain).fingerprint;
    const before = { [id]: { decision: 'rejected', occurrences: 2 } };
    decidedBefore(before);
    assert.deepEqual(titles(), []);
    ackCandidate(store, { fingerprint: id, decision: 'accepted' });
    assert.deepEqual(titles(), []);

    decidedBefore(before);
    mkdirSync(join(home, 'other', '.git'), { recursive: true });
    const target = openStore(join(home, 'other'), { env });
    for (const sid of ['c', 'd']) target.put({ kind: 'session', title: 'S', body: 'b', session_id: sid, source: sessionSource(sid), data: { journal: { fecha: '2026-12-01', decisiones: [plain, other], pendientes: [] } } });
    ackCandidate(target, { fingerprint: id, decision: 'accepted' });
    joinAcks(store, target);
    target.adopt(store.list({ kind: 'session' }).map(record => store.get(record.id)), { keepSync: false });
    assert.deepEqual(candidates(target).items.map(item => item.title), [other]);
  });

  test('older entries that come from another store do not take an earlier decision', () => {
    const [decided, older] = ['使用SQLite和Redis缓存数据', '不要在SQLite里保存Redis的密钥列表'];
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: [decided] });
    for (const before of [() => settleAcks(store), () => joinAcks(openStore(join(home, 'empty'), { env }), store)]) {
      decidedBefore({ c_948c5b93f5d0: { decision: 'rejected', occurrences: 2 } });
      before();
      assert.match(readFileSync(join(store.dir, 'candidates-ack.json'), 'utf8'), /"full": true/);
    }
    for (const sid of ['c', 'd']) session(sid, '2026-12-01', { decisiones: [older] });
    assert.deepEqual(titles(), [older]);
  });

  test('a session with wrong lists does not stop the candidates of the others', () => {
    for (const [index, wrong] of [5, { a: 1 }, 'text', [null, 7, {}]].entries()) session(`w${index}`, '2026-12-09', { decisiones: wrong, pendientes: null });
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: ['Decidimos usar JSONL con índice'] });
    assert.deepEqual(titles(), ['Decidimos usar JSONL con índice']);
  });

  test('a candidate listed before updating can be decided with its earlier fingerprint', () => {
    const [title, other] = ['Decidimos esperar 50µs entre envíos', 'Decidimos Δt fijo siempre'];
    for (const sid of ['a', 'b']) session(sid, '2026-12-10', { decisiones: [title, other] });
    assert.equal(ackCandidate(store, { fingerprint: EARLIER[title], decision: 'accepted', canon_id: 'LES-1' }).fingerprint, EARLIER[title]);
    assert.deepEqual(titles(), [other]);
  });

  test('a pattern repeated in two distinct sessions is a candidate with its evidence; one session is not', () => {
    session('s1', '2026-12-10', { decisiones: ['Decidimos usar JSONL con índice para el almacén.'] });
    session('s2', '2026-12-12', { decisiones: ['Usamos JSONL con índice en el almacén, decidido.'], pendientes: ['Queda por revisar la CI.'] });
    session('s3', '2026-12-13', { pendientes: ['Queda por revisar la CI.', 'Queda por revisar la CI.'] });
    const { items } = candidates(store);
    const jsonl = items.find(item => /JSONL/.test(item.title));
    assert.ok(jsonl);
    assert.deepEqual(jsonl.evidence.map(item => item.session_id), ['s1', 's2']);
    assert.match(jsonl.fingerprint, /^c_[0-9a-f]{12}$/);
    assert.match(jsonl.body, /knowledge-curator decide/);
    const ci = items.find(item => /CI/.test(item.title));
    assert.equal(ci.occurrences, 2);  // s3 repeats it, but counts once
    assert.equal('field' in jsonl, false);
  });

  test('a pattern of a single root is not a pattern', () => {
    session('s1', '2026-12-10', { decisiones: ['ok'] });
    session('s2', '2026-12-11', { decisiones: ['ok'] });
    assert.deepEqual(allCandidates(store), []);
  });

  test('categories by lexical markers, first rule wins', () => {
    assert.equal(categoryOf('Eso no: en realidad va antes'), 'correccion_usuario');
    assert.equal(categoryOf('El error de CI se arregló subiendo el timeout'), 'resolucion_error');
    assert.equal(categoryOf('De momento dejamos el parche'), 'workaround');
    assert.equal(categoryOf('Bisect para aislar el fallo'), 'tecnica_depuracion');
    assert.equal(categoryOf('Siempre en inglés los commits'), 'convencion');
    assert.equal(categoryOf('Algo distinto'), 'otra');
  });

  test('ack: accepted links canon_id on the evidence and is not offered again; deferred comes back with new evidence', () => {
    session('s1', '2026-12-10', { decisiones: ['Decidimos firmar los commits con noreply.'], pendientes: ['Queda por mover el mapa de permisos.'] });
    session('s2', '2026-12-11', { decisiones: ['Decidimos firmar los commits con noreply.'], pendientes: ['Queda por mover el mapa de permisos.'] });
    const [first, second] = candidates(store).items;
    const accepted = ackCandidate(store, { fingerprint: first.fingerprint, decision: 'accepted', canon_id: 'LES-031' });
    assert.equal(accepted.linked, 2);
    for (const item of first.evidence) assert.equal(store.get(item.id).canon_id, 'LES-031');
    ackCandidate(store, { fingerprint: second.fingerprint, decision: 'deferred' });
    assert.deepEqual(candidates(store).items, []);
    const pending = second.title.includes('mapa') ? 'pendientes' : 'decisiones';
    session('s3', '2026-12-12', { [pending]: [second.title] });
    assert.deepEqual(candidates(store).items.map(item => item.fingerprint), [second.fingerprint]);
    assert.equal(existsSync(join(repo, 'docs', 'knowledge', 'approved')), false);
  });

  test('ack and paging refuse what does not fit', () => {
    session('s1', '2026-12-10', { decisiones: ['Decidimos firmar los commits.'] });
    session('s2', '2026-12-11', { decisiones: ['Decidimos firmar los commits.'] });
    const [item] = candidates(store).items;
    usage(() => ackCandidate(store, { fingerprint: 'nope', decision: 'accepted' }));
    usage(() => ackCandidate(store, { fingerprint: item.fingerprint, decision: 'maybe' }));
    usage(() => ackCandidate(store, { fingerprint: item.fingerprint, decision: 'rejected', canon_id: 'X' }));
    usage(() => ackCandidate(store, { fingerprint: 'c_000000000000', decision: 'rejected' }));
    usage(() => candidates(store, { cursor: 'garbage' }));
    usage(() => candidates(store, { limit: 0 }));
  });

  test('paging with a cursor walks every open candidate once', () => {
    for (let i = 0; i < 3; i++) for (const sid of ['a', 'b']) {
      const existing = store.findBySource('kairos-mem', `session/${sid}`);
      const before = existing?.data?.journal?.decisiones ?? [];
      session(sid, '2026-12-10', { decisiones: [...before, ['Firmar commits con noreply siempre.', 'Vendorizar contratos con hash y commit.', 'Probar timeouts por resultado, nunca por reloj.'][i]] });
    }
    const page1 = candidates(store, { limit: 2 });
    assert.equal(page1.items.length, 2);
    const page2 = candidates(store, { limit: 2, cursor: page1.cursor });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.cursor, null);
  });
});

describe('as commands', () => {
  test('memory validate, promote, forget --confirm and candidates', async () => {
    const a = put('a');
    const cli = async (...args) => {
      const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      const [code] = await once(child, 'close');
      return { code, out };
    };
    assert.match((await cli('memory', 'validate', a.id)).out, /validated/);
    assert.match((await cli('memory', 'promote', a.id, '--as', 'rule')).out, /rule/);
    assert.equal((await cli('memory', 'forget', a.id)).code, 64);
    assert.match((await cli('memory', 'forget', a.id, '--confirm')).out, /olvidada/);
    assert.match((await cli('memory', 'candidates')).out, /sin candidatas/);
    assert.deepEqual(readdirSync(repo), ['.git']);
  });
});
