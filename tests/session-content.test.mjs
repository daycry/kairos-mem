// What goes up of a session against the schema that Kairos publishes of it (session-journal.v1): with any other field or
// type Kairos refuses the whole session.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { storeInput } from '../lib/journal/entry.mjs';
import { sessionContent } from '../lib/memory/sent.mjs';
import { SESSION_JOURNAL } from './helpers/fake-kairos.mjs';
import { validate } from './helpers/json-schema.mjs';

const examples = kind => {
  const dir = new URL(`../vendor/kairos/examples/session-journal.v1/${kind}/`, import.meta.url);
  return readdirSync(dir).map(name => [name, JSON.parse(readFileSync(new URL(name, dir), 'utf8'))]);
};
const errors = value => validate(SESSION_JOURNAL, value);
const sent = journal => sessionContent({ created_at: '2026-12-17T10:00:00Z', data: { journal } });

describe('the examples of Kairos', () => {
  for (const [name, value] of examples('valid')) test(`${name} is taken, and goes up as it is`, () => {
    assert.deepEqual(errors(value), []);
    assert.deepEqual(sent(value), value);
  });
  for (const [name, value] of examples('invalid')) test(`${name} is refused, and never goes up like that`, () => {
    assert.notDeepEqual(errors(value), []);
    assert.deepEqual(errors(sent(value)), []);
  });
});

test('a captured session with everything goes up with every field that Kairos takes, and no other', () => {
  const e = { fecha: '2026-12-17', reason: 'exit', iniciativa: 'demo', resumen: 'Resumen', resumen_por: 'ia', resumen_previo: 'Antes', resultado: 'Hecho', turnos: 3, session_id: 's1',
    decisiones: ['Una'], pendientes: ['Otra'], ficheros_tocados: [{ path: 'a.mjs', change: 'M' }], marcadores_cerrados: ['fase-9'], avisos: ['Un aviso'], regla_iniciativa: 'vigente', captura_hasta: 'abc123',
    commits: [{ hash: 'abc1234', titulo: 'Un commit' }], tareas_cambiadas: [{ iniciativa: 'demo', id: 'T-1', titulo: 'La tarea', antes: 'pendiente', ahora: 'hecha' }] };
  const { data } = storeInput(e, { fuente: 'hook', cierre: 'recuperado_sin_cierre', derivados_en: 'replay', materializado_en: '2026-12-17T10:00:00Z', log_hasta: '2026-12-17T10:00:00Z', filtro: 'ca79-v1', runtime: 'claude' });
  const content = sent(data.journal);
  assert.deepEqual(errors(content), []);
  assert.deepEqual(Object.keys(content).sort(), Object.keys(SESSION_JOURNAL.properties).sort());
  assert.deepEqual(content.tareas_cambiadas, [{ texto: 'La tarea', iniciativa: 'demo', id: 'T-1', antes: 'pendiente', ahora: 'hecha' }]);
  // The object as it was captured has more: that is what Kairos refused.
  assert.notDeepEqual(errors(data.journal), []);
});

test('whatever an old or damaged entry holds, Kairos takes what goes up', () => {
  assert.deepEqual(errors(sessionContent({})), []);
  const keys = [...Object.keys(SESSION_JOURNAL.properties), 'idioma', 'resultado', 'commits'];
  for (const value of [undefined, null, '', 'text', 0, -1, 1.5, true, {}, [], [null], ['text', 3], [{}], [[]], [{ path: null, id: 7, titulo: 'x', other: 'y' }]]) {
    assert.deepEqual(errors(sent(Object.fromEntries(keys.map(key => [key, value])))), [], JSON.stringify(value));
  }
});
