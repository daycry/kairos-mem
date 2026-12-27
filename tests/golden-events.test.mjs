// The reference capture events Kairos vendors (contracts/events/v1) are up to date with the code
// and keep the rules Kairos relies on.
import { takesSession } from './helpers/fake-kairos.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = name => JSON.parse(readFileSync(new URL(`../contracts/events/v1/${name}`, import.meta.url), 'utf8')).arguments.event;
const SCHEMA = JSON.parse(readFileSync(new URL('../vendor/kairos/session-summary.v1.schema.json', import.meta.url), 'utf8'));

test('the committed events are what the code generates', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/golden-events.mjs', import.meta.url)), '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('the session event carries a valid session-summary.v1 and no turn text', () => {
  const event = read('session-summary.remember.json');
  assert.deepEqual([event.event_type, event.payload.category, event.version, event.generate], ['summary', 'agent-session', 1, false]);
  const structured = event.payload.structured;
  assert.deepEqual(Object.keys(structured).sort(), [...SCHEMA.required].sort());
  assert.equal(structured.schema_version, 'session-summary.v1');
  for (const field of SCHEMA.required.filter(name => name !== 'schema_version')) assert.ok(structured[field].length >= 1 && structured[field].length <= 4000);
  assert.match(event.event_id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('a change is the next version of the same item; a forget is a delete without the text', () => {
  const first = read('session-summary.remember.json'), changed = read('session-changed.remember.json'), gone = read('forget.remember.json');
  assert.deepEqual([changed.item_id, changed.version], [first.item_id, 2]);
  assert.notEqual(changed.event_id, first.event_id);
  assert.deepEqual([gone.event_type, gone.item_id, gone.version, gone.payload.content], ['delete', first.item_id, 3, '']);
});

test('a fact quotes the content literally and uses a CA-70 predicate', () => {
  const event = read('milestone.remember.json');
  for (const fact of event.payload.facts) {
    assert.ok(event.payload.content.includes(fact.evidence_quote));
    assert.ok(['tiene_tarea', 'toca', 'pertenece_a', 'tiene_artefacto', 'se_apoya_en', 'afecta_a'].includes(fact.predicate));
  }
});

test('the full session has every field that Kairos takes, and no other', () => {
  const { payload } = read('session-full.remember.json'), content = JSON.parse(payload.content);
  assert.ok(takesSession(payload.content));
  assert.deepEqual(Object.keys(content), ['avisos', 'cierre', 'decisiones', 'derivados_en', 'fecha', 'ficheros_tocados', 'filtro', 'fuente', 'iniciativa', 'log_hasta', 'marcadores_cerrados',
    'materializado_en', 'pendientes', 'reason', 'regla_iniciativa', 'resumen_por', 'runtime', 'tareas_cambiadas', 'turnos']);
  assert.deepEqual(content.tareas_cambiadas, [{ antes: 'pendiente', ahora: 'hecha', id: 'T-30', iniciativa: 'demo', texto: 'Escribir la CLI' }]);
});
