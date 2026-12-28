#!/usr/bin/env node
// Generates the reference capture events (plan §2.3): the exact events kairos-mem sends to Kairos
// with `remember`, from fixed inputs, so Kairos can vendor them and test its ingestion against
// what the client really sends. `--check` fails when the committed files are out of date.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deleteEvent, eventOf } from '../lib/memory/sync.mjs';

const DIR = fileURLToPath(new URL('../contracts/events/v1/', import.meta.url));
const AT = '2026-12-17T10:00:00Z';
const session = { id: 'km_01KP0000000000000000000010', kind: 'session', title: 'Sesión sobre demo: 3 turno(s), 1 decisión(es), 1 pendiente(s)',
  body: '# Journal', session_id: 'ses-golden-1', source: { plugin: 'kairos-mem', id: 'session/ses-golden-1' }, created_at: AT, updated_at: AT,
  validation_status: 'observed', data: { journal: { fecha: '2026-12-17', reason: 'exit', runtime: 'claude', iniciativa: 'demo', fuente: 'hook', cierre: 'materializado',
    resumen_por: 'determinista', turnos: 3, decisiones: ['Decidimos usar JSONL con índice.'], pendientes: ['Queda por revisar la CI.'],
    ficheros_tocados: [{ path: 'lib/store.mjs', change: 'M' }], tareas_cambiadas: [], marcadores_cerrados: [], avisos: [], filtro: 'ca79-v1' } } };
// With everything that the capture can keep: what Kairos does not take of it is not in the event.
const full = { ...session, id: 'km_01KP0000000000000000000012', session_id: 'ses-golden-2', source: { plugin: 'kairos-mem', id: 'session/ses-golden-2' },
  data: { journal: { ...session.data.journal, cierre: 'recuperado_sin_cierre', regla_iniciativa: 'vigente', materializado_en: AT, derivados_en: 'replay', log_hasta: AT,
    marcadores_cerrados: ['fase-9'], avisos: ['git no respondió'], tareas_cambiadas: [{ iniciativa: 'demo', id: 'T-30', titulo: 'Escribir la CLI', antes: 'pendiente', ahora: 'hecha' }],
    idioma: 'es', captura_hasta: 'abc123', resultado: 'La CLI ya funciona.', resumen_previo: 'Antes se diseñó.', commits: [{ hash: 'abc1234', titulo: 'Escribe la CLI' }], continuidad: { modo: 'x' } } } };
const milestone = { id: 'km_01KP0000000000000000000011', kind: 'milestone', title: 'Cierre de la fase 9', body: 'T-30 toca lib/cli.mjs',
  category: 'hito', tags: [], refs: [{ type: 'initiative', id: '2026-12-16-identity-oauth' }], source: { plugin: 'custom-agents', id: 'ledger/identity-oauth/T-30' },
  relations: [{ predicate: 'toca', subject: 'T-30', object: 'lib/cli.mjs', evidence_quote: 'T-30 toca lib/cli.mjs' }], created_at: AT, updated_at: AT, validation_status: 'observed' };

const sessionEvent = eventOf(session, { projectId: 'demo-project', version: 1 }).event;
const files = {
  'session-summary.remember.json': { tool: 'remember', arguments: { event: sessionEvent } },
  'session-full.remember.json': { tool: 'remember', arguments: { event: eventOf(full, { projectId: 'demo-project', version: 1 }).event } },
  'milestone.remember.json': { tool: 'remember', arguments: { event: eventOf(milestone, { projectId: 'demo-project', version: 1 }).event } },
  'session-changed.remember.json': { tool: 'remember', arguments: { event: eventOf(session, { projectId: 'demo-project', version: 2 }).event } },
  'forget.remember.json': { tool: 'remember', arguments: { event: { ...deleteEvent({ item_id: sessionEvent.item_id, version: 2, project_id: 'demo-project',
    session_id: 'ses-golden-1', agent_id: 'claude' }), occurred_at: AT } } },
};

const check = process.argv.includes('--check');
let stale = [];
mkdirSync(DIR, { recursive: true });
for (const [name, value] of Object.entries(files)) {
  const text = JSON.stringify(value, null, 2) + '\n';
  const path = join(DIR, name);
  if (check) { let current = null; try { current = readFileSync(path, 'utf8'); } catch { /* missing */ } if (current !== text) stale.push(name); }
  else writeFileSync(path, text);
}
if (check && stale.length) { process.stderr.write(`out of date: ${stale.join(', ')} — run node scripts/golden-events.mjs\n`); process.exit(1); }
