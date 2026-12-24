// L6: search in three layers over the local store (plan §5.4; memory contract v1, `memory search`).
//   1. index: compact hits (id, kind, title, excerpt, area, files, date), never the body;
//   2. timeline: the entries around one hit, by date;
//   3. detail: one entry by id, with its body bounded by maxChars.
// With a session, scope "all" adds Kairos's own `search`, and "server" asks only Kairos.
import { ContractError, usage } from '../errors.mjs';
import { cleanEntry, redact } from '../redact.mjs';
import { excerpt, normalize, queryRoots as rootsOf, rootFinder, tokens } from './text.mjs';

export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 10;
export const DEFAULT_MAX_CHARS = 4000;
const KINDS = new Set(['session', 'decision', 'lesson', 'milestone', 'relation', 'note', 'summary']);
const SCOPES = new Set(['local', 'all', 'server']);

const normPath = path => normalize(String(path).replaceAll('\\', '/')).replace(/^\.\//, '');

// Area matches by normalized token prefix: «estimacion» finds «Estimación / calibración».
function areaMatches(entryArea, wanted) {
  if (!entryArea) return false;
  const have = tokens(entryArea), wants = tokens(wanted);
  if (!wants.length) return normalize(entryArea).trim() === normalize(wanted).trim();  // «C»
  return wants.every(want => have.some(item => item.startsWith(want)));
}

const FILE_CHAR = /[\p{L}\p{N}_-]/u;

// How to recognize one file: in the list of an entry, by its path or the end of it, and in a text, by
// its name, unless the text gives it another folder. The path may be absolute, as the clients give it.
export function fileMatcher(wanted, root) {
  let target = normPath(wanted);
  const base = root ? normPath(root) + '/' : null;
  if (base && target.startsWith(base)) target = target.slice(base.length);
  const name = target.slice(target.lastIndexOf('/') + 1);
  return {
    listed: files => (files ?? []).some(file => { const path = normPath(file); return path === target || path.endsWith(`/${target}`); }),
    // Where the text names the file, or -1.
    mention(text) {
      if (!name) return -1;
      const flat = String(text ?? '').replaceAll('\\', '/').toLowerCase().normalize('NFC');
      const word = String(wanted).replaceAll('\\', '/').toLowerCase().normalize('NFC').split('/').at(-1);
      for (let at = flat.indexOf(word); at >= 0; at = flat.indexOf(word, at + 1)) {
        const after = flat.slice(at + word.length, at + word.length + 2);
        if (FILE_CHAR.test(after[0] ?? ' ') || (after[0] === '.' && FILE_CHAR.test(after[1] ?? ' '))) continue;
        const path = normalize(/[\p{L}\p{N}_./~@-]*$/u.exec(flat.slice(Math.max(0, at - 500), at))[0] + word).replace(/^(\.?\/)+/, '');
        if (path === name || path === target || target.endsWith(`/${path}`) || path.endsWith(`/${target}`)) return at;
      }
      return -1;
    },
  };
}

// What a session entry says, without the headings that all of them share and its title again.
const sessionText = body => String(body ?? '').replace(/^(# |> ).*$/gm, '').replace(/^## (Resumen|Summary)\n+.*$/m, '').replace(/^## .*\n- _.*_$/gm, '').trim();
const textOf = entry => (entry.kind === 'session' && sessionText(entry.body)) || entry.body || entry.title;

function excerptAt(text, at, max = 240) {
  const start = Math.max(0, at - 80);
  return excerpt((start ? '…' : '') + String(text).slice(start), new Set(), max);
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function dateTime(value) {
  if (typeof value !== 'string' || !validDate(value.slice(0, 10)) ||
      !/^[\d-]{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

export function validateQuery(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('the search must be one JSON object');
  const { query, area, id, file, kind, since, limit = DEFAULT_LIMIT, scope = 'local', max_chars: maxChars = DEFAULT_MAX_CHARS } = input;
  for (const [name, value] of Object.entries({ query, area, id, file, since })) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || (name !== 'since' && value.length > 1000))) throw usage(`${name} must be a non-empty text`);
  }
  if (!query && !area && !id && !file) throw usage('the search needs at least one of query, area, id or file');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw usage(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  if (!Number.isInteger(maxChars) || maxChars < 100 || maxChars > 32000) throw usage('max_chars must be an integer from 100 to 32000');
  const kinds = kind === undefined ? null : [].concat(kind);
  if (kinds && !kinds.every(item => KINDS.has(item))) throw usage(`kind must be among ${[...KINDS].join(', ')}`);
  if (id && scope === 'server') throw usage('search by id is local only');
  if (!SCOPES.has(scope)) throw usage('scope must be local, all or server');
  if (since !== undefined && !validDate(since.slice(0, 10))) throw usage('since must be a date AAAA-MM-DD');
  return { query, area, id, file, kinds, since, limit, scope, maxChars, includeSuperseded: input.include_superseded === true };
}

export function hitOf(stored, queryRoots, origin = 'local', file = null) {
  const entry = cleanEntry(stored);  // before the excerpt is cut: half a secret is not recognized
  const text = textOf(entry), at = file ? file.mention(text) : -1;
  return {
    id: entry.id, kind: entry.kind, title: entry.title, excerpt: at >= 0 ? excerptAt(text, at) : excerpt(text, queryRoots),
    area: entry.area ?? null, files: (entry.files ?? []).slice(0, 10), created_at: entry.created_at, origin,
    source: entry.source, validation_status: entry.validation_status, ...(entry.superseded_by ? { superseded_by: entry.superseded_by } : {}),
    ...(entry.sync?.remote_deleted ? { remote_deleted: true } : {}),
  };
}

export function detailOf(stored, maxChars) {
  const entry = cleanEntry(stored), body = entry.body ?? '';
  return { ...hitOf(entry, new Set()), body: body.length > maxChars ? body.slice(0, maxChars - 1) + '…' : body, truncated: body.length > maxChars,
    tags: entry.tags ?? [], refs: entry.refs ?? [], session_id: entry.session_id ?? null, promoted: entry.promoted ?? null, canon_id: entry.canon_id ?? null };
}

// Layer 1 (and 3 with `id`) over the local store.
export function searchLocal(store, query) {
  if (query.id) {
    const entry = store.get(query.id);
    return { items: entry ? [detailOf(entry, query.maxChars)] : [], partial: false };
  }
  const queryRoots = query.query ? rootsOf(query.query) : new Set();
  if (query.query && !queryRoots.size) return { items: [], partial: false };  // only signs
  const file = query.file ? fileMatcher(query.file, store.partition?.root) : null;
  const scored = [], frequency = new Map(), readOne = store.reader(), found = rootFinder(queryRoots, { common: !tokens(query.query).length });
  let read = 0;
  for (const record of store.list({ kind: query.kinds ?? undefined, since: query.since, includeSuperseded: query.includeSuperseded })) {
    if (record.remote_deleted && !query.includeSuperseded) continue;
    if (query.area && !areaMatches(record.area, query.area)) continue;
    const matches = [];
    let entry = null, rank = 0;
    if (file) {
      const listed = file.listed(record.files);
      if (!listed) {
        entry = readOne(record);
        if (!entry) continue;
        if (file.mention(entry.title) < 0 && file.mention(entry.body) < 0) continue;
      }
      // What was decided about a file says more than the sessions that changed it.
      if (!queryRoots.size) rank = (record.kind === 'session' ? 0 : 2) + (listed ? 1 : 0);
    }
    if (queryRoots.size) {
      entry ??= readOne(record);
      if (!entry) continue;
      const title = found(entry.title), meta = found([entry.area, ...(entry.tags ?? []), ...(entry.files ?? [])].join(' ')), body = found(entry.body);
      read++;
      for (const item of queryRoots) {
        const weight = (title.has(item) ? 3 : 0) + (meta.has(item) ? 2 : 0) + (body.has(item) ? 1 : 0);
        if (!weight) continue;
        matches.push([item, weight]);
        frequency.set(item, (frequency.get(item) ?? 0) + 1);
      }
      if (!matches.length) continue;
    }
    scored.push({ record, entry, matches, rank });
  }
  // A word that few entries have says more than one that is everywhere.
  for (const hit of scored) hit.score = hit.matches.reduce((sum, [item, weight]) => sum + weight * Math.log(1 + read / frequency.get(item)), hit.rank);
  scored.sort((a, b) => b.score - a.score || b.record.created_at.localeCompare(a.record.created_at) || b.record.id.localeCompare(a.record.id));
  const items = scored.slice(0, query.limit).map(({ record, entry }) => entry ?? readOne(record)).filter(Boolean)
    .map(entry => hitOf(entry, queryRoots, 'local', queryRoots.size ? null : file));
  return { items, partial: false };
}

// Layer 2: the entries around one, by creation date (`before` older, `after` newer).
export function timeline(store, id, { before = 3, after = 3 } = {}) {
  const all = store.list({ includeSuperseded: true }).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const index = all.findIndex(record => record.id === id);
  if (index < 0) return { anchor: null, items: [] };
  const slice = all.slice(Math.max(0, index - before), index + after + 1);
  return { anchor: id, items: slice.map(record => ({ ...hitOf(store.get(record.id), new Set()), anchor: record.id === id })) };
}

// Kairos's `search` through the contract call (scope all or server). `callTool(name, args)` is
// injected by the caller, which owns the session; a failure in scope "all" only marks the
// answer as partial.
export async function searchServer(query, { projectId, callTool, scrub = text => text, scrubValue = value => value }) {
  const args = { project_ids: [projectId], limit: query.limit };
  if (query.query) args.q = query.query;
  const result = await callTool('search', args);
  if (result?.isError) {
    const text = result.content?.find?.(item => typeof item?.text === 'string')?.text;
    throw new ContractError('rejected', `Kairos refused the search: ${redact(scrub(String(text ?? 'refused'))).slice(0, 200)}`);
  }
  const hits = scrubValue(result?.structuredContent?.items ?? result?.structuredContent?.results ?? []);
  return hits.filter(hit => String(hit?.ref ?? hit?.id ?? '').trim()).slice(0, query.limit).map(hit => ({
    id: String(hit.ref ?? hit.id ?? ''), kind: String(hit.category ?? hit.layer ?? 'note'), title: redact(String(hit.title ?? '')),
    excerpt: redact(String(hit.excerpt ?? '')).slice(0, 240), area: hit.area ?? null, files: [], created_at: dateTime(hit.created_at ?? hit.updated_at),
    origin: 'server', source: { plugin: 'kairos', id: String(hit.ref ?? hit.id ?? '') }, validation_status: hit.validation_status ?? 'unknown',
    ...(hit.superseded ? { superseded: true } : {}),
  }));
}

export async function search(store, input, { server = null } = {}) {
  const query = validateQuery(input);
  const local = query.scope === 'server' ? { items: [], partial: false } : searchLocal(store, query);
  if (query.scope === 'local' || query.id) return local;
  if (!server) {
    if (query.scope === 'server') throw new ContractError('not_logged_in', 'scope "server" needs a session with Kairos: run kairos-mem login');
    return { ...local, partial: true, server: 'not_logged_in' };
  }
  try {
    const denied = server.outOfScope?.('search');
    if (denied) throw denied;
    const remote = await searchServer(query, server);
    const seen = new Set(local.items.map(item => item.source?.id));
    const merged = [...local.items, ...remote.filter(item => !seen.has(item.id))].slice(0, query.limit);
    return { items: merged, partial: false };
  } catch (error) {
    if (query.scope === 'server') throw error;
    return { ...local, partial: true, server: error instanceof ContractError ? error.code : 'unavailable' };
  }
}
