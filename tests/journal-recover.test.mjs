// Parity tests of `recover` (port-journal-spec.md section 7; docs/port-journal-parity.md section 3.1,
// group «recover (§7)», plus the recover rows of §13 and §14). Each test names, in a comment, the
// original custom-agents test it maps to. Adaptations of the design: entries live in the local
// store, the capture logs and the queue in the private state directory, the configuration in
// .kairos/project.json, and the CLI is `kairos-mem memory journal recover`.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs, { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync,
  utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePrompt, safeSessionId } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { recover, replay } from '../lib/journal/materialize.mjs';
import { NO_GIT, localDate, sessionSource } from '../lib/journal/entry.mjs';
import { journalStatus } from '../lib/journal/status.mjs';
import { openStore } from '../lib/store.mjs';
import * as outbox from '../lib/journal/outbox.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const saved = { ...process.env };
let home, env, repo, dirs, kairos;

const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const turn = (prompt, sid = 's1', transcript = undefined) =>
  capturePrompt({ session_id: sid, prompt, ...(transcript ? { transcript_path: transcript } : {}) }, { root: repo, env });
const close = (sid = 's1') => captureEnd({ session_id: sid, reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 0 });
const run = (options = {}) => replay(repo, { env, home: kairos, ...options });
const rec = (options = {}) => recover(repo, { env, home: kairos, ...options });
const store = () => openStore(repo, { env });
const entryOf = (sid = 's1') => store().findBySource(sessionSource(sid).plugin, sessionSource(sid).id);
const sessions = () => store().list({ kind: 'session' });
const logOf = sid => join(dirs.prompts, `${sid}.log`);
const age = (path, ms) => { const when = new Date(Date.now() - ms); utimesSync(path, when, when); };
const isoOf = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
// An orphan: a session with two turns (kept by the CA-79 filter) whose log has been idle for `ms`.
const orphan = (sid, ms) => { turn('Decidimos A.', sid); turn('Decidimos B.', sid); age(logOf(sid), ms); };
// A transcript under the Claude projects folder (the only place section 3.5 accepts), idle for `ms`.
const transcript = (sid, ms = 0, folder = 'p') => {
  const file = join(home, 'claude', 'projects', folder, `${sid}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{}\n');
  if (ms) age(file, ms);
  return file;
};
// A minimal record written by hand (section 3.4), for logs that the capture would never write.
const record = (extra = {}) => JSON.stringify({ ts: '2026-12-17T10:00:00Z', id: randomBytes(8).toString('hex'), decisiones: ['Decidimos A.'], pendientes: [], ...extra });
const writeLog = (name, lines, ms) => {
  mkdirSync(dirs.prompts, { recursive: true });
  writeFileSync(join(dirs.prompts, `${name}.log`), lines.join('\n') + '\n');
  if (ms) age(join(dirs.prompts, `${name}.log`), ms);
};
const unfinished = text => text.includes('candidata(s) sin recuperar');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-rec-'));
  kairos = join(home, '.kairos');
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state'), CLAUDE_CONFIG_DIR: join(home, 'claude') };
  mkdirSync(join(home, 'claude', 'projects'), { recursive: true });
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

const projectJson = data => {
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, ...data }));
};

// The entry of a session materialized from its envelope, with its done/ envelope removed (as the
// 30-day purge does): only the entry itself can protect it from recover.
async function materializedWithoutEnvelope(sid = 's1') {
  turn('Decidimos A.', sid); turn('Decidimos B.', sid);
  const log = readFileSync(logOf(sid));
  close(sid);
  assert.equal((await run()).materializados, 1);
  rmSync(join(dirs.queue, 'done'), { recursive: true, force: true });
  mkdirSync(join(dirs.queue, 'done'));
  return log;
}

// ------------------------------------------------------------------ the orphan window

describe('recover: which log is an orphan', () => {
  // test_ventana_huerfana_default_es_1440
  test('the default orphan window is 1440 minutes', async () => {
    orphan('young', 1430 * MIN);
    orphan('old', 1450 * MIN);
    const result = await rec();
    assert.deepEqual([result.recuperadas, result.candidatas], [1, 1]);
    assert.equal(entryOf('young'), null);
    assert.equal(entryOf('old').data.journal.cierre, 'recuperado_sin_cierre');
  });

  // test_recover_ventana_configurable_por_dev_json (adapt: journal.orphan_window_min in .kairos/project.json)
  test('the orphan window comes from journal.orphan_window_min', async () => {
    projectJson({ journal: { orphan_window_min: 60 } });
    orphan('young', 50 * MIN);
    orphan('old', 70 * MIN);
    assert.equal((await rec()).recuperadas, 1);
    assert.equal(entryOf('young'), null);
    assert.ok(entryOf('old'));
  });

  // test_recover_sesion_dead_letter_es_recuperable_por_el_log
  test('a session whose envelope is in dead-letter is recovered from its log', async () => {
    turn('Decidimos A.', 'd1'); turn('Decidimos B.', 'd1');
    const { event_id: key } = close('d1');
    renameSync(join(dirs.queue, 'outbox', `${key}.json`), join(dirs.queue, 'dead-letter', `${key}.json`));
    writeFileSync(join(dirs.queue, 'dead-letter', `${key}.json.causa.json`), JSON.stringify({ causa: 'x', intentos: 3 }));
    age(logOf('d1'), 25 * HOUR);
    const result = await rec();
    assert.equal(result.recuperadas, 1);
    assert.deepEqual([entryOf('d1').data.journal.cierre, entryOf('d1').data.journal.turnos], ['recuperado_sin_cierre', 2]);
  });

  // test_recover_directo_current_session_id_vacio_no_corre
  test('an empty current session id runs nothing and says why', async () => {
    orphan('o1', 25 * HOUR);
    const before = readFileSync(logOf('o1'));
    const result = await rec({ currentSessionId: '' });
    assert.deepEqual(result, { recuperadas: 0, avisos: ['recover: --current-session-id vacío, se omite (guarda de sesión viva)'], candidatas: 0, bloqueado: false });
    assert.deepEqual(readFileSync(logOf('o1')), before);
    assert.equal(entryOf('o1'), null);
  });

  // test_captura_journal_apagado_retira_los_logs_sin_texto_crudo (the recover part; adapt: capture "off")
  test('with capture off recover removes every capture log, but a dry run does not', async () => {
    orphan('o1', 25 * HOUR);
    turn('Decidimos A.', 'fresh');
    projectJson({ capture: 'off' });
    assert.equal((await rec({ dryRun: true })).recuperadas, 0);
    assert.ok(existsSync(logOf('o1')) && existsSync(logOf('fresh')));
    assert.deepEqual(await rec(), { recuperadas: 0, avisos: [], candidatas: 0, bloqueado: false });
    assert.equal(existsSync(dirs.prompts), false);
    assert.equal(entryOf('o1'), null);
  });
});

// ------------------------------------------------------------------ early recovery (section 7.1)

describe('recover: early recovery by transcript inactivity', () => {
  // test_recover_transcript_inactivo_recupera_antes_de_24h
  test('a log and its transcript idle for 30 minutes are recovered before 24 h', async () => {
    const file = transcript('e1', 40 * MIN);
    turn('Decidimos A.', 'e1', file); turn('Decidimos B.', 'e1', file);
    age(logOf('e1'), 40 * MIN);
    const result = await rec();
    assert.equal(result.recuperadas, 1);
    const journal = entryOf('e1').data.journal;
    assert.deepEqual([journal.cierre, journal.fuente, journal.turnos], ['recuperado_sin_cierre', 'recover', 2]);
    assert.match(journal.log_hasta, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  // Codex allows its SessionEnd hook 3 s: on a loaded machine Node does not even start in time.
  test('a Codex session whose close was cut is recovered by its own transcript', async () => {
    const codexHome = join(home, 'codex'), before = env.CODEX_HOME;
    env.CODEX_HOME = codexHome;
    try {
      const day = join(codexHome, 'sessions', '2026', '12', '22');
      mkdirSync(day, { recursive: true });
      const own = join(day, 'rollout-2026-12-22T19-25-59-c1.jsonl'), foreign = join(day, 'rollout-2026-12-22T19-25-59-other.jsonl');
      for (const file of [own, foreign]) { writeFileSync(file, '{}\n'); age(file, 40 * MIN); }
      for (const [sid, file] of [['c1', own], ['c2', foreign]]) {
        turn('Decidimos A.', sid, file); turn('Decidimos B.', sid, file);
        age(logOf(sid), 40 * MIN);
      }
      assert.equal((await rec()).recuperadas, 1);
      assert.equal(entryOf('c1').data.journal.cierre, 'recuperado_sin_cierre');
      assert.equal(entryOf('c2'), null);  // another session's transcript says nothing about this one
    } finally { if (before === undefined) delete env.CODEX_HOME; else env.CODEX_HOME = before; }
  });

  // test_replay_con_recover_transcript_inactivo_recupera
  test('replay --con-recover recovers it too', async () => {
    const file = transcript('e1', 40 * MIN);
    turn('Decidimos A.', 'e1', file); turn('Decidimos B.', 'e1', file);
    age(logOf('e1'), 40 * MIN);
    const result = await run({ conRecover: true, currentSessionId: 'now' });
    assert.deepEqual([result.recuperadas, result.candidatas], [1, 1]);
    assert.equal(entryOf('e1').data.journal.cierre, 'recuperado_sin_cierre');
  });

  // test_recover_transcript_o_log_activo_no_recupera
  test('an active transcript or an active log is not recovered', async () => {
    const live = transcript('w1');  // touched now
    turn('Decidimos A.', 'w1', live); turn('Decidimos B.', 'w1', live);
    age(logOf('w1'), 40 * MIN);
    const idle = transcript('w2', 40 * MIN);
    turn('Decidimos A.', 'w2', idle); turn('Decidimos B.', 'w2', idle);
    age(logOf('w2'), 10 * MIN);
    const result = await rec();
    assert.deepEqual([result.recuperadas, result.candidatas], [0, 0]);
    assert.deepEqual([entryOf('w1'), entryOf('w2')], [null, null]);
  });

  // test_recover_sin_transcript_valido_mantiene_la_regla_de_24h
  test('without a valid transcript the 24 h rule applies', async () => {
    writeLog('v1', [record(), record()], 40 * MIN);
    const outside = join(home, 'elsewhere', 'v2.jsonl');  // not under the Claude projects folder
    mkdirSync(dirname(outside), { recursive: true });
    writeFileSync(outside, '{}\n');
    age(outside, 40 * MIN);
    writeLog('v2', [record(), record({ transcript: outside })], 40 * MIN);
    assert.equal((await rec()).recuperadas, 0);
    age(logOf('v1'), 25 * HOUR); age(logOf('v2'), 25 * HOUR);
    assert.equal((await rec()).recuperadas, 2);
  });

  // test_recover_usa_el_ultimo_transcript_del_log
  test('only the last transcript of the log counts, and an invalid last one is not replaced by an earlier one', async () => {
    const old = transcript('u1', 40 * MIN, 'a'), fresh = transcript('u1', 0, 'b');
    writeLog('u1', [record({ transcript: old }), record({ transcript: fresh })], 40 * MIN);
    const old2 = transcript('u2', 40 * MIN, 'a'), fresh2 = transcript('u2', 0, 'b');
    writeLog('u2', [record({ transcript: fresh2 }), record({ transcript: old2 })], 40 * MIN);
    const old3 = transcript('u3', 40 * MIN, 'a');
    writeLog('u3', [record({ transcript: old3 }), record({ transcript: join(home, 'u3.jsonl') })], 40 * MIN);
    const result = await rec();
    assert.equal(result.recuperadas, 1);
    assert.deepEqual([entryOf('u1'), Boolean(entryOf('u2')), entryOf('u3')], [null, true, null]);
  });

  // test_recover_ultimo_transcript_lee_solo_la_cola
  test('the last transcript is searched only in the last 32 KiB of the log', async () => {
    const padding = Array.from({ length: 600 }, () => record({ decisiones: [] }));
    assert.ok(padding.join('\n').length > 32 * 1024);
    const head = transcript('t1', 40 * MIN);
    writeLog('t1', [record({ transcript: head }), ...padding], 40 * MIN);  // the transcript is out of the tail
    const tail = transcript('t2', 40 * MIN);
    writeLog('t2', [...padding, record({ transcript: tail })], 40 * MIN);  // in the tail of a big log
    const result = await rec();
    assert.equal(result.recuperadas, 1);
    assert.equal(entryOf('t1'), null);
    assert.equal(entryOf('t2').data.journal.cierre, 'recuperado_sin_cierre');
  });

  // test_recover_transcript_inactivo_nunca_toca_la_sesion_actual
  test('early recovery never touches the current session', async () => {
    const file = transcript('e1', 40 * MIN);
    turn('Decidimos A.', 'e1', file); turn('Decidimos B.', 'e1', file);
    age(logOf('e1'), 40 * MIN);
    assert.equal((await rec({ currentSessionId: 'e1' })).recuperadas, 0);
    assert.equal((await run({ conRecover: true, currentSessionId: 'e1' })).recuperadas, 0);
    assert.equal(entryOf('e1'), null);
    assert.ok(existsSync(logOf('e1')));
  });

  // test_recover_ventana_inactividad_configurable_por_dev_json (adapt: journal.inactivity_window_min)
  test('the inactivity window comes from journal.inactivity_window_min, also as numeric text', async () => {
    projectJson({ journal: { inactivity_window_min: 60 } });
    const file = transcript('e1', 40 * MIN);
    turn('Decidimos A.', 'e1', file); turn('Decidimos B.', 'e1', file);
    age(logOf('e1'), 40 * MIN);
    assert.equal((await rec()).recuperadas, 0);
    age(logOf('e1'), 70 * MIN); age(file, 70 * MIN);
    assert.equal((await rec()).recuperadas, 1);
    projectJson({ journal: { inactivity_window_min: '15' } });
    const other = transcript('e2', 20 * MIN);
    turn('Decidimos A.', 'e2', other); turn('Decidimos B.', 'e2', other);
    age(logOf('e2'), 20 * MIN);
    assert.equal((await rec()).recuperadas, 1);
  });

  // test_status_cuenta_huerfana_por_transcript_inactivo
  test('status counts an orphan found by transcript inactivity', async () => {
    const file = transcript('e1', 40 * MIN);
    turn('Decidimos A.', 'e1', file); turn('Decidimos B.', 'e1', file);
    age(logOf('e1'), 40 * MIN);
    assert.equal((await journalStatus(repo, { env })).huerfanas, 1);
    assert.equal(entryOf('e1'), null);  // status never writes
  });
});

// ------------------------------------------------------------------ reopening (section 7.5)

describe('recover: reopening and what is never reopened', () => {
  // test_recover_temprana_reabierta_espera_a_que_vuelva_a_estar_inactiva (and test_recover_temprana_se_rehace_si_la_sesion_siguio)
  test('an early recovered session that goes on waits until it is idle again, then is redone', async () => {
    const file = transcript('r1', 60 * MIN);
    turn('Decidimos A.', 'r1', file); turn('Decidimos B.', 'r1', file);
    age(logOf('r1'), 60 * MIN);
    assert.equal((await rec()).recuperadas, 1);
    const first = entryOf('r1');
    turn('Decidimos C.', 'r1', file);
    writeFileSync(file, '{}\n{}\n');  // the transcript moves on too
    assert.equal((await rec()).recuperadas, 0);
    assert.equal(entryOf('r1').data.journal.turnos, 2);
    age(logOf('r1'), 40 * MIN); age(file, 40 * MIN);
    assert.equal((await rec()).recuperadas, 1);
    const second = entryOf('r1');
    assert.equal(second.id, first.id);
    assert.equal(second.data.journal.turnos, 3);
    assert.ok(second.data.journal.log_hasta > first.data.journal.log_hasta);
    assert.equal(sessions().length, 1);
  });

  // test_recover_entrada_recuperada_sin_log_hasta_no_se_reabre
  test('a recovered entry without log_hasta is never reopened', async () => {
    orphan('s1', 25 * HOUR);
    await rec();
    const entry = entryOf();
    const { log_hasta: _dropped, ...journal } = entry.data.journal;
    store().put({ kind: entry.kind, title: entry.title, body: entry.body, files: entry.files, session_id: entry.session_id,
      source: entry.source, data: { journal } });
    const before = entryOf();
    assert.equal('log_hasta' in before.data.journal, false);
    turn('Decidimos C.');
    age(logOf('s1'), 24 * HOUR);
    assert.equal((await rec()).recuperadas, 0);
    assert.equal(entryOf().version, before.version);
    assert.equal(entryOf().data.journal.turnos, 2);
    assert.ok(existsSync(logOf('s1')));
  });

  // test_recover_materializado_nunca_se_degrada_ni_se_reabre (the «a materialized one never» half of M15)
  test('a materialized entry is never degraded to recuperado_sin_cierre nor reopened', async () => {
    orphan('s1', 25 * HOUR);
    await rec();
    assert.equal(entryOf().data.journal.cierre, 'recuperado_sin_cierre');
    turn('Decidimos C.'); close();
    assert.equal((await run()).materializados, 1);
    const materialized = entryOf();
    assert.deepEqual([materialized.data.journal.cierre, materialized.data.journal.turnos, 'log_hasta' in materialized.data.journal],
      ['materializado', 3, false]);
    rmSync(join(dirs.queue, 'done'), { recursive: true, force: true });  // the 30-day purge of done/
    mkdirSync(join(dirs.queue, 'done'));
    turn('Decidimos D.'); turn('Decidimos E.');
    age(logOf('s1'), 25 * HOUR);
    assert.equal((await rec()).recuperadas, 0);
    const after = entryOf();
    assert.deepEqual([after.version, after.data.journal.cierre, after.data.journal.turnos], [materialized.version, 'materializado', 3]);
    assert.ok(existsSync(logOf('s1')));
  });

  // test_recover_con_entrada_ya_materializada_no_duplica
  test('a log whose turns are already in a materialized entry is not recovered again', async () => {
    const log = await materializedWithoutEnvelope();
    writeFileSync(logOf('s1'), log);  // the consumed state was not retired
    age(logOf('s1'), 25 * HOUR);
    const before = entryOf();
    assert.equal((await rec()).recuperadas, 0);
    assert.equal(sessions().length, 1);
    assert.deepEqual([entryOf().version, entryOf().data.journal.turnos, entryOf().data.journal.cierre], [before.version, 2, 'materializado']);
  });

  // test_recover_session_id_forzado_nunca_sobrescribe_una_entrada_materializada
  test('a forced session id never overwrites a materialized entry and leaves the log byte for byte', async () => {
    await materializedWithoutEnvelope();
    turn('Decidimos C.');
    const log = readFileSync(logOf('s1'));
    const before = entryOf();
    const result = await rec({ sessionId: 's1' });
    assert.equal(result.recuperadas, 0);
    assert.deepEqual(result.avisos, ['s1: ya materializada; usa `replay` si hay envelope pendiente']);
    assert.deepEqual(readFileSync(logOf('s1')), log);
    assert.equal(entryOf().version, before.version);
  });

  // test_recover_session_id_forzado_nunca_sobrescribe_via_replay_con_recover (adapt: replay takes no session id;
  // replay --con-recover must not overwrite the materialized entry either)
  test('replay --con-recover never overwrites a materialized entry', async () => {
    await materializedWithoutEnvelope();
    turn('Decidimos C.'); turn('Decidimos D.');
    age(logOf('s1'), 25 * HOUR);
    const before = entryOf();
    const result = await run({ conRecover: true, currentSessionId: 'now' });
    assert.equal(result.recuperadas, 0);
    assert.deepEqual([entryOf().version, entryOf().data.journal.cierre, entryOf().data.journal.turnos], [before.version, 'materializado', 2]);
  });

  // test_recover_session_id_forzado_recupera_aunque_este_en_dead_letter
  test('a forced session id is recovered even in dead-letter, ignoring the window and the current session', async () => {
    turn('Decidimos A.', 'd1'); turn('Decidimos B.', 'd1');
    const { event_id: key } = close('d1');
    renameSync(join(dirs.queue, 'outbox', `${key}.json`), join(dirs.queue, 'dead-letter', `${key}.json`));
    orphan('other', 25 * HOUR);
    const result = await rec({ sessionId: 'd1', currentSessionId: 'd1' });  // the log is fresh
    assert.deepEqual([result.recuperadas, result.candidatas], [1, 1]);
    assert.equal(entryOf('d1').data.journal.cierre, 'recuperado_sin_cierre');
    assert.equal(entryOf('other'), null);  // only the forced session
  });

  // test_recover_huerfana_no_lleva_la_marca_de_iniciativa_vigente
  test('a recovered orphan never carries regla_iniciativa vigente, even if an enricher says so', async () => {
    process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS = '20000';  // an answering enricher, on a loaded machine
    try {
    mkdirSync(join(kairos, 'enrichers'), { recursive: true });
    const script = join(home, 'ca.mjs');
    writeFileSync(script, "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({iniciativa:'demo',regla_iniciativa:'vigente'})));");
    writeFileSync(join(kairos, 'enrichers', 'ca.json'), JSON.stringify({ command: [process.execPath, script], contract: '1' }));
    orphan('s1', 25 * HOUR);
    assert.equal((await rec()).recuperadas, 1);
    const journal = entryOf().data.journal;
    assert.equal(journal.iniciativa, 'demo');
    assert.equal('regla_iniciativa' in journal, false);
    } finally { delete process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS; }
  });

  // test_cut_before_capture_publish_is_unconfirmed_and_log_recoverable
  test('a SessionEnd cut before publishing leaves the log recoverable, and its late envelope does not duplicate turns', async () => {
    turn('Decidimos A.'); turn('Decidimos B.');
    const cut = captureEnd({ session_id: 's1', reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 10_000 });
    assert.deepEqual([cut.published, cut.pending], [false, true]);
    assert.equal(outbox.state(dirs.queue).outbox, 0);
    age(logOf('s1'), 25 * HOUR);
    assert.equal((await rec()).recuperadas, 1);  // a pending file is not a capture
    age(join(dirs.pending, `${cut.event_id}.json`), 10_000);
    assert.equal((await run()).materializados, 1);
    assert.equal(sessions().length, 1);
    assert.deepEqual([entryOf().data.journal.cierre, entryOf().data.journal.turnos], ['materializado', 2]);
  });
});

// ------------------------------------------------------------------ mtime sanity (section 7.4)

describe('recover: mtime sanity range', () => {
  const today = () => localDate(isoOf(Date.now()));

  // test_mtime_utc_iso_futuro_absurdo_cae_a_hoy_con_aviso
  test('an absurd future mtime falls back to today with a warning', async () => {
    turn('Decidimos A.'); turn('Decidimos B.');
    const when = new Date(Date.now() + DAY);
    utimesSync(logOf('s1'), when, when);
    const result = await rec({ sessionId: 's1' });  // a future log is never idle: forced
    assert.equal(result.recuperadas, 1);
    assert.deepEqual(result.avisos, ['s1: mtime del log fuera de rango de cordura; usando la fecha de hoy']);
    const journal = entryOf().data.journal;
    assert.equal(journal.fecha, today());
    assert.ok(Math.abs(Date.parse(journal.log_hasta) - Date.now()) < 60_000);
  });

  // test_mtime_utc_iso_pasado_absurdo_cae_a_hoy_con_aviso
  test('an absurd past mtime falls back to today with a warning', async () => {
    orphan('s1', 90 * DAY);
    const result = await rec();
    assert.equal(result.recuperadas, 1);
    assert.deepEqual(result.avisos, ['s1: mtime del log fuera de rango de cordura; usando la fecha de hoy']);
    assert.equal(entryOf().data.journal.fecha, today());
  });

  // test_mtime_utc_iso_31_dias_conserva_la_fecha_real
  test('a 31-day-old log keeps its real date', async () => {
    orphan('s1', 31 * DAY);
    const mtime = isoOf(statSync(logOf('s1')).mtimeMs);
    const result = await rec();
    assert.deepEqual([result.recuperadas, result.avisos], [1, []]);
    const journal = entryOf().data.journal;
    assert.equal(journal.log_hasta, mtime);
    assert.equal(journal.fecha, localDate(mtime));
    assert.notEqual(journal.fecha, today());
  });
});

// ------------------------------------------------------------------ max, budget and the lock (section 7.2)

describe('recover: max, budget and the lock', () => {
  // test_recover_a_demanda_sin_tope_recupera_todas_las_huerfanas
  test('on demand, without a cap, every orphan is recovered (not the 3 of SessionStart)', async () => {
    for (let index = 0; index < 5; index++) orphan(`o${index}`, 25 * HOUR);
    const result = await rec();
    assert.deepEqual([result.recuperadas, result.candidatas], [5, 5]);
    assert.equal(result.avisos.some(unfinished), false);
  });

  // test_recover_a_demanda_con_max_3_recupera_3_y_avisa_de_las_7_restantes
  test('with max 3 it recovers 3 and warns of the 7 left', async () => {
    for (let index = 0; index < 10; index++) orphan(`o${index}`, 25 * HOUR);
    const result = await rec({ max: 3 });
    assert.deepEqual([result.recuperadas, result.candidatas], [3, 10]);
    assert.deepEqual(result.avisos, ['7 candidata(s) sin recuperar en esta pasada; repite `recover` o sube `--max`']);
    assert.equal(sessions().length, 3);
  });

  // test_recover_no_avisa_de_logs_ya_capturados_ni_en_la_segunda_pasada
  test('logs already captured are not counted as left, in the first pass or the second', async () => {
    orphan('a1', 25 * HOUR);  // sorted first: when it is done, max is reached
    for (const sid of ['c1', 'c2']) { turn('Decidimos A.', sid); turn('Decidimos B.', sid); close(sid); age(logOf(sid), 25 * HOUR); }
    const first = await rec({ max: 1 });
    assert.equal(first.recuperadas, 1);
    assert.equal(first.avisos.some(unfinished), false);
    const second = await rec({ max: 1 });
    assert.equal(second.recuperadas, 0);
    assert.equal(second.avisos.some(unfinished), false);
  });

  // test_recover_directo_deadline_pequeno_con_huerfanas_costosas_da_cero_y_aviso
  test('a deadline already spent recovers nothing and says how many are left', async () => {
    orphan('o1', 25 * HOUR); orphan('o2', 25 * HOUR);
    // A clock that moves 50 ms on every read makes the 1 ms budget expire before the first orphan,
    // however fast this machine is.
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => (clock += 50);
    let result;
    try { result = await rec({ budgetMs: 1 }); } finally { Date.now = realNow; }
    assert.deepEqual([result.recuperadas, result.bloqueado], [0, false]);
    assert.deepEqual(result.avisos, ['2 candidata(s) sin recuperar en esta pasada; repite `recover` o sube `--max`']);
    assert.ok(existsSync(logOf('o1')) && existsSync(logOf('o2')));
    assert.equal(sessions().length, 0);
  });

  // test_recover_cerrojo_ocupado_bajo_presupuesto_devuelve_bloqueado_rapido
  test('a busy lock gives bloqueado within the budget, and within 2 s without one', async () => {
    orphan('o1', 25 * HOUR);
    outbox.init(dirs.queue);
    writeFileSync(join(dirs.queue, '.replay.lock'), JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 't' }));
    let started = Date.now();
    const quick = await rec({ budgetMs: 100 });
    assert.ok(Date.now() - started < 5000);  // far below the 2 s ceiling plus work; tight bounds flake in a parallel run
    assert.deepEqual(quick, { recuperadas: 0, avisos: ['recover: no se pudo tomar el cerrojo dentro del presupuesto (otro replay/recover en curso)'],
      candidatas: 0, bloqueado: true });
    started = Date.now();
    const ceiling = await rec();  // the lock always has a ceiling: 2000 ms
    const elapsed = Date.now() - started;
    assert.equal(ceiling.bloqueado, true);
    assert.ok(elapsed >= 1900 && elapsed < 10000, `waited ${elapsed} ms`);  // the lower bound is the sharp check
    assert.equal(entryOf('o1'), null);
  });

  // test_indice_sids_capturados_se_construye_una_vez
  test('the index of captured sessions is read once per pass, not once per log', async () => {
    for (const sid of ['c1', 'c2', 'c3']) { turn('Decidimos A.', sid); turn('Decidimos B.', sid); close(sid); }
    await run();
    assert.equal(outbox.state(dirs.queue).done, 3);
    for (const sid of ['o1', 'o2', 'o3', 'o4']) orphan(sid, 25 * HOUR);
    const original = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = function (path, ...rest) {
      if (typeof path === 'string' && path.startsWith(dirs.queue) && /\.json$/.test(path) && !/\.(manifest|causa)\.json$/.test(path)) reads++;
      return original.call(this, path, ...rest);
    };
    syncBuiltinESMExports();
    let result;
    try { result = await rec(); } finally { fs.readFileSync = original; syncBuiltinESMExports(); }
    assert.equal(result.recuperadas, 4);
    assert.equal(reads, 3);
  });

  // test_recover_a_demanda_dos_llamadas_concurrentes_no_duplican
  test('two concurrent recover processes do not duplicate entries or turns', async () => {
    for (const sid of ['o1', 'o2', 'o3']) orphan(sid, 25 * HOUR);
    const [one, two] = await Promise.all([cli('memory', 'journal', 'recover'), cli('memory', 'journal', 'recover')]);
    assert.deepEqual([one.code, two.code], [0, 0]);
    const [a, b] = [JSON.parse(one.out), JSON.parse(two.out)];
    assert.equal(a.recuperadas + b.recuperadas, 3);
    assert.equal(sessions().length, 3);
    for (const sid of ['o1', 'o2', 'o3']) assert.equal(entryOf(sid).data.journal.turnos, 2);
  });
});

// ------------------------------------------------------------------ git timeouts with a budget

// A `git` that sleeps on `status`, first in PATH: a hard link (or copy) of node with a preload
// script on Windows, a shell script elsewhere.
let fakeGitDir = null;
function fakeGit() {
  if (fakeGitDir) return fakeGitDir;
  fakeGitDir = mkdtempSync(join(tmpdir(), 'kairos-mem-fakegit-'));
  if (process.platform === 'win32') {
    const exe = join(fakeGitDir, 'git.exe');
    try { linkSync(process.execPath, exe); } catch { copyFileSync(process.execPath, exe); }
    writeFileSync(join(fakeGitDir, 'slow.cjs'), "if (require('path').basename(process.argv[1] || '') === 'status') " +
      "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.KAIROS_TEST_GIT_SLEEP_S) * 1000);\nprocess.exit(0);\n");
  } else {
    writeFileSync(join(fakeGitDir, 'git'), '#!/bin/sh\nif [ "$3" = status ]; then exec sleep "$KAIROS_TEST_GIT_SLEEP_S"; fi\nexit 0\n', { mode: 0o755 });
  }
  return fakeGitDir;
}

async function withSlowGit(seconds, action) {
  const dir = fakeGit();
  const keep = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, KAIROS_TEST_GIT_SLEEP_S: process.env.KAIROS_TEST_GIT_SLEEP_S };
  process.env.PATH = dir + delimiter + process.env.PATH;
  process.env.KAIROS_TEST_GIT_SLEEP_S = String(seconds);
  if (process.platform === 'win32') process.env.NODE_OPTIONS = `--require "${join(dir, 'slow.cjs').replaceAll('\\', '/')}"`;
  try { return await action(); }
  finally { for (const [key, value] of Object.entries(keep)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}

// The outcome (killed or answered) decides, not a tight wall clock: under a parallel test run,
// starting the fake git alone can take seconds. Sleeps sit between the 2 s and 5 s timeouts.
describe('recover: git timeouts', () => {
  // test_recover_con_presupuesto_usa_budget_git_timeout
  test('with a budget, git gets 2 s', async () => {
    orphan('o1', 25 * HOUR);
    const started = Date.now();
    const result = await withSlowGit(3.5, () => rec({ budgetMs: 4000 }));
    assert.ok(Date.now() - started < 15000, `took ${Date.now() - started} ms`);
    assert.equal(result.recuperadas, 1);
    assert.ok(entryOf('o1').data.journal.avisos.includes(NO_GIT));  // killed at 2 s
  });

  // test_recover_sin_presupuesto_usa_git_timeout_normal
  test('without a budget, git gets 5 s', async () => {
    orphan('o1', 25 * HOUR);
    const started = Date.now();
    const result = await withSlowGit(2.5, () => rec());
    assert.ok(Date.now() - started >= 2500);
    assert.equal(result.recuperadas, 1);
    assert.equal(entryOf('o1').data.journal.avisos.includes(NO_GIT), false);  // git answered after 2.5 s, within 5 s
  });

  // test_recover_con_git_lento_y_budget_ms_termina_antes_de_4s
  test('with a slow git and budget_ms it ends before 4 s', async () => {
    orphan('o1', 25 * HOUR); orphan('o2', 25 * HOUR);
    const started = Date.now();
    const result = await withSlowGit(10, () => rec({ budgetMs: 1000 }));
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 9000, `took ${elapsed} ms`);  // well below the 10 s a git that is not killed would take
    assert.equal(result.recuperadas, 1);
    assert.deepEqual(result.avisos, ['1 candidata(s) sin recuperar en esta pasada; repite `recover` o sube `--max`']);
  });
});

// ------------------------------------------------------------------ hostile session ids (section 14)

const HOSTILE = 'evil $(touch pwn)`;‮gnp.exe #x';

// A store whose lock path is a directory: every write fails inside recover's per-log try, while
// reads still work from a fresh index.
async function storeThatCannotWrite() {
  turn('Decidimos A.', 'base'); turn('Decidimos B.', 'base'); close('base');
  await run();
  assert.ok(entryOf('base'));  // also refreshes the cached index
  mkdirSync(store().lockFile);
  writeFileSync(join(repo, 'app.js'), 'x');  // a change, so the entry is not dropped by the filter
}

describe('recover: hostile session ids and safe messages', () => {
  // test_recover_sid_hostil_desde_nombre_de_log_no_inyecta_en_el_aviso
  test('a hostile session id taken from a log name does not reach the warnings raw', async () => {
    writeLog(HOSTILE, [record(), record()], 90 * DAY);
    const result = await rec();
    assert.equal(result.candidatas, 1);
    assert.deepEqual(result.avisos, [`${safeSessionId(HOSTILE)}: mtime del log fuera de rango de cordura; usando la fecha de hoy`]);
    for (const reason of result.motivos_descartadas ?? []) assert.equal(reason.session_id, safeSessionId(HOSTILE));
    // The session id part of every warning holds only [A-Za-z0-9._-]: no shell, Markdown or bidi characters.
    for (const text of [...result.avisos.map(item => item.split(': ')[0]), ...(result.motivos_descartadas ?? []).map(item => item.session_id)]) {
      assert.match(text, /^[A-Za-z0-9._-]+$/);
    }
  });

  // test_recover_excepcion_con_sid_hostil_no_filtra_str_ex_crudo
  test('an exception while recovering a hostile session id gives a safe warning and the pass goes on', async () => {
    await storeThatCannotWrite();
    writeLog(HOSTILE, [record(), record()], 25 * HOUR);
    orphan('zz', 25 * HOUR);
    const result = await rec();
    assert.equal(result.candidatas, 2);
    assert.equal(result.recuperadas, 0);
    assert.equal(result.avisos.length, 2);
    assert.ok(result.avisos[0].startsWith(`${safeSessionId(HOSTILE)}: `));
    assert.ok(result.avisos[1].startsWith('zz: '));  // the pass went on after the first failure
    for (const text of result.avisos) assert.match(text, /^[A-Za-z0-9._-]+: [\w .:/-]+$/);
  });

  // test_msg_seguro_tipo_y_texto_saneado (safeMessage is not exported: checked through recover's warning)
  test('the message of an exception is its type and its sanitized text', async () => {
    await storeThatCannotWrite();
    orphan('zz', 25 * HOUR);
    const result = await rec();
    // Raw: ContractError transient «the local memory store cannot be locked (ELOCKDAMAGED)».
    assert.deepEqual(result.avisos, ['zz: transient: the local memory store cannot be locked ELOCKDAMAGED']);
  });

  // test_recover_excepcion_con_sid_hostil_no_filtra_str_ex_crudo, the «sigue con las demás» half (section 7.3 step 14):
  // the lookup of the previous entry fails too, not only the write. It used to run outside the
  // per-log try of recoverImpl, and the whole pass aborted with one warning without a session id.
  test('a failure reading the previous entry is a per-session warning and the pass goes on', async () => {
    turn('Decidimos A.', 'base'); turn('Decidimos B.', 'base'); close('base');
    await run();  // the put leaves the cached index behind entries.jsonl: the next read needs the lock
    mkdirSync(store().lockFile);
    orphan('o1', 25 * HOUR); orphan('o2', 25 * HOUR);
    const result = await rec();
    assert.equal(result.candidatas, 2);
    assert.deepEqual(result.avisos, ['o1: transient: the local memory store cannot be locked ELOCKDAMAGED',
      'o2: transient: the local memory store cannot be locked ELOCKDAMAGED']);
  });

  // test_sid_seguro_reutilizado_para_avisos_de_recover
  test('every recover warning names the session by its safe id', async () => {
    const sid = 'a:b/c d';
    turn('Decidimos A.', sid); turn('Decidimos B.', sid); close(sid);
    await run();
    rmSync(join(dirs.queue, 'done'), { recursive: true, force: true });
    turn('Decidimos C.', sid);
    const forced = await rec({ sessionId: sid });
    assert.deepEqual(forced.avisos, ['a_b_c_d: ya materializada; usa `replay` si hay envelope pendiente']);
    const other = 'q:1';
    turn('Decidimos A.', other); turn('Decidimos B.', other);
    const when = new Date(Date.now() + DAY);
    utimesSync(logOf(safeSessionId(other)), when, when);
    const sane = await rec({ sessionId: other });
    assert.deepEqual(sane.avisos, ['q_1: mtime del log fuera de rango de cordura; usando la fecha de hoy']);
  });
});

// ------------------------------------------------------------------ the CLI (adapt: memory journal recover)

async function cli(...args) {
  const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const [code] = await once(child, 'close');
  return { code, out, err };
}

describe('memory journal recover', () => {
  // test_cmd_recover_imprime_json
  test('prints one JSON object with the four keys and exits 0', async () => {
    orphan('o1', 25 * HOUR);
    const { code, out, err } = await cli('memory', 'journal', 'recover');
    assert.equal(code, 0, err);
    const result = JSON.parse(out);
    assert.deepEqual(Object.keys(result), ['recuperadas', 'avisos', 'candidatas', 'bloqueado']);
    assert.deepEqual([result.recuperadas, result.candidatas, result.bloqueado], [1, 1, false]);
    assert.equal(entryOf('o1').data.journal.cierre, 'recuperado_sin_cierre');
  });

  // test_cmd_recover_cli_max_0_no_limita_a_3
  test('--max 0 does not cap at 3', async () => {
    for (let index = 0; index < 5; index++) orphan(`o${index}`, 25 * HOUR);
    const { code, out } = await cli('memory', 'journal', 'recover', '--max', '0');
    assert.equal(code, 0);
    assert.equal(JSON.parse(out).recuperadas, 5);
  });

  // test_cmd_recover_expone_budget_ms_y_max_con_defaults_0_sin_tope (adapt: there is no --help; the flags are accepted
  // and validated, and 0 is no limit)
  test('takes --budget-ms and --max, 0 meaning no limit, and refuses a bad value', async () => {
    for (let index = 0; index < 4; index++) orphan(`o${index}`, 25 * HOUR);
    const dry = await cli('memory', 'journal', 'recover', '--dry-run', '--budget-ms', '0', '--max', '0');
    assert.deepEqual([dry.code, JSON.parse(dry.out).recuperadas], [0, 4]);
    assert.equal(sessions().length, 0);
    const bad = await cli('memory', 'journal', 'recover', '--max', '-1');
    assert.equal(bad.code, 64);
    assert.equal(JSON.parse(bad.out).error.code, 'usage');
  });
});
