// Optional AI summary, queue status and the `memory journal` verbs (L2e), adapted from
// port-journal-spec.md sections 9.2 and 13.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiSummary, applyAi } from '../lib/journal/ai.mjs';
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { replay } from '../lib/journal/materialize.mjs';
import { journalStatus, renderStatus } from '../lib/journal/status.mjs';
import { openStore } from '../lib/store.mjs';
import * as outbox from '../lib/journal/outbox.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const saved = { ...process.env };
let home, env, repo;

const draftLike = (extra = {}) => ({ iniciativa: 'demo', turnos: 2, decisiones: ['Decidimos A'], pendientes: ['Queda B'], resumen: 'Sesión sobre demo: 2 turno(s)',
  resumen_por: 'determinista', avisos: [], ...extra });
const runner = answer => () => ({ status: 0, stdout: JSON.stringify({ is_error: false, result: '```json\n' + JSON.stringify(answer) + '\n```' }) });
const withKey = { ANTHROPIC_API_KEY: 'test-only-placeholder', PATH: '' };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-cli-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
});
after(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE; });

describe('AI summary (opt-in)', () => {
  test('uses the answer, redacted, and only the extracted items go in by stdin', () => {
    let seen;
    const capture = (cmd, args, options) => { seen = { args, input: options.input, guard: options.env.KAIROS_MEM_JOURNAL_IA };
      return runner({ resumen: 'clave: Sup3rS3cr3t0!!x', decisiones: 'una', pendientes: null })(); };
    const result = aiSummary(draftLike(), { env: withKey, runner: capture, claude: 'claude' });
    assert.equal(result.resumen, 'clave: [REDACTED]');
    assert.deepEqual([result.decisiones, result.pendientes], [['una'], []]);
    assert.match(seen.input, /^<datos>\n- Decisión: Decidimos A\n- Pendiente: Queda B\n<\/datos>\n$/);
    assert.equal(seen.args.join(' ').includes('Decidimos A'), false);  // never in argv
    assert.equal(seen.guard, '0');
    const applied = applyAi(draftLike(), result);
    assert.deepEqual([applied.resumen_por, applied.pendientes], ['ia', ['Queda B']]);
  });

  for (const [label, options, expected] of [
    ['the recursion guard', { env: { ...withKey, KAIROS_MEM_JOURNAL_IA: '0' }, claude: 'claude' }, 'guardia anti-recursión'],
    ['nothing extracted', { env: withKey, claude: 'claude', draft: { decisiones: [], pendientes: [] } }, 'sin decisiones ni pendientes'],
    ['no claude', { env: withKey, claude: null }, 'no está en PATH'],
    ['no API key', { env: { PATH: '' }, claude: 'claude' }, 'sin ANTHROPIC_API_KEY'],
    ['a timeout', { env: withKey, claude: 'claude', runner: () => ({ error: { code: 'ETIMEDOUT' } }) }, 'timeout tras 25s'],
    ['a failure', { env: withKey, claude: 'claude', runner: () => ({ status: 2, stdout: '' }) }, 'salió con 2'],
    ['garbage', { env: withKey, claude: 'claude', runner: () => ({ status: 0, stdout: 'nope' }) }, 'no es el JSON esperado'],
  ]) {
    test(`${label} degrades to the deterministic entry`, () => {
      const result = aiSummary(draftLike(options.draft), options);
      assert.match(result.warning, new RegExp(`${expected}.* — entrada determinista$`));
      const applied = applyAi(draftLike(), result);
      assert.equal(applied.resumen_por, 'determinista');
    });
  }

  test('replay calls the AI only when the user turned it on and never with a tight budget', async () => {
    let calls = 0;
    const counting = () => { calls++; return runner({ resumen: 'Resumen IA' })(); };
    capturePrompt({ session_id: 's1', prompt: 'Decidimos A. Decidimos B.' }, { root: repo, env });
    captureEnd({ session_id: 's1', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    await replay(repo, { env, aiRunner: counting });
    assert.equal(calls, 0);  // ai_summary is off by default (U-4)
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, journal: { ai_summary: true } }));
    capturePrompt({ session_id: 's2', prompt: 'Decidimos C.' }, { root: repo, env });
    captureEnd({ session_id: 's2', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    await replay(repo, { env, aiRunner: counting, budgetMs: 300 });
    assert.equal(calls, 0);  // SessionStart's budget is tight: never the AI
    capturePrompt({ session_id: 's3', prompt: 'Decidimos D.' }, { root: repo, env });
    captureEnd({ session_id: 's3', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    await replay(repo, { env: { ...env, ...withKey }, aiRunner: counting });
    assert.equal(calls, 1);
    const entry = openStore(repo, { env }).findBySource('kairos-mem', 'session/s3');
    assert.deepEqual([entry.title, entry.data.journal.resumen_por], ['Resumen IA', 'ia']);
  });
});

describe('queue status', () => {
  test('counts, the last dead letter and orphan sessions, with their remedies', async () => {
    const dirs = journalDirs(repo, env);
    outbox.write(dirs.queue, 'bad', { schema_version: 1 });
    await replay(repo, { env });
    capturePrompt({ session_id: 'o1', prompt: 'Decidimos A.' }, { root: repo, env });
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    utimesSync(join(dirs.prompts, 'o1.log'), old, old);
    const status = await journalStatus(repo, { env });
    assert.deepEqual([status['dead-letter'], status.huerfanas, status.ultimo_dead_letter.clave], [1, 1, 'bad.json']);
    assert.ok(status.avisos.some(text => text.includes('replay --retry-dead-letter')));
    assert.ok(status.avisos.some(text => text.startsWith('1 sesión(es) huérfana(s)')));
    assert.match(renderStatus(status), /^outbox: 0 · processing: 0 · done: 0 · dead-letter: 1\n/);
  });
});

describe('discarded sessions', () => {
  const close = sid => captureEnd({ session_id: sid, reason: 'exit' }, { root: repo, env, elapsed: () => 0 });

  test('status says how many and why, telling a session without messages from a one-turn one', async () => {
    assert.deepEqual([(await journalStatus(repo, { env })).descartadas, renderStatus(await journalStatus(repo, { env })).includes('descartadas')], [0, false]);
    close('empty');
    capturePrompt({ session_id: 'one', prompt: 'hola, texto que no se guarda' }, { root: repo, env });
    close('one');
    await replay(repo, { env });
    const status = await journalStatus(repo, { env });
    assert.equal(status.descartadas, 2);
    const reasons = Object.fromEntries(status.ultimas_descartadas.map(item => [item.session_id, item.motivo]));
    assert.deepEqual(reasons, { empty: 'no llegó ningún mensaje que se pueda guardar (se cerró sin escribir, o el texto era <private>)', one: 'un solo turno, sin cambios en el repositorio ni decisiones o pendientes detectados' });
    const text = renderStatus(status);
    assert.match(text, /^descartadas \(no dejan entrada\): 2; las últimas:$/m);
    assert.equal(text.includes('texto que no se guarda'), false);
  });

  test('a session counts once, and not at all when another of its closes left an entry', async () => {
    const { discardedSessions } = await import('../lib/journal/status.mjs');
    capturePrompt({ session_id: 'back', prompt: 'hola' }, { root: repo, env });
    close('back');
    await replay(repo, { env });
    assert.equal((await journalStatus(repo, { env })).descartadas, 1);
    capturePrompt({ session_id: 'back', prompt: 'Decidimos usar SQLite.' }, { root: repo, env });
    close('back');
    await replay(repo, { env });
    assert.equal(openStore(repo, { env }).list().length, 1);
    assert.equal((await journalStatus(repo, { env })).descartadas, 0);
    const done = join(home, 'q2', 'done');
    mkdirSync(done, { recursive: true });
    for (const [name, at] of [['a', '10'], ['b', '12']]) writeFileSync(join(done, `${name}.json.manifest.json`), JSON.stringify({ cierre: 'descartado', session_id: 's', completado_en: `2026-12-${at}T10:00:00Z` }));
    const { total, last } = discardedSessions(join(home, 'q2'));
    assert.deepEqual([total, last[0].en], [1, '2026-12-12T10:00:00.000Z']);
  });

  test('with more manifests than it reads, it reads the newest', async () => {
    const { discardedSessions } = await import('../lib/journal/status.mjs');
    const done = join(home, 'q3', 'done');
    mkdirSync(done, { recursive: true });
    for (let i = 0; i < 510; i++) {
      const file = join(done, `${String(i).padStart(4, '0')}.json.manifest.json`), at = new Date(Date.UTC(2026, 11, 1) + i * 60000);
      writeFileSync(file, JSON.stringify({ cierre: 'descartado', session_id: `s${i}`, completado_en: at.toISOString() }));
      utimesSync(file, at, at);
    }
    assert.deepEqual(discardedSessions(join(home, 'q3')).last.map(item => item.session_id), ['s509', 's508', 's507']);
  });

  test('a session recovered without its close and discarded is shown too', async () => {
    capturePrompt({ session_id: 'lost', prompt: 'hola' }, { root: repo, env });
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    utimesSync(join(journalDirs(repo, env).prompts, 'lost.log'), old, old);
    await replay(repo, { env, conRecover: true });
    const status = await journalStatus(repo, { env });
    assert.deepEqual([status.descartadas, status.ultimas_descartadas[0]?.session_id], [1, 'lost']);
  });

  test('only the last three are listed, newest first, and other manifests or damaged ones are ignored', async () => {
    const { discardedSessions } = await import('../lib/journal/status.mjs');
    const done = join(home, 'q', 'done');
    mkdirSync(done, { recursive: true });
    const put = (name, data) => writeFileSync(join(done, `${name}.json.manifest.json`), typeof data === 'string' ? data : JSON.stringify(data));
    for (let i = 1; i <= 5; i++) put(`d${i}`, { cierre: 'descartado', session_id: `s${i}\n`, motivo: 'sin_cambios_y_a_lo_sumo_un_turno', completado_en: `2026-12-1${i}T10:00:00Z` });
    put('ok', { cierre: 'materializado', session_id: 'x' });
    put('bad', '{');
    put('null', 'null');
    const { total, last } = discardedSessions(join(home, 'q'));
    assert.equal(total, 5);
    assert.deepEqual(last.map(item => item.session_id), ['s5_', 's4_', 's3_']);
    assert.match(last[0].motivo, /^a lo sumo un turno/);  // a manifest from before the turns were kept
  });
});

describe('memory journal verbs', () => {
  const cli = async (...args) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    const [code] = await once(child, 'close');
    return { code, out, err };
  };

  test('an empty search points at the discarded sessions, only for people', async () => {
    assert.equal((await cli('memory', 'search', 'algo')).out, 'sin resultados\n');
    captureEnd({ session_id: 's0', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    await replay(repo, { env });
    assert.match((await cli('memory', 'search', 'algo')).out, /^sin resultados\nLa memoria de este proyecto está vacía y hay 1 sesión\(es\) descartada\(s\).*memory journal status/);
    assert.deepEqual(JSON.parse((await cli('memory', 'search', 'algo', '--json')).out).items, []);
  });

  test('status, replay, latest and select', async () => {
    capturePrompt({ session_id: 's1', prompt: 'Decidimos A. Queda por hacer B.' }, { root: repo, env });
    captureEnd({ session_id: 's1', reason: 'exit' }, { root: repo, env, elapsed: () => 0 });
    const status = await cli('memory', 'journal', 'status', '--json');
    assert.equal(JSON.parse(status.out).outbox, 1);
    const replayed = await cli('memory', 'journal', 'replay', '--no-ai');
    assert.equal(JSON.parse(replayed.out).materializados, 1);
    assert.match((await cli('memory', 'journal', 'latest')).out, /decisiones \(citas\): Decidimos A\./);
    assert.equal(JSON.parse((await cli('memory', 'journal', 'select', '--session-id', 's1', '--json')).out).status, 'ok');
  });

  test('purge needs --confirm', async () => {
    const refused = await cli('memory', 'journal', 'purge');
    assert.equal(refused.code, 64);
    assert.equal(JSON.parse(refused.out).error.code, 'usage');
    const done = await cli('memory', 'journal', 'purge', '--confirm');
    assert.equal(done.code, 0);
    assert.ok(JSON.parse(done.out).purgado);
  });

  test('an unknown verb is a usage error', async () => {
    assert.equal((await cli('memory', 'journal', 'nope')).code, 64);
    assert.equal((await cli('memory', 'search')).code, 64);
  });
});
