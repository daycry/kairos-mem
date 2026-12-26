// What an earlier version stored in clear, because it did not know the format of that secret, must
// not leave the store: not in a sync, a search, a page, an export or a candidate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../lib/store.mjs';
import { searchLocal, timeline, validateQuery } from '../lib/memory/search.mjs';
import { eventOf } from '../lib/memory/sync.mjs';
import { exportText, importFile } from '../lib/memory/transfer.mjs';
import { allCandidates } from '../lib/memory/curation.mjs';
import { runMemory } from '../lib/memory-cli.mjs';
import { aiInput } from '../lib/journal/ai.mjs';
import { startView } from '../lib/memory/view.mjs';

const SECRET = `GOCSPX-${'F'.repeat(24)}`, MARK = 'zzplaceholderzz';

test('a secret stored by an earlier version does not leave the store', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-old-')), repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  const first = openStore(repo, { env });
  const body = `${'Relleno del texto. '.repeat(11)}La clave nueva es ${MARK} desde hoy`;
  first.put({ kind: 'decision', title: `Rotar ${MARK}`, body, area: MARK, files: [`src/${MARK}.js`], tags: [MARK], refs: [{ type: 'task', id: MARK }], category: MARK,
    session_id: MARK, source: { plugin: 'test', id: `d ${MARK}` }, relations: [{ subject: MARK, predicate: 'toca', object: 'algo', evidence_quote: `nueva es ${MARK} desde` }] });
  const journal = { fecha: '2026-01-01', turnos: 1, runtime: 'claude', decisiones: [`Decidimos usar siempre el secreto ${MARK}`], pendientes: [`Queda por rotar ${MARK}`],
    ficheros_tocados: [{ path: `src/${MARK}.js`, change: 'M' }], tareas_cambiadas: [], avisos: [] };
  for (const id of ['1', '2']) first.put({ kind: 'session', title: 'Sesión', body: `Texto ${MARK}`, files: [`src/${MARK}.js`], session_id: `s${id}`, source: { plugin: 'kairos-mem', id: `session/s${id}` }, data: { journal } });
  writeFileSync(first.file, readFileSync(first.file, 'utf8').replaceAll(MARK, SECRET));
  rmSync(first.indexFile, { force: true });
  const old = openStore(repo, { env }), cut = old.list({ kind: 'decision' })[0].id;  // an upload that was cut keeps what it sent
  old.patch(cut, { sync: { state: 'uncertain', key: 'a'.repeat(64), item_id: 'i', event_id: 'e', version: 1, event: { payload: { content: SECRET } } } });

  const store = openStore(repo, { env }), all = store.list().map(record => store.get(record.id));
  assert.ok(JSON.stringify(all).includes(SECRET), 'the old text is there');
  const clean = (what, value) => { const text = typeof value === 'string' ? value : JSON.stringify(value); assert.ok(!text.includes('GOCSPX'), what); assert.ok(text.includes('[REDACTED]'), `${what}: nothing was redacted`); };
  for (const entry of all) {
    clean(`event of ${entry.kind}`, eventOf(entry, { projectId: 'p', version: 1 }).event);
    clean(`detail of ${entry.kind}`, searchLocal(store, validateQuery({ id: entry.id })));
  }
  clean('hits', searchLocal(store, validateQuery({ query: 'rotar secreto' })));
  clean('timeline', timeline(store, all[0].id));
  clean('candidates', allCandidates(store, { minSessions: 2 }));
  clean('AI summary', aiInput({ data: { journal: { resumen_previo: SECRET, decisiones: [SECRET], pendientes: [SECRET], commits: [{ titulo: SECRET }] } } }, [{ de: 'usuario', texto: `Usa ${SECRET} desde hoy` }]));
  for (const args of [['validate'], ['promote', '--as', 'rule']]) clean(args[0], (await runMemory([args[0], cut, ...args.slice(1), '--json'], { cwd: repo, env })).stdout);
  const { text } = exportText(store);
  clean('export', text);

  // The copy can be imported, and what goes up from it is the same item.
  const file = join(home, 'copy.jsonl'), other = join(home, 'other');
  writeFileSync(file, text);
  mkdirSync(join(other, '.git'), { recursive: true });
  assert.equal(importFile(openStore(other, { env }), file).added, 3);

  const view = await startView(() => openStore(repo, { env }));
  try {
    const start = await fetch(view.url, { redirect: 'manual' }), cookie = start.headers.get('set-cookie').split(';')[0], base = new URL(view.url).origin;
    clean('list', await (await fetch(base, { headers: { cookie, connection: 'close' } })).text());
    for (const entry of all) clean(`page of ${entry.kind}`, await (await fetch(`${base}/entry/${entry.id}`, { headers: { cookie, connection: 'close' } })).text());
  } finally { view.close(); await view.closed; }
});
