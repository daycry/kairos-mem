// How long the user waits for kairos-mem, with little and with a lot of memory:
// `node scripts/bench.mjs <checkout> [<checkout>…]` prints a table with one column per checkout.
// Compare versions in one run of one machine (.github/workflows/bench.yml): the times of two runs do not compare.
// Median of RUNS processes, cold start included. Everything is synthetic and in a temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNS = 7, SIZES = [20, 500, 3000], SLOW_MS = 3000;
const checkouts = process.argv.slice(2).map(path => resolve(path));
if (!checkouts.length) { console.error('usage: node scripts/bench.mjs <checkout> [<checkout>…]'); process.exit(2); }

// One project whose store holds `size` entries: two sessions for each decision, over a year.
async function project(size, linked = false) {
  const base = mkdtempSync(join(tmpdir(), 'kairos-bench-')), repo = join(base, 'repo');
  mkdirSync(repo);
  const env = { ...process.env, HOME: base, USERPROFILE: base, LOCALAPPDATA: join(base, 'local'), XDG_STATE_HOME: join(base, 'state') };
  spawnSync('git', ['init', '-q', repo]);
  const { openStore } = await import(pathToFileURL(join(checkouts[0], 'lib/store.mjs')));
  const store = openStore(repo, { env });
  const journal = { fecha: '2026-01-01', reason: 'other', iniciativa: 'n/a', fuente: 'hook', cierre: 'materializado', resumen_por: 'determinista', turnos: 6,
    decisiones: ['Decidimos usar SQLite para la cache.'], pendientes: ['Queda por migrar los tests.'], ficheros_tocados: [{ path: 'src/a.js', change: 'M' }],
    tareas_cambiadas: [], marcadores_cerrados: [], avisos: [], runtime: 'claude' };
  const session = store.put({ kind: 'session', title: 'Sesión sin iniciativa: 6 turno(s)', body: 'Texto de la sesión sobre la cache. '.repeat(35), session_id: 's',
    source: { plugin: 'kairos-mem', id: 's' }, data: { journal } }).entry;
  const decision = store.put({ kind: 'decision', title: 'Usar SQLite', body: 'Texto de la decisión sobre la cache. '.repeat(20), source: { plugin: 'bench', id: 'd' } }).entry;
  const lines = [readFileSync(store.file, 'utf8').split('\n')[0]];
  for (let index = 0; index < size; index++) {
    const day = new Date(Date.UTC(2026, 0, 1) + Math.floor(index * 350 / size) * 86400000).toISOString();
    const model = index % 3 ? session : decision, stamp = `${day.slice(0, 19)}Z`;
    lines.push(JSON.stringify({ ...model, id: `km_${String(index).padStart(26, '0')}`, source: { ...model.source, id: `x${index}` }, created_at: stamp, updated_at: stamp,
      ...(index % 3 ? { session_id: `x${index}`, data: { journal: { ...journal, fecha: day.slice(0, 10) } } } : {}) }));
  }
  writeFileSync(store.file, lines.join('\n') + '\n');
  rmSync(store.indexFile, { force: true });
  if (linked) {  // to a server that does not answer, with a stored session: what the hooks do before leaving the sync to another process
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'http://127.0.0.1:9', project_id: 'bench' }));
    const { HOME, USERPROFILE } = process.env;
    Object.assign(process.env, { HOME: base, USERPROFILE: base });
    const { writeToken } = await import(pathToFileURL(join(checkouts[0], 'lib/tokens.mjs')));
    writeToken({ resource: 'http://127.0.0.1:9', token: 'bench', expires_at: '2099-01-01T00:00:00Z', scope: 'read write' });
    for (const [name, value] of Object.entries({ HOME, USERPROFILE })) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  return { base, repo, env };
}

const payload = event => JSON.stringify({ session_id: 'bench', hook_event_name: event, source: 'startup', reason: 'other', prompt: 'Decidimos medir antes de optimizar.' });
const hook = event => ({ args: ['hook', '--runtime', 'claude', '--event', event], input: payload(event) });
const COMMANDS = {
  'session start hook': { ...hook('SessionStart'), expected: 'Decidimos usar SQLite' },  // a hook always exits 0
  'prompt hook': hook('UserPromptSubmit'),
  'session end hook': hook('SessionEnd'),
  'memory search': { args: ['memory', 'search', '--json'], input: '{"query":"cache sqlite"}', expected: '"id":' },
  'memory context': { args: ['memory', 'context', '--json'], input: '{}', expected: 'Decidimos usar SQLite' },
  'status': { args: ['status', '--json'], input: '' },
};
function time(command, args, input, { repo, env }, expected = '') {
  const times = [];
  for (let run = 0; run <= RUNS; run++) {
    const started = performance.now();
    const result = spawnSync(command, args, { cwd: repo, env, input, encoding: 'utf8' });
    if (result.status !== 0 || !result.stdout.includes(expected)) throw new Error(`${args.slice(1).join(' ')}: exit ${result.status} ${result.stdout} ${result.stderr}`);
    const took = performance.now() - started;
    if (took > SLOW_MS) return took;  // slow enough to need no repetition
    if (run) times.push(took);  // the first one warms the disk and builds the index
  }
  return times.sort((a, b) => a - b)[RUNS >> 1];
}

console.log(`${process.platform}, Node ${process.version}, median of ${RUNS} in ms\n`);
console.log(`| What | Entries | ${checkouts.map((_, index) => `Checkout ${index + 1}`).join(' | ')} |\n|---|---|${checkouts.map(() => '---|').join('')}`);
// The first start of a version cleans the store in another process, which would slow down the first column only: it ends before.
const settle = (path, { repo, env }) => spawnSync(process.execPath, [join(path, 'bin/kairos-mem.mjs'), 'sync', '--background'], { cwd: repo, env });
const compare = (name, label, command, place) => console.log(`| ${name} | ${label} | ${checkouts.map(path => settle(path, place) && Math.round(time(process.execPath,
  [join(path, 'bin/kairos-mem.mjs'), ...command.args], command.input, place, command.expected))).join(' | ')} |`);
const clean = place => { try { rmSync(place.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a sync may still be there */ } };
for (const size of SIZES) {
  const place = await project(size);
  if (size === SIZES[0]) console.log(`| node alone | | ${checkouts.map(() => Math.round(time(process.execPath, ['-e', '0'], '', place))).join(' | ')} |`);
  for (const [name, command] of Object.entries(COMMANDS)) compare(name, size, command, place);
  clean(place);
}
const linked = await project(SIZES[0], true);
for (const event of ['SessionStart', 'SessionEnd']) compare(`${event} hook`, 'linked to Kairos', hook(event), linked);
clean(linked);
