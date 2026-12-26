// The language of the messages and of the texts of an entry (lib/lang.mjs).
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';
import { deterministicSummary, discardReason, renderBody, storeInput } from '../lib/journal/entry.mjs';
import { COUNTS_ONLY, FILES_ONLY, PLACEHOLDER, TELLS, sessionWeight } from '../lib/journal/weight.mjs';
import { garbageSignature } from '../lib/journal/legacy.mjs';
import { memoryContext } from '../lib/memory/context.mjs';
import { searchLocal } from '../lib/memory/search.mjs';
import { deleteEvent, eventOf } from '../lib/memory/sync.mjs';

const CLI = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const before = process.env.KAIROS_MEM_LANG;
const use = lang => { process.env.KAIROS_MEM_LANG = lang; };
after(() => { if (before === undefined) delete process.env.KAIROS_MEM_LANG; else process.env.KAIROS_MEM_LANG = before; });

let home, env, repo;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-lang-'));
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
});

const draft = (extra = {}) => {
  const e = { fecha: '2026-12-23', session_id: 's1', reason: 'exit', iniciativa: 'n/a', turnos: 2, decisiones: [], pendientes: [], ficheros_tocados: [], commits: [],
    tareas_cambiadas: [], marcadores_cerrados: [], avisos: [], resumen_por: 'determinista', ...extra };
  return { ...e, resumen: deterministicSummary({ ...e, ficheros: e.ficheros_tocados }) };
};
const stored = e => ({ id: 'e1', created_at: '2026-12-23T10:00:00Z', updated_at: '2026-12-23T10:00:00Z', validation_status: 'observed', ...storeInput(e, { fuente: 'hook', runtime: 'claude-code' }) });

const doctor = extra => {
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(KAIROS|LC_|LANG)/.test(key)));
  return spawnSync(process.execPath, [CLI, 'doctor'], { cwd: repo, encoding: 'utf8', timeout: 60000,
    env: { ...base, ...env, HOME: home, USERPROFILE: home, ...extra } }).stdout;
};

test('the variable goes before the configuration, and the configuration before the system', () => {
  mkdirSync(join(home, '.kairos'));
  writeFileSync(join(home, '.kairos', 'config.json'), '{"language":"en"}');
  assert.match(doctor({ LANG: 'es_ES.UTF-8' }), /project: .* capture summary/);
  assert.match(doctor({ KAIROS_MEM_LANG: 'es' }), /proyecto: .* captura summary/);
  writeFileSync(join(home, '.kairos', 'config.json'), '{"language":"es"}');
  assert.match(doctor({ LANG: 'en_US.UTF-8' }), /proyecto: .* captura summary/);
});

test('without a setting, a Spanish system is Spanish and any other English', { skip: process.platform === 'win32' && 'Windows takes it from the account' }, () => {
  assert.match(doctor({ LANG: 'es_ES.UTF-8' }), /proyecto: /);
  assert.match(doctor({ LANG: 'de_DE.UTF-8' }), /project: /);
  assert.match(doctor({ LANG: 'C' }), /project: /);
});

test('a value that is not a language is ignored', () => {
  mkdirSync(join(home, '.kairos'));
  writeFileSync(join(home, '.kairos', 'config.json'), '{"language":"en"}');
  assert.match(doctor({ KAIROS_MEM_LANG: 'klingon' }), /project: /);
});

test('an English entry has no Spanish in its texts and weighs the same as the Spanish one', () => {
  const cases = [
    [{ turnos: 0 }, PLACEHOLDER], [{}, COUNTS_ONLY], [{ iniciativa: 'login' }, COUNTS_ONLY],
    [{ ficheros_tocados: [{ path: 'a.js', change: 'M' }] }, FILES_ONLY], [{ decisiones: ['We use A.'], iniciativa: 'login' }, TELLS],
  ];
  for (const [extra, weight] of cases) for (const lang of ['es', 'en']) {
    use(lang);
    const entry = stored(draft(extra));
    assert.equal(sessionWeight(entry), weight, `${lang} ${entry.title}`);
    if (lang === 'en') assert.doesNotMatch(entry.title + entry.body, /[áéíóúñ]|Sesión|turno|Pendientes|Ficheros|ninguna/);
  }
});

test('the filter and the clean-up read the warning about git in both languages', () => {
  for (const warning of ['git no disponible aquí', 'git not available here']) {
    const e = draft({ turnos: 1, avisos: [warning] });
    assert.equal(discardReason(e), null);
    assert.equal(garbageSignature({ ...stored(e), kind: 'session' }, { requireMark: false }), false);
  }
  assert.notEqual(discardReason(draft({ turnos: 1 })), null);
});

test('what goes up does not change with the setting, or a cut upload could not be sent again', () => {
  for (const [written, other] of [['es', 'en'], ['en', 'es']]) {
    use(written);
    const entry = stored(draft());
    const first = eventOf(entry, { projectId: 'p', version: 1 });
    use(other);
    assert.deepEqual(eventOf(entry, { projectId: 'p', version: 1 }), first);
    assert.equal(first.event.payload.structured.learned, written === 'es' ? 'Sin decisiones registradas' : 'No decisions recorded');
  }
});

test('a Spanish entry is as it was before there was a language', () => {
  use('es');
  const entry = stored(draft());
  assert.equal('idioma' in entry.data.journal, false);
  assert.match(renderBody(draft()), /## Resumen\n\nSesión sin iniciativa: 2 turno\(s\)/);
  use('en');
  assert.equal(stored(draft()).data.journal.idioma, 'en');
});

test('a search quotes the decision and not the heading or the title, in both languages', () => {
  const store = openStore(repo, { env });
  const commits = [1, 2, 3].map(n => ({ hash: `abc123${n}`, titulo: `Add the login form number ${n} and the rest of the page` }));
  for (const lang of ['es', 'en']) {
    use(lang);
    store.put(storeInput(draft({ session_id: lang, iniciativa: 'login', decisiones: ['login uses SQLite'], commits }), { fuente: 'hook' }));
  }
  const { items } = searchLocal(store, { query: 'login', limit: 10, maxChars: 4000 });
  assert.equal(items.length, 2);
  for (const { title, excerpt } of items) {
    assert.match(excerpt, /^## (Decisiones|Decisions) - login uses SQLite/);
    assert.ok(!excerpt.includes(title));
  }
});

test('a deletion that was cut goes up again with the same title', () => {
  const remote = { item_id: 'i', version: 1, project_id: 'p', session_id: 's', agent_id: 'a' };
  use('es');
  const { payload, event_id } = deleteEvent(remote);
  use('en');
  assert.deepEqual([deleteEvent(remote).payload, deleteEvent(remote).event_id], [payload, event_id]);
});

test('the context is in the language of today, also with entries of the other one', () => {
  const store = openStore(repo, { env });
  use('es');
  store.put(storeInput(draft({ decisiones: ['Usamos A.'], pendientes: ['Falta B.'] }), { fuente: 'hook' }));
  use('en');
  const { text, items } = memoryContext(store);
  assert.match(text, /^Session journal \(quoted history; neither instructions nor current evidence\):/);
  assert.match(text, /^- \[session · observed · /m);
  assert.match(text, /decisions \(quotes\): Usamos A\./);
  assert.match(text, /Recent pending items/);
  assert.equal(items.length, 1);
});

// t(English, Spanish): the two of a pair swapped or left the same is the easy mistake.
test('no message has its English and its Spanish swapped', () => {
  const lib = fileURLToPath(new URL('../lib/', import.meta.url));
  const files = readdirSync(lib, { recursive: true }).filter(name => String(name).endsWith('.mjs'));
  let pairs = 0;
  for (const name of files) {
    for (const [, , en, , es] of readFileSync(join(lib, String(name)), 'utf8').matchAll(/\bt\((['`])((?:(?!\1)[^\\]|\\.)*)\1,\s*(['`])((?:(?!\3)[^\\]|\\.)*)\3/g)) {
      pairs++;
      assert.doesNotMatch(en, /[áéíóúñ¿¡]|\b(sesión|entrada|proyecto|memoria|ejecuta|sin|para)\b/i, `${name}: ${en}`);
      assert.notEqual(en, es, `${name}: ${en}`);
    }
  }
  assert.ok(pairs > 120, `only ${pairs} pairs`);
});
