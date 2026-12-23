// Parity tests of the queue and the replay (port-journal-spec.md sections 5 and 6), for the rows of
// port-journal-parity.md section 3.1 that were implemented without a test. Adapted as the design
// says: the entries live in the local store; the queue, the pending files and the capture logs
// live in the private state directory. Each test names the original custom-agents test above it.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync,
  writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { recover, replay, validateEnvelope } from '../lib/journal/materialize.mjs';
import { NO_GIT, localDate, sessionSource, touchedFiles } from '../lib/journal/entry.mjs';
import { journalStatus } from '../lib/journal/status.mjs';
import { openStore } from '../lib/store.mjs';
import * as outbox from '../lib/journal/outbox.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const MATERIALIZE = new URL('../lib/journal/materialize.mjs', import.meta.url).href;
const BASE_KEYS = ['materializados', 'dead_letter', 'reintentados', 'errores', 'restantes', 'restantes_processing', 'en_backoff', 'avisos', 'bloqueado'];
const DAY = 86400000;
const saved = { ...process.env };
let home, env, repo, dirs;

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const turn = (prompt, sid = 's1') => capturePrompt({ session_id: sid, prompt }, { root: repo, env });
const close = (sid = 's1', options = {}) => captureEnd({ session_id: sid, reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 0, ...options });
const run = (options = {}) => replay(repo, { env, home: join(home, '.kairos'), ...options });
const store = () => openStore(repo, { env });
const entryOf = sid => store().findBySource(sessionSource(sid).plugin, sessionSource(sid).id);
const sessions = () => store().list({ kind: 'session' });
const age = (path, ms) => { const when = new Date(Date.now() - ms); utimesSync(path, when, when); };
const queuePath = (folder, name = '') => join(dirs.queue, folder, name);
const envelopesIn = folder => (existsSync(queuePath(folder)) ? readdirSync(queuePath(folder)) : [])
  .filter(name => name.endsWith('.json') && !name.startsWith('.tmp-') && !name.endsWith('.manifest.json') && !name.endsWith('.causa.json'));
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));

// A valid envelope written straight into the queue, for sessions that need no capture log.
const keyOf = sid => createHash('sha256').update(sid).digest('hex').slice(0, 16);
const envelopeFor = (sid, extra = {}) => ({ schema_version: 1, event_id: keyOf(sid), session_id: sid, hook_event_name: 'SessionEnd', reason: 'exit',
  cwd: repo, transcript_path: '', captured_at: iso(Date.now()), plugin_version: '0.0.0', sequence: 0, ...extra });
const enqueue = (sid, extra) => { outbox.write(dirs.queue, keyOf(sid), envelopeFor(sid, extra)); return keyOf(sid); };
const backoff = (key, seconds, intentos = 1) =>
  writeFileSync(queuePath('outbox', `${key}.json.intentos`), JSON.stringify({ intentos, no_antes_de: Date.now() / 1000 + seconds }));
// A pending write-ahead file left by a SessionEnd that ran out of time, old enough to be adopted.
const stalledClose = sid => {
  const result = close(sid, { elapsed: () => 10_000 });
  const path = join(dirs.pending, `${result.event_id}.json`);
  age(path, 10_000);
  return { ...result, path };
};
// A lock of another host, fresh: it is never reaped within a test.
const foreignLock = path => writeFileSync(path, JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 't' }));

// The AI summary is the only injection point inside the materialization of one item: it runs after
// the deterministic entry is written and its runner may throw. It needs an API key in the env.
const withAi = () => ({ env: { ...env, ANTHROPIC_API_KEY: 'test-only-placeholder' }, ia: 'on' });
const aiAnswer = () => ({ status: 0, stdout: JSON.stringify({ is_error: false, result: JSON.stringify({ resumen: 'Resumen IA' }) }) });

const child = (args, { onStdout } = {}) => {
  const proc = spawn(process.execPath, args, { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
  let out = '', err = '';
  proc.stdout.on('data', chunk => { out += chunk; onStdout?.(out); });
  proc.stderr.on('data', chunk => { err += chunk; });
  const done = once(proc, 'close').then(([code]) => ({ code, out, err }));
  return { proc, done };
};
// A replay in another process, as SessionStart or `memory journal replay` would run it.
const replayInChild = (options = {}) => child(['--input-type=module', '-e',
  `const { replay } = await import(${JSON.stringify(MATERIALIZE)});
   process.stdout.write(JSON.stringify(await replay(${JSON.stringify(repo)}, { env: process.env, home: ${JSON.stringify(join(home, '.kairos'))}, ...${JSON.stringify(options)} })));`]).done
  .then(result => { assert.equal(result.code, 0, result.err); return JSON.parse(result.out); });
const cli = (...args) => child([BIN, ...args]).done;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-replay-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  git('init', '-q');
  git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
  writeFileSync(join(repo, 'README.md'), 'x\n');
  git('add', '.'); git('commit', '-q', '-m', 'init');
  dirs = journalDirs(repo, env);
});
after(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE; });

describe('the queue (section 5)', () => {
  // test_recovered_claiming_counter_is_a_recognized_queue_control_file
  test('a .claiming left behind goes back to the outbox, leaves its sentinel, and the sentinel never blocks publishing', async () => {
    outbox.init(dirs.queue);
    const key = keyOf('c1');
    writeFileSync(queuePath('processing', `${key}.json.claiming`), JSON.stringify(envelopeFor('c1')));
    age(queuePath('processing', `${key}.json.claiming`), (outbox.CLAIMING_TTL_S + 30) * 1000);
    const result = await run();
    assert.equal(result.errores.length, 0);
    assert.equal(result.materializados + (result.descartadas ?? 0), 1);
    assert.ok(existsSync(join(dirs.queue, '.claiming-recuperados')));
    assert.equal(outbox.state(dirs.queue).recuperados_claiming, 1);
    assert.equal((await journalStatus(repo, { env })).recuperados_claiming, 1);
    // A control file of the queue: a new envelope is still published, and the sentinel is not counted as one.
    assert.equal(outbox.write(dirs.queue, keyOf('c2'), envelopeFor('c2')), queuePath('outbox', `${keyOf('c2')}.json`));
    assert.equal(outbox.state(dirs.queue).outbox, 1);
  });

  // test_queue_claim_does_not_touch_a_shared_envelope
  test('an envelope with a second hard link is never claimed nor touched', async () => {
    const key = enqueue('shared');
    const path = queuePath('outbox', `${key}.json`);
    const other = join(home, 'elsewhere.json');
    linkSync(path, other);
    const before = readFileSync(path, 'utf8');
    const result = await run();
    assert.deepEqual([result.materializados, result.dead_letter, result.restantes, result.restantes_processing], [0, 0, 1, 0]);
    assert.equal(lstatSync(path).nlink, 2);
    assert.equal(readFileSync(path, 'utf8'), before);
    assert.equal(readFileSync(other, 'utf8'), before);
    assert.deepEqual([envelopesIn('processing'), envelopesIn('done'), envelopesIn('dead-letter')], [[], [], []]);
  });

  // test_guarded_outbox_file_sync_failure_publishes_and_reports_degradation
  test('a failed fsync inside the queue still publishes and marks durability degraded', { skip: 'writeFileDurable has no injection point for fsyncSync, and no portable file-system trick makes fsync fail' }, () => {});
});

describe('replay: result and budget (sections 6.1 and 6.2)', () => {
  // Section 6.1 (no row of its own; extends test_un_resultado_sin_descartes_conserva_sus_claves_de_siempre and
  // the liberados_backoff gap of test_replay_reintentar_ahora_libera_backoff_de_outbox)
  test('the nine keys come in order; the conditional keys appear only when asked for or when something was dropped', async () => {
    assert.deepEqual(Object.keys(await run()), BASE_KEYS);
    assert.deepEqual(Object.keys(await run({ retryDeadLetter: true, retryNow: true })), [...BASE_KEYS, 'recuperados_dead_letter', 'liberados_backoff']);
    assert.deepEqual(Object.keys(await run({ conRecover: true, currentSessionId: 'now' })), [...BASE_KEYS, 'recuperadas', 'candidatas']);
    turn('hola', 'd'); close('d');
    outbox.write(dirs.queue, 'bad', { schema_version: 1 });
    const result = await run();
    assert.deepEqual(Object.keys(result), [...BASE_KEYS, 'descartadas', 'motivos_descartadas']);
    assert.deepEqual(result.errores, [{ event_id: 'bad', causa: 'envelope sin session_id válido' }]);
  });

  // test_replay_max_y_budget_ms_acotan_el_trabajo (the budget part; M9 only tests max)
  test('budget_ms 0 takes the lock but drains nothing and leaves every envelope for the next start', async () => {
    for (const sid of ['a', 'b', 'c']) { turn('Decidimos X.', sid); turn('Decidimos Y.', sid); close(sid); }
    const result = await run({ budgetMs: 0 });
    assert.deepEqual([result.materializados, result.restantes, result.bloqueado], [0, 3, false]);
    assert.equal((await run({ budgetMs: 60_000 })).materializados, 3);
  });

  // test_replay_termina_dentro_del_presupuesto_con_0_10_100_pendientes
  for (const count of [0, 10, 100]) {
    test(`with ${count} envelopes queued replay ends within its budget plus one item, and loses none`, async () => {
      for (let index = 0; index < count; index++) enqueue(`b${index}`);
      // A discard takes a few ms on a fast Linux disk: 50 ms cannot drain 100 envelopes anywhere.
      const budgetMs = count === 100 ? 50 : 500;
      const started = Date.now();
      const result = await run({ budgetMs });
      const elapsed = Date.now() - started;
      // Wide margin: under a parallel run one item can take seconds. Draining all 100 would take far longer,
      // and `restantes > 0` below is the sharp check that the budget stopped the drain.
      assert.ok(elapsed < budgetMs + 8000, `took ${elapsed} ms`);
      assert.equal(result.materializados + (result.descartadas ?? 0) + result.dead_letter + result.restantes, count);
      assert.equal(result.restantes_processing, 0);
      if (count === 100) assert.ok(result.restantes > 0);
    });
  }

  // Section 6.2 step 4 (the clock starts before the lock; no row of its own)
  test('the budget is measured from before the lock: waiting for it leaves less time to drain', async () => {
    for (let index = 0; index < 40; index++) enqueue(`w${index}`);
    // The budget ends 100 ms after the lock is released: counted from before the lock there is
    // time for a few items; counted from the lock there would be 1600 ms. Decided by the
    // number of items, not by a tight wall clock, so a parallel test run does not flake.
    const HOLD = 1500, BUDGET = 1600;
    // Another live process of this host holds the replay lock, then lets it go.
    const holder = child(['--input-type=module', '-e', `import { writeFileSync, unlinkSync } from 'node:fs'; import { hostname } from 'node:os';
      const [path, hold] = process.argv.slice(1);
      writeFileSync(path, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), token: 'holder' }), { flag: 'wx' });
      process.stdout.write('ready'); setTimeout(() => { unlinkSync(path); process.exit(0); }, Number(hold));`,
    join(dirs.queue, '.replay.lock'), String(HOLD)]);
    await new Promise(resolve => holder.proc.stdout.once('data', resolve));
    const started = Date.now();
    const result = await run({ budgetMs: BUDGET });
    const elapsed = Date.now() - started;
    await holder.done;
    assert.ok(elapsed >= HOLD - 100, `took ${elapsed} ms`);
    // Under load the holder may let go after the budget: then the wait alone spent it, which is the
    // same rule (counted from before the lock) seen from the other side.
    if (result.bloqueado) assert.equal(result.materializados, 0);
    // Nothing is lost: what was not materialized is still queued, or in processing when the budget cut it.
    const handled = result.materializados + (result.descartadas ?? 0) + result.dead_letter;
    // About 100 ms are left: some items on a fast disk (a discard is quick), never the whole queue,
    // which 1600 ms counted from the lock would drain.
    assert.ok(handled < 40 && result.restantes > 0, JSON.stringify(result));
    assert.equal(handled + result.restantes + result.restantes_processing, 40, JSON.stringify(result));
  });

  // test_replay_siembra_gitignore_de_la_cola_aunque_no_haya_capturado_antes (adapted: no .gitignore, the queue is private)
  test('replay initializes the private queue even if nothing was captured, and writes nothing in the repository', async () => {
    await run();
    for (const folder of outbox.FOLDERS) assert.ok(lstatSync(queuePath(folder)).isDirectory(), folder);
    assert.deepEqual(readdirSync(repo).sort(), ['.git', 'README.md']);
    assert.equal(git('status', '--porcelain').stdout, '');
  });
});

describe('replay: concurrency (section 6.2)', () => {
  // test_replay_dos_procesos_concurrentes_no_pierden_entradas
  test('a project without Kairos drops the old versions of its entries on saving a session, and one with it leaves that to the sync', async () => {
    const lines = () => readFileSync(store().file, 'utf8').trim().split('\n').length;
    const grow = () => {
      const { entry } = store().put({ kind: 'note', title: 'Nota', body: 'x'.repeat(60000), source: { plugin: 't', id: 'n' } });
      for (let index = 0; index < 24; index++) store().patch(entry.id, { validation_status: index % 2 ? 'observed' : 'validated' });
    };
    grow();
    await run();
    assert.equal(lines(), 26, 'nothing was saved: nothing is rewritten');
    turn('Decidimos usar SQLite');
    close();
    assert.equal((await run()).materializados, 1);
    assert.equal(lines(), 3, 'the header, the note and the session');
    assert.equal(sessions().length, 1);
    mkdirSync(join(repo, '.kairos'), { recursive: true });
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'https://kairos.example.com', project_id: 'p' }));
    dirs = journalDirs(repo, env);
    grow();
    turn('Decidimos usar SQLite', 's2');
    close('s2');
    assert.equal((await run()).materializados, 1);
    assert.ok(lines() > 25);
  });

  test('two replay processes at once lose no envelope and write each entry once', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    for (const sid of ids) { turn('Decidimos A.', sid); turn('Decidimos B.', sid); close(sid); }
    const results = await Promise.all([replayInChild(), replayInChild()]);
    assert.equal(results[0].materializados + results[1].materializados, ids.length);
    assert.deepEqual(results.map(result => result.errores), [[], []]);
    assert.equal(sessions().length, ids.length);
    for (const sid of ids) assert.equal(entryOf(sid).data.journal.turnos, 2);
    assert.deepEqual([envelopesIn('outbox').length, envelopesIn('processing').length, envelopesIn('done').length], [0, 0, ids.length]);
  });

  // test_replay_con_recover_dos_procesos_concurrentes_no_duplican
  test('two replay --con-recover processes at once recover each orphan once', async () => {
    const ids = ['o1', 'o2', 'o3', 'o4'];
    for (const sid of ids) { turn('Decidimos A.', sid); turn('Decidimos B.', sid); age(join(dirs.prompts, `${sid}.log`), 25 * 3600 * 1000); }
    const options = { conRecover: true, currentSessionId: 'now' };
    const results = await Promise.all([replayInChild(options), replayInChild(options)]);
    assert.equal(results[0].recuperadas + results[1].recuperadas, ids.length);
    assert.equal(sessions().length, ids.length);
    for (const sid of ids) assert.deepEqual([entryOf(sid).data.journal.turnos, entryOf(sid).data.journal.cierre], [2, 'recuperado_sin_cierre']);
  });

  // test_replay_con_recover_bloqueado_inicializa_recuperadas_y_candidatas
  test('a blocked replay --con-recover still has recuperadas and candidatas', async () => {
    outbox.init(dirs.queue);
    foreignLock(join(dirs.queue, '.replay.lock'));
    const result = await run({ budgetMs: 50, conRecover: true, currentSessionId: 'now' });
    assert.equal(result.bloqueado, true);
    assert.deepEqual([result.recuperadas, result.candidatas], [0, 0]);
  });
});

describe('replay: one item (section 6.3)', () => {
  // test_replay_ob_reclamar_dentro_del_try_no_aborta_sin_json
  test('an error claiming cuts the loop, keeps what was done and still returns the result', async () => {
    turn('Decidimos A.', 'first'); close('first');
    age(queuePath('outbox', envelopesIn('outbox')[0]), 60_000);
    turn('Decidimos B.', 'second'); close('second');
    // While the first item is materialized, the claim lock becomes a folder: the next claim throws.
    const aiRunner = () => { mkdirSync(join(dirs.queue, '.claim.lock')); return aiAnswer(); };
    const result = await run({ ...withAi(), aiRunner });
    assert.deepEqual([result.materializados, result.restantes, result.bloqueado], [1, 1, false]);
    assert.ok(entryOf('first'));
    assert.equal(result.errores.length, 1);
    assert.equal(result.errores[0].event_id, null);
    assert.match(result.errores[0].causa, /^reclamar: ELOCKDAMAGED/);
    rmSync(join(dirs.queue, '.claim.lock'), { recursive: true });
    assert.equal((await run()).materializados, 1);
    assert.ok(entryOf('second'));
  });

  // test_replay_envelope_venenoso_a_dead_letter_y_sigue_con_los_demas (JSON roto and "sigue con los demás")
  test('an envelope that is not JSON goes to dead-letter and the next one is still materialized', async () => {
    outbox.init(dirs.queue);
    writeFileSync(queuePath('outbox', 'poison.json'), '{trunc');
    age(queuePath('outbox', 'poison.json'), 60_000);
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const result = await run();
    assert.deepEqual([result.dead_letter, result.materializados], [1, 1]);
    assert.deepEqual(result.errores, [{ event_id: 'poison', causa: 'envelope venenoso: JSON inválido o vacío' }]);
    const cause = readJSON(queuePath('dead-letter', 'poison.json.causa.json'));
    assert.deepEqual([cause.causa, cause.intentos], ['envelope venenoso: JSON inválido o vacío', 1]);
    assert.ok(entryOf('s1'));
  });

  // test_replay_dead_letter_inutilizable_no_aborta_el_drenaje_de_los_demas
  test('an invalid envelope that cannot go to dead-letter is requeued, and the others are still drained', async () => {
    outbox.write(dirs.queue, 'bad', { schema_version: 1, session_id: 'x', reason: 'BAD' });
    age(queuePath('outbox', 'bad.json'), 60_000);
    mkdirSync(queuePath('dead-letter', 'bad.json'));  // the dead-letter name is taken by a folder: the move fails
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const result = await run();
    assert.deepEqual([result.materializados, result.dead_letter, result.en_backoff], [1, 0, 1]);
    assert.match(result.errores[0].causa, /^reason "BAD" no casa/);
    assert.equal(result.errores[0].event_id, 'bad');
    assert.ok(existsSync(queuePath('outbox', 'bad.json')));
    assert.equal(readJSON(queuePath('outbox', 'bad.json.intentos')).intentos, 1);
    assert.ok(entryOf('s1'));
  });

  // test_completar_falla_tras_escribir_avisa_y_reencola_sin_perder_los_demas
  test('a manifest that cannot be written after the entry warns, requeues, and the others go on', async () => {
    turn('Decidimos A.', 'm'); turn('Decidimos B.', 'm');
    const failing = close('m').event_id;
    age(queuePath('outbox', `${failing}.json`), 60_000);
    turn('Decidimos C.', 'ok'); turn('Decidimos D.', 'ok'); close('ok');
    mkdirSync(queuePath('done', `${failing}.json.manifest.json`));  // the manifest name is taken by a folder
    const result = await run();
    assert.deepEqual([result.materializados, result.reintentados, result.dead_letter], [1, 1, 0]);
    assert.ok(result.avisos.includes(`entrada escrita pero manifiesto pendiente para ${failing}; se reintentará`));
    assert.ok(entryOf('m'), 'the entry is already written');
    assert.ok(entryOf('ok'));
    assert.ok(existsSync(queuePath('outbox', `${failing}.json`)));
    assert.equal(readJSON(queuePath('outbox', `${failing}.json.intentos`)).intentos, 1);
  });

  // test_manifest_failure_visible_then_restored_replay_idempotent
  test('a manifest failure is visible in status and, once restored, the retry rewrites the same entry without doubling it', async () => {
    turn('Decidimos A.'); turn('Decidimos B.');
    const key = close().event_id;
    mkdirSync(queuePath('done', `${key}.json.manifest.json`));
    await run();
    const first = entryOf('s1');
    const status = await journalStatus(repo, { env });
    assert.equal(status.en_backoff, 1);
    assert.ok(status.avisos.some(text => text.includes('replay --retry-now')));
    rmSync(queuePath('done', `${key}.json.manifest.json`), { recursive: true });
    const retried = await run({ retryNow: true });
    assert.deepEqual([retried.materializados, retried.liberados_backoff], [1, 1]);
    const again = entryOf('s1');
    assert.equal(again.id, first.id);
    assert.deepEqual([again.data.journal.turnos, again.data.journal.decisiones], [2, ['Decidimos A.', 'Decidimos B.']]);
    assert.equal(sessions().length, 1);
    const manifest = readJSON(queuePath('done', `${key}.json.manifest.json`));
    assert.deepEqual([manifest.cierre, manifest.entry_id], ['materializado', first.id]);
  });

  // test_replay_escribir_sesion_lanza_oserror_reencola_y_sigue_con_los_demas
  test('a system error while writing the session requeues it with backoff and goes on with the others', async () => {
    turn('Decidimos FALLA.', 'bad'); turn('Decidimos algo más.', 'bad');
    const failing = close('bad').event_id;
    age(queuePath('outbox', `${failing}.json`), 60_000);
    turn('Decidimos OK.', 'good'); turn('Decidimos otra.', 'good'); close('good');
    // EROFS was one of the codes that went to dead-letter before (bug B7): any system error is transient.
    const aiRunner = (cmd, args, options) => {
      if (options.input.includes('FALLA')) throw Object.assign(new Error('read-only file system'), { code: 'EROFS' });
      return aiAnswer();
    };
    const result = await run({ ...withAi(), aiRunner });
    assert.deepEqual([result.materializados, result.reintentados, result.dead_letter, result.en_backoff], [1, 1, 0, 1]);
    assert.equal(result.errores.length, 1);
    assert.equal(result.errores[0].event_id, failing);
    assert.match(result.errores[0].causa, /^error transitorio materializando: EROFS/);
    const attempts = readJSON(queuePath('outbox', `${failing}.json.intentos`));
    assert.equal(attempts.intentos, 1);
    assert.ok(attempts.no_antes_de > Date.now() / 1000);
    assert.ok(entryOf('good'));
  });

  // test_replay_escribir_sesion_lanza_runtimeerror_va_a_dead_letter_y_sigue
  test('an error that is not a system error sends the envelope straight to dead-letter and goes on', async () => {
    turn('Decidimos FALLA.', 'bad'); turn('Decidimos algo más.', 'bad');
    const failing = close('bad').event_id;
    age(queuePath('outbox', `${failing}.json`), 60_000);
    turn('Decidimos OK.', 'good'); turn('Decidimos otra.', 'good'); close('good');
    const aiRunner = (cmd, args, options) => {
      if (options.input.includes('FALLA')) throw new TypeError('a bug');
      return aiAnswer();
    };
    const result = await run({ ...withAi(), aiRunner });
    assert.deepEqual([result.materializados, result.reintentados, result.dead_letter], [1, 0, 1]);
    assert.deepEqual(result.errores, [{ event_id: failing, causa: 'error materializando: TypeError: a bug' }]);
    const cause = readJSON(queuePath('dead-letter', `${failing}.json.causa.json`));
    assert.deepEqual([cause.causa, cause.intentos], ['error materializando: TypeError: a bug', 1]);
    assert.ok(entryOf('good'));
  });

  // test_replay_fallo_de_escritura_conserva_el_estado_y_el_reintento_no_duplica
  test('a failed write keeps the capture state, and the retry neither loses nor doubles turns', async () => {
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const log = join(dirs.prompts, 's1.log');
    const before = readFileSync(log, 'utf8');
    const lock = store().lockFile;
    mkdirSync(lock, { recursive: true });  // the store cannot be locked: a transient error
    const failed = await run();
    assert.deepEqual([failed.materializados, failed.reintentados, failed.dead_letter], [0, 1, 0]);
    assert.match(failed.errores[0].causa, /^error transitorio materializando: transient/);
    assert.equal(readFileSync(log, 'utf8'), before);
    rmSync(lock, { recursive: true });
    assert.equal((await run({ retryNow: true })).materializados, 1);
    await run({ retryNow: true });
    assert.equal(sessions().length, 1);
    assert.deepEqual([entryOf('s1').data.journal.turnos, entryOf('s1').data.journal.decisiones], [2, ['Decidimos A.', 'Decidimos B.']]);
    assert.equal(existsSync(log), false);
  });

  // test_temporary_entry_lock_keeps_envelope_retryable (adapted: the store busy instead of a Windows lock on the entry)
  test('a store held by another writer requeues the envelope; the next replay respects the backoff and retry-now materializes it', async () => {
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const lock = store().lockFile;
    mkdirSync(join(lock, '..'), { recursive: true });
    foreignLock(lock);
    const busy = await run();
    assert.deepEqual([busy.reintentados, busy.dead_letter, busy.materializados], [1, 0, 0]);
    assert.match(busy.errores[0].causa, /^error transitorio materializando: transient/);
    rmSync(lock);
    const waiting = await run();
    assert.deepEqual([waiting.materializados, waiting.en_backoff, waiting.restantes], [0, 1, 1]);
    assert.match(waiting.avisos.at(-1), /^1 item\(s\) en backoff hasta \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal((await run({ retryNow: true })).materializados, 1);
    assert.equal(entryOf('s1').data.journal.turnos, 2);
  });
});

describe('replay: sweep and backoff (sections 5 and 6.2)', () => {
  // test_replay_expone_errores_del_barrido_y_restantes_processing
  test('errors of the processing sweep are in errores, and what stays in processing is counted', async () => {
    outbox.init(dirs.queue);
    writeFileSync(queuePath('processing', 'stuck.json'), JSON.stringify(envelopeFor('stuck')));
    writeFileSync(queuePath('processing', 'stuck.json.claimed_at'), JSON.stringify({ at: Date.now() - (outbox.PROCESSING_TTL_S + 60) * 1000 }));
    mkdirSync(queuePath('outbox', 'stuck.json'));  // the way back to the outbox is taken by a folder
    const result = await run();
    assert.equal(result.restantes_processing, 1);
    assert.ok(result.errores.some(error => error.event_id === null && error.causa.startsWith('barrido de processing: ')));
    assert.ok(existsSync(queuePath('processing', 'stuck.json')));
  });

  // test_reclamar_huerfanos_con_listdir_roto_no_aborta_replay
  test('a processing folder that cannot be listed does not abort the replay', async t => {
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const processing = queuePath('processing');
    const deny = process.platform === 'win32'
      ? () => spawnSync('icacls', [processing, '/deny', '*S-1-1-0:(RD)'], { encoding: 'utf8' })
      : () => spawnSync('chmod', ['0333', processing]);
    const allow = process.platform === 'win32'
      ? () => spawnSync('icacls', [processing, '/remove:d', '*S-1-1-0'], { encoding: 'utf8' })
      : () => spawnSync('chmod', ['0700', processing]);
    deny();
    try {
      let listable = true;
      try { readdirSync(processing); } catch { listable = false; }
      if (listable) { t.skip('cannot make a folder unlistable here (root?)'); return; }
      const result = await run();
      assert.equal(result.materializados, 1);
      assert.deepEqual(result.errores, []);
    } finally { allow(); }
    assert.ok(entryOf('s1'));
    assert.deepEqual(envelopesIn('processing'), []);
  });

  // test_replay_avisa_de_backoff_pendiente_en_json (and the liberados_backoff of test_replay_reintentar_ahora_libera_backoff_de_outbox)
  test('an item in backoff is not claimed and is reported; retry-now releases it; an absurd backoff counts as none', async () => {
    turn('Decidimos A.'); turn('Decidimos B.');
    const key = close().event_id;
    backoff(key, 120);
    const absurd = enqueue('absurd');
    backoff(absurd, 10 * 86400);
    const waiting = await run();
    assert.deepEqual([waiting.materializados + (waiting.descartadas ?? 0), waiting.en_backoff, waiting.restantes], [1, 1, 1]);
    assert.ok(waiting.avisos.some(text => /^1 item\(s\) en backoff hasta \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text)));
    assert.equal(entryOf('s1'), null);
    const released = await run({ retryNow: true });
    assert.deepEqual([released.liberados_backoff, released.materializados, released.en_backoff, released.restantes], [1, 1, 0, 0]);
    assert.ok(entryOf('s1'));
  });

  // test_cli_replay_acepta_reintentar_ahora (adapted: memory journal replay --retry-now)
  test('memory journal replay accepts --retry-now and --retry-dead-letter', async () => {
    turn('Decidimos A.'); turn('Decidimos B.');
    backoff(close().event_id, 120);
    const waiting = JSON.parse((await cli('memory', 'journal', 'replay', '--no-ai')).out);
    assert.deepEqual([waiting.materializados, waiting.en_backoff], [0, 1]);
    const released = await cli('memory', 'journal', 'replay', '--no-ai', '--retry-now', '--retry-dead-letter');
    assert.equal(released.code, 0);
    const result = JSON.parse(released.out);
    assert.deepEqual([result.liberados_backoff, result.recuperados_dead_letter, result.materializados], [1, 0, 1]);
  });
});

describe('replay: pending write-ahead files (section 6.4)', () => {
  // test_una_captura_pendiente_con_nombre_ajeno_se_ignora_sin_tocarla
  test('a pending file with a foreign name is ignored and left as it was', async () => {
    mkdirSync(dirs.pending, { recursive: true });
    const names = ['notes.json', '0123456789ABCDEF.json', '0123456789abcdef.json.bak', '0123456789abcde.json'];
    for (const name of names) { writeFileSync(join(dirs.pending, name), '{trunc'); age(join(dirs.pending, name), 60_000); }
    const result = await run();
    assert.deepEqual(readdirSync(dirs.pending).sort(), [...names].sort());
    for (const name of names) assert.equal(readFileSync(join(dirs.pending, name), 'utf8'), '{trunc');
    assert.deepEqual(result.avisos, []);
  });

  // test_sin_carpeta_claude_utilizable_no_hay_capturas_pendientes_por_atasco (adapted: pending/ absent or a file)
  test('without a usable pending folder there are no pending closes, and replay goes on', async () => {
    assert.deepEqual((await run()).avisos, []);  // absent
    mkdirSync(dirs.base, { recursive: true });
    writeFileSync(dirs.pending, 'not a folder');
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const result = await run();
    assert.deepEqual([result.materializados, result.avisos, result.errores], [1, [], []]);
    assert.equal(readFileSync(dirs.pending, 'utf8'), 'not a folder');
  });

  // test_sin_carpeta_claude_utilizable_no_hay_capturas_pendientes_por_atasco (the "redirigido" case)
  test('a pending folder redirected out of the private state is not followed', async t => {
    const outside = join(home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, '0123456789abcdef.json'), 'foreign');
    age(join(outside, '0123456789abcdef.json'), 60_000);
    mkdirSync(dirs.base, { recursive: true });
    try { symlinkSync(outside, dirs.pending, 'junction'); } catch { t.skip('cannot create a junction or symlink here'); return; }
    const result = await run();
    assert.deepEqual(readdirSync(outside), ['0123456789abcdef.json']);
    assert.deepEqual(result.avisos, []);
  });

  // test_un_pendiente_invalido_reciente_no_va_a_cuarentena_porque_puede_estar_escribiendose
  test('a recent invalid pending file is left alone: it may still be being written', async () => {
    mkdirSync(dirs.pending, { recursive: true });
    writeFileSync(join(dirs.pending, '0123456789abcdef.json'), '{trunc');
    const result = await run();
    assert.deepEqual(readdirSync(dirs.pending), ['0123456789abcdef.json']);
    assert.deepEqual(result.avisos, []);
  });

  // test_replay_no_adopta_el_pendiente_valido_de_un_session_end_que_aun_publica
  test('a recent valid pending file is not adopted: its SessionEnd may still be publishing', async () => {
    turn('Decidimos A.');
    const pending = close('s1', { elapsed: () => 10_000 });
    const result = await run();
    assert.ok(existsSync(join(dirs.pending, `${pending.event_id}.json`)));
    assert.deepEqual([envelopesIn('outbox'), envelopesIn('done'), result.avisos], [[], [], []]);
  });

  // test_la_reposicion_respeta_max_n_y_lo_que_no_cabe_queda_para_el_proximo_arranque
  test('the adoption respects max with its own count; what does not fit stays for the next start', async () => {
    const stalled = ['p1', 'p2', 'p3'].map(sid => { turn('Decidimos A.', sid); turn('Decidimos B.', sid); return stalledClose(sid); });
    const first = await run({ max: 1 });
    assert.ok(first.avisos.includes('1 cierre(s) sin capturar por atasco de E/S: de vuelta en la cola'));
    assert.ok(first.avisos.includes('2 cierre(s) pendiente(s) de SessionEnd no caben en el presupuesto: quedan para el próximo arranque'));
    assert.equal(first.materializados, 1);
    assert.equal(stalled.filter(item => existsSync(item.path)).length, 2);
    const second = await run();
    assert.equal(second.materializados, 2);
    assert.equal(stalled.filter(item => existsSync(item.path)).length, 0);
    assert.equal(sessions().length, 3);
  });

  // test_la_reposicion_respeta_el_presupuesto_de_tiempo
  test('the adoption respects the time budget; what does not fit stays for the next start', async () => {
    const stalled = ['p1', 'p2'].map(sid => { turn('Decidimos A.', sid); return stalledClose(sid); });
    const result = await run({ budgetMs: 0 });
    assert.ok(result.avisos.includes('2 cierre(s) pendiente(s) de SessionEnd no caben en el presupuesto: quedan para el próximo arranque'));
    assert.ok(stalled.every(item => existsSync(item.path)));
    assert.deepEqual(envelopesIn('outbox'), []);
  });

  // test_la_cuarentena_nunca_pisa_un_nombre_existente_ni_borra_nada
  test('the quarantine never overwrites an existing name (-1 to -99) and never deletes', async () => {
    mkdirSync(dirs.pending, { recursive: true });
    const x = join(dirs.pending, 'aaaaaaaaaaaaaaaa.json');
    writeFileSync(x, '{x'); age(x, 60_000);
    writeFileSync(`${x}.invalido`, 'A');
    writeFileSync(`${x}.invalido-1`, 'B');
    // Every quarantine name of y is taken: y stays where it is.
    const y = join(dirs.pending, 'bbbbbbbbbbbbbbbb.json');
    writeFileSync(y, '{y'); age(y, 60_000);
    const taken = [`${y}.invalido`, ...Array.from({ length: 99 }, (_, index) => `${y}.invalido-${index + 1}`)];
    for (const name of taken) writeFileSync(name, 'taken');
    const result = await run();
    assert.deepEqual([readFileSync(`${x}.invalido`, 'utf8'), readFileSync(`${x}.invalido-1`, 'utf8'), readFileSync(`${x}.invalido-2`, 'utf8')], ['A', 'B', '{x']);
    assert.equal(existsSync(x), false);
    assert.equal(readFileSync(y, 'utf8'), '{y');
    assert.ok(taken.every(name => readFileSync(name, 'utf8') === 'taken'));
    assert.equal(readdirSync(dirs.pending).length, 3 + 1 + taken.length);
    assert.ok(result.avisos.includes('1 pendiente(s) de captura inválido(s) en cuarentena, no se adoptan — revísalos y bórralos'));
  });

  // test_un_pendiente_que_hace_fallar_la_validacion_va_a_cuarentena_y_status_no_lanza
  test('a pending file whose envelope fails validation is quarantined, and status counts it without throwing', async () => {
    mkdirSync(dirs.pending, { recursive: true });
    const name = 'fedcba9876543210.json';
    // A list as schema_version: in Python it made the validation itself raise (unhashable).
    writeFileSync(join(dirs.pending, name), JSON.stringify(envelopeFor('s1', { event_id: 'fedcba9876543210', schema_version: [1] })));
    age(join(dirs.pending, name), 60_000);
    const before = await journalStatus(repo, { env });
    assert.ok(before.avisos.some(text => text.startsWith('1 pendiente(s) inválido(s) de captura')));
    assert.equal(before.avisos.some(text => text.includes('atasco')), false);
    const result = await run();
    assert.ok(existsSync(join(dirs.pending, `${name}.invalido`)));
    assert.deepEqual(envelopesIn('outbox'), []);
    assert.ok(result.avisos.some(text => text.startsWith('1 pendiente(s) de captura inválido(s) en cuarentena')));
    const afterwards = await journalStatus(repo, { env });
    assert.ok(afterwards.avisos.some(text => text.startsWith('1 pendiente(s) en cuarentena')));
  });
});

describe('replay --con-recover (section 6.5)', () => {
  // test_replay_con_recover_usa_captured_at_del_mtime_del_log_no_hoy
  test('a recovered orphan takes its date from the mtime of its log, not today', async () => {
    turn('Decidimos A.', 'o1'); turn('Decidimos B.', 'o1');
    const log = join(dirs.prompts, 'o1.log');
    age(log, 3 * DAY);
    const mtime = lstatSync(log).mtimeMs;
    const result = await run({ conRecover: true, currentSessionId: 'now' });
    assert.equal(result.recuperadas, 1);
    const journal = entryOf('o1').data.journal;
    assert.equal(journal.fecha, localDate(iso(mtime)));
    assert.notEqual(journal.fecha, localDate(iso(Date.now())));
    assert.equal(journal.log_hasta, iso(mtime));
  });

  // test_replay_con_recover_current_session_id_vacio_no_corre
  test('an empty current session id skips the recovery with a warning', async () => {
    turn('Decidimos A.', 'o1'); turn('Decidimos B.', 'o1');
    age(join(dirs.prompts, 'o1.log'), 25 * 3600 * 1000);
    const result = await run({ conRecover: true, currentSessionId: '' });
    assert.equal(result.recuperadas, 0);
    assert.ok(result.avisos.includes('recover: --current-session-id vacío, se omite (guarda de sesión viva)'));
    assert.ok(existsSync(join(dirs.prompts, 'o1.log')));
    assert.equal(entryOf('o1'), null);
  });

  // test_replay_avisa_cuando_presupuesto_agota_antes_de_recover
  test('a budget spent before the recovery leaves the orphans with a warning', async () => {
    turn('Decidimos A.', 'o1'); turn('Decidimos B.', 'o1');
    age(join(dirs.prompts, 'o1.log'), 25 * 3600 * 1000);
    const result = await run({ conRecover: true, currentSessionId: 'now', budgetMs: 0 });
    assert.deepEqual([result.recuperadas, result.candidatas], [0, 1]);
    assert.ok(result.avisos.some(text => text.startsWith('1 candidata(s) sin recuperar en esta pasada')));
    assert.ok(existsSync(join(dirs.prompts, 'o1.log')));
  });
});

describe('replay: final purges (section 6.2 step 9)', () => {
  // A dropped session: its envelope is in done/ and its log was kept for a later segment. Both
  // are then made older than the 30 days of retention.
  const droppedLongAgo = async () => {
    turn('hola', 'd');
    const key = close('d').event_id;
    assert.equal((await run()).descartadas, 1);
    const log = join(dirs.prompts, 'd.log');
    assert.ok(existsSync(log));
    const manifest = queuePath('done', `${key}.json.manifest.json`);
    writeFileSync(manifest, JSON.stringify({ ...readJSON(manifest), completado_en: iso(Date.now() - 31 * DAY) }));
    age(log, 31 * DAY);
    return { key, log };
  };

  // test_al_purgar_el_envelope_de_una_sesion_descartada_se_purga_tambien_su_log
  test('purging the envelope of a dropped session purges its log too, and the log is not taken for an orphan', async () => {
    const { key, log } = await droppedLongAgo();
    const result = await run({ conRecover: true, currentSessionId: 'now' });
    assert.equal(result.recuperadas, 0);
    assert.equal(existsSync(log), false);
    assert.equal(existsSync(queuePath('done', `${key}.json`)), false);
    assert.equal(existsSync(queuePath('done', `${key}.json.manifest.json`)), false);
    assert.equal(entryOf('d'), null);
  });

  // test_una_sesion_descartada_cuyo_envelope_se_purgo_no_resucita_con_el_arbol_sucio_de_otra
  test('a dropped session whose envelope was purged does not come back with the dirty tree of another session', async () => {
    await droppedLongAgo();
    await run({ conRecover: true, currentSessionId: 'now' });
    writeFileSync(join(repo, 'other-session.js'), 'x');  // another session changed the working tree
    const result = await run({ conRecover: true, currentSessionId: 'now' });
    assert.deepEqual([result.recuperadas, result.candidatas], [0, 0]);
    assert.equal(entryOf('d'), null);
    assert.equal((await journalStatus(repo, { env })).huerfanas, 0);
  });

  // Section 6.2 step 9 and design section 2 (no links inside the private state); no row of its own
  test('the log purge does not follow a prompts folder redirected out of the private state', async t => {
    const outside = join(home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.log'), 'foreign');
    age(join(outside, 'x.log'), 40 * DAY);
    mkdirSync(dirs.base, { recursive: true });
    try { symlinkSync(outside, dirs.prompts, 'junction'); } catch { t.skip('cannot create a junction or symlink here'); return; }
    await run();
    assert.deepEqual(readdirSync(outside), ['x.log']);
  });
});

describe('envelope validation (section 6.6)', () => {
  const good = () => ({ schema_version: 1, session_id: 's', reason: 'exit', captured_at: '2026-12-17T10:00:00Z', cwd: '/', transcript_path: '', sequence: 0,
    hook_event_name: 'SessionEnd' });

  // test_validar_envelope_rechaza_captured_at_traversal_sid_con_salto_y_reason_multilinea,
  // test_schema_aceptados_admite_n_y_n_menos_1 and the rows of the table not covered by M22
  test('every rule of the table, in order', () => {
    const cases = [
      [[], 'envelope venenoso: JSON inválido o vacío'],
      ['texto', 'envelope venenoso: JSON inválido o vacío'],
      [{ ...good(), session_id: '' }, 'envelope sin session_id válido'],
      [{ ...good(), session_id: 7 }, 'envelope sin session_id válido'],
      [{ ...good(), session_id: 'x'.repeat(201) }, 'envelope sin session_id válido'],
      [{ ...good(), schema_version: 0 }, 'schema_version 0 no soportado (acepta [1])'],  // v-1 only while it is >= 1
      [{ ...good(), schema_version: [1] }, 'schema_version [1] no soportado (acepta [1])'],
      [{ ...good(), schema_version: true }, 'schema_version true no soportado (acepta [1])'],
      [{ ...good(), schema_version: undefined }, 'schema_version undefined no soportado (acepta [1])'],
      [{ ...good(), reason: 'exit\nmore' }, 'reason "exit\\nmore" no casa ^[a-z_]{1,40}$'],
      [{ ...good(), reason: 'exit\n' }, 'reason "exit\\n" no casa ^[a-z_]{1,40}$'],
      [{ ...good(), reason: 'a'.repeat(41) }, `reason "${'a'.repeat(41)}" no casa ^[a-z_]{1,40}$`],
      [{ ...good(), captured_at: '../../etc/passwd' }, 'captured_at "../../etc/passwd" no es AAAA-MM-DDTHH:MM:SSZ'],
      [{ ...good(), captured_at: '2026-12-17T10:00:00Z\n' }, 'captured_at "2026-12-17T10:00:00Z\\n" no es AAAA-MM-DDTHH:MM:SSZ'],
      [{ ...good(), captured_at: '2026-12-17T10:00:00.000Z' }, 'captured_at "2026-12-17T10:00:00.000Z" no es AAAA-MM-DDTHH:MM:SSZ'],
      [{ ...good(), cwd: 7 }, 'cwd inválido'],
      [{ ...good(), cwd: 'a\nb' }, 'cwd inválido'],
      [{ ...good(), cwd: 'x'.repeat(2001) }, 'cwd inválido'],
      [{ ...good(), transcript_path: null }, 'transcript_path inválido'],
      [{ ...good(), transcript_path: 'a\nb' }, 'transcript_path inválido'],
      [{ ...good(), sequence: true }, 'sequence inválido'],
      [{ ...good(), sequence: 1.5 }, 'sequence inválido'],
      [{ ...good(), sequence: '1' }, 'sequence inválido'],
      [{ ...good(), hook_event_name: undefined }, 'hook_event_name undefined != SessionEnd'],
      // The first failing rule wins.
      [{ ...good(), session_id: '', reason: 'BAD', sequence: -1 }, 'envelope sin session_id válido'],
      [{ ...good(), reason: 'BAD', captured_at: 'x' }, 'reason "BAD" no casa ^[a-z_]{1,40}$'],
    ];
    for (const [payload, cause] of cases) assert.equal(validateEnvelope(payload), cause, JSON.stringify(payload)?.slice(0, 80));
    for (const valid of [good(), { ...good(), session_id: 'x'.repeat(200) }, { ...good(), reason: 'a'.repeat(40) }, { ...good(), cwd: 'x'.repeat(2000) },
      { ...good(), sequence: 7 }]) assert.equal(validateEnvelope(valid), null);
  });
});

test('T33 D7 preserve queued and recoverable logs on capture and replay', async () => {
  const queued = turn('Decidimos algo.', 'queued'), orphan = turn('Decidimos otra cosa.', 'orphan');
  const processing = turn('Queda revisarlo.', 'claimed');
  enqueue('claimed');
  assert.equal(outbox.claim(dirs.queue).payload.session_id, 'claimed');
  backoff(enqueue('queued'), 600);
  // An earlier segment in done must not make a pending segment eligible for deletion.
  for (const sid of ['queued', 'claimed']) writeFileSync(queuePath('done', sid + '.json'), JSON.stringify(envelopeFor(sid)));
  for (const file of [queued, processing, orphan]) age(file, 31 * DAY);
  age(join(dirs.base, 'last-purge'), 3600000);
  turn('new');
  await run();
  for (const file of [queued, processing, orphan]) assert.ok(existsSync(file), file);
});
test('T33 D9 busy log is not retired', async () => {
  const { retireState } = await import('../lib/journal/materialize.mjs');
  const file = turn('hello');
  assert.equal(typeof file, 'string', 'the turn must have been captured');
  foreignLock(file + '.lock');
  retireState(file, readJSON(file).id);
  assert.ok(existsSync(file));
});
test('T33 D11 purge orphan log temporaries', async () => {
  const temp = turn('test') + '.tmp-012345abcdef';
  age(join(dirs.base, 'last-purge'), 3600000);
  for (const action of [() => turn('another'), run]) {
    writeFileSync(temp, 'private');
    age(temp, 31 * DAY);
    await action();
    assert.equal(existsSync(temp), false);
  }
});
test('T33 D13 replay uses the envelope worktree', async () => {
  const other = join(home, 'other');
  git('worktree', 'add', '-q', other);
  writeFileSync(join(other, 'other.txt'), 'x');
  turn('Decidimos usar otro fichero.');
  turn('Queda revisarlo.');
  enqueue('s1', { cwd: other });
  await run();
  assert.ok(entryOf('s1')?.files.includes('other.txt'));
});

test('a session that closed in another repository never brings its file names', async () => {
  const other = join(home, 'other-repo');
  mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q'], { stdio: 'ignore' });
  writeFileSync(join(other, 'secret-client.md'), 'x');
  writeFileSync(join(repo, 'mine.txt'), 'x');
  turn('Decidimos A.'); turn('Decidimos B.');
  enqueue('s1', { cwd: other });
  await run();
  const entry = entryOf('s1');
  assert.ok(entry.files.includes('mine.txt'));
  assert.equal(JSON.stringify(entry).includes('secret-client'), false);
});

describe('git answers only about the project', () => {
  let other;
  beforeEach(() => {
    other = join(home, 'other-repo');
    mkdirSync(join(other, 'sub'), { recursive: true });
    spawnSync('git', ['-C', other, 'init', '-q'], { stdio: 'ignore' });
    writeFileSync(join(other, 'sub', 'secret-client.md'), 'x');
    writeFileSync(join(repo, 'mine.txt'), 'x');
  });
  const onlyMine = sid => {
    const entry = entryOf(sid);
    assert.ok(entry.files.includes('mine.txt'), entry.files.join());
    assert.equal(JSON.stringify(entry).includes('secret-client'), false);
  };

  test('when the folder of the session is a link into another repository', async () => {
    const link = join(repo, 'link');
    symlinkSync(join(other, 'sub'), link, 'junction');
    turn('Decidimos A.'); turn('Decidimos B.');
    enqueue('s1', { cwd: link });
    await replay(link, { env, home: join(home, '.kairos') });
    onlyMine('s1');
    assert.ok(entryOf('s1').files.some(path => /^link\/?$/.test(path)), 'the link itself is kept');
    turn('Decidimos A.', 's2'); turn('Decidimos B.', 's2');
    age(join(dirs.prompts, 's2.log'), 2 * DAY);
    await recover(link, { env, home: join(home, '.kairos') });
    onlyMine('s2');
  });

  test('when the folder of the session is a link to one of its worktrees', async () => {
    const tree = join(home, 'tree'), link = join(home, 'tree-link');
    git('worktree', 'add', '-q', tree);
    writeFileSync(join(tree, 'in-tree.txt'), 'x');
    symlinkSync(tree, link, 'junction');
    turn('Decidimos A.'); turn('Decidimos B.');
    enqueue('s1', { cwd: link });
    await run();
    assert.ok(entryOf('s1').files.includes('in-tree.txt'));
  });

  test('when the client runs with the variables of another repository', async () => {
    Object.assign(process.env, { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other });
    try {
      turn('Decidimos A.'); turn('Decidimos B.'); close();
      await run();
    } finally { delete process.env.GIT_DIR; delete process.env.GIT_WORK_TREE; }
    onlyMine('s1');
  });

  test('when a link of the project has an accent in its name', () => {
    symlinkSync(join(other, 'sub'), join(repo, 'día'), 'junction');
    const paths = touchedFiles(repo).files.map(item => item.path);
    assert.ok(paths.some(path => path.startsWith('d')), paths.join());
    assert.equal(paths.join().includes('secret-client'), false);
  });

  test('and a folder that is now a file, or with a long name in another script, does not lose the session', async () => {
    const long = 'папка'.repeat(8);
    for (const folder of [join('dir', 'sub'), long]) {
      mkdirSync(join(repo, folder), { recursive: true });
      writeFileSync(join(repo, folder, 'a.txt'), 'x');
    }
    git('add', 'dir'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'dir');
    rmSync(join(repo, 'dir'), { recursive: true });
    writeFileSync(join(repo, 'dir'), 'x');
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    const result = await run();
    assert.deepEqual([result.materializados, result.errores], [1, []]);
    onlyMine('s1');
  });

  test('when its own .git is empty and there is another repository above', () => {
    const inner = join(other, 'inner');
    mkdirSync(join(inner, '.git'), { recursive: true });
    assert.deepEqual(touchedFiles(inner), { files: [], warning: NO_GIT });
  });
});

test('T33 R7 resumed materialized session expires even after its done envelope was purged', async () => {
  turn('Decidimos A.'); turn('Decidimos B.'); close();
  assert.equal((await run()).materializados, 1);
  for (const name of readdirSync(queuePath('done'))) rmSync(queuePath('done', name));
  const resumed = turn('Queda revisarlo.');
  age(resumed, 31 * DAY);
  await run();
  assert.equal(existsSync(resumed), false);
});

test('T33 R2 replay renews before claiming and before each Git and AI call', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  turn('Decidimos A.'); turn('Decidimos B.'); close();
  const lock = join(dirs.queue, '.replay.lock');
  const original = fs.writeSync;
  let renewals = 0, atSummary = 0;
  t.mock.method(fs, 'writeSync', (fd, data, ...args) => {
    if (args[0] === 0 && typeof data === 'string' && existsSync(lock) && data.includes(readJSON(lock).token)) renewals++;
    return original(fd, data, ...args);
  });
  syncBuiltinESMExports();
  try {
    const result = await run({ ...withAi(), aiRunner: () => { atSummary = renewals; return aiAnswer(); } });
    assert.equal(result.materializados, 1);
    assert.ok(atSummary >= 4);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
