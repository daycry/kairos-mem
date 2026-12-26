// The validated memories of the project that are in Kairos and not here: of other people, or of another
// computer. Each sync reads them again and replaces the list, so what is withdrawn, replaced or deleted there
// goes away. A few, cut and clean, in `team.json` of the store: never an entry, never uploaded.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import { atomicWrite } from '../store.mjs';
import { readBinding } from '../binding.mjs';
import { acquire, retryBusy } from '../lockfile.mjs';
import { ContractError } from '../errors.mjs';
import { resourceKey, stateHome } from '../paths.mjs';
import { opensPrivate, redact, stripPrivate, withoutOpenPem } from '../redact.mjs';
import { head } from '../cut.mjs';

export const TEAM_ITEMS = 30, TEAM_TEXT = 300;
const TITLE = 200, READ = 8000;       // characters: of a title, and of a text before it is cleaned and cut
const PAGE = 50, LOOKED = 100;        // memories asked for at once, and in one pass: the newest ones
const REQUESTS = 12, PASS_MS = 5000;  // of one pass: another sync waits 10 s for this one
const HIDDEN = 3000;
const KINDS = new Set(['decision', 'lesson', 'note', 'milestone', 'summary']);
export const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const file = dir => join(dir, 'team.json');
const copiesIn = dir => { try { return readdirSync(dir).filter(name => /^team\.json(\.[0-9a-f]+\.tmp)?$/.test(name)); } catch { return []; } };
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

// With the store locked, so a temporary file is what a cut write left.
// Without texts, only the ids that the user forgot stay: they must not come back after another login.
function write(dir, data, owns) {
  if (data.items.length || data.hidden.length) atomicWrite(file(dir), JSON.stringify(data) + '\n', owns);
  else retryBusy(() => rmSync(file(dir), { force: true }));
  for (const name of copiesIn(dir)) if (name !== 'team.json') retryBusy(() => rmSync(join(dir, name), { force: true }));
}
const nothingLeft = (dir, data) => Boolean(data?.hidden.length) && !data.items.length && data.updated_at === null && copiesIn(dir).length === 1;
const emptied = data => ({ ...data, updated_at: null, items: [], hidden: data?.hidden ?? [] });
const ofThisLink = (data, { project_id, resource }) => Boolean(project_id) && data?.project_id === project_id && data.resource === resource;

// What the start of a session gives: never an error, and nothing of another link.
export function teamList(store) {
  try {
    const data = read(store.dir);
    return data && ofThisLink(data, store.partition) ? data : { items: [], updated_at: null };
  } catch { return { items: [], updated_at: null }; }
}
export function teamMemory(store, id) {
  const item = TEAM_ID.test(id) ? teamList(store).items.find(one => one.id === id) : null;
  return item ? { ...item, title: redact(item.title), text: redact(item.text) } : null;
}

export function clearTeam(store) {
  if (copiesIn(store.dir).length) store.withLock(() => write(store.dir, emptied(read(store.dir)), store.holding.owns));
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

// What was forgotten here, with the store locked: whoever uploads or recovers it in Kairos, it does not come back as one of the team.
export function neverFromTeam(store, itemIds) {
  const data = read(store.dir) ?? emptied(null), ids = itemIds.filter(id => TEAM_ID.test(id) && !data.hidden.includes(id));
  if (ids.length) write(store.dir, { ...data, items: data.items.filter(item => !ids.includes(item.id)), hidden: [...data.hidden, ...ids].slice(-HIDDEN) }, store.holding.owns);
}

// The copies of any project of this computer, also what a cut write left. All that can be deleted is; then it says which could not.
function clearWhere(env, matches, timeoutMs) {
  const stores = join(stateHome(env), 'store'), until = Date.now() + timeoutMs, left = [];
  let names = [];
  try { names = readdirSync(stores); } catch { return; }
  for (const name of names) {
    const dir = join(stores, name);
    let release = null;
    try {
      if (!copiesIn(dir).length) continue;
      const found = read(dir);
      if (nothingLeft(dir, found) || !matches(found, name)) continue;
      release = acquire(join(dir, 'store.lock'), { timeoutMs: Math.max(timeoutMs > 1000 ? 100 : 0, until - Date.now()) });
      if (!release) { left.push(file(dir)); continue; }
      const data = read(dir);
      if (matches(data, name)) write(dir, emptied(data), release.owns);
    } catch { left.push(file(dir)); }
    finally { release?.(); }
  }
  if (left.length) throw new ContractError('transient', `the copy of the memories of the team cannot be deleted now. Delete by hand: ${left.join(', ')}`);
}
export function clearTeamOf(resource, env) {
  const own = `--${resourceKey(resource)}`;  // the folder says it when the file is damaged
  clearWhere(env, (data, name) => data?.resource === resource || name.endsWith(own), 5000);
}
// The link can also be changed by hand, or by git, and the folder that wrote the copy can be gone: a copy stays only
// while its folder has its link. Another folder with that link brings it again in its next sync.
// A hook gives its folder in `near`: it does not look at other drives, which can take long to answer. The sync does.
const drive = path => parse(path).root.toLowerCase();
export const clearOldLinks = (env, near = null) => clearWhere(env, (data, name) => {
  if (near && data?.root && ![drive(near), drive(homedir())].includes(drive(String(data.root)))) return false;
  if (!data?.root || name !== `${data.project_id}--${resourceKey(String(data.resource))}`) return true;
  try { return !ofThisLink(data, readBinding(data.root) ?? {}); } catch { return true; }
}, 500);  // a hook waits for this

// Without what a terminal obeys or nobody sees. Before the filter: it could be what hides a secret from it.
export const visible = text => text.replace(/\r\n?|[\u0085\p{Zl}\p{Zp}]/gu, '\n').replace(/\t/g, ' ').replace(/(?!\n)[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '');
function memoryOf(item, scrub) {
  const clean = (text, max) => head(redact(withoutOpenPem(head(stripPrivate(scrub(visible(String(text ?? '')))), READ))).trim(), max);
  const date = /^\d{4}-\d\d-\d\d/.exec(item.occurred_at)?.[0], title = clean(String(item.title ?? '').replace(/\s+/g, ' '), TITLE);
  if (!date || !title) return null;
  // A private block that the title leaves open goes on in the text.
  return { id: item.item_id, kind: KINDS.has(item.category) ? item.category : item.event_type === 'learning' ? 'lesson' : 'note', title: title.replace(/\n/g, ' '), date,
    text: opensPrivate(visible(String(item.title))) ? '' : clean(item.content, TEAM_TEXT) };
}
// A session has its whole log as its text: it says little to another person.
const wanted = item => TEAM_ID.test(item?.item_id) && item.validation_status === 'validated' && !item.deleted && !item.superseded && !item.archived && item.category !== 'agent-session';

// `ownIds` are the ids in Kairos of what is here, or was forgotten here. `allowed` is asked before writing: the
// session may have been closed, or the link changed, while Kairos answered. Never throws: the entries are already up.
// `folder` is the one of the project as it is written: the partition has it in lower case on Windows, where some folders tell the case apart.
export async function pullTeam(store, server, { ownIds, allowed = () => true, now = Date.now, folder = store.partition.root } = {}) {
  const found = new Map(), until = now() + PASS_MS;
  try {
    const own = ownIds(), hidden = new Set(read(store.dir)?.hidden);
    let cursor = null, limit = PAGE, looked = 0;
    for (let requests = 0; ; requests++) {
      if (now() > until) return 'kept';
      let page;
      try { page = await server.validated({ limit, cursor, timeoutMs: Math.max(1, until - now()) }); }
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
    const result = store.withLock(() => {
      const before = read(store.dir);
      if (!allowed()) { if (before) write(store.dir, emptied(before), store.holding.owns); return 'no_access'; }
      const { project_id, resource } = store.partition, hidden = before?.hidden ?? [];
      write(store.dir, { schema: 1, root: folder, project_id, resource, updated_at: new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        items: [...found.values()].filter(item => !hidden.includes(item.id)), hidden }, store.holding.owns);
      return 'replaced';
    });
    // A logout, or another link, that looked for the copy just before it was written.
    if (result === 'replaced' && !allowed()) { clearTeam(store); return 'no_access'; }
    return result;
  } catch { return 'kept'; }
}
