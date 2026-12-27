// The local memory store (plan-extraccion.md, section 5.4; CA-78). Everything kairos-mem
// captures or is asked to save lands here first; context, search, curation and the sync to Kairos
// read from it. It works without an account and without network.
//
// Layout, one partition per project under the private state directory (never in the repository):
//   <state>/store/<partition>/entries.jsonl  append-only; the first line is a header with a
//                                            generation, every other line is one version of an
//                                            entry. The last version of an id wins.
//   <state>/store/<partition>/index.json     compact index, a cache rebuilt from entries.jsonl
//   <state>/store/<partition>/meta.json      {schema, partition, project_id, resource, root}
//   <state>/store/<partition>/scrub.json     how far each filter has gone over what earlier ones let through
//   <state>/store/<partition>/store.lock     exclusive lock for writers
import { cleanEntry, cleanKept, filterId, opensPrivate, redact, stripPrivate } from './redact.mjs';
import { sanitizePayload } from './privacy.mjs';
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { ContractError } from './errors.mjs';
import { printOf, sentMarks, textOf } from './memory/sent.mjs';
import { sessionWeight } from './journal/weight.mjs';
import { readBinding } from './binding.mjs';
import { resourceKey, stateHome } from './paths.mjs';
import { ulid } from './ulid.mjs';
import { acquire, retryBusy } from './lockfile.mjs';

export const STORE_SCHEMA = 1;
const INDEX_SCHEMA = 5;  // of index.json alone, which is a cache: with another one it is rebuilt
export const KINDS = ['session', 'decision', 'lesson', 'milestone', 'relation', 'note', 'summary'];
export const VALIDATION = ['observed', 'unverified', 'validated', 'corrected'];
export const PROMOTIONS = ['rule', 'workflow'];
export const PREDICATES = ['tiene_tarea', 'toca', 'pertenece_a', 'tiene_artefacto', 'se_apoya_en', 'afecta_a'];  // CA-70 v1
export const LIMITS = { title: 300, body: 65536, area: 120, files: 100, file: 500, tags: 50, tag: 80, refs: 50, ref: 200,
  category: 200, relations: 30, relationField: 300, source: 300, session: 200, data: 32768 };
const ENTRY_LINE_MAX = 512 * 1024;

const usageError = message => new ContractError('usage', message);
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ------------------------------------------------------------------ partitions

function gitRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function normalizedPath(path) {
  let real = path;
  try { real = realpathSync.native(path); } catch { /* a root that does not exist yet keeps its resolved path */ }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

// The partition of a project: `<project_id>--<resource key>` with a binding (two Kairos instances
// may reuse a project id), otherwise `local-<hash of the git root>` (or of the root itself).
// `setup` moves a local partition into its project partition when it writes the binding (F2).
export function partitionFor(root = process.cwd(), env = process.env) {
  // The project root (git root, else the folder itself) decides, so a session started in a
  // subfolder writes to the same partition that sync, status and doctor read.
  const base = gitRoot(root) ?? resolve(root);
  const binding = readBinding(base);
  if (binding) {
    return { key: `${binding.project_id}--${resourceKey(binding.resource)}`, project_id: binding.project_id,
      resource: binding.resource, root: normalizedPath(base), dir: null };
  }
  return { key: localKey(base), project_id: null, resource: null, root: normalizedPath(base), dir: null };
}

export const localKey = base => `local-${createHash('sha256').update(normalizedPath(base)).digest('hex').slice(0, 16)}`;
// Where the memory of a project was before it had a binding.
export const localPartitionDir = (base, env = process.env, area = 'store') => join(stateHome(env), area, localKey(base));

export function openStore(root = process.cwd(), { env = process.env, ...options } = {}) {
  const partition = partitionFor(root, env);
  partition.dir = join(stateHome(env), 'store', partition.key);
  return new Store(partition, options);
}

// ------------------------------------------------------------------ validation

const cleanText = value => redact(stripPrivate(value));

function cleanData(value, depth = 0) {
  if (depth > 16) throw usageError('data is nested too deeply');
  if (typeof value === 'string') return cleanText(value);
  if (Array.isArray(value)) return value.map(item => cleanData(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanText(key), cleanData(item, depth + 1)]));
  return value;
}

const text = (value, name, max, { required = false } = {}) => {
  if (value === undefined || value === null) { if (required) throw usageError(`${name} is required`); return null; }
  if (typeof value !== 'string') throw usageError(`${name} must be a string`);
  if (required && !value.trim()) throw usageError(`${name} must not be empty`);
  if (value.length > max) throw usageError(`${name} is longer than ${max} characters`);
  const cleaned = cleanText(value);
  if (required && !cleaned.trim()) throw usageError(name + ' is empty once <private> blocks are dropped');
  return cleaned.slice(0, max);  // a mark can be longer than the secret it hides
};

const strings = (value, name, maxItems, maxLength) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw usageError(`${name} must be a list of at most ${maxItems} items`);
  return [...new Set(value.map(item => text(item, `${name}[]`, maxLength, { required: true })))];
};

function relationsOf(value, original, body) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.relations) throw usageError(`relations must be a list of at most ${LIMITS.relations} items`);
  return value.map(item => {
    if (!item || typeof item !== 'object') throw usageError('every relation must be an object');
    const relation = {};
    const quote = item.evidence_quote;
    if (typeof quote !== 'string' || !quote.trim() || quote.length > LIMITS.relationField || !original.includes(quote)) {
      throw usageError('every relation evidence_quote must appear literally in body');
    }
    if (!body.includes(quote) || cleanText(quote) !== quote) return null;
    for (const field of ['predicate', 'subject', 'object']) relation[field] = text(item[field], `relations[].${field}`, LIMITS.relationField, { required: true });
    if (!PREDICATES.includes(relation.predicate)) throw usageError(`relation predicate ${relation.predicate} is not in the closed list (CA-70 v1)`);
    return { ...relation, evidence_quote: quote };
  }).filter(Boolean);
}

// The fields a caller provides. `source` is the idempotency key: saving the same source again
// returns the same entry.
export function normalizeInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usageError('an entry must be a JSON object');
  const hidden = opensPrivate(input.title);
  const body = hidden ? '' : text(input.body, 'body', LIMITS.body) ?? '';
  const source = input.source;
  if (!source || typeof source !== 'object') throw usageError('source {plugin, id} is required');
  const refs = input.refs === undefined || input.refs === null ? [] : input.refs;
  if (!Array.isArray(refs) || refs.length > LIMITS.refs) throw usageError(`refs must be a list of at most ${LIMITS.refs} items`);
  return {
    kind: KINDS.includes(input.kind) ? input.kind : 'note',
    title: text(input.title, 'title', LIMITS.title, { required: true }).trim(),
    body,
    area: text(input.area, 'area', LIMITS.area),
    files: strings(input.files, 'files', LIMITS.files, LIMITS.file),
    tags: hidden ? [] : strings(input.tags, 'tags', LIMITS.tags, LIMITS.tag),
    refs: refs.map(ref => ({ type: text(ref?.type, 'refs[].type', LIMITS.ref, { required: true }), id: text(ref?.id, 'refs[].id', LIMITS.ref, { required: true }) })),
    source: { plugin: text(source.plugin, 'source.plugin', LIMITS.source, { required: true }), id: text(source.id, 'source.id', LIMITS.source, { required: true }) },
    category: text(input.category, 'category', LIMITS.category),
    relations: relationsOf(input.relations, input.body ?? '', body),
    session_id: text(input.session_id, 'session_id', LIMITS.session),
    data: dataOf(input.data),
  };
}

// Provider-internal structured data (for example data.journal of a session entry). Not part of
// the memory contract; bounded so one entry cannot grow without limit.
function dataOf(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw usageError('data must be an object');
  if (Buffer.byteLength(JSON.stringify(value)) > LIMITS.data) throw usageError(`data is larger than ${LIMITS.data} bytes`);
  return sanitizePayload({ structured: cleanData(value) }).value.structured;
}

// The sync state of an entry that comes from a file. An upload that was cut is not repeated as the
// file says it, but made again with the same id. `unsure`: Kairos may have the text of that upload,
// which can be older than this one.
function knownSync(sync) {
  if (!sync || typeof sync !== 'object') return { state: 'pending' };
  const state = ['synced', 'rejected'].includes(sync.state) ? {} : { state: 'pending', ...(sync.state === 'uncertain' ? { unsure: true } : {}) };
  // Without a version Kairos may not have the item, and there is nothing to compare. Its id comes from the key.
  if (state.state && !Number.isInteger(sync.version)) state.item_id = undefined;
  return Object.fromEntries(Object.entries({ ...cleanData(sync), ...state }).filter(([key, value]) => value !== undefined && ['state', 'unsure', 'key', 'item_id', 'version', 'event_id', 'checked', 'hash', 'base', 'tags', 'category', 'remote_tags', 'scrubbed', 'validation', 'conflict',
    'remote_state', 'remote_deleted', 'remote_archived', 'remote_superseded_by', 'http_status', 'server_code', 'reason', 'rejected_at', 'evidence', 'trimmed'].includes(key)));
}

// Before the content that went up changes here: the marks of its tags and of its category.
const noted = entry => entry.kind === 'session' ? {} : Object.fromEntries(Object.entries(sentMarks(entry)).filter(([, value]) => value));

const sourceKey = source => `${source.plugin}\u0000${source.id}`;
const contentHash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);

// The entry as the filter of today leaves it. Of its sync state only the reason of a refusal and the event that did not
// arrive are text of others: the rest are ids and hashes, which must stay as they are.
function filtered({ sync, ...rest }) {
  const { clean, unreadable } = cleanKept(rest);
  if (sync) clean.sync = { ...sync, ...(sync.reason ? { reason: redact(sync.reason) } : {}), ...(sync.event ? { event: eventIds(sync.event) } : {}) };
  return { clean, unreadable };
}
// Of an event that will not be repeated, what tells whether it arrived.
export const eventIds = ({ event_id, item_id, version, occurred_at, payload, print }) => ({ event_id, item_id, version, occurred_at, print: payload ? printOf(payload) : print });

const CONTENT = ['kind', 'title', 'body', 'area', 'files', 'tags', 'refs', 'source', 'category', 'relations', 'session_id', 'data'];

// The same entry without what the filter of today hides and the one of the day it was saved let through: null if there is
// nothing. With another content it goes up again and replaces the version in Kairos; `scrubbed` tells the sync that
// nobody edited it. If a part is `unreadable`, what goes up would hide it whole: the text in Kairos stays.
function scrubbed(entry, now) {
  const { clean, unreadable } = filtered(entry), cut = (value, max) => typeof value === 'string' ? value.slice(0, max) : value;
  if (Object.keys(clean).every(name => JSON.stringify(clean[name]) === JSON.stringify(entry[name]))) return { clean: null, unreadable };
  let fields = Object.fromEntries(CONTENT.map(name => [name, clean[name]]));
  if (!unreadable) try { fields = normalizeInput({ ...clean, title: cut(clean.title, LIMITS.title), body: cut(clean.body, LIMITS.body) }); }
    catch { /* saved with other rules */ }
  const hash = contentHash(fields), sync = clean.sync ?? { state: 'pending' }, version = entry.version + 1;
  // A mark that was cut (`[REDACT`) looks like a secret for ever, and gives the same content.
  if (hash === entry.hash) return { clean: JSON.stringify(sync) === JSON.stringify(entry.sync) ? null : { ...entry, sync, version }, unreadable };
  // Without its secret, its source can be the one of another entry: they must not be one item in Kairos.
  if (!sync.key && sourceKey(fields.source) !== sourceKey(entry.source)) sync.key = createHash('sha256').update(entry.id).digest('hex');
  if (sync.state === 'synced' && [sync.hash, sync.scrubbed].includes(entry.hash)) {
    if (sync.hash === entry.hash) Object.assign(sync, { base: sync.base ?? printOf(textOf(entry)), ...noted(entry) });  // the text in Kairos that this one replaces
    if (sync.remote_deleted || sync.remote_superseded_by) {
      sync.hash = hash;  // nobody sees it there any more
      // Unless it is recovered: then this one replaces it, or doctor says why not.
      if (sync.remote_deleted && unreadable) sync.remote_secret = 'unreadable';
      else if (sync.remote_deleted && sync.validation === entry.validation_status) sync.scrubbed = hash;
    }
    else if (unreadable) Object.assign(sync, { hash, remote_secret: 'unreadable' });
    else if (sync.validation === entry.validation_status) sync.scrubbed = hash;
  }
  return { clean: { ...clean, ...fields, sync, hash, version, updated_at: iso(now) }, unreadable };
}

function compact(entry, offset, length) {
  return { id: entry.id, version: entry.version, kind: entry.kind, title: entry.title, area: entry.area, files: entry.files,
    tags: entry.tags, source_key: sourceKey(entry.source), hash: entry.hash, session_id: entry.session_id,
    created_at: entry.created_at, updated_at: entry.updated_at, validation_status: entry.validation_status,
    fecha: entry.data?.journal?.fecha, weight: entry.kind === 'session' ? sessionWeight(entry) : undefined, superseded_by: entry.superseded_by, unlisted: entry.sync?.remote_deleted === true || entry.sync?.remote_archived === true, promoted: entry.promoted, offset, length };
}

// ------------------------------------------------------------------ the store

export class Store {
  constructor(partition, { now = () => Date.now(), lockTimeoutMs = 2000 } = {}) {
    this.partition = partition;
    this.dir = partition.dir;
    this.file = join(this.dir, 'entries.jsonl');
    this.indexFile = join(this.dir, 'index.json');
    this.lockFile = join(this.dir, 'store.lock');
    this.now = now;
    this.lockTimeoutMs = lockTimeoutMs;
    this.memo = null;  // the index already read by this process: a list reads one entry after another
  }

  abandonedRewrites() {
    return readdirSync(this.dir).filter(name => /^entries\.jsonl\.[a-f0-9]+\.tmp$/.test(name));
  }

  cleanupRewrites() {
    for (const name of this.abandonedRewrites()) retryBusy(() => rmSync(join(this.dir, name), { force: true }));
  }

  // Create the partition and remove abandoned copies only under the writer lock.
  ensure() {
    if (existsSync(this.file)) {
      if (!this.holding && this.abandonedRewrites().length) {
        this.locked(() => this.cleanupRewrites());
      }
      return;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.locked(() => {
      this.cleanupRewrites();
      if (existsSync(this.file)) return;
      const { key, project_id, resource, root } = this.partition;
      atomicWrite(join(this.dir, 'meta.json'), JSON.stringify({ schema: STORE_SCHEMA, partition: key, project_id, resource, root }, null, 2) + '\n');
      atomicWrite(this.file, header());
    });
  }

  // ---- lock

  withLock(action) {
    this.ensure();
    return this.locked(action);
  }

  locked(action) {
    if (this.holding) return action();
    let release;
    try { release = acquire(this.lockFile, { timeoutMs: this.lockTimeoutMs }); }
    catch (error) { throw new ContractError('transient', `the local memory store cannot be locked (${error.code})`); }
    if (!release) throw new ContractError('transient', 'the local memory store is busy; try again');
    this.holding = release;
    try { return action(); } finally { this.holding = false; release(); }
  }

  // ---- index

  // The index of the latest version of every entry: from index.json when it matches the
  // generation of entries.jsonl, extended with the lines appended since; rebuilt otherwise.
  // Lines not yet in the index are only read under the lock: on Windows a reader can see a line
  // another process is still writing, and must never take it for damaged and skip it for good.
  index() {
    if (!existsSync(this.file)) this.ensure();
    const fd = openSync(this.file, 'r');
    let closed = false;
    try {
      const size = fstatSize(fd);
      const generation = readHeader(fd);
      const usable = cache => cache?.generation === generation && Number.isInteger(cache.size) && cache.size <= size;
      let records = new Map(), from = null;
      if (usable(this.memo)) ({ records, size: from } = this.memo);
      else {
        let cache = null;
        try { cache = JSON.parse(readFileSync(this.indexFile, 'utf8')); } catch { /* rebuild */ }
        if (cache?.schema === INDEX_SCHEMA && usable(cache)) {
          records = new Map(Object.entries(cache.records));
          from = cache.size;
        }
      }
      if (from !== size && !this.holding) {
        closeSync(fd); closed = true;
        return this.locked(() => this.index());
      }
      const end = scan(fd, from, size, (entry, offset, length) => records.set(entry.id, compact(entry, offset, length)));
      this.memo = { generation, size: end, records };
      if (from !== end) this.saveIndex(generation, end, records);
      return records;
    } finally { if (!closed) closeSync(fd); }
  }

  saveIndex(generation, size, records) {
    try { atomicWrite(this.indexFile, JSON.stringify({ schema: INDEX_SCHEMA, generation, size, records: Object.fromEntries(records) })); return true; }
    catch { return false; /* the index is a cache: the next reader rebuilds it */ }
  }

  // Reads the version an index record points to. A compaction by another process between the
  // index and this read moves the offsets: the id check catches it and the index is read again.
  readEntry(record, retry = true) {
    const fd = openSync(this.file, 'r');
    let entry = null;
    try {
      const buffer = Buffer.alloc(record.length);
      readSync(fd, buffer, 0, record.length, record.offset);
      try { entry = JSON.parse(buffer.toString('utf8')); } catch { entry = null; }
    } finally { closeSync(fd); }
    if (entry?.id === record.id && entry.version === record.version) return entry;
    const fresh = retry ? this.index().get(record.id) : null;
    if (fresh) return this.readEntry(fresh, false);
    throw new ContractError('transient', 'the local memory store changed while it was read; try again');
  }

  // ---- reads

  // Reads many entries: after a few, the whole file at once instead of opening it for each. Null if
  // another process forgot the entry meanwhile.
  reader() {
    let count = 0, bytes = null;
    return record => {
      if (!bytes && ++count > 16) bytes = readFileSync(this.file);
      if (bytes) {
        try {
          const entry = JSON.parse(bytes.toString('utf8', record.offset, record.offset + record.length));
          if (entry.id === record.id && entry.version === record.version) return entry;
        } catch { /* it changed meanwhile */ }
      }
      try { return this.readEntry(record); }
      catch (error) { if (this.index().has(record.id)) throw error; return null; }
    };
  }

  get(id) {
    const record = this.index().get(id);
    return record ? this.readEntry(record) : null;
  }

  list({ kind, since, includeSuperseded = false } = {}) {
    const kinds = kind === undefined ? null : new Set([].concat(kind));
    return [...this.index().values()]
      .filter(record => (!kinds || kinds.has(record.kind)) && (!since || record.created_at >= since) &&
        (includeSuperseded || !record.superseded_by))
      .sort((a, b) => (b.created_at.localeCompare(a.created_at)) || b.id.localeCompare(a.id));
  }

  // The entry saved with this source, or null.
  findBySource(plugin, id) {
    const key = sourceKey({ plugin, id });
    const record = [...this.index().values()].find(item => item.source_key === key);
    return record ? this.readEntry(record) : null;
  }

  stats() {
    let entries = 0, last = null;
    for (const record of this.index().values()) {
      entries++;
      if (!last || record.created_at > last) last = record.created_at;
    }
    return { entries, last_entry_at: last };
  }

  // ---- writes

  // Saves an entry. Same source and same content: nothing changes. Same source, other content:
  // a new version of the same entry (`replaced`).
  put(input) {
    const fields = normalizeInput(input);
    const hash = contentHash(fields);
    return this.withLock(() => {
      const records = this.index();
      const key = sourceKey(fields.source);
      const previous = [...records.values()].find(record => record.source_key === key);
      if (previous && previous.hash === hash) return { entry: this.readEntry(previous), created: false, replaced: false };
      const stamp = iso(this.now());
      const base = previous ? this.readEntry(previous) : null;
      const entry = {
        id: base?.id ?? `km_${ulid(this.now())}`,
        version: (base?.version ?? 0) + 1,
        ...fields,
        hash,
        created_at: base?.created_at ?? stamp,
        updated_at: stamp,
        validation_status: 'observed',  // new content has not been validated yet
        superseded_by: base?.superseded_by ?? null,
        promoted: base?.promoted ?? null,
        canon_id: base?.canon_id ?? null,
        sync: base?.sync ? { ...base.sync, ...noted(base) } : { state: 'pending' },  // the sync decides by content hash whether it must go up again
      };
      this.append(entry);
      return { entry, created: !base, replaced: Boolean(base) };
    });
  }

  // Takes entries of another store with their id, dates and curation. One that is already here, by its
  // id or by its content, is left as it is; one with the same source but another content comes in under
  // a source of its own, so that neither is lost.
  // `cleaned`: the ones that had a secret there, and when it was found.
  adopt(entries, { keepSync = false, cleaned = {} } = {}) {
    // Everything that can fail or take long, before the lock. Earlier versions could store a text that
    // redaction had made longer than the limit.
    const cut = (value, max) => typeof value === 'string' ? value.slice(0, max) : value;
    const prepared = entries.map(raw => {
      if (!/^km_[0-9A-HJKMNP-TV-Z]{26}$/.test(raw?.id ?? '')) throw usageError('an entry has no valid id: nothing was added');
      try {
        const fields = normalizeInput({ ...raw, title: cut(raw.title, LIMITS.title), body: cut(raw.body, LIMITS.body) });
        const clean = cleanEntry(raw), secret = CONTENT.some(name => JSON.stringify(clean[name]) !== JSON.stringify(raw[name]));
        return { raw, fields, secret, hash: contentHash(fields), canon_id: text(raw.canon_id, 'canon_id', LIMITS.ref) };
      } catch (error) { throw usageError(`the entry ${raw.id} is not valid (${error.message}): nothing was added`); }
    });
    return this.withLock(() => {
      const records = this.index(), sources = new Map([...records.values()].map(record => [record.source_key, record]));
      const known = new Set(records.keys()), renamed = new Map(), added = [], found = {};
      let already = 0, deleted = 0;
      for (const { raw, fields, secret, hash: ownHash, canon_id } of prepared) {
        if (known.has(raw.id)) { already++; continue; }
        // Someone deleted it in Kairos: elsewhere it would come back as new.
        if (!keepSync && raw.sync?.remote_deleted) { deleted++; continue; }
        let hash = ownHash, sync = keepSync ? knownSync(raw.sync) : { state: 'pending' };
        const taken = sources.get(sourceKey(fields.source));
        if (taken) {
          if (taken.hash === hash) { renamed.set(raw.id, taken.id); already++; continue; }
          fields.source = { ...fields.source, id: `${fields.source.id.slice(0, LIMITS.source - 30)}:${raw.id}` };
          hash = contentHash(fields);
          sync = { state: 'pending' };
        }
        // Two entries of one session must not be one item in Kairos.
        if (fields.kind === 'session' && !sync.key && fields.source.id !== `session/${fields.session_id}`) sync.key = createHash('sha256').update(raw.id).digest('hex');
        const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? iso(Date.parse(value)) : iso(this.now());
        const entry = { id: raw.id, version: 1, ...fields, hash, created_at: date(raw.created_at), updated_at: date(raw.updated_at),
          validation_status: VALIDATION.includes(raw.validation_status) ? raw.validation_status : 'observed', superseded_by: raw.superseded_by ?? null,
          promoted: PROMOTIONS.includes(raw.promoted) ? raw.promoted : null, canon_id, sync };
        known.add(entry.id);
        sources.set(sourceKey(fields.source), { id: entry.id, hash });
        added.push(entry);
        if (cleaned[raw.id] ?? secret) found[raw.id] = cleaned[raw.id] ?? iso(this.now());
      }
      for (const entry of added) {
        const newer = renamed.get(entry.superseded_by) ?? entry.superseded_by;
        entry.superseded_by = newer !== entry.id && known.has(newer) ? newer : null;
      }
      if (added.length) this.append(...added);
      if (Object.keys(found).length) { const state = this.scrubState(); this.saveScrubState({ ...state, cleaned: { ...state.cleaned, ...found } }); }
      return { added: added.length, already, ...(deleted ? { deleted_in_kairos: deleted } : {}) };
    });
  }

  // Changes the curation fields of an entry (CA-80): validation_status, superseded_by, promoted,
  // canon_id and sync. Its content changes only through put.
  patch(id, changes) {
    return this.withLock(() => this.patchRecord(this.index(), id, changes));
  }

  // A state batch touches each id at most once while holding the writer lock.
  patchBatch(ids, changesFor) {
    return this.withLock(() => {
      const records = this.index();
      for (const id of new Set(ids)) {
        const record = records.get(id);
        if (!record) continue;
        let current = this.readEntry(record);
        const changes = changesFor(current);
        // A remote replacement and its accepted hash must land in the same record.
        if (changes?.remoteContent) {
          const { title, body } = changes.remoteContent;
          const relations = current.relations.filter(item => body.includes(item.evidence_quote));
          const fields = normalizeInput({ ...current, title, body, relations });
          const hash = contentHash(fields);
          current = { ...current, ...fields, hash };
          changes.sync.hash = hash;
          delete changes.remoteContent;
        }
        if (changes) this.patchRecord(records, id, changes, current);
      }
    });
  }

  patchRecord(records, id, changes, current) {
    const allowed = { validation_status: VALIDATION, promoted: [...PROMOTIONS, null] };
    for (const [name, value] of Object.entries(changes)) {
      if (!['validation_status', 'superseded_by', 'promoted', 'canon_id', 'sync'].includes(name)) throw usageError(`${name} cannot be patched`);
      if (allowed[name] && !allowed[name].includes(value)) throw usageError(`${name} must be one of ${allowed[name].join(', ')}`);
    }
    const record = records.get(id);
    if (!record) return null;
    if (changes.superseded_by && (changes.superseded_by === id || !records.has(changes.superseded_by))) throw usageError('superseded_by must name another entry of this store');
    const entry = { ...(current ?? this.readEntry(record)), ...changes, version: record.version + 1 };
    if (!current || changes.validation_status !== undefined || changes.superseded_by) entry.updated_at = iso(this.now());
    this.append(entry);
    return entry;
  }

  // Forgets an entry for good: the store is rewritten without any of its versions, so its text
  // does not stay on disk. Returns false when the id is unknown.
  forget(id) {
    return this.withLock(() => {
      this.cleanupRewrites();
      if (!this.index().has(id)) return false;
      this.rewrite(record => record.id === id ? null : undefined);
      return true;
    });
  }

  // Rewrites the store keeping only the latest version of every entry.
  compact() { return this.withLock(() => { this.rewrite(); return this.memo.records.size; }); }

  // Every upload and every change of state adds a whole version of its entry. When the old ones are
  // more than half of the store, it is rewritten without them, so each byte is copied once on average.
  // Never with a damaged line, which someone may still repair and which the rewrite would drop.
  compactIfWasted({ minBytes = 1 << 20 } = {}) {
    return this.withLock(() => {
      let live = 0;
      for (const record of this.index().values()) live += record.length;
      if (this.memo.size < minBytes || live * 2 > this.memo.size) return false;
      if (this.damaged()) return false;
      this.rewrite();
      return true;
    });
  }

  // {filters: {<filter>: {after, start, seen, waiting}}, cleaned: {<id>: <date>}, unreadable: [<id>], damaged: <date>}
  // `seen`: the file up to where that filter has gone over everything. Until then, `after` is the last id of the first
  // round, and `start` the file when it began.
  scrubState() {
    let state = null;
    try { state = JSON.parse(readFileSync(join(this.dir, 'scrub.json'), 'utf8')); } catch { /* from the start */ }
    const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {}, ids = value => Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
    const place = value => typeof value?.generation === 'string' && Number.isInteger(value.size) ? { generation: value.generation, size: value.size } : null;
    const filters = Object.fromEntries(Object.entries(object(state?.filters)).map(([name, item]) => [name,
      { after: typeof item?.after === 'string' ? item.after : '', start: place(item?.start), seen: place(item?.seen), waiting: ids(item?.waiting) }]));
    return { filters, cleaned: object(state?.cleaned), unreadable: ids(state?.unreadable), damaged: Number.isFinite(Date.parse(state?.damaged)) ? state.damaged : undefined };
  }

  saveScrubState(state) { atomicWrite(join(this.dir, 'scrub.json'), JSON.stringify(state) + '\n', this.holding.owns); }

  // Whether the filter of this kairos-mem has not gone yet over everything that was kept before it. With a damaged line
  // it cannot: once a day is enough to see if someone repaired it.
  scrubPending() {
    if (!existsSync(this.file)) return false;
    const { filters, damaged } = this.scrubState();
    return !filters[filterId()]?.seen && !(damaged && this.now() - Date.parse(damaged) < 86400000);
  }

  // Every entry is redacted when it is saved, but with the filter of that day. What is kept goes through the one of
  // today, and the file is written again without the old versions of the entries, which keep the text as it was. After
  // that, only what was added: an older kairos-mem can be installed too. If the file was written again, all of it. It
  // can take seconds, so no hook waits for it. Null if there was nothing to do.
  scrub({ budgetMs = 20000, filter = filterId() } = {}) {
    if (!existsSync(this.file)) return null;
    const before = this.scrubState(), mine = before.filters[filter] ?? { after: '', start: null, seen: null, waiting: [] };
    const records = this.index(), read = this.reader(), until = performance.now() + budgetMs, at = { generation: this.memo.generation, size: this.memo.size };
    const added = mine.seen?.generation === at.generation && mine.seen.size <= at.size;
    if (added && mine.seen.size === at.size && !mine.waiting.length && !before.damaged) return null;
    const rest = added ? [...records.values()].filter(record => record.offset >= mine.seen.size).sort((a, b) => a.offset - b.offset)
      : [...records.values()].filter(record => record.id > mine.after).sort((a, b) => a.id < b.id ? -1 : 1);
    if (this.damaged()) {  // someone may still repair that line, and the rewrite would drop it
      this.withLock(() => this.saveScrubState({ ...this.scrubState(), damaged: iso(this.now()) }));
      return null;
    }
    const found = new Map(), waiting = new Set(), unreadable = new Set(), readable = new Set();
    const look = record => {
      const entry = record && read(record);
      if (!entry) return;
      // An upload that was cut can only be repeated as it was: its turn comes when the sync has ended it.
      if (entry.sync?.state === 'uncertain') { waiting.add(entry.id); return; }
      const result = scrubbed(entry, this.now());
      (result.unreadable ? unreadable : readable).add(entry.id);
      if (result.clean) found.set(entry.id, { version: entry.version, clean: result.clean, secret: result.clean.hash !== entry.hash });
    };
    mine.waiting.forEach(id => look(records.get(id)));
    // Whether the rewrite has to drop old versions: of an upload that ended, or one saved with a secret since the last time.
    let old = mine.waiting.some(id => !waiting.has(id));
    if (added && !old) {
      const fd = openSync(this.file, 'r');
      try {
        scan(fd, mine.seen.size, at.size, (entry, offset) => {
          if (!old && records.get(entry.id)?.offset !== offset) old = performance.now() > until || Boolean(scrubbed(entry, 0).clean);
        });
      } finally { closeSync(fd); }
    }
    let { after } = mine, count = 0;
    for (const record of rest) {
      if (count && performance.now() > until) break;  // one at least, however slow the disk is
      look(record);
      after = record.id;
      count++;
    }
    const done = count === rest.length, whole = added || !mine.after;
    return this.locked(() => {
      if (!existsSync(this.file)) return null;  // `setup --join` took it to another store
      const known = this.index();
      let live = Buffer.byteLength(header()), moved = place => place;
      for (const record of known.values()) live += record.length;
      if (found.size || ((old || (done && !mine.seen)) && live < this.memo.size)) {
        moved = this.rewrite(record => {
          const item = found.get(record.id);
          if (!item || item.version === record.version) return item?.clean;
          const entry = this.readEntry(record);  // it changed meanwhile
          const clean = entry.sync?.state === 'uncertain' ? null : scrubbed(entry, this.now()).clean;
          if (entry.sync?.state === 'uncertain') waiting.add(entry.id);
          if (!clean) found.delete(entry.id);
          return clean ?? undefined;
        });
      }
      const state = this.scrubState(), next = { after: '', start: null, seen: moved(mine.seen), waiting: [...waiting] };
      if (!done && added) next.seen = moved({ generation: at.generation, size: rest[count].offset });
      else if (!done) Object.assign(next, { after, start: moved(whole ? at : mine.start) });
      // What another process added meanwhile, or between two parts, has not been seen.
      else next.seen = moved(whole ? at : mine.start) ?? { generation: '', size: 0 };
      delete state.filters[filter];
      state.filters = Object.fromEntries([...Object.entries(state.filters).slice(-4), [filter, next]]);
      const cleaned = [...found].filter(([, item]) => item.secret).map(([id]) => id);
      state.cleaned = Object.fromEntries([...Object.entries(state.cleaned), ...cleaned.map(id => [id, iso(this.now())])].filter(([id]) => known.has(id)));
      state.unreadable = [...new Set([...state.unreadable.filter(id => !readable.has(id)), ...unreadable])].filter(id => known.has(id));
      this.saveScrubState({ ...state, damaged: undefined });
      return { done, cleaned, waiting: [...waiting], unreadable: [...unreadable] };
    });
  }

  damagedLines() {
    const whole = line => { try { JSON.parse(line); return true; } catch { return !line; } };
    return existsSync(this.file) ? readFileSync(this.file, 'utf8').split('\n').filter(line => !whole(line)) : [];
  }
  // The end of a line that was cut is not one: the next write drops it, and another process can be writing it now.
  damaged() {
    const whole = existsSync(this.file) ? readFileSync(this.file, 'utf8') : '';
    return whole.slice(0, whole.lastIndexOf('\n')).split('\n').some(line => { try { JSON.parse(line); return false; } catch { return Boolean(line); } });
  }

  // What was read of this store is already in another one: only what someone may still repair stays.
  keepDamaged() {
    this.withLock(() => {
      atomicWrite(this.file, header() + this.damagedLines().join('\n') + '\n', this.holding.owns);
      retryBusy(() => rmSync(this.indexFile, { force: true }));
    });
  }

  // Writes the store with only the last version of every entry, and its index. `replace` gives another entry for a
  // record, or null to leave it out. Hooks wait 2 s for the lock that this holds: no line is parsed. Returns where a
  // place of the old file is in the new one, and moves the ones of the secret filters, which have not to start again.
  rewrite(replace = () => undefined) {
    const records = this.index(), bytes = readFileSync(this.file), head = header(), next = new Map(), lines = [Buffer.from(head)];
    let offset = lines[0].length;
    for (const record of [...records.values()].sort((a, b) => a.offset - b.offset)) {
      const entry = replace(record);
      if (entry === null) continue;
      const line = entry ? Buffer.from(JSON.stringify(entry) + '\n') : bytes.subarray(record.offset, record.offset + record.length);
      lines.push(line);
      next.set(record.id, entry ? compact(entry, offset, line.length) : { ...record, offset });
      offset += line.length;
    }
    if (!this.holding.renew()) throw new ContractError('transient', 'lost the local memory store lock; try again');
    atomicWrite(this.file, Buffer.concat(lines), this.holding.owns);
    const old = this.memo.generation, { generation } = JSON.parse(head);
    const first = size => {
      let place = offset;
      for (const record of records.values()) if (record.offset >= size && next.has(record.id)) place = Math.min(place, next.get(record.id).offset);
      return place;
    };
    const moved = place => place?.generation === old ? { generation, size: first(place.size) } : place;
    this.memo = { generation, size: offset, records: next };
    // The old index has the titles of what was forgotten: it never stays.
    if (!this.saveIndex(generation, offset, next)) retryBusy(() => rmSync(this.indexFile, { force: true }));
    const state = this.scrubState();
    if (Object.keys(state.filters).length) {
      for (const item of Object.values(state.filters)) Object.assign(item, { start: moved(item.start), seen: moved(item.seen) });
      this.saveScrubState(state);
    }
    return moved;
  }

  // Appends in O_APPEND mode, so even two writers that both believe they hold the lock never
  // overwrite each other. A line cut by a crash is dropped first.
  append(...entries) {
    const lines = entries.map(entry => JSON.stringify(entry) + '\n');
    if (lines.some(line => Buffer.byteLength(line) > ENTRY_LINE_MAX)) throw usageError('the entry is too large');
    const check = openSync(this.file, 'r+');
    try {
      const size = fstatSize(check);
      const end = lastNewline(check, size);
      if (end < size) ftruncateSync(check, end);
    } finally { closeSync(check); }
    const fd = openSync(this.file, 'a');
    try { writeFileSync(fd, lines.join('')); fsyncSync(fd); } finally { closeSync(fd); }
  }
}

// ------------------------------------------------------------------ file helpers

function header() { return JSON.stringify({ kairos_mem_store: STORE_SCHEMA, generation: randomBytes(8).toString('hex') }) + '\n'; }

export function atomicWrite(file, content, owns = null) {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(temporary, 'w', 0o600);
  try { writeFileSync(fd, content); fsyncSync(fd); }
  catch (error) { closeSync(fd); rmSync(temporary, { force: true }); throw error; }  // no orphan temporary (spec 14.1)
  closeSync(fd);
  try {
    retryBusy(() => {
      if (owns && !owns()) throw new ContractError('transient', 'lost the local memory store lock; try again');
      renameSync(temporary, file);
    });
  } catch (error) { retryBusy(() => rmSync(temporary, { force: true })); throw error; }
}

const fstatSize = fd => fstatSync(fd).size;

function readHeader(fd) {
  const buffer = Buffer.alloc(256);
  const read = readSync(fd, buffer, 0, 256, 0);
  const newline = buffer.subarray(0, read).indexOf(10);
  try {
    const head = JSON.parse(buffer.subarray(0, newline).toString('utf8'));
    if (head.kairos_mem_store !== STORE_SCHEMA || typeof head.generation !== 'string') throw new Error('schema');
    return head.generation;
  } catch { throw new ContractError('transient', 'the local memory store has an unknown format; run kairos-mem doctor'); }
}

function lastNewline(fd, size) {
  const chunk = 65536;
  let position = size;
  while (position > 0) {
    const start = Math.max(0, position - chunk);
    const buffer = Buffer.alloc(position - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const index = buffer.lastIndexOf(10);
    if (index >= 0) return start + index + 1;
    position = start;
  }
  return 0;
}

// Calls `visit(entry, offset, length)` for every complete line from `from` (null: after the
// header) up to `size`. Returns where the complete lines end. A line that is not valid JSON is
// skipped: one damaged entry never hides the others.
function scan(fd, from, size, visit) {
  let position = from;
  if (position === null) {
    const buffer = Buffer.alloc(Math.min(size, 256));
    readSync(fd, buffer, 0, buffer.length, 0);
    position = buffer.indexOf(10) + 1;
  }
  let carry = Buffer.alloc(0), carryStart = position;
  const chunk = 1 << 20;
  while (position < size) {
    const buffer = Buffer.alloc(Math.min(chunk, size - position));
    readSync(fd, buffer, 0, buffer.length, position);
    position += buffer.length;
    let data = carry.length ? Buffer.concat([carry, buffer]) : buffer;
    let start = 0, newline;
    while ((newline = data.indexOf(10, start)) >= 0) {
      const length = newline - start + 1;
      try {
        const entry = JSON.parse(data.subarray(start, newline).toString('utf8'));
        if (entry && typeof entry.id === 'string') visit(entry, carryStart + start, length);
      } catch { /* damaged line */ }
      start = newline + 1;
    }
    carry = data.subarray(start);
    carryStart += start;
  }
  return carryStart;
}
