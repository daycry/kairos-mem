// The result of a session: the first paragraph of the last answer of the agent.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capturePrompt, readLog, readRecords } from '../lib/journal/prompt.mjs';
import { RESULT_MAX_CHARS, captureResult, resultText } from '../lib/journal/result.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { replay, retireState } from '../lib/journal/materialize.mjs';
import { sessionStartContext } from '../lib/journal/context.mjs';
import { LOG_MAX_BYTES, appendRecord } from '../lib/journal/log.mjs';
import { publicEntry } from '../lib/journal/select.mjs';
import { sessionSummary } from '../lib/memory/sync.mjs';
import { openStore } from '../lib/store.mjs';

const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let home, env, repo, dirs;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-result-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
  dirs = journalDirs(repo, env);
});
after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });

const turn = (prompt, sid = 's1') => capturePrompt({ session_id: sid, prompt }, { root: repo, env, runtime: 'claude' });
const answer = (text, sid = 's1', more = {}) => captureResult({ session_id: sid, last_assistant_message: text, ...more }, { root: repo, env, runtime: 'claude' });
const close = (sid = 's1') => captureEnd({ session_id: sid, reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 0 });
const entryOf = (sid = 's1') => openStore(repo, { env }).findBySource('kairos-mem', `session/${sid}`);
const log = (sid = 's1') => join(dirs.prompts, `${sid}.log`);
const settings = value => { mkdirSync(join(repo, '.kairos'), { recursive: true }); writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, ...value })); };

describe('which text it is', () => {
  for (const [name, message, expected] of [
    ['the first paragraph, without Markdown', '**kairos-mem 1.8.0 está publicada** y [se instala](https://x.test/a) bien con `npx`.\n\nLo demás no.', 'kairos-mem 1.8.0 está publicada y se instala bien con npx.'],
    ['not a heading, a table, a rule nor code', '# Título bastante largo para contar\n\n```js\nconst a = "un código bastante largo";\n```\n\n| a | b |\n|---|---|\n\n---\n\nLas pruebas del almacén pasan en los tres sistemas.', 'Las pruebas del almacén pasan en los tres sistemas.'],
    ['not a word that says nothing', 'Hecho.\n\nLa cache usa ahora SQLite y sus pruebas pasan.', 'La cache usa ahora SQLite y sus pruebas pasan.'],
    ['an introduction goes with its list', 'He corregido dos fallos del cierre:\n\n- el cerrojo quedaba abierto\n- el índice se perdía', 'He corregido dos fallos del cierre: el cerrojo quedaba abierto; el índice se perdía'],
    ['a list right after its introduction', 'He corregido dos fallos del cierre:\n- el cerrojo quedaba abierto\n- el índice se perdía', 'He corregido dos fallos del cierre: el cerrojo quedaba abierto; el índice se perdía'],
    ['a fence inside a longer one', '````md\n```js\nconst secretThing = "código largo";\n```\n````\n\nLas pruebas del almacén pasan en los tres sistemas.', 'Las pruebas del almacén pasan en los tres sistemas.'],
    ['a line that starts with inline code', '```npm test``` pasa entero en los tres sistemas.', 'npm test pasa entero en los tres sistemas.'],
    ['a table without its first bar, a heading by its underline and indented code', 'Resumen de los cambios de hoy\n=====\n\n    const a = "un código bastante largo";\n\nFichero | Cambio realizado\n--- | ---\na.mjs | uno bastante largo de verdad\n\nLas pruebas del almacén pasan en los tres sistemas.', 'Las pruebas del almacén pasan en los tres sistemas.'],
    ['identifiers as they are', '**He cambiado** `__init__.py`, `src/**/*.mjs` y snake__case, según la [guía](https://x.test/Foo_(bar)).', 'He cambiado __init__.py, src/**/*.mjs y snake__case, según la guía.'],
    ['tags, comments, quotes and CRLF', '<!-- una\r\nnota larga de verdad -->\r\n<details><summary>Ver</summary>\r\n\r\n> La cache usa ahora SQLite\r\n> y sus pruebas pasan.', 'La cache usa ahora SQLite y sus pruebas pasan.'],
    ['code that never ends', 'Listo.\n```\nun bloque de código sin cerrar que es largo', null],
    ['nothing useful', 'Sí.', null], ['empty', '', null], ['not a text', 7, null],
    ['a private block', 'La clave del panel nuevo es <private>azul</private> y ya funciona.', null],
  ]) test(name, () => assert.equal(resultText(message), expected));

  test('it is cut at a sentence or a word, and never above the limit', () => {
    const sentence = 'Esta frase tiene unas cuantas palabras y termina aquí. ';
    assert.match(resultText(sentence.repeat(12)), /termina aquí\.$/);
    const words = resultText('palabra '.repeat(100));
    assert.ok(words.length <= RESULT_MAX_CHARS && words.endsWith('palabra…'));
    assert.equal(resultText('x'.repeat(900)).length, RESULT_MAX_CHARS);
  });

  test('a secret is hidden, also one that the cut or the Markdown would split', () => {
    const token = 'ghp_' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z56';
    assert.doesNotMatch(resultText(`El token nuevo de la integración es ${token} y ya funciona.`), /ghp_aB3/);
    assert.doesNotMatch(resultText(`El token nuevo de la integración es **${token.slice(0, 12)}**${token.slice(12)} y ya funciona.`), /ghp_aB3/);
    assert.doesNotMatch(resultText(`${'palabra '.repeat(35)}${token}`), /ghp_/);
    assert.match(resultText('He cambiado la de la base de datos. Nueva clave:\n- Zx81hunter22azul'), /clave: \[REDACTED\]/);
  });

  test('half an emoji at the cut does not hide the whole text, and a hostile answer does not take long', () => {
    for (const before of [297, 298, 299]) assert.match(resultText('漢'.repeat(before) + '😀😀漢漢'), /^漢{297,}/);
    const started = Date.now();
    assert.equal(resultText('<' + ' '.repeat(400000)), null);
    resultText('**a '.repeat(2000)); resultText('['.repeat(4000)); resultText('[a]('.repeat(1000)); resultText('- '.repeat(2000)); resultText('`'.repeat(3999)); resultText('<a '.repeat(1300));
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  });
});

test('the last answer reaches the entry, the next session and Kairos, and nothing else of the answers is kept', async () => {
  turn('Decidimos usar SQLite.');
  assert.equal(answer('Voy a empezar por la cache del proyecto.\n\nTexto que no se guarda.'), true);
  turn('sigue');
  assert.equal(answer('La cache usa ahora SQLite y sus pruebas pasan.\n\nTexto que no se guarda.'), true);
  assert.equal(readFileSync(log(), 'utf8').includes('no se guarda'), false);
  close();
  await replay(repo, { env });
  const entry = entryOf();
  assert.deepEqual([entry.data.journal.resultado, entry.data.journal.turnos, entry.data.journal.resumen_por], ['La cache usa ahora SQLite y sus pruebas pasan.', 2, 'determinista']);
  assert.match(entry.body, /## Resultado \(comienzo de la última respuesta del agente\)\n\nLa cache usa ahora SQLite/);
  assert.equal(entry.title.includes('La cache'), false);  // the title counts, it does not quote
  assert.match(sessionSummary(entry).completed, /; La cache usa ahora SQLite y sus pruebas pasan\.$/);
  assert.equal(existsSync(log()), false);
  const text = await sessionStartContext({ session_id: 's2', source: 'startup' }, { root: repo, env });
  assert.match(text, /\n {2}resultado \(cita del agente\): La cache usa ahora SQLite y sus pruebas pasan\.\n/);
  assert.equal(text.includes('Voy a empezar'), false);
});

test('a session that goes on keeps its result until there is another', async () => {
  turn('Decidimos A.'); answer('La primera parte está terminada y probada.'); close();
  await replay(repo, { env });
  turn('Decidimos B.'); close();
  await replay(repo, { env });
  assert.deepEqual([entryOf().data.journal.resultado, entryOf().data.journal.turnos], ['La primera parte está terminada y probada.', 2]);
  turn('Decidimos C.'); answer('La segunda parte está terminada y probada.'); close();
  await replay(repo, { env });
  assert.equal(entryOf().data.journal.resultado, 'La segunda parte está terminada y probada.');
});

test('it is written only in a session with a captured turn, once, and never for a subagent', () => {
  const text = 'La cache usa ahora SQLite y sus pruebas pasan.';
  assert.equal(answer(text), false);
  assert.equal(existsSync(dirs.prompts), false);
  turn('hola');
  assert.equal(answer(text, 's1', { agent_id: 'a1' }), false);
  assert.deepEqual([answer(text), answer(text)], [true, false]);
  assert.equal(readFileSync(log(), 'utf8').trim().split('\n').length, 2);
  for (const bad of [null, [], {}, { session_id: 's1' }, { session_id: 's1', last_assistant_message: null }]) assert.equal(captureResult(bad, { root: repo, env }), false);
});

test('after a <private> turn no answer of that session is kept, also when it goes on another day', async () => {
  turn('Decidimos A.');
  assert.equal(turn('<private>el cliente es Acme</private> prepara la oferta'), null);
  assert.equal(answer('La oferta para Acme está preparada y revisada.'), false);
  turn('sigue'); turn('Decidimos B.');
  assert.equal(answer('La oferta para Acme ya está enviada al cliente.'), false);
  close();
  await replay(repo, { env });
  assert.equal(entryOf().data.journal.resultado, undefined);
  turn('Decidimos C.');
  assert.equal(answer('Acme ha aceptado la oferta de ayer sin cambios.'), false);
  assert.equal(answer('La cache usa ahora SQLite y sus pruebas pasan.', 'other'), false);
});

test('result: false, turns: false and capture: off keep nothing', () => {
  turn('Decidimos A.');
  for (const value of [{ journal: { result: false } }, { journal: { turns: false } }, { capture: 'off' }]) {
    settings(value);
    assert.equal(answer('La cache usa ahora SQLite y sus pruebas pasan.'), false, JSON.stringify(value));
  }
});

test('a turn or a result that arrives while the entry is written stays for the next close', () => {
  turn('Decidimos A.'); answer('La primera parte está terminada y probada.');
  const { records, resultado } = readLog(log());
  turn('Decidimos B.'); answer('La segunda parte está terminada y probada.');
  retireState(log(), records.at(-1).id, resultado.rid);
  const left = readLog(log());
  assert.deepEqual([left.records.map(record => record.decisiones), left.resultado.texto], [[['Decidimos B.']], 'La segunda parte está terminada y probada.']);
  assert.equal(readRecords(log()).length, 1);
});

test('one question without changes is still discarded, with or without an answer', async () => {
  turn('hola'); answer('Hola, dime en qué puedo ayudarte con el proyecto.'); close();
  const result = await replay(repo, { env });
  assert.deepEqual([result.materializados, result.descartadas], [0, 1]);
});

test('turned off before the close, the result that waited in the log is not kept', async () => {
  for (const [index, value] of [{ result: false }, { turns: false }].entries()) {
    const sid = `off${index}`;
    settings({});
    turn('Decidimos A.', sid); turn('ok', sid); answer('La cache usa ahora SQLite y sus pruebas pasan.', sid);
    settings({ journal: value });
    close(sid);
    await replay(repo, { env });
    assert.deepEqual([entryOf(sid).data.journal.resultado, existsSync(log(sid))], [undefined, false]);
  }
});

test('an answer that arrives when its turn is already in the entry is not lost', async () => {
  turn('Decidimos A.'); close();
  await replay(repo, { env });
  assert.equal(existsSync(log()), false);
  assert.equal(answer('La cache usa ahora SQLite y sus pruebas pasan.'), true);
  close();
  await replay(repo, { env });
  assert.deepEqual([entryOf().data.journal.resultado, entryOf().data.journal.turnos, existsSync(log())], ['La cache usa ahora SQLite y sus pruebas pasan.', 1, false]);
});

test('hundreds of answers do not push the turns out of the log', () => {
  turn('Decidimos usar Postgres.');
  const result = i => ({ ts: '2026-12-25T10:00:00Z', rid: i.toString(16).padStart(16, '0'), resultado: `${i} ${'palabra '.repeat(36)}` });
  appendFileSync(log(), Array.from({ length: 799 }, (_, i) => JSON.stringify(result(i)) + '\n').join(''));
  assert.ok(statSync(log()).size > LOG_MAX_BYTES);
  appendRecord(log(), result(799));
  const { records, resultado } = readLog(log());
  assert.deepEqual([records.map(record => record.decisiones), resultado.texto.slice(0, 4)], [[['Decidimos usar Postgres.']], '799 ']);
});

test('300 characters with accents are shown whole', () => {
  turn('Decidimos A.');
  const text = 'Añadió información útil según la revisión técnica. '.repeat(5).trim();
  const shown = publicEntry({ id: 'km_01MAPQ3MN216N4Z5JQFWFT33TQ', session_id: 's1', title: 'Sesión', data: { journal: { resultado: text } } });
  assert.deepEqual([shown.resultado, shown.output_truncated], [text, false]);
});
