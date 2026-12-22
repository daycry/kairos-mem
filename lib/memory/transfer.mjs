// Moving memory between stores of the same person: `setup --join` brings the memory a project had
// before its binding into the project, and `memory export` / `memory import` take it to another
// machine or keep a copy. Nothing goes through the network here.
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { ContractError, usage } from '../errors.mjs';
import { FOLDERS, init } from '../journal/outbox.mjs';
import { isRealDir } from '../journal/paths.mjs';
import { acquire } from '../lockfile.mjs';
import { stateHome } from '../paths.mjs';
import { Store } from '../store.mjs';

export const EXPORT_SCHEMA = 1;
export const IMPORT_MAX_BYTES = 256 * 1024 * 1024;

const liveEntries = store => [...store.index().values()].map(record => store.readEntry(record));
const names = dir => { try { return readdirSync(dir); } catch { return []; } };
const isFile = path => { try { const info = lstatSync(path); return info.isFile() && info.nlink === 1; } catch { return false; } };

// ------------------------------------------------------------------ export and import

export function exportText(store) {
  const entries = liveEntries(store);
  const { project_id, resource } = store.partition;
  const head = { kairos_mem_export: EXPORT_SCHEMA, project_id, resource, exported_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), entries: entries.length };
  return { entries: entries.length, text: [head, ...entries].map(item => JSON.stringify(item)).join('\n') + '\n' };
}

// Writes a new file, never over another one: it is a copy someone may be keeping.
export function exportFile(store, path) {
  const file = resolve(path);
  const { entries, text } = exportText(store);
  const temporary = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    linkSync(temporary, file);
  } catch (error) {
    if (error.code === 'EEXIST') throw usage(`${file} already exists: choose another name`);
    if (error.code === 'ENOENT') throw usage(`there is no folder ${dirname(file)}`);
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) throw usage(`cannot write ${file} (${error.code})`);
    writeFileSync(file, text, { mode: 0o600, flag: 'wx' });  // a disk without links, such as a USB stick
  } finally { rmSync(temporary, { force: true }); }
  return { file, entries };
}

export function importFile(store, path) {
  const file = resolve(path);
  let text;
  try {
    if (lstatSync(file).size > IMPORT_MAX_BYTES) throw usage(`${file} is too large`);
    text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) { if (error instanceof ContractError) throw error; throw usage(`cannot read ${file} (${error.code})`); }
  const [first, ...lines] = text.split('\n').filter(line => line.trim());
  let head;
  try { head = JSON.parse(first ?? ''); } catch { /* not ours */ }
  if (head?.kairos_mem_export !== EXPORT_SCHEMA) throw usage(`${file} is not a file of kairos-mem memory export`);
  const entries = lines.map((line, index) => {
    try { return JSON.parse(line); } catch { throw usage(`line ${index + 2} of ${file} is damaged: nothing was imported`); }
  });
  if (entries.length !== head.entries) throw usage(`${file} is incomplete (${entries.length} of ${head.entries} entries): nothing was imported`);
  // What was already sent to Kairos is not sent again, if it goes to the same project.
  const { project_id, resource } = store.partition;
  const same = Boolean(project_id) && head.project_id === project_id && head.resource === resource;
  return store.adopt(entries, { keepSync: same });
}

// ------------------------------------------------------------------ setup --join

const partitionDir = (env, area, key) => join(stateHome(env), area, key);
const storeAt = (env, key, project = {}) => new Store({ key, project_id: null, resource: null, root: null, ...project, dir: partitionDir(env, 'store', key) });

const queued = base => ['pending', 'prompts', ...FOLDERS.map(name => join('queue', name))]
  .flatMap(folder => names(join(base, folder)).filter(name => /\.(json|log)$/.test(name) && isFile(join(base, folder, name))).map(name => ({ folder, name })));

// What there is to bring, or null.
export function planJoin(from, to, { env = process.env } = {}) {
  if (from === to) return null;
  const hasStore = existsSync(join(partitionDir(env, 'store', from), 'entries.jsonl'));
  const entries = hasStore ? storeAt(env, from).index().size : 0;
  const waiting = queued(partitionDir(env, 'journal', from)).filter(item => !/done|dead-letter/.test(item.folder)).length;
  return entries || waiting ? { from, to, entries, waiting } : null;
}

function joinQueue(source, target) {
  for (const base of [source, join(source, 'queue'), target]) if (!isRealDir(base)) throw new ContractError('transient', `unsafe folder ${base}`);
  init(join(target, 'queue'));
  let left = 0;
  for (const { folder, name } of queued(source)) {
    const from = join(source, folder, name), to = join(target, folder, name);
    if (!isRealDir(dirname(from)) || !isRealDir(dirname(to), { create: true })) { left++; continue; }
    if (!existsSync(to)) writeFileSync(to, readFileSync(from), { mode: 0o600, flag: 'wx' });
    else if (folder === 'prompts' && isFile(to)) {
      // The same session went on after the binding: its first turns go first.
      const lines = [...readFileSync(from, 'utf8').split('\n'), ...readFileSync(to, 'utf8').split('\n')].filter(Boolean);
      writeFileSync(to, [...new Set(lines)].join('\n') + '\n', { mode: 0o600 });
    }
    // Any other file with the same name is the same event: it is already there.
    rmSync(from, { force: true });
  }
  return left;
}

// Brings the partition `from` into `to` and removes it. It can be repeated after a cut: what already
// arrived is recognized by its id.
export function applyJoin(plan, project, { env = process.env } = {}) {
  const local = storeAt(env, plan.from), localJournal = partitionDir(env, 'journal', plan.from), journal = partitionDir(env, 'journal', plan.to);
  const locks = [];
  try {
    for (const base of [localJournal, journal]) {
      mkdirSync(join(base, 'queue'), { recursive: true, mode: 0o700 });
      const release = acquire(join(base, 'queue', '.replay.lock'), { timeoutMs: 5000 });
      if (!release) throw new ContractError('transient', 'the queue of sessions is busy; try setup again');
      locks.push(release);
    }
    const result = local.withLock(() => {
      const target = storeAt(env, plan.to, project);
      return target.adopt(liveEntries(local), { keepSync: false });
    });
    const left = joinQueue(localJournal, journal);
    for (const release of locks.splice(0)) release();
    // A damaged line may still be repaired by hand: then the folder stays.
    if (!local.damaged()) rmSync(local.dir, { recursive: true, force: true });
    if (!left) rmSync(localJournal, { recursive: true, force: true });
    return result;
  } finally { for (const release of locks) release(); }
}
