// The validated memories of the project that are in Kairos and not here: of other people, or of another
// computer. Each sync reads them again and replaces the list, so what is withdrawn, replaced or deleted there
// goes away. A few, cut and clean, in `team.json` of the store: never an entry, never uploaded.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, partitionFor } from '../store.mjs';
import { acquire, retryBusy } from '../lockfile.mjs';
import { ContractError } from '../errors.mjs';
import { stateHome } from '../paths.mjs';
import { redact, stripPrivate, withoutOpenPem } from '../redact.mjs';
import { head } from '../cut.mjs';
import { lineSafe } from '../journal/select.mjs';

export const TEAM_ITEMS = 30, TEAM_TEXT = 300;
const TITLE = 200, READ = 8000;       // characters: of a title, and of a text before it is cleaned and cut
const PAGE = 50, LOOKED = 100;        // memories asked for at once, and in one pass: the newest ones
const REQUESTS = 12, PASS_MS = 20000; // of one pass
const HIDDEN = 1000;
const KINDS = new Set(['decision', 'lesson', 'note', 'milestone', 'summary']);
export const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const file = dir => join(dir, 'team.json');
const list = value => Array.isArray(value) ? value : [];

// Null if there is none. A damaged one is an empty one: the next pass writes it again.
function read(dir) {
  let text;
  try { text = retryBusy(() => readFileSync(file(dir), 'utf8'), 300); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let data = {};
  try { data = JSON.parse(text) ?? {}; } catch { /* damaged */ }
  return { root: data.root, project_id: data.project_id, resource: data.resource, updated_at: typeof data.updated_at === 'string' ? data.updated_at : null,
    items: list(data.items).filter(item => TEAM_ID.test(item?.id) && KINDS.has(item.kind) && /^\d{4}-\d\d-\d\d$/.test(item.date) && typeof item.title === 'string' && typeof item.text === 'string').slice(0, TEAM_ITEMS),
    hidden: list(data.hidden).filter(id => TEAM_ID.test(id)) };
}

// Without texts, only the ids that the user forgot stay: they must not come back after another login.
function write(dir, data, owns) {
  if (data.items.length || data.hidden.length) atomicWrite(file(dir), JSON.stringify(data) + '\n', owns);
  else retryBusy(() => rmSync(file(dir), { force: true }));
}
const emptied = data => ({ ...data, updated_at: null, items: [] });
const ofThisLink = (data, { project_id, resource }) => Boolean(project_id) && data?.project_id === project_id && data.resource === resource;

// What the start of a session gives: never an error, and nothing of another link.
export function teamList(store) {
  try {
    const data = read(store.dir);
    return data && ofThisLink(data, store.partition) ? data : { items: [], updated_at: null };
  } catch { return { items: [], updated_at: null }; }
}
export const teamMemory = (store, id) => TEAM_ID.test(id) ? teamList(store).items.find(item => item.id === id) ?? null : null;

export function clearTeam(store) {
  if (existsSync(file(store.dir))) store.withLock(() => { const data = read(store.dir); if (data) write(store.dir, emptied(data), store.holding.owns); });
}

// `memory forget`: only here. In Kairos it stays, and the next passes leave it out.
export function hideTeam(store, id) {
  return store.withLock(() => {
    const data = read(store.dir);
    if (!data?.items.some(item => item.id === id)) return false;
    write(store.dir, { ...data, items: data.items.filter(item => item.id !== id), hidden: [...new Set([...data.hidden, id])].slice(-HIDDEN) }, store.holding.owns);
    return true;
  });
}

// The copies of any project of this computer. It says so when one cannot be deleted.
function clearWhere(env, matches, timeoutMs = 5000) {
  const stores = join(stateHome(env), 'store');
  let names = [];
  try { names = readdirSync(stores); } catch { return; }
  for (const dir of names.map(name => join(stores, name))) {
    const found = existsSync(file(dir)) ? read(dir) : null;
    if (!found?.items.length || !matches(found)) continue;
    const release = acquire(join(dir, 'store.lock'), { timeoutMs });
    if (!release) throw new ContractError('transient', `the copy of the memories of the team cannot be deleted now: ${file(dir)}. Delete that file by hand`);
    try { const data = read(dir); if (data?.items.length && matches(data)) write(dir, emptied(data), release.owns); }
    finally { release(); }
  }
}
export const clearTeamOf = (resource, env) => clearWhere(env, data => data.resource === resource);
// Of this folder when it was linked to another project: the link can also be changed by hand, or by git.
export function clearOldLinks(root, env) {
  const now = partitionFor(root, env);
  clearWhere(env, data => data.root === now.root && !ofThisLink(data, now), 500);  // a hook waits for this
}

function memoryOf(item, scrub) {
  const clean = (text, max) => head(redact(withoutOpenPem(head(stripPrivate(scrub(String(text ?? ''))), READ))).trim(), max);
  const date = /^\d{4}-\d\d-\d\d/.exec(item.occurred_at)?.[0], title = lineSafe(clean(item.title, TITLE)).trim();
  if (!date || !title) return null;
  return { id: item.item_id, kind: KINDS.has(item.category) ? item.category : item.event_type === 'learning' ? 'lesson' : 'note', title, date,
    text: clean(item.content, TEAM_TEXT).split('\n').map(lineSafe).join('\n') };
}
// A session has its whole log as its text: it says little to another person.
const wanted = item => TEAM_ID.test(item?.item_id) && item.validation_status === 'validated' && !item.deleted && !item.superseded && item.category !== 'agent-session';

// `ownIds` are the ids in Kairos of what is here, or was forgotten here. `allowed` is asked before writing: the
// session may have been closed, or the link changed, while Kairos answered. Never throws: the entries are already up.
export async function pullTeam(store, server, { ownIds, allowed = () => true, now = Date.now } = {}) {
  const found = new Map(), until = now() + PASS_MS;
  try {
    const own = ownIds(), hidden = new Set(read(store.dir)?.hidden);
    let cursor = null, limit = PAGE, looked = 0;
    for (let requests = 0; ; requests++) {
      if (now() > until) return 'kept';
      let page;
      try { page = await server.validated({ limit, cursor }); }
      catch (error) {
        if (!error.tooLarge || limit === 1 || requests >= REQUESTS) throw error;
        limit = Math.max(1, limit >> 2);
        continue;
      }
      if (!Array.isArray(page?.items)) return 'kept';
      if (page.filters?.validation_status !== 'validated') break;  // before Kairos 0.7.0 the filter does not exist
      for (const item of page.items) if (found.size < TEAM_ITEMS && wanted(item) && !own.has(item.item_id) && !hidden.has(item.item_id)) {
        const memory = memoryOf(item, server.scrub);
        if (memory) found.set(memory.id, memory);
      }
      looked += page.items.length;
      cursor = page.next_cursor;
      if (!page.has_more || !cursor || found.size === TEAM_ITEMS || looked >= LOOKED || requests >= REQUESTS) break;
    }
  } catch (error) {
    if (![401, 403, 404].includes(error.httpStatus)) return 'kept';
    try { clearTeam(store); return 'no_access'; } catch { return 'kept'; }
  }
  try {
    return store.withLock(() => {
      const before = read(store.dir);
      if (!allowed()) { if (before) write(store.dir, emptied(before), store.holding.owns); return 'no_access'; }
      const { root, project_id, resource } = store.partition, hidden = before?.hidden ?? [];
      write(store.dir, { schema: 1, root, project_id, resource, updated_at: new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        items: [...found.values()].filter(item => !hidden.includes(item.id)), hidden }, store.holding.owns);
      return 'replaced';
    });
  } catch { return 'kept'; }
}
