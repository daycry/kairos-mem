// L7 (CA-80): curation of the local memory and lesson candidates. kairos-mem curates its own
// memory: validate or correct, promote to rule or workflow, supersede, deduplicate and forget.
// It never writes the curated canon (docs/knowledge/approved/): candidates are only offered to
// knowledge-curator of custom-agents through the memory contract (`candidates`, `candidates ack`).
import { appendFileSync, closeSync, fstatSync, openSync, readSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { ContractError, usage } from '../errors.mjs';
import { earlierRoots, jaccard, roots } from './text.mjs';
import { cleanEntry, redact } from '../redact.mjs';
import { t } from '../lang.mjs';
import { checkedCut, printOf, textOf, written } from './sent.mjs';
import { forgetUsage } from './usage.mjs';
import { hideTeam, neverFromTeam, teamMemory } from './team.mjs';
import { itemIdOf } from './sync.mjs';

export const CANDIDATE_MIN_SESSIONS = 2;
export const CANDIDATE_MIN_ROOTS = 2;
export const CANDIDATE_JACCARD = 0.6;
export const DUPLICATE_JACCARD = 0.8;

const notFound = id => new ContractError('usage', `there is no entry ${id} in this project`);
const mustGet = (store, id) => { const entry = store.get(id); if (!entry) throw notFound(id); return entry; };

export function validate(store, id, status = 'validated') {
  if (!['validated', 'unverified', 'observed'].includes(status)) throw usage('status must be validated, unverified or observed');
  mustGet(store, id);
  return store.patch(id, { validation_status: status });
}

// Corrects the content (a new version of the same entry) and marks it corrected.
export function correct(store, id, { title, body }) {
  const entry = mustGet(store, id);
  if (title === undefined && body === undefined) throw usage('correct needs a new title or body');
  const nextBody = body ?? entry.body;
  if (typeof nextBody !== 'string') throw usage('body must be a string');
  const relations = entry.relations.filter(item => nextBody.includes(item.evidence_quote));
  const { entry: updated } = store.put({ ...entry, title: title ?? entry.title, body: nextBody, relations });
  return store.patch(updated.id, { validation_status: 'corrected' });
}

export function promote(store, id, as) {
  if (!['rule', 'workflow', null].includes(as)) throw usage('promote takes rule or workflow');
  mustGet(store, id);
  return store.patch(id, { promoted: as });
}

export function supersede(store, oldId, newId) {
  mustGet(store, oldId); mustGet(store, newId);
  return store.patch(oldId, { superseded_by: newId });
}

// Forgets an entry for good. If it had reached Kairos, a tombstone without text is kept so the
// sync sends a delete event (CA-80; a delete needs write on the server).
export function forget(store, id, { warn = () => {} } = {}) {
  const team = Boolean(teamMemory(store, id));  // only here: in Kairos it is of the project
  if (!team) mustGet(store, id);
  // Not with the store locked. The entry, which can have a secret, goes away even if its counts cannot:
  // they are an id and numbers, and without the entry they are neither shown nor sent.
  try { forgetUsage(store, id); } catch (error) { warn(error); }
  if (team) return hideTeam(store, id);
  return store.withLock(() => {
    const entry = mustGet(store, id);
    const project = store.partition.project_id;
    // A session is never in that copy.
    try { if (project && entry.kind !== 'session') neverFromTeam(store, [itemIdOf(entry, project)]); } catch { /* the entry goes away in any case */ }
    recordDeletion(store, entry, entry.sync);
    return store.forget(id);
  });
}

// `remote`: the sync state of the entry, or the event that arrived. While that state keeps an event, its upload was cut
// and nobody knows whether it arrived, even if Kairos refused it later: the tombstone says how to recognise it, without
// any of its text. A conflict is the exception: what is there is of someone else.
export function recordDeletion(store, entry, remote) {
  const { id } = entry;
  const cut = remote?.server_code === 'conflict' ? null : remote?.event;
  const { item_id: itemId, version } = cut ?? remote ?? {};
  // `last`: the version that was there before asking again. Kairos refuses the deletion if it has a newer one.
  const remoteVersion = version === 0 ? remote.last : version;
  if (!itemId || !Number.isInteger(remoteVersion) || remoteVersion < 1) return;  // 0: the one in Kairos is not ours
  const session = entry.kind === 'session';
  // `own`: that version went up from here, or the user chose to replace it. Else `print` is the one of the last text that
  // went up, to compare it with the text there. Neither after a cut of an earlier version.
  const own = !remote.state || checkedCut(remote) || remote.remote_state !== undefined || written({ ...remote, version: remoteVersion });
  const print = () => remote.base ?? (remote.hash === entry.hash ? printOf(textOf(cleanEntry(entry), redact)) : null);
  const tombstone = { id, source: cleanEntry({ source: entry.source }).source, item_id: itemId, version: remoteVersion,
    session_id: entry.session_id ?? `memory:${entry.source.plugin}`, agent_id: session ? entry.data?.journal?.runtime ?? 'unknown' : entry.source.plugin,
    at: new Date().toISOString(), ...(own ? { own: true } : cut ? {} : { print: print() }),
    ...(cut ? { cut: { event_id: cut.event_id, occurred_at: cut.occurred_at, confirmed: remote.version >= 1 ? remote.version : 0, ...(cut.payload || cut.print ? { print: cut.print ?? printOf(cut.payload) } : {}) } } : {}) };
  store.withLock(() => {
    // A torn final line must not swallow the next delete.
    const fd = openSync(join(store.dir, 'forgotten.jsonl'), 'a+', 0o600);
    try {
      const { size } = fstatSync(fd);
      const last = Buffer.alloc(1);
      if (size) readSync(fd, last, 0, 1, size - 1);
      const separator = size && last[0] !== 10 ? '\n' : '';
      appendFileSync(fd, separator + JSON.stringify(tombstone) + '\n');
    } finally { closeSync(fd); }
  });
}

// Near-duplicate entries of the same kind (not sessions): groups whose title and body share at
// least DUPLICATE_JACCARD of their roots. With `apply`, the newest stays and the others are
// superseded by it.
export function dedupe(store, { apply = false, threshold = DUPLICATE_JACCARD } = {}) {
  const entries = store.list().filter(record => record.kind !== 'session' && !record.unlisted).map(record => store.get(record.id)).filter(Boolean)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const groups = [];
  for (const entry of entries) {
    const entryRoots = roots(`${entry.title} ${entry.body}`);
    if (entryRoots.size < CANDIDATE_MIN_ROOTS) continue;
    const group = groups.find(item => item.kind === entry.kind && jaccard(item.roots, entryRoots) >= threshold);
    if (group) group.others.push(entry.id); else groups.push({ kind: entry.kind, roots: entryRoots, keep: entry.id, others: [] });
  }
  const duplicates = groups.filter(group => group.others.length).map(({ keep, others }) => ({ keep, superseded: others }));
  if (apply) for (const group of duplicates) for (const id of group.superseded) store.patch(id, { superseded_by: group.keep });
  return { apply, groups: duplicates };
}

// ---- lesson candidates (port-journal-spec.md §12, contract `candidates`)

const CATEGORIES = [
  ['correccion_usuario', /(?<!\w)(?:no es así|eso no|así no|te equivocas|está mal|incorrect[oa]|en realidad|that's (?:not|wrong)|wrong|actually)(?!\w)/iu],
  ['resolucion_error', null],
  ['workaround', /(?<!\w)(?:workaround|apa[ñn]o|parche temporal|soluci[oó]n temporal|rodeo|de momento|por ahora|mientras tanto|temporary fix|for now|stopgap)(?!\w)/iu],
  ['tecnica_depuracion', /(?<!\w)(?:depur\w*|debug\w*|bisect\w*|reproduc\w*|a[ií]sl\w*|traza\w*|stack ?trace|breakpoints?|logs?)(?!\w)/iu],
  ['convencion', /(?<!\w)(?:siempre|nunca|convenci[oó]n|por norma|regla|always|never|convention|naming)(?!\w)/iu],
];
const ERROR = /(?<!\w)(?:error(?:es)?|fall(?:o|a|ó|aba)|excepci[oó]n|traceback|crash|bug|roto|rompe|failed|failure|exception)(?!\w)/iu;
const FIX = /(?<!\w)(?:arregl\w*|solucion\w*|resuel\w*|resolv\w*|corregi\w*|corrig\w*|fix(?:ed|es)?|solved|resolved)(?!\w)/iu;

export function categoryOf(text) {
  for (const [name, pattern] of CATEGORIES) {
    if (name === 'resolucion_error') { if (ERROR.test(text) && FIX.test(text)) return name; continue; }
    if (pattern.test(text)) return name;
  }
  return 'otra';
}

const ackFile = store => join(store.dir, 'candidates-ack.json');
function readAcks(store) { try { const data = JSON.parse(readFileSync(ackFile(store), 'utf8')); return data && typeof data === 'object' ? data : {}; } catch { return {}; } }

// Before entries come from another store: an earlier fingerprint says which candidate it is only
// with the entries it was decided on.
export const settleAcks = store => joinAcks(null, store);

// What was decided in another store of the same project; what is already decided here stays.
export function joinAcks(from, to) {
  const theirs = from ? settled(from) : {};
  if (!Object.keys(theirs).length && isSettled(readAcks(to))) return;
  to.withLock(() => {
    const before = readAcks(to), after = { ...theirs, ...settled(to) };
    if (JSON.stringify(after) !== JSON.stringify(before)) writeAcks(to, after);
  });
}
const isSettled = acks => Object.values(acks).every(ack => ack?.full);
function settled(store) {
  const acks = readAcks(store);
  return isSettled(acks) ? acks : settle(acks, allCandidates(store, { minSessions: 1 }));
}
// Until 1.4 a fingerprint did not see the letters of other alphabets. A decision of then has no
// `full`, and is for the candidate that had that fingerprint in 1.4.
const ackOf = (acks, { fingerprint, earlier }) => acks[fingerprint] ?? (acks[earlier]?.full ? undefined : acks[earlier]);
// Those decisions with the fingerprint of now, before another one is written.
function settle(acks, all) {
  const out = { ...acks };
  for (const item of all) {
    const ack = ackOf(acks, item);
    if (ack) out[item.fingerprint] = { ...ack, full: true };
    if (ack && !acks[item.fingerprint]) out[item.earlier] = { ...ack, full: true };
  }
  return out;
}
function writeAcks(store, acks) {
  const temporary = `${ackFile(store)}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify(acks, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, ackFile(store));
}

// Patterns repeated in at least `minSessions` distinct sessions (greedy grouping per field by the
// roots of the first formulation, Jaccard ≥ 0.6). One evidence per session. Nothing is approved
// or written here.
export function allCandidates(store, { minSessions = CANDIDATE_MIN_SESSIONS } = {}) {
  const sessions = store.list({ kind: 'session' }).map(record => store.get(record.id)).filter(Boolean)
    .sort((a, b) => (a.data?.journal?.fecha ?? '').localeCompare(b.data?.journal?.fecha ?? '') || a.created_at.localeCompare(b.created_at));
  const out = [];
  for (const field of ['decisiones', 'pendientes']) {
    const groups = [];
    for (const entry of sessions) {
      const items = entry.data?.journal?.[field];
      for (const item of Array.isArray(items) ? items.filter(item => typeof item === 'string') : []) {
        const itemRoots = roots(item);
        if (itemRoots.size < CANDIDATE_MIN_ROOTS) continue;
        let group = groups.find(candidate => jaccard(candidate.roots, itemRoots) >= CANDIDATE_JACCARD);
        if (!group) { group = { roots: itemRoots, text: item.replace(/\s+/g, ' ').trim(), evidence: new Map() }; groups.push(group); }
        if (!group.evidence.has(entry.session_id)) group.evidence.set(entry.session_id, { id: entry.id, date: entry.data?.journal?.fecha ?? entry.created_at.slice(0, 10), session_id: entry.session_id,
          ...(entry.files?.length ? { file: redact(entry.files[0]) } : {}) });
      }
    }
    const fingerprintOf = roots => 'c_' + createHash('sha256').update(`${field}\0${[...roots].sort().join(' ')}`).digest('hex').slice(0, 12);
    const taken = new Set();
    for (const group of groups) {
      let earlier = fingerprintOf(earlierRoots(group.text, CANDIDATE_MIN_ROOTS));
      if (taken.has(earlier)) earlier = undefined;  // 1.4 gave it to the first one
      else taken.add(earlier);
      if (group.evidence.size < Math.max(1, minSessions)) continue;
      const evidence = [...group.evidence.values()];
      out.push({
        fingerprint: fingerprintOf(group.roots), earlier,
        category: categoryOf(group.text), field, title: redact(group.text).slice(0, 200),
        body: redact(`${group.text}\n\n${t(`It appears as a ${field === 'decisiones' ? 'decision' : 'pending item'} in ${evidence.length} different sessions (${evidence.map(item => item.date).join(', ')}). It is a quote from the turns of the user: knowledge-curator decides whether it is a lesson.`,
          `Aparece como ${field === 'decisiones' ? 'decisión' : 'pendiente'} en ${evidence.length} sesiones distintas (${evidence.map(item => item.date).join(', ')}). Es una cita de los turnos del usuario: knowledge-curator decide si es lección.`)}`),
        area: null, occurrences: evidence.length, evidence,
      });
    }
  }
  return out.sort((a, b) => b.occurrences - a.occurrences || a.field.localeCompare(b.field) || a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
}

const encodeCursor = offset => Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
function decodeCursor(cursor) {
  if (cursor === null || cursor === undefined) return 0;
  try { const { o } = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8')); if (Number.isInteger(o) && o >= 0) return o; } catch { /* below */ }
  throw usage('cursor is not one this provider gave');
}

// Contract `candidates`: not yet decided ones, or deferred ones whose evidence grew since.
export function candidates(store, { minSessions = CANDIDATE_MIN_SESSIONS, cursor = null, limit = 20 } = {}) {
  if (!Number.isInteger(minSessions) || minSessions < 1) throw usage('min_sessions must be a positive integer');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw usage('limit must be an integer from 1 to 100');
  const acks = readAcks(store);
  const open = allCandidates(store, { minSessions }).filter(item => {
    const ack = ackOf(acks, item);
    return !ack || (ack.decision === 'deferred' && item.occurrences > (ack.occurrences ?? 0));
  }).map(({ field, earlier, ...item }) => item);
  const offset = decodeCursor(cursor);
  const page = open.slice(offset, offset + limit);
  return { items: page, cursor: offset + limit < open.length ? encodeCursor(offset + limit) : null };
}

// Contract `candidates ack`: knowledge-curator's decision. With `accepted`, the evidence entries
// get `canon_id`; the canon itself is never written here.
export function ackCandidate(store, { fingerprint, decision, canon_id: canonId } = {}) {
  if (typeof fingerprint !== 'string' || !/^c_[0-9a-f]{12}$/.test(fingerprint)) throw usage('fingerprint is not a candidate fingerprint');
  if (!['accepted', 'rejected', 'deferred'].includes(decision)) throw usage('decision must be accepted, rejected or deferred');
  if (canonId !== undefined && (typeof canonId !== 'string' || !canonId || canonId.length > 120)) throw usage('canon_id must be a short text');
  if (decision !== 'accepted' && canonId !== undefined) throw usage('canon_id goes only with accepted');
  const all = allCandidates(store, { minSessions: 1 });
  // One listed before updating can come with its earlier fingerprint.
  const candidate = all.find(item => item.fingerprint === fingerprint) ?? all.find(item => item.earlier === fingerprint);
  if (!candidate) throw usage('there is no candidate with that fingerprint');
  const acks = settle(readAcks(store), all);
  acks[candidate.fingerprint] = { decision, full: true, ...(canonId ? { canon_id: canonId } : {}), occurrences: candidate.occurrences, at: new Date().toISOString() };
  writeAcks(store, acks);
  if (decision === 'accepted' && canonId) for (const item of candidate.evidence) store.patch(item.id, { canon_id: canonId });
  return { fingerprint, decision, ...(canonId ? { canon_id: canonId } : {}), linked: decision === 'accepted' && canonId ? candidate.evidence.length : 0 };
}
