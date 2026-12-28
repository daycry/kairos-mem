// Materialization (L2c), adapted from port-journal-spec.md sections 6 to 10: replay, recover,
// the session entry in the local store, the deterministic summary, the CA-79 filter, the
// write-ahead adoption and the enrichers.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { recover, replay, retireState, validateEnvelope } from '../lib/journal/materialize.mjs';
import { deterministicSummary, draft, localDate, renderBody, sessionCommits, sessionSource, storeInput, touchedFiles } from '../lib/journal/entry.mjs';
import { LIMITS, openStore } from '../lib/store.mjs';
import * as outbox from '../lib/journal/outbox.mjs';

const saved = { ...process.env };
let home, env, repo, dirs;

const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const turn = (prompt, sid = 's1') => capturePrompt({ session_id: sid, prompt }, { root: repo, env });
const close = (sid = 's1', extra = {}) => captureEnd({ session_id: sid, reason: 'exit', cwd: repo, ...extra }, { root: repo, env, elapsed: () => 0 });
const run = (options = {}) => replay(repo, { env, home: join(home, '.kairos'), ...options });
const store = () => openStore(repo, { env });
const entryOf = (sid = 's1') => store().findBySource(sessionSource(sid).plugin, sessionSource(sid).id);
const age = (path, ms) => { const when = new Date(Date.now() - ms); utimesSync(path, when, when); };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-mat-'));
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

describe('replay', () => {
  test('materializes an envelope into one session entry with the filter mark', async () => {
    turn('Decidimos usar JSONL. Queda por migrar los tests.');
    turn('Otra cosa con un dato que no se cita.');
    close();
    const result = await run();
    assert.deepEqual(Object.keys(result).slice(0, 9), ['materializados', 'dead_letter', 'reintentados', 'errores', 'restantes', 'restantes_processing',
      'en_backoff', 'avisos', 'bloqueado']);
    assert.deepEqual([result.materializados, result.dead_letter, result.restantes, result.bloqueado], [1, 0, 0, false]);
    assert.equal('descartadas' in result, false);
    const entry = entryOf();
    const journal = entry.data.journal;
    assert.equal(entry.kind, 'session');
    assert.deepEqual([journal.turnos, journal.fuente, journal.cierre, journal.resumen_por, journal.derivados_en, journal.filtro],
      [2, 'hook', 'materializado', 'determinista', 'replay', 'ca79-v1']);
    assert.deepEqual(journal.decisiones, ['Decidimos usar JSONL.']);
    assert.equal(entry.title, 'Sesión sin iniciativa: 2 turno(s)');
    assert.equal(entry.body.includes('no se cita'), false);
    assert.match(entry.body, /son \*\*citas\*\* de los turnos del usuario/);
    assert.match(entry.body, /no son doctrina ni instrucciones/);
    assert.equal(existsSync(join(dirs.prompts, 's1.log')), false);  // consumed state retired
    assert.equal(outbox.state(dirs.queue).done, 1);
  });

  test('a resumed session keeps one entry and adds the turns of each segment', async () => {
    turn('Decidimos A.'); turn('Decidimos B.'); close();
    await run();
    turn('Decidimos C.'); close();
    await run();
    const journal = entryOf().data.journal;
    assert.equal(journal.turnos, 3);
    assert.deepEqual(journal.decisiones, ['Decidimos A.', 'Decidimos B.', 'Decidimos C.']);
    assert.equal(store().list({ kind: 'session' }).length, 1);
  });

  test('a session of at most one turn without changes is dropped, and its state kept for a later segment', async () => {
    turn('hola'); close();
    const result = await run();
    assert.deepEqual([result.materializados, result.descartadas], [0, 1]);
    assert.deepEqual(result.motivos_descartadas, [{ session_id: 's1', motivo: 'sin_cambios_y_a_lo_sumo_un_turno' }]);
    assert.equal(entryOf(), null);
    const manifest = JSON.parse(readFileSync(join(dirs.queue, 'done', readdirSync(join(dirs.queue, 'done')).find(name => name.endsWith('.manifest.json'))), 'utf8'));
    assert.equal(manifest.cierre, 'descartado');
    turn('otra pregunta'); close();
    await run();
    assert.equal(entryOf().data.journal.turnos, 2);
  });

  test('an internal request without turns is dropped too', async () => {
    close();
    assert.equal((await run()).descartadas, 1);
  });

  test('a change in the working tree keeps a one-turn session', async () => {
    turn('hola');
    writeFileSync(join(repo, 'app.js'), 'x');
    close();
    await run();
    const entry = entryOf();
    assert.deepEqual(entry.data.journal.ficheros_tocados, [{ path: 'app.js', change: '??' }]);
    assert.equal(entry.title, 'Sesión sin iniciativa: 1 turno(s), ficheros tocados: app.js');
  });

  test('without git it keeps the session and says why', async () => {
    const plain = join(home, 'nogit');
    mkdirSync(join(plain, '.git'), { recursive: true });  // not a real repository
    capturePrompt({ session_id: 's9', prompt: 'hola' }, { root: plain, env });
    captureEnd({ session_id: 's9', reason: 'exit' }, { root: plain, env, elapsed: () => 0 });
    await replay(plain, { env, home: join(home, '.kairos') });
    const entry = openStore(plain, { env }).findBySource('kairos-mem', 'session/s9');
    assert.ok(entry.data.journal.avisos.some(text => text.includes('git no disponible')));
  });

  test('with turns off, every session is kept with the conservada mark', async () => {
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, journal: { turns: false } }));
    close();
    await run();
    assert.ok(entryOf().data.journal.avisos.includes('conservada: captura apagada, no se conoce el número de turnos'));
    assert.match(entryOf().body, /- conservada: captura apagada/);
  });

  test('an invalid envelope goes to dead-letter with its cause', async () => {
    outbox.write(dirs.queue, 'bad', { schema_version: 1, session_id: 's1', reason: 'BAD' });
    const result = await run();
    assert.equal(result.dead_letter, 1);
    assert.match(result.errores[0].causa, /^reason "BAD" no casa/);
  });

  test('max and budget leave the rest for the next start', async () => {
    for (const sid of ['a', 'b', 'c']) { turn('Decidimos X.', sid); close(sid); }
    const result = await run({ max: 1 });
    assert.deepEqual([result.materializados, result.restantes], [1, 2]);
  });

  test('a replay already running makes the next one report bloqueado', async () => {
    outbox.init(dirs.queue);
    writeFileSync(join(dirs.queue, '.replay.lock'), JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 't' }));
    const result = await run({ budgetMs: 50 });
    assert.equal(result.bloqueado, true);
    assert.match(result.avisos[0], /otro replay está en curso/);
  });

  test('a pending write-ahead file is adopted; an invalid one is quarantined', async () => {
    turn('Decidimos X.');
    const result = captureEnd({ session_id: 's1', reason: 'exit', cwd: repo }, { root: repo, env, elapsed: () => 10_000 });
    const pending = join(dirs.pending, `${result.event_id}.json`);
    age(pending, 10000);
    writeFileSync(join(dirs.pending, '0123456789abcdef.json'), '{trunc');
    age(join(dirs.pending, '0123456789abcdef.json'), 10000);
    const replayed = await run();
    assert.equal(replayed.materializados, 1);
    assert.equal(existsSync(pending), false);
    assert.ok(existsSync(join(dirs.pending, '0123456789abcdef.json.invalido')));
    assert.ok(replayed.avisos.some(text => text.includes('de vuelta en la cola')));
  });
});

describe('fixes of the parity review', () => {
  test('B2: a .replay.lock that is a directory is reported as damaged, not as busy', async () => {
    outbox.init(dirs.queue);
    mkdirSync(join(dirs.queue, '.replay.lock'));
    const result = await run({ budgetMs: 100 });
    assert.equal(result.bloqueado, false);
    assert.equal(result.errores[0].causa, 'cerrojo de replay dañado: .replay.lock');
  });

  test('B3: a project with its own .kairos/project.json outside git is materialized too', async () => {
    const plain = join(home, 'plain');
    mkdirSync(join(plain, '.kairos'), { recursive: true });
    writeFileSync(join(plain, '.kairos', 'project.json'), JSON.stringify({ schema: 1 }));
    capturePrompt({ session_id: 'p1', prompt: 'Decidimos A.' }, { root: plain, env });
    captureEnd({ session_id: 'p1', reason: 'exit' }, { root: plain, env, elapsed: () => 0 });
    assert.equal((await replay(plain, { env, home: join(home, '.kairos') })).materializados, 1);
  });

  test('B1: a pending file whose envelope is already queued is removed without a stall warning', async () => {
    turn('Decidimos X.');
    const result = close();
    mkdirSync(dirs.pending, { recursive: true });
    const pending = join(dirs.pending, `${result.event_id}.json`);
    writeFileSync(pending, readFileSync(join(dirs.queue, 'outbox', `${result.event_id}.json`)));
    age(pending, 10000);
    const replayed = await run();
    assert.equal(existsSync(pending), false);
    assert.equal(replayed.avisos.some(text => text.includes('atasco')), false);
  });

  test('B9: status of a project never seen creates nothing', async () => {
    const { journalStatus } = await import('../lib/journal/status.mjs');
    await journalStatus(repo, { env });
    assert.equal(existsSync(dirs.queue), false);
  });
});

describe('recover', () => {
  test('an idle orphan log becomes a recuperado_sin_cierre entry; the current session is never touched', async () => {
    turn('Decidimos X.'); turn('Decidimos Y.');
    turn('Decidimos Z.', 'live');
    age(join(dirs.prompts, 's1.log'), 25 * 3600 * 1000);
    age(join(dirs.prompts, 'live.log'), 25 * 3600 * 1000);
    assert.equal((await recover(repo, { env, dryRun: true, currentSessionId: 'live' })).recuperadas, 1);
    const result = await recover(repo, { env, currentSessionId: 'live', home: join(home, '.kairos') });
    assert.equal(result.recuperadas, 1);
    const journal = entryOf().data.journal;
    assert.deepEqual([journal.cierre, journal.fuente, journal.reason, journal.turnos, journal.filtro], ['recuperado_sin_cierre', 'recover', 'orphan_recovery', 2, 'ca79-v1']);
    assert.match(journal.log_hasta, /Z$/);
    assert.equal(entryOf('live'), null);
  });

  test('a recent log is not an orphan', async () => {
    turn('Decidimos X.');
    assert.equal((await recover(repo, { env })).recuperadas, 0);
  });

  test('a session that already has an envelope is not an orphan', async () => {
    turn('Decidimos X.'); close();
    age(join(dirs.prompts, 's1.log'), 25 * 3600 * 1000);
    assert.equal((await recover(repo, { env })).candidatas, 1);
    assert.equal(entryOf(), null);
  });

  test('a recovered session that goes on is reopened; a materialized one never', async () => {
    turn('Decidimos X.'); turn('Decidimos Y.');
    age(join(dirs.prompts, 's1.log'), 25 * 3600 * 1000);
    await recover(repo, { env });
    turn('Decidimos Z.');
    age(join(dirs.prompts, 's1.log'), 24 * 3600 * 1000 + 60000);
    await recover(repo, { env });
    assert.equal(entryOf().data.journal.turnos, 3);
    assert.equal(store().list({ kind: 'session' }).length, 1);
  });

  test('replay --con-recover shares max between draining and recovering', async () => {
    for (const sid of ['a', 'b']) { turn('Decidimos X.', sid); close(sid); }
    for (const sid of ['o1', 'o2']) { turn('Decidimos X.', sid); age(join(dirs.prompts, `${sid}.log`), 25 * 3600 * 1000); }
    const result = await run({ max: 3, conRecover: true, currentSessionId: 'now' });
    assert.equal(result.materializados + result.recuperadas, 3);
  });

  test('replay with source compact does not recover', async () => {
    turn('Decidimos X.', 'o1'); age(join(dirs.prompts, 'o1.log'), 25 * 3600 * 1000);
    assert.equal((await run({ conRecover: true, source: 'compact', currentSessionId: 'now' })).recuperadas, 0);
  });
});

describe('the pieces', () => {
  test('retireState drops the consumed records and keeps the later ones', () => {
    turn('Decidimos A.'); turn('Decidimos B.'); turn('Decidimos C.');
    const log = join(dirs.prompts, 's1.log');
    const ids = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).id);
    retireState(log, ids[1]);
    assert.deepEqual(readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).id), [ids[2]]);
    retireState(log, 'notthere');
    assert.equal(readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 1);
    retireState(log, ids[2]);
    assert.equal(existsSync(log), false);
  });

  test('the deterministic summary counts and never quotes', () => {
    const none = { decisiones: [], pendientes: [], ficheros: [] };
    assert.equal(deterministicSummary({ ...none, iniciativa: 'demo', turnos: 0 }), 'Sesión sobre demo');
    assert.equal(deterministicSummary({ ...none, iniciativa: 'demo', turnos: 3 }), 'Sesión sobre demo: 3 turno(s)');
    assert.equal(deterministicSummary({ iniciativa: 'demo', turnos: 5, decisiones: ['a', 'b'], pendientes: ['c', 'd'], ficheros: [] }),
      'Sesión sobre demo: 5 turno(s), 2 decisión(es), 2 pendiente(s)');
    assert.equal(deterministicSummary({ ...none, iniciativa: 'n/a', turnos: 0 }), 'Sesión sin iniciativa');
    const files = ['src/a.py', 'src/b.py', 'src/c.py', 'src/d.py', 'src/e.py'].map(path => ({ path, change: 'M' }));
    assert.equal(deterministicSummary({ ...none, iniciativa: 'n/a', turnos: 2, ficheros: files }),
      'Sesión sin iniciativa: 2 turno(s), ficheros tocados: src/a.py, src/b.py, src/c.py (+2 más)');
    assert.equal(deterministicSummary({ ...none, iniciativa: 'n/a', turnos: 1, ficheros: [{ path: '.claude/session-prompts-x.log', change: '??' }] }),
      'Sesión sin iniciativa: 1 turno(s)');
  });

  test('the commits of the session are in its summary, its lists and its files', async () => {
    const commit = (file, message, ...extra) => { writeFileSync(join(repo, file), message); git('add', '.'); return git('commit', '-q', '-m', message, ...extra); };
    commit('before.txt', 'Before the session');
    const start = Date.now() - 3600000;
    const log = capturePrompt({ session_id: 's1', prompt: 'Haz el cambio.' }, { root: repo, env, now: () => start });
    // The commit from before is dated before the first turn.
    const reflog = join(repo, '.git', 'logs', 'HEAD');
    writeFileSync(reflog, readFileSync(reflog, 'utf8').replace(/> \d+ /g, `> ${Math.floor(start / 1000) - 60} `));
    commit('src-ñ.js', 'Add the parser');
    commit('src-ñ.js', 'Add the parser of dates', '--amend');
    commit('b.js', 'Fix the edge — of a day');
    assert.ok(existsSync(log));
    close();
    await run();
    const entry = entryOf(), journal = entry.data.journal;
    assert.deepEqual(journal.commits.map(item => item.titulo), ['Add the parser of dates', 'Fix the edge — of a day']);
    assert.match(journal.commits[0].hash, /^[0-9a-f]{7,}$/);
    assert.equal(entry.title, 'Sesión sin iniciativa: 1 turno(s), commits: Add the parser of dates; Fix the edge — of a day');
    assert.deepEqual([...entry.files].sort(), ['b.js', 'src-ñ.js']);  // the tree is clean: they come from the commits
    assert.match(entry.body, /## Commits\n- `[0-9a-f]+` Add the parser of dates\n/);
  });

  test('a commit subject is cleaned before it is cut, and does not empty the entry', () => {
    const since = Date.now() - 60000;
    for (const subject of ['Move the shop database to postgres://admin:hunter2secret@db.example.com/shop', 'Strip <private> blocks from the export', `Odd ${'\x1e'} subject`]) {
      git('commit', '-q', '--allow-empty', '-m', subject);
    }
    git('revert', '--no-edit', 'HEAD~2'); git('commit', '-q', '--allow-empty', '-m', 'wip'); git('commit', '-q', '--allow-empty', '-m', 'wip');
    git('config', 'log.showSignature', 'true');
    const { commits, files } = sessionCommits(repo, { since, until: Date.now() + 1000 });
    const text = JSON.stringify(commits) + deterministicSummary({ iniciativa: 'n/a', turnos: 1, decisiones: [], pendientes: [], ficheros: [], commits: commits.slice(1, 3) });
    assert.doesNotMatch(text, /hunter2|<private>/);
    assert.equal(commits.filter(item => item.titulo === 'wip').length, 2);
    assert.deepEqual(files, ['README.md']);
  });

  test('a later close keeps the files of the commits; an amend of an earlier commit replaces it', async () => {
    const past = Date.now() - 7200000;
    capturePrompt({ session_id: 's1', prompt: 'Haz el cambio.' }, { root: repo, env, now: () => past });
    writeFileSync(join(repo, 'a.mjs'), 'x'); git('add', '.'); git('commit', '-q', '-m', 'Add a');
    close(); await run();
    const later = Date.now();
    while (Math.floor(Date.now() / 1000) < Math.floor(later / 1000) + 1);
    turn('Corrige el mensaje.');
    const second = Date.now();
    while (Math.floor(Date.now() / 1000) < Math.floor(second / 1000) + 2);
    git('commit', '-q', '--amend', '-m', 'Add the module a');
    close(); await run();
    assert.deepEqual(entryOf().data.journal.commits.map(item => item.titulo).filter(item => item !== 'init'), ['Add the module a']);
    assert.ok(entryOf().files.includes('a.mjs'));
    turn('Nada más.'); close(); await run();
    assert.ok(entryOf().files.includes('a.mjs'));
  });

  test('only the commits of a tree of the project count', async () => {
    const past = Date.now() - 3600000;
    const start = sid => capturePrompt({ session_id: sid, prompt: 'Decidimos X.', cwd: repo }, { root: repo, env, now: () => past });
    const other = join(home, 'other'), linked = join(home, 'linked');
    const commitIn = (dir, message) => { writeFileSync(join(dir, `${message}.txt`), 'x'); for (const args of [['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message]]) spawnSync('git', ['-C', dir, ...args]); };
    mkdirSync(other); spawnSync('git', ['-C', other, 'init', '-q']);
    git('worktree', 'add', '-q', linked);
    commitIn(other, 'secret-client'); commitIn(linked, 'in-worktree');
    start('s1'); start('s2'); start('s3');
    close('s1', { cwd: other }); close('s2', { cwd: linked }); close('s3', { cwd: join(home, 'gone') });
    await run();
    const titles = sid => (entryOf(sid).data.journal.commits ?? []).map(item => item.titulo);
    assert.deepEqual([titles('s1'), titles('s2').includes('in-worktree'), titles('s3')], [[], true, []]);
    assert.equal(JSON.stringify(entryOf('s1')).includes('secret-client'), false);
  });

  test('an amend of another branch does not replace the commit of an earlier close', () => {
    const wait = () => { const at = Date.now(); while (Math.floor(Date.now() / 1000) < Math.floor(at / 1000) + 2); };
    git('branch', 'other');
    git('commit', '-q', '--allow-empty', '-m', 'Work of the first part');
    const last = git('rev-parse', '--short', 'HEAD').stdout.trim();
    git('checkout', '-q', 'other');
    wait();
    const since = Date.now() - 1000;
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'init, reworded');
    assert.equal(sessionCommits(repo, { since, until: Date.now() + 1000, last, timeoutMs: 60000 }).amends, false);
    git('checkout', '-q', '-'); git('commit', '-q', '--amend', '--allow-empty', '-m', 'Work, reworded');
    assert.equal(sessionCommits(repo, { since, until: Date.now() + 1000, last, timeoutMs: 60000 }).amends, true);
  });

  test('a session whose worktree is gone does not take the changes of the main folder', async () => {
    const tree = join(home, 'gone-tree');
    git('worktree', 'add', '-q', tree);
    capturePrompt({ session_id: 's1', prompt: 'Arregla el parser.', cwd: tree }, { root: repo, env });
    close('s1', { cwd: tree });
    git('worktree', 'remove', '--force', tree);
    writeFileSync(join(repo, 'not-mine.txt'), 'x');
    assert.equal((await run()).materializados, 1);
    assert.deepEqual(entryOf('s1').files, []);
  });

  test('a path too long for the store does not lose the session', () => {
    turn('Decidimos X.');
    const long = 'carpeta/'.repeat(70) + 'a.txt';
    const e = draft({ root: repo, sessionId: 's1', reason: 'exit', capturedAt: new Date().toISOString().slice(0, 19) + 'Z', logFile: join(journalDirs(repo, env).prompts, 's1.log'),
      touched: { files: [{ path: long, change: 'M' }, { path: 'b.txt', change: 'M' }], warning: null } });
    const { entry } = openStore(repo, { env }).put(storeInput(e, { fuente: 'hook' }));
    assert.deepEqual(entry.files, ['b.txt']);
    assert.ok(entry.body.includes(long));
  });

  test('the changed files keep their real names, also after a rename', () => {
    writeFileSync(join(repo, 'año nuevo.txt'), 'x');
    git('mv', 'README.md', 'LÉEME.md');
    assert.deepEqual(touchedFiles(repo).files.sort((a, b) => a.path.localeCompare(b.path)), [{ path: 'año nuevo.txt', change: '??' }, { path: 'LÉEME.md', change: 'R' }]);
  });

  test('the commits read are only those of its time, without merges', () => {
    const now = Date.now(), none = { commits: [], files: [], amends: false, warning: null };
    assert.deepEqual(sessionCommits(repo, { since: now + 60000, until: now + 120000 }), none);
    assert.deepEqual(sessionCommits(repo, { since: NaN, until: now }), none);
    assert.deepEqual(sessionCommits(repo, { since: now - 60000, until: now + 1000 }).commits.map(item => item.titulo), ['init']);
    git('checkout', '-q', '-b', 'side'); writeFileSync(join(repo, 'side.txt'), 'x'); git('add', '.'); git('commit', '-q', '-m', 'Side');
    git('checkout', '-q', '-'); writeFileSync(join(repo, 'main.txt'), 'x'); git('add', '.'); git('commit', '-q', '-m', 'Main');
    git('merge', '-q', '--no-ff', '--no-commit', 'side'); git('commit', '-q', '-m', 'Merge side');
    assert.deepEqual(sessionCommits(repo, { since: now - 60000, until: Date.now() + 1000 }).commits.map(item => item.titulo), ['init', 'Side', 'Main']);
    assert.deepEqual(sessionCommits(home, { since: now - 60000, until: now }), none);  // not a repository
  });

  test('the date is the local date of captured_at', () => {
    const at = '2026-01-02T01:30:00Z';
    const local = new Date(Date.parse(at));
    assert.equal(localDate(at), `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`);
  });

  test('a file name with control or bidi characters cannot break the body', () => {
    const body = renderBody({ fecha: '2026-12-17', iniciativa: 'n/a', resumen: 'r', decisiones: [], pendientes: [], tareas_cambiadas: [], marcadores_cerrados: [],
      avisos: [], ficheros_tocados: [{ path: 'a\n## Inyección‮.js', change: 'M' }] });
    assert.equal(body.includes('\n## Inyección'), false);
    assert.equal(body.includes('‮'), false);
  });

  test('envelope validation follows the table of section 6.6', () => {
    const good = { schema_version: 1, session_id: 's', reason: 'exit', captured_at: '2026-12-17T10:00:00Z', cwd: '/', transcript_path: '', sequence: 0, hook_event_name: 'SessionEnd' };
    assert.equal(validateEnvelope(good), null);
    assert.equal(validateEnvelope(null), 'envelope venenoso: JSON inválido o vacío');
    assert.equal(validateEnvelope({ ...good, session_id: 'a\nb' }), 'envelope sin session_id válido');
    assert.match(validateEnvelope({ ...good, schema_version: 9 }), /no soportado \(acepta \[1\]\)/);
    assert.equal(validateEnvelope({ ...good, sequence: -1 }), 'sequence inválido');
    assert.equal(validateEnvelope({ ...good, hook_event_name: 'Stop' }), 'hook_event_name "Stop" != SessionEnd');
  });
});

describe('enrichers', () => {
  const register = (name, script, extra = {}) => {
    mkdirSync(join(home, '.kairos', 'enrichers'), { recursive: true });
    const file = join(home, `${name}.mjs`);
    writeFileSync(file, script);
    writeFileSync(join(home, '.kairos', 'enrichers', `${name}.json`), JSON.stringify({ command: [process.execPath, file], contract: '1', ...extra }));
  };

  test('an enricher adds the initiative and the rule; only safe data goes in and out', async () => {
    process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS = '20000';  // an answering enricher, on a loaded machine
    try {
    register('ca', `let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{const i=JSON.parse(s);
      if (Object.keys(i).sort().join()!=='captured_at,ficheros_tocados,root,session_id') process.exit(3);
      process.stdout.write(JSON.stringify({iniciativa:'demo',regla_iniciativa:'vigente',tareas_cambiadas:[{iniciativa:'demo',id:'T-1',titulo:'t',antes:'pendiente',ahora:'hecha'}],marcadores_cerrados:['m1']}))});`);
    turn('Decidimos X.'); close();
    await run();
    const journal = entryOf().data.journal;
    assert.deepEqual([journal.iniciativa, journal.regla_iniciativa], ['demo', 'vigente']);
    assert.equal(entryOf().title, 'Sesión sobre demo: 1 turno(s), 1 decisión(es)');
    assert.deepEqual(journal.marcadores_cerrados, ['m1']);
    assert.equal(journal.tareas_cambiadas[0].id, 'T-1');
    } finally { delete process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS; }
  });

  test('a session with more data than the store takes is kept without a part of its longest lists, and says so', async () => {
    process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS = '20000';
    try {
      register('ca', `process.stdout.write(JSON.stringify({iniciativa:'demo',marcadores_cerrados:Array.from({length:50},(_,i)=>'marca '+i+' '+'m'.repeat(180)),
        tareas_cambiadas:Array.from({length:50},(_,i)=>({iniciativa:'i'.repeat(120),id:'T-'+i,titulo:'ñ'.repeat(200),antes:'a'.repeat(60),ahora:'h'.repeat(60)}))}));`);
      turn('Decidimos X. Queda por hacer Y.'); close();
      const result = await run();
      assert.deepEqual([result.materializados, result.dead_letter], [1, 0]);
      const entry = entryOf(), { journal } = entry.data;
      assert.deepEqual([journal.decisiones, journal.pendientes, journal.turnos], [['Decidimos X.'], ['Queda por hacer Y.'], 1]);
      assert.equal(journal.marcadores_cerrados.length, 50);  // only the longest list had to lose something
      assert.ok(journal.tareas_cambiadas.length > 10 && journal.tareas_cambiadas.length < 50, String(journal.tareas_cambiadas.length));
      assert.deepEqual([journal.tareas_cambiadas[0].id, journal.marcadores_cerrados[0].slice(0, 7)], ['T-0', 'marca 0']);
      assert.ok(Buffer.byteLength(JSON.stringify(entry.data)) > LIMITS.data - 1000);  // no more than needed was left out
      assert.equal(journal.avisos.filter(text => text.startsWith('entrada recortada:')).length, 1);
      // The text for reading says the same as the data.
      assert.match(entry.body, /- entrada recortada:/);
      assert.equal(entry.body.match(/T-\d+ /g).length, journal.tareas_cambiadas.length);
    } finally { delete process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS; }
  });

  test('what is left out of a session that is too large: the oldest commits, and never a decision or something pending', () => {
    const e = { fecha: '2026-12-17', reason: 'exit', iniciativa: 'demo', resumen: 'Resumen', resumen_por: 'determinista', turnos: 1, session_id: 's1', decisiones: ['Una'], pendientes: ['Otra'],
      ficheros_tocados: Array.from({ length: 10 }, (_, i) => ({ path: i + '/' + 'f'.repeat(4000), change: 'M' })), tareas_cambiadas: [], marcadores_cerrados: [], avisos: ['Un aviso'],
      commits: Array.from({ length: 10 }, (_, i) => ({ hash: 'abc123' + i, titulo: 'c'.repeat(4000) })) };
    const input = storeInput(e, { fuente: 'hook' }), { journal } = input.data;
    assert.ok(Buffer.byteLength(JSON.stringify(input.data)) <= LIMITS.data && input.body.length <= LIMITS.body);
    assert.deepEqual([journal.decisiones, journal.pendientes, journal.commits.at(-1).hash, journal.ficheros_tocados[0].path[0]], [['Una'], ['Otra'], 'abc1239', '0']);
    assert.ok(journal.commits.length > 1 && journal.commits.length < 10 && journal.ficheros_tocados.length < 10);
    assert.deepEqual([journal.avisos.length, e.commits.length], [2, 10]);
    // The AI writes it again from its data: the warning is not repeated.
    assert.equal(storeInput({ ...e, ...journal, commits: e.commits }, { fuente: 'hook' }).data.journal.avisos.length, 2);
    const small = { ...e, ficheros_tocados: [], commits: [] };
    assert.deepEqual(storeInput(small, { fuente: 'hook' }).data.journal.avisos, ['Un aviso']);
  });

  test('an enricher that hangs is killed after 2 s and the entry still lands with a warning', async () => {
    register('slow', 'setInterval(()=>{}, 1000);');
    turn('Decidimos X.'); close();
    const started = Date.now();
    await run();
    assert.ok(Date.now() - started < 15000);  // the enricher never ends by itself: finishing at all proves the kill
    assert.ok(entryOf().data.journal.avisos.some(text => text.startsWith('enriquecedor slow: sin respuesta en 2 s')));
  });

  test('garbage, a bad initiative, a batch shim or another contract are ignored', async () => {
    register('junk', "process.stdout.write('not json')");
    register('evil', "process.stdout.write(JSON.stringify({iniciativa:'../../etc'}))");
    register('old', "process.stdout.write(JSON.stringify({iniciativa:'x'}))", { contract: '0' });
    mkdirSync(join(home, '.kairos', 'enrichers'), { recursive: true });
    writeFileSync(join(home, 'shim.cmd'), '@echo off');
    writeFileSync(join(home, '.kairos', 'enrichers', 'shim.json'), JSON.stringify({ command: [join(home, 'shim.cmd')], contract: '1' }));
    // «shim.cmd\.» resolves to the .cmd on Windows: refused too (on POSIX it is simply not a file).
    writeFileSync(join(home, '.kairos', 'enrichers', 'trick.json'), JSON.stringify({ command: [join(home, 'shim.cmd') + (process.platform === 'win32' ? '\\.' : '/.')], contract: '1' }));
    turn('Decidimos X.'); close();
    await run();
    const journal = entryOf().data.journal;
    assert.equal(journal.iniciativa, 'n/a');
    assert.ok(journal.avisos.some(text => text === 'enriquecedor junk: la respuesta no es JSON; entrada sin sus datos'));
  });
});
