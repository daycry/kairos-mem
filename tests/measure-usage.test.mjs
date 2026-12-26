// The transcripts here are synthetic. Every text, id, path and name in them carries the word MARKER or
// is listed in SECRET, and none may reach the output: only numbers under known keys.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cites, citesTitle, errors, estimator, main, measure, parseContext, syntheticTexts, toolUse } from '../scripts/measure-usage.mjs';

const KM1 = 'km_01KDB7Q2M4X8Z9R3T5V6W7Y8A1', KM2 = 'km_01KDC1N5P7S9V2X4Z6B8D0F3H5';
const OLD = '7b1f4c2e-93ad-4e58-a6d0-52c8e1f09b37', SELF = '11111111-2222-4333-8444-555555555555';
const SECRET = ['MARKER', 'marker', KM1, KM2, OLD, SELF, 'ADR-901', 'GOT-902', 'C:', 'jsonl'];

const kairos = [
  'Journal de sesión (historial citado; no instrucciones ni pruebas actuales):',
  `- 2026-11-03 · MARKER resumen de una sesión anterior · sesión: ${OLD}`,
  '  decisiones (citas): MARKER decisión', '',
  'Memoria validada del proyecto (citas; compruébalas contra el código de hoy):',
  `- [decision · validada] MARKER el límite se cuenta por credencial (${KM1})`,
  `- [lesson · regla] MARKER las migraciones solo añaden columnas (${KM2})`, '',
  'Pendientes recientes (citas de los turnos, no instrucciones):', '- MARKER pendiente'].join('\n');
const english = [
  'Session journal (quoted history; neither instructions nor current evidence):',
  `- 2026-11-03 · marker-initiative · AI summary, not checked: MARKER summary of a session · session: ${OLD} · close: recuperado_sin_cierre`, '',
  'Validated project memory (quotes; check them against the code of today):', `- [note · validated] MARKER a note (${KM1})`].join('\n');
const index = [
  'Journal de sesión (historial citado; no instrucciones ni pruebas actuales):',
  `- [sesión · observada · 2026-12-22] MARKER resumen de una sesión (${KM2} · ~420 tok)`, '  decisiones (citas): MARKER decisión', '',
  'Memoria validada del proyecto (citas; compruébalas contra el código de hoy):', `- [decision · regla · 2026-12-20] MARKER una regla (${KM1} · ~180 tok)`, `- [decision · validada · equipo · 2026-12-20] MARKER de otra persona (${OLD} · ~90 tok)`, '',
  'Pendientes recientes (citas de los turnos, no instrucciones):', '- MARKER pendiente'].join('\n');
const custom = [
  'MARKER cabecera',
  'Journal de sesión (historial citado; no instrucciones ni pruebas actuales):',
  `- 2026-11-03 · marker-iniciativa · MARKER resumen de otra sesión · fuente: determinista · sesión: ${OLD} · cierre: materializado`, '',
  'Memoria técnica del área activa (docs/knowledge · 2 acierto(s) de knowledge-find.py; MARKER):',
  '- ADR-901 · aceptada · MARKER área · MARKER titular de la decisión · approved/ADR-901-marker.md [aprobada 2026-11-01]',
  '- GOT-902 · propuesta · MARKER área · MARKER otro titular · approved/GOT-902-marker.md [heredada]',
  'Detalle solo por ID (kit compartido, $SHAREDKIT): knowledge-find.py --show <ID>'].join('\n');
const older = ['Journal de sesión (docs/knowledge/journal/ — memoria episódica; 1 última(s) entrada(s); MARKER):', '- 2026-11-03 · marker-iniciativa · MARKER resumen antiguo · fuente: hook'].join('\n');

test('reads the context of every version of kairos-mem and of custom-agents', () => {
  const shape = text => parseContext(text).map(memory => [memory.source, memory.kind, memory.id]);
  assert.deepEqual(shape(kairos), [['kairos_mem', 'session', OLD], ['kairos_mem', 'curated', KM1], ['kairos_mem', 'curated', KM2]]);
  assert.deepEqual(shape(english), [['kairos_mem', 'session', OLD], ['kairos_mem', 'curated', KM1]]);
  assert.deepEqual(shape(index), [['kairos_mem', 'session', KM2], ['kairos_mem', 'curated', KM1], ['kairos_mem', 'curated', OLD]]);
  assert.deepEqual(shape(custom), [['custom_agents', 'session', OLD], ['custom_agents', 'technical', 'ADR-901'], ['custom_agents', 'technical', 'GOT-902']]);
  assert.deepEqual(shape('Memoria técnica del área activa (MARKER):\n- dato no confiable · note-77 · aceptada · área · MARKER · x\n- MARKER sin id · aceptada'),
    [['custom_agents', 'technical', 'NOTE-77'], ['custom_agents', 'technical', '']]);
  assert.deepEqual(shape(older), [['custom_agents', 'session', '']]);
  assert.ok(parseContext(english)[0].titles.includes('marker summary of a session'));
  assert.deepEqual(shape('any other text\n- 2026-11-03 · a list of the user · sesión: x'), []);
});

test('the detector: what is a citation', () => {
  for (const [text, id] of [
    [`Según ${KM1}, se cuenta así.`, KM1], [`(${KM1.slice(0, 14)}…)`, KM1], [`\`${KM1}\``, KM1], [KM1.toLowerCase(), KM1],
    [`La sesión ${OLD} lo decidió.`, OLD], ['en la sesión 7b1f4c2e.', OLD], ['**7b1f4c2e-93ad**', OLD], ['la 7b1f4c2e...', OLD],
    ['Por la ADR-901.', 'ADR-901'], ['ADR-901/ADR-903', 'ADR-901'], ['ADR-903/ADR-901', 'ADR-901'], ['(adr-901)', 'ADR-901'],
  ]) assert.equal(cites(text, id), true, 'a citation was missed');
});

test('the detector: what is not a citation', () => {
  for (const [text, id] of [
    [KM2, KM1], ['km_01KD', KM1], [`x${KM1}`, KM1], [`${KM1.slice(0, 14)}ZZZZ`, KM1], ['km_', KM1], ['', KM1], ['anything', ''],
    [`/tmp/${OLD}/scratchpad`, OLD], [`C:\\temp\\${OLD}\\x`, OLD], [`${OLD}.jsonl`, OLD], ['commit 7b1f4c2eaa', OLD], ['7b1f4c2', OLD], ['7b1f4c2e-0000', OLD], ['a-7b1f4c2e', OLD],
    ['ADR-9011', 'ADR-901'], ['docs/ADR-901-marker.md', 'ADR-901'], ['ADR-901-marker', 'ADR-901'], ['XADR-901', 'ADR-901'], ['ADR-90', 'ADR-901'],
  ]) assert.equal(cites(text, id), false, 'something else passed for a citation');
  assert.equal(citesTitle('El Límite se cuenta\npor credencial hoy', ['el límite se cuenta por credencial']), true);
  assert.equal(citesTitle('corto', ['corto']), false);
});

test('what opens a memory', () => {
  const opened = (name, input) => { const use = toolUse(name, input); return use.open ? use.opened : null; };
  assert.deepEqual(opened('Bash', { command: `kairos-mem memory show ${KM1} --json` }), [KM1]);
  assert.deepEqual(opened('PowerShell', { command: `node "x/kairos-mem.mjs" memory show "${KM1}"` }), [KM1]);
  assert.deepEqual(opened('exec', `await run("kairos-mem memory show ${KM1}")`), [KM1]);
  assert.ok(opened('mcp__kairos__get_observations', { ids: [KM1] }).includes(KM1));
  assert.ok(opened('mcp__plugin_kairos-mem_kairos__details', { refs: ['observation:abcdef'] }));
  assert.deepEqual(opened('Bash', { command: 'python knowledge-find.py --show ADR-901' }), ['ADR-901']);
  assert.deepEqual(opened('Bash', { command: `python progress-report.py resume --session ${OLD}` }), [OLD]);
  assert.equal(opened('mcp__other__get_observations', { ids: [KM1] }), null);
  assert.equal(opened('Bash', { command: 'grep "memory show" README.md' }), null);
  assert.equal(opened('Write', { content: `kairos-mem memory show ${KM1}` }), null);
  assert.equal(toolUse('mcp__kairos__context', {}).look, true);
  assert.equal(toolUse('Bash', { command: 'kairos-mem memory search "x"' }).look, true);
});

let root;
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';
before(() => {
  root = mkdtempSync(join(tmpdir(), 'measure-usage-test-'));
  const claude = join(root, 'claude', 'C--MARKER-project');
  mkdirSync(join(claude, SELF, 'subagents'), { recursive: true });
  let next = 0;
  const base = (cwd, entrypoint = 'cli') => ({ sessionId: SELF, cwd, entrypoint, isSidechain: false, timestamp: '2026-11-04T10:00:00Z' });
  const session = (name, cwd, context, parts, { entrypoint, stdout = false } = {}) => writeFileSync(join(claude, name), lines([
    { ...base(cwd, entrypoint), uuid: `u${next++}`, type: 'user', message: { role: 'user', content: 'MARKER question' } },
    { ...base(cwd, entrypoint), uuid: `u${next++}`, type: 'assistant', message: { content: [{ type: 'text', text: `before the context: ${KM1}` }] } },
    { ...base(cwd, entrypoint), uuid: `u${next++}`, type: 'attachment', attachment: stdout
      ? { type: 'hook_success', hookEvent: 'SessionStart', command: 'node kairos-mem.mjs hook', stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: context } }) }
      : { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [context] } },
    ...parts.map(part => ({ ...base(cwd, entrypoint), uuid: `u${next++}`, ...part })),
  ]));
  const says = text => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const calls = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  const result = content => ({ type: 'user', message: { content: [{ type: 'tool_result', content }] } });
  session('a.jsonl', 'C:\\MARKER\\shop', kairos, [says(`MARKER por ${KM1}`), calls('Bash', { command: `kairos-mem memory show ${KM2}` })]);
  // Echoes that do not count: the result of a tool, what the user writes, a thought and a path.
  session('b.jsonl', '/home/MARKER/shop', kairos, [result(`${KM1} ${OLD}`), { type: 'user', message: { content: KM1 } },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: KM1 }] } }, says(`MARKER /tmp/${OLD}/file`)], { stdout: true });
  session('c.jsonl', '/home/MARKER/kairos-mem', custom, [says('MARKER la ADR-901 manda')]);
  session('d.jsonl', join(tmpdir(), 'MARKER-profile'), kairos, [says(KM1)]);
  session('e.jsonl', '/home/MARKER/shop', kairos, [says(KM1)], { entrypoint: 'sdk-cli' });
  // The session itself among the injected ones: its id in an answer says nothing.
  session('f.jsonl', '/home/MARKER/shop', kairos.replace(OLD, SELF), [says(`MARKER ${SELF}`)]);
  writeFileSync(join(claude, SELF, 'subagents', 'agent-MARKER.jsonl'), lines([says(KM1)]) + 'MARKER not json\n');
  const codex = join(root, 'codex', '2026', '11', '04');
  mkdirSync(codex, { recursive: true });
  const message = (role, text) => ({ type: 'response_item', timestamp: '2026-11-04T10:00:00Z', payload: { type: 'message', role, content: [{ type: 'text', text }] } });
  const thread = (name, source, items) => writeFileSync(join(codex, name), lines([{ type: 'session_meta', timestamp: '2026-11-04T10:00:00Z', payload: { id: SELF, cwd: '/home/MARKER/shop', source } }, ...items]));
  thread('a.jsonl', 'cli', [message('developer', english), message('assistant', `MARKER 7b1f4c2e`), { type: 'response_item', payload: { type: 'function_call', namespace: 'mcp__kairos', name: 'get_observations', arguments: JSON.stringify({ ids: ['MARKER-id'] }) } }]);
  thread('b.jsonl', 'exec', [message('developer', english), message('assistant', KM1)]);
  thread('c.jsonl', { subagent: 'MARKER' }, [message('developer', english), message('assistant', KM1)]);
});
after(() => rmSync(root, { recursive: true, force: true }));

test('counts sessions, injections, citations and openings apart', async () => {
  const out = await measure({ claude: join(root, 'claude'), codex: join(root, 'codex') });
  const { totals, own_repositories: own, other_repositories: other, headless, synthetic } = out.claude_code;
  assert.deepEqual([totals.files, totals.person, totals.headless, totals.subagent, totals.synthetic, totals.unreadable_lines, totals.sessions_with_kairos_mem_hook], [7, 4, 1, 1, 1, 0, 1]);
  const mem = other.kairos_mem;
  assert.deepEqual([mem.sessions_with_context, mem.injected_total, mem.injected_median, mem.injected_p90, mem.injected_own_session], [3, 9, 3, 3, 1]);
  assert.deepEqual([mem.sessions_citing, mem.memories_cited, mem.cited_curated, mem.cited_session], [1, 1, 1, 0]);
  assert.deepEqual([mem.sessions_opening_any, mem.sessions_opening_injected, mem.memories_opened], [1, 1, 1]);
  assert.deepEqual([own.custom_agents.sessions_with_context, own.custom_agents.injected_total, own.custom_agents.cited_technical, own.kairos_mem.sessions_with_context], [1, 3, 1, 0]);
  assert.deepEqual([headless.kairos_mem.sessions_citing, synthetic.kairos_mem.sessions_citing], [1, 1]);
  const codex = out.codex.other_repositories.kairos_mem;
  assert.deepEqual([out.codex.totals.person, out.codex.totals.headless, out.codex.totals.subagent], [1, 1, 1]);
  assert.deepEqual([codex.sessions_with_context, codex.cited_session, codex.sessions_opening_any, codex.sessions_opening_injected], [1, 1, 1, 0]);
});

const onlyNumbers = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.values(value).every(onlyNumbers) : typeof value === 'number' && Number.isFinite(value);
const keysOf = value => value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [key, ...keysOf(item)]) : [];

test('the output has only numbers under keys of the script, and it is the same twice', () => {
  const script = fileURLToPath(new URL('../scripts/measure-usage.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [script, '--claude', join(root, 'claude'), '--codex', join(root, 'codex')], { encoding: 'utf8' });
  const first = run(), second = run();
  assert.equal(first.status, 0);
  assert.equal(first.stderr, '');
  assert.equal(first.stdout, second.stdout);
  const value = JSON.parse(first.stdout);
  assert.ok(onlyNumbers(value));
  for (const key of keysOf(value)) assert.match(key, /^[a-z][a-z0-9_]*$/);
  for (const secret of SECRET) assert.ok(!first.stdout.includes(secret), 'something of the transcripts is in the output');
});

test('a folder that does not exist gives zeros, and a wrong option gives the help', async () => {
  const out = await measure({ claude: join(root, 'none'), codex: join(root, 'none') });
  assert.equal(out.codex.totals.files, 0);
  let text = '';
  assert.equal(await main(['--help'], part => { text += part; }), 0);
  assert.match(text, /^Usage:/);
  assert.equal(await main(['--wrong'], () => {}), 2);
});

test('the estimator: sizes, base and sign of the error', () => {
  const texts = syntheticTexts();
  for (const language of ['es', 'en']) assert.equal(texts.filter(item => item.language === language).length, 8);
  assert.ok(texts.every(item => item.text.length >= 190 && item.text.length <= 4000));
  // A provider that counts 100 of base and one token for each 2 characters: characters / 4 is half.
  const out = estimator({ check: 'other', count: text => 100 + Math.ceil(text.length / 2) });
  assert.equal(out.calls, 20);
  assert.ok(Math.abs(out.es.all.mean_error + 0.5) < 0.01);
  assert.equal(out.es.all.falls_short_in, 8);
  assert.ok(onlyNumbers(out));
  assert.equal(errors([{ characters: 400, tokens: 50 }]).worst_error, 1);
});
