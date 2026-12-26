// T-31: `kairos-mem setup`. Writes the project file .kairos/project.json (no secrets, safe to
// commit): the Kairos binding (url, project_id) and the settings (capture, context). Preview by
// default; `--yes` applies. When a project gets its binding, the local memory it already had
// (partition local-<hash>) moves into the project partition, so nothing captured before is lost.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { acquire, sleep } from './lockfile.mjs';
import { ContractError, usage } from './errors.mjs';
import { canonicalResource, resourceKey, stateHome } from './paths.mjs';
import { PROJECT_ID } from './binding.mjs';
import { gitRoot } from './settings.mjs';
import { localPartitionDir, partitionFor } from './store.mjs';
import { applyJoin, planJoin } from './memory/transfer.mjs';
import { clearOldLinks } from './memory/team.mjs';

const CAPTURE = ['off', 'summary', 'full'];
const CONTEXT = ['off', 'auto'];

function readProject(file) {
  try { const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); return data && typeof data === 'object' && !Array.isArray(data) ? data : null; }
  catch (error) { if (error.code === 'ENOENT') return null; throw usage('.kairos/project.json exists but is not valid JSON: fix or remove it first'); }
}

export function planSetup(root, { url, project, capture, context, join: joining = false } = {}, { env = process.env } = {}) {
  const base = gitRoot(root) ?? resolve(root);
  const file = join(base, '.kairos', 'project.json');
  const before = readProject(file);
  const next = { schema: 1, ...(before ?? {}) };
  if (url !== undefined || project !== undefined) {
    if (url === undefined || project === undefined) throw usage('the Kairos binding needs both --url and --project');
    const resource = canonicalResource(url);
    if (!resource) throw usage('--url must be an http(s) URL');
    if (!PROJECT_ID.test(project)) throw usage('--project must be a Kairos project id (lowercase letters, digits, - and _)');
    next.url = resource; next.project_id = project;
  }
  if (capture !== undefined) { if (!CAPTURE.includes(capture)) throw usage(`--capture must be ${CAPTURE.join(', ')}`); next.capture = capture; }
  if (context !== undefined) { if (!CONTEXT.includes(context)) throw usage(`--context must be ${CONTEXT.join(', ')}`); next.context = context; }
  if (next.schema !== 1) throw usage('.kairos/project.json has an unknown schema');
  const changes = [];
  const beforeText = before === null ? null : readFileSync(file, 'utf8');
  // A file that already says the same keeps its own format.
  const text = JSON.stringify(before) === JSON.stringify(next) ? beforeText : JSON.stringify(next, null, 2) + '\n';
  if (beforeText !== text) changes.push({ path: '.kairos/project.json', action: before === null ? 'create' : 'update' });
  // The memory captured before the binding moves with it (store and journal working files).
  let move = null, merge = null;
  if (next.url && (before?.url !== next.url || before?.project_id !== next.project_id)) {
    const from = partitionFor(base, env).key;  // the current partition: local, or the old binding
    const to = `${next.project_id}--${createKey(next.url)}`;
    const store = dir => join(stateHome(env), dir);
    if (from !== to && ['store', 'journal'].some(area => existsSync(join(store(area), from)))) {
      if (['store', 'journal'].some(area => existsSync(join(store(area), to))) && joining && from.startsWith('local-')) merge = planJoin(from, to, { env });
      else if (existsSync(join(store('store'), to))) throw usage(`the project partition ${to} already has memory${from.startsWith('local-') ? ': add --join to bring yours into it' : `, and only the memory from before a binding can be joined: yours stays in ${from}`}`);
      // Both folders move or none does: with the store alone moved, the project would look empty.
      else if (existsSync(join(store('journal'), from)) && existsSync(join(store('journal'), to))) {
        throw usage(`the project partition ${to} already has a queue of sessions${from.startsWith('local-') ? ': add --join to bring yours into it' : `, and only the memory from before a binding can be joined: yours stays in ${from}`}`);
      }
      else {
        move = { from, to };
        changes.push({ path: `<estado>/store/${from} → ${to}`, action: 'move' });
      }
    }
  }
  if (joining && !merge && !move?.from.startsWith('local-')) {
    // The file may come from someone else, and its values name the folder where the memory goes.
    if (!canonicalResource(next.url) || typeof next.project_id !== 'string' || !PROJECT_ID.test(next.project_id)) {
      throw usage('--join needs a project linked to Kairos, and .kairos/project.json has no valid url and project_id. Correct them or remove both, and then use --url and --project');
    }
    // The binding came by itself, with a git pull or by hand: the memory from before stayed behind.
    merge = planJoin(basename(localPartitionDir(base, env)), `${next.project_id}--${createKey(next.url)}`, { env });
  }
  if (merge) changes.push({ path: `<estado>/store/${merge.from} → ${merge.to}`, action: 'join', entries: merge.entries, sessions_waiting: merge.waiting });
  return { root: base, file, text, before: beforeText, changes, move, merge, project: next };
}

const createKey = url => resourceKey(canonicalResource(url));

function moveWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(from, to); return; }
    catch (error) {
      if (!['EPERM', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
      sleep(20 * (attempt + 1));
    }
  }
}

export function applySetup(plan, { env = process.env } = {}) {
  if (!plan.changes.length) return { status: 'unchanged', changes: [] };
  // The binding first: from then on, what the open sessions save goes to the project. If this is cut
  // here, `setup --join` finishes it.
  const applied = plan.move ? applyMove(plan, env) : applyChanges(plan, env);
  try { clearOldLinks(plan.root, env); } catch { /* busy: the next sync, or the next session, does it */ }
  if (!plan.merge) return applied;
  return { ...applied, joined: applyJoin(plan.merge, { project_id: plan.project.project_id, resource: canonicalResource(plan.project.url) }, { env }) };
}

function applyMove(plan, env) {
  // Without a store, only the queue has something to move; the lock lives in the store all the same.
  mkdirSync(join(stateHome(env), 'store', plan.move.from), { recursive: true });
  const release = acquire(join(stateHome(env), 'store', plan.move.from, 'store.lock'));
  if (!release) throw new ContractError('transient', 'the local memory store is busy; try setup again');
  try { return applyChanges(plan, env, release); }
  finally { release(); }
}

function applyChanges(plan, env, release) {
  if (plan.move) {
    for (const area of ['store', 'journal']) {
      const from = join(stateHome(env), area, plan.move.from), to = join(stateHome(env), area, plan.move.to);
      if (!existsSync(from)) continue;
      mkdirSync(dirname(to), { recursive: true });
      moveWithRetry(from, to);
      if (area === 'store') release.relocate(join(to, 'store.lock'));
    }
    // The store's meta.json describes its partition: keep it true after the move.
    const meta = join(stateHome(env), 'store', plan.move.to, 'meta.json');
    if (existsSync(meta)) {
      const data = JSON.parse(readFileSync(meta, 'utf8'));
      writeFileSync(meta, JSON.stringify({ ...data, partition: plan.move.to, project_id: plan.project.project_id, resource: plan.project.url }, null, 2) + '\n');
    }
  }
  if (plan.before !== plan.text) {
    mkdirSync(dirname(plan.file), { recursive: true });
    const temporary = `${plan.file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(temporary, plan.text);
    moveWithRetry(temporary, plan.file);
  }
  return { status: 'applied', changes: plan.changes };
}

export const previewSetup = plan => ({ status: plan.changes.length ? 'preview' : 'unchanged', project: plan.project, changes: plan.changes });
