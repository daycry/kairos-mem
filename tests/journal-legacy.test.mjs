// L4 (CA-79): one-time import of the custom-agents journal and the whitelist `depurar`
// (port-journal-spec.md §8.7, §10.3, §10.4; design §6, CA-2 agreed with custom-agents).
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { depurar, garbageSignature, importJournal, parseLegacyEntry } from '../lib/journal/legacy.mjs';
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { replay } from '../lib/journal/materialize.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';
import { openStore } from '../lib/store.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
// Five real entries written by custom-agents, read only (the Kairos monorepo next to this repo).
const REAL = fileURLToPath(new URL('../../knowledge-graphs/docs/knowledge/journal/', import.meta.url));
const saved = { ...process.env };
let home, env, repo, journalDir;

const entryText = ({ sid = 's1', turnos = '0', resumenPor = 'determinista', fuente = 'hook', lists = {}, avisos = [], extra = '' } = {}) => [
  '---', `fecha: "2026-12-10"`, `session_id: "${sid}"`, 'reason: "exit"', 'iniciativa: "demo"', 'resumen: "Sesión sobre demo"', `fuente: "${fuente}"`,
  'cierre: "materializado"', `resumen_por: "${resumenPor}"`, `turnos: ${turnos}`, extra,
  ...['decisiones', 'pendientes', 'ficheros_tocados', 'tareas_cambiadas', 'marcadores_cerrados'].flatMap(key =>
    lists[key]?.length ? [`${key}:`, ...lists[key].map(item => `  - ${JSON.stringify(item)}`)] : [`${key}: []`]),
  '---', '', '# Journal — 2026-12-10 — demo', '', '## Resumen', '', 'Sesión sobre demo', '',
  ...(avisos.length ? ['## Avisos', ...avisos.map(item => `- ${item}`), ''] : []),
].filter(line => line !== undefined).join('\n');

const write = (name, text) => writeFileSync(join(journalDir, name), text);
const store = () => openStore(repo, { env });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-legacy-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
  journalDir = join(repo, 'docs', 'knowledge', 'journal');
  mkdirSync(journalDir, { recursive: true });
});
after(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE; });

describe('parsing a custom-agents entry', () => {
  test('flat front matter, quoted values, lists and the Avisos section, with BOM and CRLF', () => {
    const text = '﻿' + entryText({ lists: { ficheros_tocados: ['src/a.py (M)'] }, avisos: ['conservada: captura apagada, no se conoce el número de turnos'] }).replace(/\n/g, '\r\n');
    const parsed = parseLegacyEntry(text);
    assert.equal(parsed.data.session_id, 's1');
    assert.equal(parsed.data.turnos, '0');
    assert.deepEqual(parsed.data.ficheros_tocados, ['src/a.py (M)']);
    assert.deepEqual(parsed.data.decisiones, []);
    assert.deepEqual(parsed.warnings, ['conservada: captura apagada, no se conoce el número de turnos']);
  });

  test('without front matter, fecha or session_id it is not an entry', () => {
    assert.equal(parseLegacyEntry('# just text'), null);
    assert.equal(parseLegacyEntry('---\nfecha: "2026-12-10"\n---\n'), null);
  });
});

describe('import', () => {
  test('the real entries of the Kairos monorepo import once, then are recognized', { skip: !existsSync(REAL) && 'monorepo not next to this repo' }, () => {
    const names = readdirSync(REAL).filter(name => name.endsWith('.md') && name !== 'README.md');
    for (const name of names) copyFileSync(join(REAL, name), join(journalDir, name));
    const first = importJournal(store(), repo);
    assert.deepEqual([first.importadas, first.ilegibles], [names.length, []]);
    const again = importJournal(store(), repo);
    assert.deepEqual([again.importadas, again.ya_importadas], [0, names.length]);
    const entry = store().list({ kind: 'session' }).map(record => store().get(record.id))[0];
    assert.equal(entry.data.journal.fuente, 'import');
    assert.equal(entry.data.journal.filtro, undefined);
  });

  test('a session kairos-mem already captured wins and is never overwritten', async () => {
    capturePrompt({ session_id: 'live', prompt: 'Decidimos A.' }, { root: repo, env });
    captureEnd({ session_id: 'live', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    await replay(repo, { env, home: join(home, '.kairos') });
    write('2026-12-10-demo.md', entryText({ sid: 'live', turnos: '7' }));
    const report = importJournal(store(), repo);
    assert.deepEqual([report.importadas, report.ya_capturadas], [0, 1]);
    assert.equal(store().findBySource(sessionSource('live').plugin, sessionSource('live').id).data.journal.turnos, 1);
  });

  test('secrets are redacted on import and the conservada mark survives', () => {
    write('a.md', entryText({ lists: { decisiones: ['usar token=Sup3rS3cr3t0!!x'] }, avisos: ['conservada: captura apagada'] }));
    importJournal(store(), repo);
    const entry = store().findBySource('kairos-mem', 'session/s1');
    assert.equal(JSON.stringify(entry).includes('Sup3rS3cr3t0'), false);
    assert.deepEqual(entry.data.journal.avisos, ['conservada: captura apagada']);
    assert.match(entry.body, /- conservada: captura apagada/);
  });

  test('README, hard links and unreadable files are not imported', () => {
    write('README.md', entryText({ sid: 'readme' }));
    write('broken.md', 'no front matter');
    write('real.md', entryText({ sid: 'real' }));
    linkSync(join(journalDir, 'real.md'), join(home, 'outside-link.md'));  // real.md now has two links
    const report = importJournal(store(), repo);
    assert.equal(report.importadas, 0);
    assert.deepEqual(report.ilegibles.sort(), ['broken.md', 'real.md']);
  });

  test('without a custom-agents journal there is nothing to import', () => {
    const plain = join(home, 'plain');
    mkdirSync(plain);
    assert.equal(importJournal(openStore(plain, { env }), plain).estado, 'sin journal de custom-agents');
  });

  test('an entry with more data than the store takes is imported without what does not fit, and one that cannot be is only listed', () => {
    write('a.md', entryText({ sid: 'big', turnos: '2', lists: { decisiones: ['Una'], marcadores_cerrados: Array.from({ length: 50 }, (_, i) => i + 'm'.repeat(1500)) } }));
    write('b.md', entryText({ sid: 'huge', extra: `objetivo: "${'o'.repeat(40000)}"` }));
    write('c.md', entryText({ sid: 'next', turnos: '2' }));
    const report = importJournal(store(), repo);
    assert.deepEqual([report.estado, report.importadas, report.ilegibles], ['ok', 2, ['b.md']]);
    const { journal } = store().findBySource(sessionSource('big').plugin, sessionSource('big').id).data;
    assert.deepEqual([journal.decisiones, journal.avisos.length], [['Una'], 1]);
    assert.ok(journal.marcadores_cerrados.length > 10 && journal.marcadores_cerrados.length < 50);
    assert.deepEqual([importJournal(store(), repo).ya_importadas, store().list({ kind: 'session' }).length], [2, 2]);
  });
});

describe('depurar', () => {
  const marked = (sid, journal = {}) => ({ kind: 'session', title: 'Sesión sin iniciativa: 1 turno(s)', body: 'b', session_id: sid, source: sessionSource(sid),
    data: { journal: { fecha: '2026-12-17', turnos: 1, resumen_por: 'determinista', fuente: 'hook', filtro: 'ca79-v1', decisiones: [], pendientes: [],
      ficheros_tocados: [], tareas_cambiadas: [], marcadores_cerrados: [], avisos: [], ...journal } } });

  test('by default only an entry with the full signature and the filter mark is a candidate', () => {
    const s = store();
    s.put(marked('garbage'));
    s.put(marked('unmarked', { filtro: undefined }));
    s.put(marked('two-turns', { turnos: 2 }));
    s.put(marked('kept', { avisos: ['conservada: captura apagada'] }));
    s.put(marked('nogit', { avisos: ['git no disponible o no es un repositorio: sin ficheros tocados'] }));
    s.put(marked('files', { ficheros_tocados: [{ path: 'app.js', change: 'M' }] }));
    s.put(marked('pluginstate', { ficheros_tocados: [{ path: '.claude/session-prompts-x.log', change: '??' }] }));
    s.put(marked('continuity', { continuidad: { objetivo: 'x' } }));
    s.put(marked('ia', { resumen_por: 'ia' }));
    const listed = depurar(s);
    assert.deepEqual(listed.candidatas.map(item => item.session_id).sort(), ['garbage', 'pluginstate']);
    assert.equal(listed.borradas.length, 0);
    const applied = depurar(s, { apply: true });
    assert.equal(applied.borradas.length, 2);
    assert.equal(s.findBySource('kairos-mem', 'session/garbage'), null);
    assert.ok(s.findBySource('kairos-mem', 'session/unmarked'));
  });

  test('--legacy lists imported garbage and deletes it only with the code of that very listing', () => {
    write('a.md', entryText({ sid: 'old-garbage' }));
    write('b.md', entryText({ sid: 'old-kept', avisos: ['conservada: captura apagada'] }));
    write('c.md', entryText({ sid: 'old-work', lists: { decisiones: ['Decidimos A.'] } }));
    write('d.md', entryText({ sid: 'old-v1', resumenPor: '' }));
    importJournal(store(), repo);
    assert.deepEqual(depurar(store()).candidatas, []);  // no mark: never by default
    const listed = depurar(store(), { legacy: true });
    assert.deepEqual(listed.candidatas.map(item => item.session_id), ['old-garbage']);
    assert.match(listed.confirmacion, /^[0-9a-f]{12}$/);
    assert.equal(depurar(store(), { legacy: true, apply: true }).borradas.length, 0);
    assert.equal(depurar(store(), { legacy: true, apply: true, confirm: '000000000000' }).borradas.length, 0);
    assert.equal(depurar(store(), { legacy: true, apply: true, confirm: listed.confirmacion }).borradas.length, 1);
    assert.equal(store().findBySource('kairos-mem', 'session/old-garbage'), null);
  });

  test('garbageSignature never takes a non-session entry', () => {
    assert.equal(garbageSignature({ kind: 'note', data: { journal: { turnos: 0, resumen_por: 'determinista', filtro: 'ca79-v1' } } }), false);
  });
});

describe('as commands', () => {
  const cli = async (...args) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    const [code] = await once(child, 'close');
    return { code, out };
  };

  test('memory journal import and depurar --legacy', async () => {
    write('a.md', entryText({ sid: 'old-garbage' }));
    const imported = await cli('memory', 'journal', 'import');
    assert.equal(JSON.parse(imported.out).importadas, 1);
    const listed = await cli('memory', 'journal', 'depurar', '--legacy');
    assert.match(listed.out, /1 candidata\(s\) a depurar .* importadas de custom-agents/);
    assert.match(listed.out, /--legacy --apply --confirm [0-9a-f]{12}/);
    assert.equal((await cli('memory', 'journal', 'depurar', '--confirm', 'x')).code, 64);
  });
});
