// L6: search in three layers over the local store, and the server part of scope all/server.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';
import { search, searchLocal, timeline, validateQuery } from '../lib/memory/search.mjs';
import { rootFinder, roots } from '../lib/memory/text.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
let home, env, repo, store;
const put = (id, extra = {}) => store.put({ kind: 'decision', title: `Entrada ${id}`, body: 'cuerpo neutro', source: { plugin: 'test', id }, ...extra }).entry;
const usage = promise => assert.rejects(promise, error => error instanceof ContractError && error.code === 'usage');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-search-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  store = openStore(repo, { env });
});

describe('layer 1: the index', () => {
  test('a title match ranks above a body match; entries without a match are left out; no body in the hits', async () => {
    put('body', { body: 'Hablamos de la migración de tokens en el almacén.' });
    put('title', { title: 'Migración de tokens por resource' });
    put('none', { body: 'otra cosa' });
    const { items, partial } = await search(store, { query: 'migración tokens' });
    assert.deepEqual(items.map(item => item.source.id), ['title', 'body']);
    assert.equal(partial, false);
    assert.equal('body' in items[0], false);
    assert.equal(items[0].origin, 'local');
  });

  test('a rare word weighs more than one that every entry has', async () => {
    put('rare', { title: 'Otra cosa', body: 'La cache va en redis.' });
    for (let i = 0; i < 6; i++) put(`common${i}`, { title: 'La cache del proyecto', body: 'Nada más.' });
    assert.equal((await search(store, { query: 'cache redis' })).items[0].source.id, 'rare');
  });

  test('roots match across word forms and accents', async () => {
    put('a', { body: 'Decidimos migrar la configuración.' });
    assert.equal((await search(store, { query: 'decidido configuracion' })).items.length, 1);
  });

  test('any alphabet is searched by its words, and by pairs of letters where words have no spaces', async () => {
    put('es', { title: 'Caché en SQLite', body: 'Decidimos usarla.' });
    put('ru', { title: 'База данных', body: 'Мы решили использовать базу для кэша.' });
    put('zh', { title: '使用SQLite数据库', body: '我们决定使用缓存。'.repeat(60) + '最后选择了索引。' });
    put('ja', { title: 'データベース', body: '結果はキャッシュに保存する。' });
    put('ko', { title: '데이터베이스를 사용', body: '캐시에 저장.' });
    put('hi', { title: 'डेटाबेस', body: 'हम कैश का उपयोग करेंगे।' });
    for (const [query, ids] of Object.entries({ базу: ['ru'], 缓存: ['zh'], キャッシュ: ['ja'], 데이터베이스: ['ko'], कैश: ['hi'], sqlite: ['es', 'zh'], 库: ['zh'], Ελλάδα: [], '¿?': [] })) {
      assert.deepEqual((await search(store, { query })).items.map(item => item.source.id).sort(), ids, query);
    }
    assert.match((await search(store, { query: '索引' })).items[0].excerpt, /索引/, 'far inside a text without spaces');
  });

  test('a word whose root is a common word does not find that common word', async () => {
    put('sound', { title: 'Fallo del sonido' });
    put('others', { title: 'Conexiones', body: 'Los tipos son estos, con los tests.' });
    for (const query of ['sonido', 'arreglar sonido']) assert.deepEqual((await search(store, { query })).items.map(item => item.source.id), ['sound'], query);
    assert.deepEqual((await search(store, { query: 'losing cones' })).items, []);
    assert.deepEqual((await search(store, { query: 'son' })).items.map(item => item.source.id), ['others']);
  });

  test('an emoji does not hide the word that follows it, and is not a word', async () => {
    put('warning', { title: '⚠️Migrar la base' });
    put('keycap', { title: '1️⃣Migrar el índice' });
    put('heart', { title: '❤️ gracias' });
    assert.deepEqual((await search(store, { query: 'migrar' })).items.map(item => item.source.id).sort(), ['keycap', 'warning']);
    assert.deepEqual((await search(store, { query: '⚠️' })).items, []);
  });

  test('a long query gives what a short one does, and an entry with wrong fields does not break it', async () => {
    put('zh', { title: '缓存', body: '数据……'.repeat(300) + '最后选择了索引。' });
    const long = Array.from({ length: 300 }, (_, index) => String.fromCodePoint(0x5000 + index)).join('') + ' 索引 缓存';
    assert.deepEqual((await search(store, { query: long })).items.map(item => item.source.id), ['zh']);
    assert.match((await search(store, { query: '索引' })).items[0].excerpt, /索引/, 'signs that are longer once normalized');
    put('ja', { title: 'メモ', body: ('データベース'.repeat(80) + 'ガラス').normalize('NFD') });
    assert.match((await search(store, { query: 'ガラス' })).items[0].excerpt, /ガラス/, 'text with its marks apart');
    assert.match((await search(store, { query: '择' })).items[0].excerpt, /择/, 'one letter inside a longer word');
    writeFileSync(store.file, readFileSync(store.file, 'utf8').replace('"relations":[]', '"relations":[null]'));
    rmSync(store.indexFile, { force: true });
    assert.equal(searchLocal(openStore(repo, { env }), validateQuery({ query: '缓存' })).items.length, 1);
  });

  test('a query of only common or short words finds the entries that have them, not all', async () => {
    put('c', { title: 'Compilar en C', body: 'neutro' });
    put('other', { title: 'Compilar en Rust', body: 'neutro' });
    put('area-c', { area: 'C', body: 'neutro' });
    put('area-go', { area: 'Go', body: 'neutro' });
    assert.deepEqual((await search(store, { query: 'C' })).items.map(item => item.source.id).sort(), ['area-c', 'c']);
    assert.deepEqual((await search(store, { query: 'the' })).items, []);
    assert.deepEqual((await search(store, { area: 'C' })).items.map(item => item.source.id), ['area-c']);
  });

  test('the fast search finds the same words as splitting every text', () => {
    const texts = ['Decidimos migrar las migraciones', 'unas cachés, cacheado y caching', 'prefix_cache-es', 'nada', 'Straße Łódź', '缓存数据库 cache', '⚠️cache', '', null];
    for (const wanted of [roots('cache migrar decidido straße lodz 数据'), roots('cache migrar 数据 ' + 'abcdefghijklmnopqrstuvwxyz'.replace(/./g, 'x$& ')), roots('cache 数据库缓存' + Array.from({ length: 40 }, (_, index) => String.fromCodePoint(0x5000 + index)).join(''))])
    for (const text of texts) assert.deepEqual(new Set(rootFinder(wanted)(text)), new Set([...roots(text)].filter(item => wanted.has(item))), String(text));
  });

  test('the excerpt is at most 240 characters around the first match', async () => {
    put('long', { body: 'x '.repeat(400) + 'clave del asunto ' + 'y '.repeat(400) });
    const [hit] = (await search(store, { query: 'asunto' })).items;
    assert.ok(hit.excerpt.length <= 242);
    assert.match(hit.excerpt, /asunto/);
  });

  test('a file finds what lists it and what names it, decisions before sessions', async () => {
    const ids = async file => (await search(store, { file })).items.map(item => item.source.id);
    put('session', { kind: 'session', title: 'Sesión sin iniciativa: 1 turno(s)', body: '# Journal\n\n> aviso\n\n## Resumen\n\nSesión\n\n## Decisiones\n- Usaremos JSONL', files: ['lib/store.mjs'] });
    put('named', { kind: 'decision', body: `${'Relleno del texto. '.repeat(30)}El índice de \`store.mjs\` se rehace solo.` });
    put('listed', { kind: 'decision', body: 'Sin nombrarlo.', files: ['lib/store.mjs'] });
    put('other', { kind: 'decision', body: 'Es de otra carpeta: app/store.mjs, store.mjs.map y mystore.mjs.' });
    put('path', { kind: 'lesson', body: 'Lee lib\\store.mjs.' });
    assert.deepEqual((await ids('lib/store.mjs')).slice(0, 1), ['listed']);
    assert.deepEqual((await ids('lib/store.mjs')).slice(1, 3).sort(), ['named', 'path']);
    assert.deepEqual((await ids('lib/store.mjs')).slice(3), ['session']);
    assert.equal((await ids(join(store.partition.root, 'lib', 'store.mjs'))).length, 4);  // as the clients give it
    assert.deepEqual(await ids('src/store.mjs'), ['named']);  // without a folder it may be any; with another, no
    const items = (await search(store, { file: 'lib/store.mjs' })).items;
    assert.match(items.find(item => item.source.id === 'named').excerpt, /El índice de `store\.mjs` se rehace solo\./);
    assert.equal(items.find(item => item.source.id === 'session').excerpt, '## Decisiones - Usaremos JSONL');
    assert.deepEqual((await search(store, { file: 'lib/store.mjs', query: 'JSONL' })).items.map(item => item.source.id), ['session']);
  });

  test('area by normalized token prefix, file by path suffix, kind and since', async () => {
    put('a', { area: 'Estimación / calibración', files: ['lib/store.mjs'] });
    put('b', { area: 'auth', kind: 'lesson', files: ['src/lib/tokens.mjs'] });
    assert.deepEqual((await search(store, { area: 'estimacion' })).items.map(item => item.source.id), ['a']);
    assert.deepEqual((await search(store, { file: 'tokens.mjs' })).items.map(item => item.source.id), ['b']);
    assert.deepEqual((await search(store, { file: 'lib/tokens.mjs' })).items.map(item => item.source.id), ['b']);
    assert.deepEqual((await search(store, { area: 'auth', kind: ['decision'] })).items, []);
    assert.equal((await search(store, { area: 'auth', since: '2999-01-01' })).items.length, 0);
  });

  test('superseded entries are left out of the index but reachable by id', async () => {
    const old = put('old', { title: 'Usar SQLite' });
    const fresh = put('new', { title: 'Usar JSONL' });
    store.patch(old.id, { superseded_by: fresh.id });
    assert.deepEqual((await search(store, { query: 'usar' })).items.map(item => item.id), [fresh.id]);
    assert.equal((await search(store, { id: old.id })).items[0].superseded_by, fresh.id);
  });

  test('secrets never reach a hit', async () => {
    put('s', { title: 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123', body: 'password: Sup3rS3cr3t0!!x' });
    const text = JSON.stringify(await search(store, { query: 'token' }));
    assert.equal(text.includes('ghp_ABCDEF'), false);
    assert.equal(text.includes('Sup3rS3cr3t0'), false);
  });

  test('limit caps the hits', async () => {
    for (let i = 0; i < 12; i++) put(`n${i}`, { title: `Nota común ${i}` });
    assert.equal((await search(store, { query: 'comun', limit: 5 })).items.length, 5);
  });

  test('invalid searches are usage errors', async () => {
    await usage(search(store, {}));
    await usage(search(store, { query: 'x', limit: 51 }));
    await usage(search(store, { query: 'x', scope: 'cloud' }));
    await usage(search(store, { query: 'x', kind: ['gossip'] }));
    await usage(search(store, { query: '' }));
    assert.throws(() => validateQuery([]), ContractError);
  });
});

describe('layers 2 and 3', () => {
  test('timeline gives the entries around one, by date', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'].map(id => put(id).id);
    const { anchor, items } = timeline(store, ids[2], { before: 1, after: 1 });
    assert.equal(anchor, ids[2]);
    assert.deepEqual(items.map(item => item.id), ids.slice(1, 4));
    assert.deepEqual(items.map(item => item.anchor), [false, true, false]);
    assert.deepEqual(timeline(store, 'km_missing'), { anchor: null, items: [] });
  });

  test('the detail carries the body, bounded by max_chars', () => {
    const entry = put('long', { body: 'z'.repeat(5000) });
    const [detail] = searchLocal(store, { id: entry.id, maxChars: 200 }).items;
    assert.equal(detail.body.length, 200);
    assert.equal(detail.truncated, true);
  });
});

describe('scope all and server', () => {
  const server = hits => ({ projectId: 'p', callTool: async (name, args) => { assert.equal(name, 'search'); assert.deepEqual(args.project_ids, ['p']);
    return { content: [], structuredContent: { items: hits }, isError: false }; } });

  test('without a session, all degrades to local with partial, and server is not_logged_in', async () => {
    put('a', { title: 'Tema local' });
    const result = await search(store, { query: 'tema', scope: 'all' });
    assert.deepEqual([result.items.length, result.partial, result.server], [1, true, 'not_logged_in']);
    await assert.rejects(search(store, { query: 'tema', scope: 'server' }), error => error.code === 'not_logged_in');
  });

  test('with a session, all merges Kairos hits after the local ones', async () => {
    put('a', { title: 'Tema local' });
    const result = await search(store, { query: 'tema', scope: 'all' }, { server: server([{ ref: 'k-1', title: 'Tema en Kairos', excerpt: 'x', category: 'decision', validation_status: 'validated' }]) });
    assert.deepEqual(result.items.map(item => item.origin), ['local', 'server']);
    assert.equal(result.items[1].validation_status, 'validated');
  });

  test('a failing Kairos only marks all as partial; server propagates the error', async () => {
    const failing = { projectId: 'p', callTool: async () => { throw new ContractError('transient', 'down'); } };
    const result = await search(store, { query: 'x', scope: 'all' }, { server: failing });
    assert.deepEqual([result.partial, result.server], [true, 'transient']);
    await assert.rejects(search(store, { query: 'x', scope: 'server' }, { server: failing }), error => error.code === 'transient');
  });
});

describe('as commands', () => {
  test('memory search, show and timeline', async () => {
    const entry = put('a', { title: 'Migración de tokens', body: 'detalle completo' });
    const cli = async (...args) => {
      const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      const [code] = await once(child, 'close');
      return { code, out };
    };
    assert.match((await cli('memory', 'search', 'tokens')).out, new RegExp(`Migración de tokens · ${entry.id}`));
    assert.equal(JSON.parse((await cli('memory', 'search', 'tokens', '--json')).out).items[0].id, entry.id);
    assert.match((await cli('memory', 'show', entry.id)).out, /detalle completo/);
    assert.match((await cli('memory', 'timeline', entry.id)).out, /^>/m);
    assert.equal((await cli('memory', 'show', 'km_missing')).code, 64);
  });
});

test('T33 C7 invalid remote hits', async () => {
  const { searchServer } = await import('../lib/memory/search.mjs');
  const items = [{}, { id: 'a', created_at: 'yesterday' }, { ref: 'b', updated_at: '2026-01-02T00:00:00Z' }];
  const hits = await searchServer({ limit: 3 }, { callTool: async () => ({ structuredContent: { items } }) });
  assert.deepEqual(hits.map(hit => [hit.id, hit.created_at]), [['a', null], ['b', items[2].updated_at]]);
});

test('T33 C11 accepts an existing date with an RFC 3339 time', async () => {
  const { validateQuery } = await import('../lib/memory/search.mjs');
  assert.equal(validateQuery({ query: 'x', since: '2024-02-29T12:00:00Z' }).since, '2024-02-29T12:00:00Z');
});

test('T33 R5 since validates only the calendar prefix required by v1', () => {
  for (const since of ['2026-01-15T10:00:00', '2026-01-15T10:00Z', '2026-01-15 10:00:00Z']) {
    assert.equal(validateQuery({ query: 'x', since }).since, since);
  }
  for (const since of ['2026-99-99', '2026-02-29T10:00Z']) assert.throws(() => validateQuery({ query: 'x', since }), ContractError);
});
