// Sync of the local memory with Kairos (plan §5.4; formats from the Kairos code, 2026-12-17):
// every entry goes up with `remember {event}`; ids are deterministic like the 0.4 client
// (uuid('kairos:event:'+key), uuid('kairos:item:'+key)), so a repeat is a `duplicate`, never a
// copy. A cut after sending is reconciled with `event_status` and only the very same event is
// sent again. A permanent refusal (403/404 of the project) stays local, marked, and is not
// retried. A local forget of something already uploaded goes up as a `delete` event.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { atomicWrite, eventIds } from '../store.mjs';
import { recordDeletion } from './curation.mjs';
import { neverFromTeam } from './team.mjs';
import { sessionSource } from '../journal/paths.mjs';
import { canonical, categoryOf, checkedCut, clip, eventIdOf, marksOf, mergedCategory, mergedTags, printOf, sentMarks, tagMarks, tagsOf, textOf, twoCategories, uuid, written } from './sent.mjs';
export { uuid };
import { cleanEntry, redact } from '../redact.mjs';
import { sanitizePayload } from '../privacy.mjs';
import { ContractError, usage } from '../errors.mjs';
import { codeOfText, refusalOf } from '../refusal.mjs';
import { serverCodeOf } from '../secrets.mjs';
import { t } from '../lang.mjs';

export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

const sha = text => createHash('sha256').update(text).digest('hex');
const orDefault = (text, fallback) => clip(text, 4000) || fallback;

// session-summary.v1 from what the journal keeps (it never keeps the text of a turn).
export function sessionSummary(entry) {
  const journal = entry.data?.journal ?? {};
  // In the language of the entry, never in the one of today: a cut upload is sent again as it was.
  const own = (en, es) => t(en, es, journal.idioma ?? 'es');
  const files = (journal.ficheros_tocados ?? []).map(item => item.path ?? String(item));
  const tasks = (journal.tareas_cambiadas ?? []).map(item => item.texto ?? `${item.iniciativa ?? ''} ${item.id ?? ''}: ${item.antes ?? ''} → ${item.ahora ?? ''}`.trim());
  return {
    schema_version: 'session-summary.v1',
    request: orDefault(entry.title, own('Work session', 'Sesión de trabajo')),
    investigated: orDefault(files.length ? `${own('Changed files', 'Ficheros tocados')}: ${files.join(', ')}` : '', own('No changed files recorded', 'Sin ficheros tocados registrados')),
    learned: orDefault((journal.decisiones ?? []).join('; '), own('No decisions recorded', 'Sin decisiones registradas')),
    completed: orDefault([entry.title, ...(journal.resultado ? [journal.resultado] : []), ...tasks].join('; '), own('Session recorded', 'Sesión registrada')),
    next_steps: orDefault((journal.pendientes ?? []).join('; '), own('No pending items recorded', 'Sin pendientes registrados')),
  };
}

const EVENT_TYPE = { decision: 'learning', lesson: 'learning', milestone: 'note', note: 'note', relation: 'note', summary: 'summary' };
const VALIDATION = { observed: 'observed', unverified: 'unverified', validated: 'validated', corrected: 'observed' };
// Kairos takes nothing as validated without evidence of it. What is known here is that it has that mark, or that it keeps
// the one of the version that it replaces, which can be of another person: their evidence is in that version.
const validationOf = entry => {
  const validation_status = VALIDATION[entry.validation_status] ?? 'observed';
  if (validation_status !== 'validated') return { validation_status };
  return { validation_status, evidence: [onlyScrubbed(entry) ? `Already validated in version ${entry.sync.version} of this entry` : 'Marked as validated in kairos-mem'] };
};

// The whole payload goes through the same scan as Kairos's (CA-77) before anything is derived from it, so the server
// never has to strip private text (it would answer 422) and the fingerprint and source hash cover what is sent.
function safePayload(payload) {
  const { value } = sanitizePayload(payload);
  if (value.source && typeof value.content === 'string') value.source = { ...value.source, sha256: sha(value.content) };
  return value;
}

export function keyOf(entry, projectId) {
  if (entry.kind === 'session') return digest({ project: projectId, runtime: entry.data?.journal?.runtime ?? 'unknown', session_id: entry.session_id, kind: 'session' });
  return digest({ project: projectId, source_plugin: entry.source.plugin, source_id: entry.source.id });
}

// The event of one entry at remote `version`. `there`: the tags and the category that Kairos has now, if they were
// read. `merged`: it goes up with others than the ones of here.
export function eventOf(stored, { projectId, version, there }) {
  const key = stored.sync?.key ?? keyOf(stored, projectId), entry = cleanEntry(stored);
  // The tags of a session are always the same, so none was taken away here. Its category is what makes it a session.
  const own = tagsOf(entry), last = sentMarks(stored), session = entry.kind === 'session', tags = mergedTags(own, session ? [] : last.tags, there?.tags);
  const category = session ? categoryOf(entry) : mergedCategory(categoryOf(entry), last.category, there?.category);
  const merged = tags.length !== own.length || tags.some(tag => !own.includes(tag)) || category !== categoryOf(entry);
  const eventId = eventIdOf(key, version), itemId = stored.sync?.item_id ?? uuid(`kairos:item:${key}`);
  if (entry.kind === 'session') {
    const journal = entry.data?.journal ?? {};
    const runtime = journal.runtime ?? 'unknown';
    const { title, content } = textOf(entry, redact);
    const payload = safePayload({ title, content, category,
      tags, source: { uri: `agent://${runtime}/${encodeURIComponent(entry.session_id)}/${key}`, sha256: sha(content) },
      // Only a cleaned one can have another validation, given in the portal: it must not take it away.
      ...(onlyScrubbed(stored) ? validationOf(stored) : { validation_status: 'observed' }), structured: sessionSummary(entry) });
    return { key, merged, event: { event_id: eventId, item_id: itemId, version, project_id: projectId, session_id: entry.session_id, agent_id: runtime,
      event_type: 'summary', occurred_at: entry.updated_at, generate: false,
      capture: { mode: 'summary', hook_event: 'SessionEnd', fingerprint: digest({ projectId, runtime, session: entry.session_id, payload }) }, payload } };
  }
  const { title, content } = textOf(entry, redact);
  const payload = { title, content, category, tags,
    source: { uri: `memory://${entry.source.plugin}/${encodeURIComponent(entry.source.id)}`, sha256: sha(content) },
    ...validationOf(stored) };
  const facts = (entry.relations ?? []).filter(item => content.includes(item.evidence_quote)).slice(0, 30)
    .map(({ subject, predicate, object, evidence_quote }) => ({ subject, predicate, object, evidence_quote }));
  if (facts.length) payload.facts = facts;
  Object.assign(payload, safePayload(payload));
  // The real agent session when the saver gave one (the portal and timeline group by it), else memory:<plugin>.
  return { key, merged, event: { event_id: eventId, item_id: itemId, version, project_id: projectId, session_id: entry.session_id ?? `memory:${entry.source.plugin}`,
    agent_id: entry.source.plugin, event_type: entry.validation_status === 'corrected' ? 'correction' : EVENT_TYPE[entry.kind] ?? 'note',
    occurred_at: entry.updated_at, generate: false, payload } };
}

// Its title is fixed, in any language, and its date is the one of the forget: a deletion that was cut goes up again as the same event.
export function deleteEvent({ item_id: itemId, version, project_id: projectId, session_id: sessionId, agent_id: agentId, at }) {
  const next = version + 1;
  return { event_id: uuid(`kairos:event:${itemId}:delete:${next}`), item_id: itemId, version: next, project_id: projectId, session_id: sessionId,
    agent_id: agentId, event_type: 'delete', occurred_at: Number.isFinite(Date.parse(at)) ? at : new Date().toISOString(), generate: false,
    payload: { title: 'Olvidado en kairos-mem', content: '' } };
}

const dirty = entry => entry.sync.hash !== entry.hash || entry.sync.validation !== entry.validation_status;

// Kairos up to 0.7.0 gives no code.
const wantsEvidence = ({ server_code, reason }) => server_code === 'evidence_required' || /Validation requires evidence/.test(reason ?? '');

// What an earlier version left that needs to change, or null.
// `states`: whether Kairos gives the state of the entries. Without it no text can be compared.
// Up to 1.11.1 a session went up with everything that is kept of it, and Kairos refused it for the fields that it does not
// take. It goes up now, once: one refused without them (`trimmed`) waits for the user.
const untrimmed = ({ server_code, reason }) => server_code === 'invalid_capture_summary' || /Raw automatic input requires full consent/.test(reason ?? '');
function mended(entry, states = true) {
  const { sync } = entry, same = sync?.hash === entry.hash;
  if (!sync || sync.conflict) return null;
  if (sync.state === 'synced') {
    // One that the filter cleaned, refused without a note of why.
    return sync.remote_secret === 'refused' && !sync.remote_deleted && !sync.server_code && same && entry.validation_status === 'validated'
      ? { sync: { ...sync, hash: null, scrubbed: entry.hash, remote_secret: undefined } } : null;
  }
  const { event, http_status, server_code, reason, rejected_at, ...rest } = sync, versioned = Number.isInteger(sync.version);
  if (entry.kind === 'session' && sync.state === 'rejected' && untrimmed(sync) && !sync.trimmed) {
    if (!versioned) return { sync: { ...rest, state: 'pending', item_id: undefined } };  // nothing of it is there
    if (!event && !sync.unsure && dirty(entry)) return { sync: { ...rest, state: sync.remote_state === undefined ? 'synced' : 'pending' } };
  }
  // Up to 1.10.0 a validated entry went up without evidence, so Kairos took none of those uploads: they go up now. Not
  // one refused with its evidence (`evidence`), which waits for the user.
  const unproved = sync.state === 'uncertain' ? event?.payload?.validation_status === 'validated' && !event.payload.evidence?.length
    : sync.state === 'rejected' && wantsEvidence(sync) && !sync.evidence;
  // Refused after a cut, without the note (`unsure`) that `hash` and `validation` are the ones of that upload.
  const cut = sync.state === 'rejected' && event && !sync.unsure;
  // An upload that an earlier version cut, over a version that it did not compare: the text there decides. Not over the
  // version 1, which is of here.
  const blind = states && !checkedCut(sync) && versioned && sync.version >= 2 && (sync.state === 'uncertain' || sync.unsure || cut);
  const compare = { version: 0, last: sync.version, hash: null, unsure: undefined, event: undefined };
  // Refused or waiting, and yet equal to what Kairos has: that version was read later and can be someone else's, or this
  // content is the one of an upload that was cut. The text there decides.
  if (sync.state !== 'uncertain' && versioned && !sync.unsure && sync.remote_state === undefined && !dirty(entry) && !(event && sync.version < event.version)) {
    return { sync: { ...(unproved ? rest : sync), state: unproved ? 'pending' : sync.state, version: 0, last: sync.version, hash: null, event: undefined } };
  }
  if (!unproved && blind) return { sync: { ...sync, ...compare, state: sync.state === 'rejected' ? 'rejected' : 'pending' } };
  if (!unproved && !cut) return null;
  if (unproved && !versioned) return { sync: { ...rest, state: 'pending', item_id: undefined } };  // nothing of it is there to compare with
  if (unproved && !event && !sync.unsure) {
    // With `remote_state` the user chose this one over the text in Kairos: it goes up although nothing changed here since.
    return { sync: { ...rest, state: sync.remote_state === undefined ? 'synced' : 'pending' } };
  }
  // A session only goes up as validated if the filter cleaned it: Kairos has that validation.
  if (unproved && entry.kind === 'session') return { sync: { ...rest, state: 'synced', hash: null, unsure: undefined, scrubbed: same ? entry.hash : undefined } };
  // A version that was read after the refusal can be someone else's: the text there decides.
  const next = blind || (cut && sync.version >= event.version) ? compare : { unsure: true };
  if (!unproved) return { sync: { ...sync, ...next, event: next.unsure ? event : undefined } };
  // The check that followed the refusal took the validation in Kairos for a change made there, and undid the one of the
  // user. A change long after it is of the user.
  const undone = cut && same && sync.validation === entry.validation_status && sync.validation !== 'validated' && Date.parse(entry.updated_at) - Date.parse(rejected_at) < 600000;
  return { sync: { ...rest, ...next, state: 'pending' }, ...(undone ? { validation_status: 'validated' } : {}) };
}

const storedEntries = store => store.list({ includeSuperseded: true }).map(store.reader()).filter(Boolean);
const entriesOf = store => storedEntries(store).map(entry => ({ ...entry, ...mended(entry) }));

export const itemIdOf = (entry, projectId) => entry.sync?.item_id ?? uuid(`kairos:item:${entry.sync?.key ?? keyOf(entry, projectId)}`);
// The ids in Kairos of what is here, also before it goes up, and of what was forgotten and is not deleted there yet.
export const knownItems = (store, projectId) => new Set([...storedEntries(store).map(entry => itemIdOf(entry, projectId)),
  ...readTombstones(store).map(({ item }) => item?.item_id)]);

// What needs to go up: never sent, changed after the last upload, or uncertain.
export function pendingEntries(store, entries = entriesOf(store)) {
  return entries.filter(entry => {
    const sync = entry.sync ?? { state: 'pending' };
    if (sync.state === 'rejected' || sync.conflict) return false;
    // A later change of the content (its hash) or of its validation goes up again as the next
    // version; a patch of the sync state itself never counts as a change.
    if (sync.state === 'synced') return dirty(entry);
    return true;
  });
}

const statusOf = result => result?.structuredContent?.receipt?.status ?? result?.structuredContent?.status ?? (result?.isError ? 'error' : 'accepted');

const stateFile = store => join(store.dir, 'sync-state.json');
export function readSyncState(store) { try { return JSON.parse(readFileSync(stateFile(store), 'utf8')); } catch { return {}; } }
function writeSyncState(store, data) {
  const temporary = `${stateFile(store)}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, stateFile(store));
}

function readTombstones(store) {
  let bytes;
  try { bytes = readFileSync(join(store.dir, 'forgotten.jsonl')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const lines = [];
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start);
    const raw = bytes.subarray(start, newline < 0 ? bytes.length : newline + 1);
    start += raw.length;
    if (raw.length === 1 && raw[0] === 10) continue;
    let item;
    try { item = JSON.parse(raw.toString('utf8')); } catch { /* retain the exact bytes for repair */ }
    lines.push({ raw, item });
  }
  return lines;
}
function writeTombstones(store, items) {
  const file = join(store.dir, 'forgotten.jsonl');
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, Buffer.concat(items.map(line => line.raw)), { mode: 0o600 });
  renameSync(temporary, file);
}

// Marks the entry synced with the content it sent (hash and validation), so only a later change
// of that content makes it pending again. `marks`: the ones of what it sent, and `merged` as in `eventOf`.
function markSynced(store, entry, event, { hash = entry.hash, validation = entry.validation_status, marks = marksOf(entry), merged } = {}) {
  const key = entry.sync?.key ?? keyOf(entry, event.project_id);
  const updated = store.withLock(() => store.patch(entry.id, { sync: { state: 'synced', key, item_id: event.item_id, version: event.version, event_id: event.event_id, hash, validation, ...markNotes(store, entry, hash, marks, merged), ...archivedOf(entry.sync) } }));
  if (!updated) recordDeletion(store, entry, event);
}
// The marks are only needed if the entry has changed since. `remote_tags`: Kairos has other tags, or another category, so
// they are read before this entry goes up again.
const markNotes = (store, { id, kind }, hash, marks, merged) => ({ ...(kind !== 'session' && store.get(id)?.hash !== hash ? marks : {}), ...(merged ? { remote_tags: true } : {}) });

// What a refusal means here. Only a refusal: a failure that passes says nothing about the entry.
function meaning(error, code) {
  if (error.code !== 'rejected') return error;
  return Object.assign(error, { captureDisabled: code === 'capture_disabled', conflict: code === 'conflict' });
}

// A tool-level refusal (isError) is never a success.
function accepted(server, result, { write = false } = {}) {
  if (!result?.isError) return result;
  const error = refusalOf(result, { write, scrub: text => clip(redact(server.scrub(text)), 200) });
  meaning(error, error.serverCode);
  throw Object.assign(error, { serverCode: error.serverCode ?? 'tool_error', toolError: true });
}

const stateCounts = () => ({ checked: 0, updated: 0, conflicts: 0, unknown: 0, omitted: 0 });

async function fetchStates(store, server, ids, includeContent) {
  let result;
  try {
    result = accepted(server, await server.callTool('get_observations', {
      project_id: server.projectId, ids, include_state: true, include_content: includeContent }));
  } catch (error) {
    if (error.httpStatus === 403) writeSyncState(store, { ...readSyncState(store),
      state_check_rejected: { at: new Date().toISOString(), http_status: error.httpStatus } });
    throw error;
  }
  const omitted = result?.structuredContent?.structured_omitted === true;
  const states = result?.structuredContent?.states;
  const valid = Array.isArray(states) && states.length === ids.length && states.every((row, i) =>
    row?.id === ids[i] && ['live', 'deleted', 'superseded', 'unknown'].includes(row.state));
  if (!valid && !omitted) {
    throw new ContractError('transient', 'invalid observation states from Kairos');
  }
  const state = readSyncState(store);
  if (state.state_check_rejected) {
    delete state.state_check_rejected;
    writeSyncState(store, state);
  }
  if (!valid) return null;
  const items = result.structuredContent.items;
  return { states, omitted, items: new Map((Array.isArray(items) ? items : []).map(item => [item?.id, item])) };
}

// Longer than Kairos can take to finish a request that nobody waits for any more.
const STILL_ON_ITS_WAY_MS = 60000;

const readBudget = () => ({ remaining: 16, started: Date.now() });

// Apply each completed half before requesting the next, even if a later read fails.
async function* stateBatches(store, server, batch, budget, includeContent, size = includeContent ? 1 : 100) {
  if (!budget.remaining) {
    yield { batch, deferred: true };
    return;
  }
  if (batch.length > size) {
    for (let i = 0; i < batch.length; i += size) yield* stateBatches(store, server, batch.slice(i, i + size), budget, includeContent, size);
    return;
  }
  budget.remaining--;
  let reply = await fetchStates(store, server, batch.map(e => e.sync.item_id), includeContent);
  if (!reply && includeContent && size > 1 && batch.length === 1 && budget.remaining) {  // too large even alone: at least its state
    budget.remaining--;
    reply = await fetchStates(store, server, [batch[0].sync.item_id], false);
  }
  if ((reply && !(includeContent && reply.omitted)) || batch.length === 1) {  // without the texts that were asked for, a smaller batch may bring them
    yield { batch, reply };
    return;
  }
  const mid = Math.floor(batch.length / 2);
  yield* stateBatches(store, server, batch.slice(0, mid), budget, includeContent, size);
  yield* stateBatches(store, server, batch.slice(mid), budget, includeContent, size);
}

const checksFile = store => join(store.dir, 'state-checks.json');
function readChecks(store) {
  try { return JSON.parse(readFileSync(checksFile(store), 'utf8')) ?? {}; }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

// After a cut upload, the version there may be the one that this entry made: it is not someone else's change.
const needsCheck = entry => entry.sync?.item_id && entry.sync.state !== 'uncertain' && !entry.sync.unsure;
// The source of this entry was already in Kairos, from another computer or another person.
const contested = entry => entry.sync?.version === 0;
// A deletion says it by its source: a decision can have the id of its session too.
const SESSION = sessionSource('');
const isSession = source => source?.plugin === SESSION.plugin && String(source.id).startsWith(SESSION.id);
// Only the secret filter changed it here (Store.scrub), after its last upload.
const onlyScrubbed = entry => entry.sync?.scrubbed && entry.sync.scrubbed === entry.hash && entry.sync.validation === entry.validation_status;
const goesUp = entry => dirty(entry) || entry.sync.state === 'pending';
// Only these need the text of Kairos, to see whose it is. A conflict already waits for the user.
const needsText = entry => contested(entry) || (!entry.sync.conflict && Boolean(onlyScrubbed(entry) || entry.sync.remote_secret || (goesUp(entry) && (!written(entry.sync) || entry.sync.remote_tags))));
const contentRequired = (entry, resolution) => resolution === 'take-remote' && entry.hash !== entry.sync.hash;
const missingContent = () => usage('take-remote requires a live observation with content; check read access or choose keep-local');

// A new version of an archived one is still archived.
const archivedOf = sync => sync?.remote_archived ? { remote_archived: true } : {};

// What Kairos hides from everybody is hidden here too, and comes back when Kairos says that it is live and not archived.
// Only then: any other answer says nothing about that. Archiving is not a version, so it is never a conflict.
function statePatch(entry, remote, localIds, counts, ...rest) {
  const updated = counts.updated, changes = decide(entry, remote, localIds, counts, ...rest);
  if (!['live', 'superseded'].includes(remote.state) || remote.deleted === true) return changes;
  const sync = { ...(changes?.sync ?? entry.sync) }, archived = remote.archived === true, back = sync.remote_deleted && remote.state === 'live';
  if (!back && Boolean(sync.remote_archived) === archived) return changes;
  if (back) delete sync.remote_deleted;
  delete sync.remote_archived;
  if (archived) sync.remote_archived = true;
  if (counts.updated === updated && !sync.conflict) counts.updated++;
  return { ...changes, sync };
}

function decide(entry, remote, localIds, counts, resolution, item, projectId, mayHaveSecret) {
  const sync = { ...entry.sync, checked: undefined };
  const version = Math.max(Number.isInteger(remote.version) ? remote.version : 0, sync.version ?? 0);
  const deleted = remote.deleted === true || remote.state === 'deleted';
  const replacement = typeof remote.superseded_by === 'string' ? remote.superseded_by : null;
  const target = localIds.get(replacement);
  const mine = () => printOf(eventOf(entry, { projectId, version: 1 }).event.payload);
  // The print of the last text that went up. If that is not known (`hash` null), the same text as here loses nothing. The
  // filter is slow: only if needed.
  const base = () => sync.base ?? (sync.hash === null || entry.hash === sync.hash ? mine() : undefined);
  const validation = ['validated', 'unverified', 'observed'].includes(remote.validation_status)
    ? remote.validation_status : VALIDATION[sync.validation] ?? 'observed';
  const applied = validation === 'observed' && entry.validation_status === 'corrected' ? 'corrected' : validation;
  const revived = Boolean(sync.remote_deleted) && remote.state === 'live' && !deleted;
  const changed = version > sync.version || revived || (deleted && !sync.remote_deleted) ||
    (replacement && (target ? entry.superseded_by !== target : sync.remote_superseded_by !== replacement)) ||
    validation !== (VALIDATION[sync.validation] ?? sync.validation);
  if (resolution === 'keep-local') {
    delete sync.conflict;
    return { sync: { ...sync, state: 'pending', version, validation, remote_state: remote.state,
      remote_deleted: deleted, remote_superseded_by: replacement } };
  }
  const sameMark = ['observed', validation].includes(VALIDATION[entry.validation_status]);
  if (!resolution && contested(entry) && remote.state === 'live' && !deleted && !replacement && (sameMark || sync.last >= 1)) {
    // Both saved the same text: there is nothing to choose.
    const { payload } = eventOf(entry, { projectId, version: 1 }).event;
    if (item?.title === payload.title && item.content === payload.content) {
      delete sync.conflict;
      counts.updated++;
      const same = { ...sync, state: 'synced', version, last: undefined, hash: entry.hash, base: printOf(item),
        // Of here only went up the ones that are there: the others are still new.
        tags: tagMarks({ tags: tagsOf(entry).filter(tag => item.tags?.includes(tag)) }), category: undefined };
      // After a cut, only the validation of here is still to go up.
      return sameMark ? { sync: { ...same, validation: applied }, validation_status: applied } : { sync: { ...same, validation } };
    }
  }
  // `remote_secret`: the current text in Kairos can still have what the filter hid here, and why it was not replaced.
  const hasSecret = () => typeof item?.content !== 'string' || redact(item.title) !== item.title || redact(item.content) !== item.content;
  // Nothing goes up over a text that is not known to be of here, whatever it looks like. Also what is back in Kairos.
  const own = (version === sync.version && written(sync) && (!sync.remote_tags || typeof item?.content === 'string')) || (typeof item?.content === 'string' && printOf(item) === base());
  // Another category here and another one there.
  const disputed = entry.kind !== 'session' && item && twoCategories(categoryOf(entry), sentMarks(entry).category, item.category);
  const hiddenThere = deleted || replacement;
  let theirs = false;
  if (!resolution && !sync.conflict && onlyScrubbed(entry) && (changed || (hiddenThere ? dirty(entry) : !own))) {
    // Deleted there when the filter cleaned it here: the text that is back is the one from before.
    if (revived) sync.hash = null;
    // The user did not edit it, so there is nothing to choose: what is there is the text that went up from here, which this
    // one still has to replace, or another one, which stays. That can keep the secret, or be too large to come: doctor says it.
    if (own && !hiddenThere) return { sync: { ...sync, version, validation: applied }, validation_status: applied };
    theirs = true;
  }
  // A failed keep-local upload can retry only against the same remote snapshot.
  const retryLocal = sync.remote_state !== undefined;
  if (!resolution && !sync.conflict && retryLocal && sync.remote_state === remote.state && sync.version === version &&
      sync.validation === validation && sync.remote_deleted === deleted && sync.remote_superseded_by === replacement) return null;
  // One that is still `pending` goes up although it looks equal, such as after a retry of an upload that was cut.
  if (!resolution && !theirs && (sync.conflict || retryLocal || (goesUp(entry) && (changed || deleted || replacement || !own || disputed)))) {
    const conflict = { remote_version: version, remote_updated_at: remote.updated_at ?? null, kind: remote.state };
    counts.conflicts++;
    if (sync.conflict && digest(sync.conflict) === digest(conflict)) return null;
    sync.conflict = conflict;
    return { sync };
  }
  if (!resolution && !changed && !theirs) {
    const last = written(sync) || sync.base ? undefined : base();
    return last === undefined ? null : { sync: { ...sync, base: last } };  // of an earlier version
  }
  delete sync.conflict;
  delete sync.remote_state;
  if (!deleted || !onlyScrubbed(entry)) delete sync.scrubbed;  // if it is recovered there, the clean text has to go up
  const noted = sync.remote_secret && !resolution;
  // It is the text that Kairos refused to change: `--retry-rejected` still works.
  const still = revived && own && sync.remote_secret === 'refused';
  if (still) { /* as it was */ }
  else if (!deleted && !replacement && (theirs || noted || (revived && (mayHaveSecret || typeof item?.content === 'string'))) && hasSecret()) sync.remote_secret = 'changed';
  else if (!noted || !deleted) delete sync.remote_secret;  // of a deleted one it is kept, for if it is recovered
  if (version === entry.sync.version && written(sync)) delete sync.base;
  else sync.base = theirs && !deleted && !replacement ? mine() : base();
  Object.assign(sync, { version, validation: applied, hash: entry.hash });
  const changes = { sync, validation_status: applied };
  if (resolution) { sync.state = 'synced'; delete sync.tags; delete sync.category; }  // from now on, the ones of here are the ones to compare with
  if (contentRequired(entry, resolution) || (resolution && !own && !deleted && !replacement)) {
    if (remote.state !== 'live' || deleted || typeof item?.content !== 'string' || !item.content.trim()) throw missingContent();
    changes.remoteContent = { title: item.title, body: item.content };
    sync.event_id = null;  // the version there is not of here
    // What goes up of a session is its journal, never this text: a later change of here does not replace it.
    sync.base = entry.kind === 'session' ? undefined : printOf(item);
  }
  if (deleted) sync.remote_deleted = true;
  if (replacement) {
    if (target) {
      changes.superseded_by = target;
      delete sync.remote_superseded_by;
    } else sync.remote_superseded_by = replacement;
  }
  counts.updated++;
  return changes;
}

// Check edits before sending them. The final sweep shares the budget and skips those ids.
export async function reconcileState(store, server, { max = 200, counts = stateCounts(), checked = new Map(),
  candidates, resolution, budget = readBudget(), read = new Map() } = {}) {
  if (!server.observationState) return 'unsupported';
  const entries = entriesOf(store);
  const localIds = new Map(entries.filter(e => e.sync?.item_id).map(e => [e.sync.item_id, e.id]));
  const checks = readChecks(store);
  const stamp = e => checks[e.sync.item_id]?.at ?? e.sync.state_checked_at ?? '';
  const queue = (candidates ?? entries).filter(e => needsCheck(e) && !checked.has(e.id))
    .sort((a, b) => stamp(a).localeCompare(stamp(b)))
    .slice(0, Math.max(0, max));
  if (!queue.length) return counts;
  const needs = entry => !entry.sync.remote_deleted && needsText(entry);
  // Of a deleted one, the text is asked for only when it is back. `cleaned`: also the ones that an earlier version cleaned
  // meanwhile, without a note in `sync`: doctor says it.
  const { cleaned } = store.scrubState(), back = [];
  const needsIfBack = entry => Boolean(entry.sync.remote_deleted && !entry.sync.conflict && (onlyScrubbed(entry) || entry.sync.remote_secret || cleaned[entry.id]));
  const same = resolution ? [] : queue.filter(needs), asked = new Set(same.map(entry => entry.id)), rest = queue.filter(entry => !same.includes(entry));
  async function* batches() {
    if (rest.length) yield* stateBatches(store, server, rest, budget, resolution === 'take-remote');
    if (same.length) yield* stateBatches(store, server, same, budget, true, 10);
    if (back.length) yield* stateBatches(store, server, [...back], budget, true, 10);
  }
  for await (const { batch, reply, deferred } of batches()) {
    if (!reply && resolution) throw new ContractError('transient',
      `${resolution}: Kairos omitted the observation because it exceeded the byte budget (structured_omitted)`);
    const byId = new Map(batch.map((entry, index) => [entry.id, index]));
    // Deferred ids consume sweep slots in checked.size without counting as reads.
    const again = batch.filter(entry => back.includes(entry)).length;
    if (!deferred) counts.checked += batch.length - again;
    if (!reply) counts.omitted += batch.length;
    else counts.unknown += reply.states.filter(row => row.state === 'unknown').length;
    for (const id of byId.keys()) checked.set(id, false);
    // Merge under the writer lock only after the network round trip.
    store.withLock(() => {
      const latest = readChecks(store);
      // A forget can also run during fetchStates. Preserve ids added by another writer.
      const currentIds = new Set(store.list({ includeSuperseded: true }).map(record => record.id));
      for (const [itemId, id] of localIds) if (!currentIds.has(id)) delete latest[itemId];
      // Rotate deferred ids behind untouched ids, but ahead of those actually read this pass. One that already waited keeps
      // its date: with a new one, those read before it would go first again and use up the requests of every pass.
      const at = new Date(deferred ? budget.started : Math.max(Date.now(), budget.started + 1)).toISOString();
      store.patchBatch(byId.keys(), entry => {
        const index = byId.get(entry.id), remote = reply?.states[index];
        const itemId = batch[index].sync.item_id;
        if (resolution && (!entry.sync?.conflict || entry.version !== batch[index].version)) throw usage('the conflict changed during resolution');
        if (!needsCheck(entry) || entry.sync.item_id !== itemId || entry.sync.version !== batch[index].sync.version) return null;
        if (deferred) {
          latest[itemId] = { ...latest[itemId], at: latest[itemId]?.at ?? at };
          return null;
        }
        latest[itemId] = { at, unknown: remote?.state === 'unknown', omitted: !remote };
        if (!remote) return null;
        if (reply.omitted && contentRequired(entry, resolution) && !reply.items.has(itemId)) {
          throw usage('the remote content is too large to bring; resolve with keep-local or edit it in the portal');
        }
        if (remote.state === 'unknown') {
          if (contentRequired(entry, resolution)) throw missingContent();
          return null;
        }
        if (remote.version < entry.sync.version) return null;
        if (!resolution && !asked.has(entry.id)) {
          if (needs(entry)) return null;  // it changed here meanwhile: the next pass asks for the text
          if (needsIfBack(entry) && remote.state === 'live' && remote.deleted !== true) { asked.add(entry.id); back.push(batch[index]); return null; }
        }
        const item = reply.items.get(remote.id);
        if (item) read.set(entry.id, { tags: item.tags ?? [], category: item.category });
        const changes = statePatch(entry, remote, localIds, counts, resolution, item, server.projectId, needsIfBack(entry));
        checked.set(entry.id, !(changes?.sync ?? entry.sync).conflict);
        return changes;
      });
      atomicWrite(checksFile(store), JSON.stringify(latest) + '\n', store.holding.owns);
    });
  }
  return counts;
}

// One pass. Stops at the first transient failure or session problem and reports what it did.
export async function syncPass(store, server, { max, captureOn = true, resolution = null } = {}) {
  const report = { sent: 0, duplicates: 0, reconciled: 0, rejected: 0, rejections: [], uncertain: 0, deleted: 0, pending: 0, stopped: null };
  // The first write probes a previously disabled project. No write means no new evidence.
  let captureDisabled = readSyncState(store).capture_disabled;
  let failures = 0, failed = null;
  const later = new Set(readSyncState(store).set_aside);
  // A session that cannot write uploads nothing, but it still brings what it can read. Its entries stay pending:
  // nothing is wrong with them.
  let denied = server.outOfScope?.('remember') ?? null, asked = false;
  let blocked = Boolean(denied);
  async function sessionRefused(error) {
    if (error.code === 'insufficient_scope') denied = error;  // Kairos itself says why
    else if (error.code !== 'rejected' || error.captureDisabled || error.conflict || asked) return false;
    else {
      asked = true;
      denied = await server.cannotWrite?.() ?? null;
    }
    if (denied) blocked = true;
    return Boolean(denied);
  }
  async function remember(event) {
    let result;
    try { result = await server.callTool('remember', { event }); }
    catch (error) {  // the same refusal as a JSON-RPC error
      throw meaning(error, codeOfText(error.message) ?? error.serverCode);
    }
    // A fresh tool response supersedes the old diagnosis, even for a different refusal, unless Kairos could not decide.
    try { accepted(server, result, { write: true }); }
    catch (error) {
      if (error.code === 'rejected') { captureDisabled = null; failures = 0; }
      throw error;
    }
    captureDisabled = null; failures = 0;
    return result;
  }
  // Kairos also says that it is unavailable, or late, when one event makes it fail: the rest goes on, and that event
  // is tried again in the next pass, the last one. Several in a row are an outage: the ones after them wait.
  function setAside(error, id) {
    if (!error.toolError || !['service_unavailable', 'store_timeout'].includes(error.serverCode)) return false;
    failed = error;
    failures++;
    later.delete(id);
    later.add(id);
    return true;
  }
  const outage = () => failures >= 3;
  // The ones that failed longest ago first, so that the same ones are not always in front.
  function lastOnes(list, id) {
    const place = new Map([...later].map((value, index) => [value, index]));
    return [...list].sort((a, b) => (place.get(id(a)) ?? -1) - (place.get(id(b)) ?? -1));
  }
  // What Kairos has now of a forgotten entry, or null if it cannot say it.
  async function remoteOf(id) {
    let reply;
    try {
      reply = accepted(server, await server.callTool('get_observations', { project_id: server.projectId, ids: [id], include_state: true, include_content: true }))?.structuredContent;
    } catch (error) { if (error.code === 'rejected') return null; throw error; }
    const row = Array.isArray(reply?.states) ? reply.states[0] : null;
    return row?.id === id && typeof row.state === 'string' ? { ...row, ...(({ title, content, tags, category, occurred_at }) => ({ title, content, tags: tags ?? [], category, occurred_at }))((Array.isArray(reply.items) && reply.items.find(item => item?.id === id)) || {}) } : null;
  }
  async function hasReceipt(id) {
    const answer = accepted(server, await server.callTool('event_status', { event_id: id, project_id: server.projectId }));
    return Boolean(answer?.structuredContent?.receipt);
  }
  // The version to delete when nobody knows whether the last upload arrived, 0 if there is nothing of ours, or null
  // if it is too soon to know. The event id is the same for everybody that saves the same source, so its receipt can
  // be of another one: the date of the event tells them apart.
  async function versionToDelete({ item_id: itemId, version, at, cut }) {
    const remote = await remoteOf(itemId);
    if (remote?.state === 'deleted') return 0;
    if (remote && remote.state !== 'unknown') {
      if (remote.version !== version) return remote.version === cut.confirmed ? cut.confirmed : version;
      // Kairos gives no date if something replaced it, or if it does not fit in the answer.
      if (!remote.occurred_at) throw Object.assign(new ContractError('rejected', 'Kairos does not say who uploaded this entry: look at it in the portal', { serverCode: 'conflict' }), { conflict: true, toolError: true });
      // Two computers can upload within the same second: then the text tells them apart.
      return Date.parse(remote.occurred_at) === Date.parse(cut.occurred_at) && (!cut.print || typeof remote.content !== 'string' || printOf(remote) === cut.print) ? version : cut.confirmed;
    }
    if (!remote) {
      let arrived = true;
      try { arrived = await hasReceipt(cut.event_id); } catch (error) { if (error.code !== 'rejected') throw error; }
      // The receipt can be the one of another computer. A Kairos without states has nothing better.
      if (arrived && (server.observationState || server.requiresStateCheck)) throw notOurs('Kairos does not let this session see whose text is there: look at it in the portal');
      if (arrived) return version;
    }
    if (cut.confirmed) return cut.confirmed;
    return Date.now() - Date.parse(at) < STILL_ON_ITS_WAY_MS ? null : 0;
  }
  // Whether that version is the one that went up from here. `own`: it was known when it was forgotten. Else the text there
  // has to be the last one that went up (`print`).
  async function ours(item, version) {
    const remote = await remoteOf(item.item_id);
    if (['deleted', 'unknown'].includes(remote?.state)) return true;  // nothing to lose: the deletion finds it out
    if (item.print !== undefined) return typeof item.print === 'string' && typeof remote?.content === 'string' && printOf(remote) === item.print;
    if (version === 1) return true;
    // Of an earlier version, which did not write it down: Kairos knows the events that went up with this source.
    const { source, session_id, agent_id: runtime } = item, project = server.projectId;
    const key = [keyOf({ kind: 'session', session_id, data: { journal: { runtime } } }, project), ...(source ? [keyOf({ source }, project)] : []), sha(String(item.id))].find(value => uuid(`kairos:item:${value}`) === item.item_id);
    return Boolean(key) && hasReceipt(eventIdOf(key, version));
  }
  const notOurs = (reason = 'the text in Kairos is not known to be the one that went up from here: look at it in the portal') => Object.assign(new ContractError('rejected', reason, { serverCode: 'conflict' }), { conflict: true, toolError: true });
  // 'sent', 'nothing' if there is nothing to delete, or 'wait'.
  async function remove(item) {
    // The same source was saved again and is already in Kairos: what is there is the new entry.
    if (saved.has(item.item_id)) return 'nothing';
    const version = item.cut ? await versionToDelete(item) : item.version;
    if (!version) return version === 0 ? 'nothing' : 'wait';
    if (!item.own && !(item.cut && version !== item.cut.confirmed) && !await ours(item, version)) throw notOurs();
    const deletion = of => deleteEvent({ ...item, version: of, project_id: server.projectId });
    try { await remember(deletion(version)); return 'sent'; }
    catch (error) {
      if (!error.conflict) throw error;
      // An earlier one arrived and its answer was lost: its id is always the same, but up to 1.5.1 its date was not.
      try { if (await hasReceipt(deletion(version).event_id)) return 'sent'; } catch (cause) { if (cause.code !== 'rejected') throw cause; }
      const remote = await remoteOf(item.item_id);
      if (['deleted', 'unknown'].includes(remote?.state)) return 'nothing';
      // Up to 1.5.1 nobody wrote down that the last upload had been cut. If it never arrived, Kairos has the version before.
      if (item.cut || version < 2 || (remote && remote.version !== version - 1) || !await ours(item, version - 1)) throw error;
      await remember(deletion(version - 1));
      return 'sent';
    }
  }
  function refusal(id, error) {
    const reason = clip(redact(server.scrub(error.message)), 200) || 'refused';
    const server_code = serverCodeOf(error.serverCode) ?? null;
    const at = new Date().toISOString();
    const group = report.rejections.find(item => item.reason === reason);
    if (group) group.count++;
    else if (report.rejections.length < 5) report.rejections.push({ id, reason, server_code, count: 1 });
    if (error.captureDisabled) {
      captureDisabled = { reason, server_code, at };
      blocked = true;
    } else report.rejected++;
    return { reason, server_code, rejected_at: at };
  }
  const checked = new Map(), readThere = new Map(), counts = stateCounts(), stateMax = max ?? 200, budget = readBudget();
  report.state = server.observationState ? counts : 'unsupported';
  const resolving = resolution && store.get(resolution.id);
  if (resolution && !resolving?.sync?.conflict) throw usage('the entry has no sync conflict');
  if (resolution && !['keep-local', 'take-remote'].includes(resolution.choice)) throw usage('choose keep-local or take-remote');
  if (resolution?.choice === 'keep-local' && resolving.kind === 'session' && !captureOn) throw usage('session capture is off');
  if (resolution && !server.observationState) throw usage('resolving conflicts requires Kairos observation_state');
  const stop = error => { report.stopped = { code: error.code ?? 'error', message: error.message, ...(Number.isFinite(error.retryAfter) ? { retry_after: error.retryAfter } : {}) }; };
  if (resolving) {
    try {
      await reconcileState(store, server, { counts, checked, budget, candidates: [resolving], resolution: resolution.choice });
    } catch (error) {
      if (error.code === 'rejected') throw usage('cannot read this observation; check project read permission');
      throw error;
    }
    if (!checked.get(resolving.id)) throw new ContractError('transient', 'cannot resolve an inaccessible or outdated observation');
  }
  // 1. Forgotten entries that had reached Kairos: a delete event each.
  const tombstones = store.withLock(() => readTombstones(store));
  // With the id of the entry: one saved again with the same source, and forgotten during this pass, has its own deletion.
  const identity = item => [item.id, item.item_id, item.version].join(':');
  const finished = new Set(), waits = new Set();
  const saved = new Set((tombstones.length ? entriesOf(store) : []).filter(entry => entry.sync?.state === 'synced' || entry.sync?.version >= 1).map(entry => entry.sync.item_id));
  for (const { item } of lastOnes(tombstones, line => line.item?.item_id)) {
    if (blocked || report.stopped || outage() || !item?.item_id || finished.has(identity(item)) || waits.has(identity(item))) continue;
    try {
      const done = await remove(item);
      if (done === 'wait') { waits.add(identity(item)); report.pending++; continue; }
      if (done === 'sent') report.deleted++;
    }
    catch (error) {
      // An HTTP refusal (a lost project) drops the delete; a tool error or a disabled capture keeps it for the next pass.
      if (await sessionRefused(error)) continue;
      if (error.code !== 'rejected') { if (!setAside(error, item.item_id)) stop(error); continue; }
      refusal(item.item_id, error);
      if (error.toolError || error.captureDisabled) continue;
    }
    finished.add(identity(item));
  }
  if (finished.size) {
    store.withLock(() => {
      const lines = readTombstones(store), left = lines.filter(({ item }) => !item?.item_id || !finished.has(identity(item)));
      // The forget wrote it down, unless it could not or it was of an earlier version.
      try { neverFromTeam(store, lines.filter(line => !left.includes(line) && !isSession(line.item.source)).map(({ item }) => item.item_id)); } catch { /* nor can the copy of the team be written */ }
      writeTombstones(store, left);
    });
  }
  // 2. Entries.
  let done = 0;
  const disputed = [];
  // An empty store has no final check batch, but forgotten ids still need pruning.
  const pending = store.withLock(() => {
    // One whose state was read some day has a text to compare, although Kairos does not say today that it gives states.
    const seen = readChecks(store), mend = entry => mended(entry, Boolean(server.observationState || server.requiresStateCheck || seen[entry.sync?.item_id]));
    const broken = storedEntries(store).filter(mend).map(entry => entry.id);
    if (broken.length) store.patchBatch(broken, mend);
    const entries = storedEntries(store);
    const state = readSyncState(store);
    const rejected = state.state_check_rejected;
    if (rejected && (!entries.some(needsCheck) || Date.parse(server.readGrantedAt) > Date.parse(rejected.at))) {
      delete state.state_check_rejected;
      writeSyncState(store, state);
    }
    const checks = readChecks(store);
    const ids = new Set(entries.map(entry => entry.sync?.item_id));
    const stale = Object.keys(checks).filter(id => !ids.has(id));
    if (stale.length) {
      for (const id of stale) delete checks[id];
      atomicWrite(checksFile(store), JSON.stringify(checks) + '\n', store.holding.owns);
    }
    return pendingEntries(store, entries);
  });
  if (resolution?.choice === 'keep-local') pending.sort((a, b) => Number(b.id === resolving.id) - Number(a.id === resolving.id));
  let checkError = null;
  if (!report.stopped && server.observationState) try {
    const edits = pending.filter(e => (e.kind !== 'session' || captureOn) && needsCheck(e));
    if (edits.length) await reconcileState(store, server, { counts, checked, budget, candidates: edits, max: stateMax - checked.size, read: readThere });
  } catch (error) {
    checkError = error;
    if (error.code === 'rejected') report.state = 'unsupported';
  }
  failures = 0;
  for (const entry of lastOnes(pending, item => item.id)) {
    if (entry.kind === 'session' && !captureOn) continue;
    if (blocked || report.stopped || outage() || done >= (max ?? 50)) {
      if (!checked.has(entry.id) || !store.get(entry.id)?.sync?.conflict) report.pending++;
      continue;
    }
    const sync = entry.sync ?? { state: 'pending' };
    if ((server.observationState || server.requiresStateCheck) && needsCheck(entry)) {
      const current = store.get(entry.id);
      if (!current || current.sync.conflict) continue;
      if (!checked.get(entry.id) || current.version !== entry.version) { report.pending++; continue; }
    }
    // Without the state of the entries nobody can tell whose text is there.
    if (!server.observationState && !server.requiresStateCheck && sync.state !== 'uncertain' && !sync.unsure && sync.remote_state === undefined && (sync.version >= 1 ? !written(sync) || sync.remote_tags : sync.last >= 1)) { report.pending++; continue; }
    done++;
    try {
      if (sync.state === 'uncertain') {
        // Only the very same event may be sent again; event_status tells whether it had arrived.
        const answer = await server.callTool('event_status', { event_id: sync.event.event_id, project_id: server.projectId });
        const arrived = Boolean(answer?.structuredContent?.receipt);
        const sent = { hash: sync.hash, validation: sync.validation, marks: sentMarks(entry), merged: sync.remote_tags };
        // The receipt may be the one of another computer that uploaded the same source: the ids are the same. Sending
        // the same event again changes nothing, and Kairos refuses it if its content is not this one.
        const result = await remember(sync.event);
        markSynced(store, entry, sync.event, sent);
        if (arrived) report.reconciled++;
        else if (statusOf(result) === 'duplicate') report.duplicates++; else report.sent++;
        continue;
      }
      const version = Number.isInteger(sync.version) ? sync.version + 1 : 1;
      // After a choice of the user, or a cut, nobody has read what is there in this pass.
      if (!readThere.has(entry.id) && sync.version >= 1 && (sync.remote_tags || sync.remote_state !== undefined) && (server.observationState || server.requiresStateCheck)) {
        const remote = await remoteOf(sync.item_id);
        if (remote?.state === 'live' && typeof remote.content === 'string') readThere.set(entry.id, remote);
        else if (!remote && sync.remote_state === undefined) { report.pending++; continue; }
      }
      const { event, key, merged } = eventOf(entry, { projectId: server.projectId, version, there: readThere.get(entry.id) });
      try {
        const duplicate = statusOf(await remember(event)) === 'duplicate';
        // It got there before with a text that is not known here: this one goes up as the next version.
        markSynced(store, entry, event, duplicate && sync.unsure ? { hash: null, validation: sync.validation ?? entry.validation_status, marks: { tags: [] }, merged: merged || sync.remote_tags } : { merged });
        if (duplicate) report.duplicates++; else report.sent++;
      } catch (error) {
        if (error.code === 'uncertain') {
          const updated = store.patch(entry.id, { sync: { state: 'uncertain', key, event, item_id: event.item_id, version: sync.version, event_id: sync.event_id, base: sync.base, checked: true, hash: entry.hash, validation: entry.validation_status, ...markNotes(store, entry, entry.hash, marksOf(entry), merged),
            ...(onlyScrubbed(entry) ? { scrubbed: sync.scrubbed } : {}), ...archivedOf(sync) } });
          if (!updated) recordDeletion(store, entry, { state: 'uncertain', event, version: sync.version, checked: true });
          report.uncertain++;
          if (error.toolError) setAside(error, entry.id);
          continue;
        }
        throw error;
      }
    } catch (error) {
      if (await sessionRefused(error)) { report.pending++; continue; }
      if (server.observationState && error.conflict && (!Number.isInteger(sync.version) || sync.state === 'uncertain' || sync.unsure)) {
        // Another computer, or another person, uploaded this source first with its own content. Version 0 is
        // none of ours, so the check below makes it a conflict for the user to resolve.
        const { event, key } = eventOf(entry, { projectId: server.projectId, version: 1 });
        store.patch(entry.id, { sync: { state: 'pending', key, item_id: event.item_id, version: sync.version ?? 0, hash: null, validation: entry.validation_status, ...archivedOf(sync) } });
        disputed.push(entry.id);
        continue;
      }
      if (error.code === 'rejected') {
        const cleaned = onlyScrubbed(entry);
        // It changed there after it was read: the next read decides.
        if (cleaned && error.conflict && server.observationState) { report.pending++; continue; }
        if (cleaned && !error.captureDisabled) {
          // Such as a validated one with a session that cannot validate. The user did nothing: doctor says that the text is still there.
          const { event, ...rest } = sync;
          store.patch(entry.id, { sync: { ...rest, state: 'synced', unsure: undefined, checked: undefined, scrubbed: undefined, hash: entry.hash, remote_secret: 'refused', server_code: error.serverCode ?? 'tool_error' } });
          continue;
        }
        const details = refusal(entry.id, error);
        if (blocked) { report.pending++; continue; }
        // After a cut, only the version is sure. It goes up as the next one, and Kairos refuses it if that is not the one it has.
        store.patch(entry.id, { sync: { ...sync, ...(sync.event ? { event: eventIds(sync.event), unsure: true, tags: [] } : {}),  // nor is it known which tags are there
          ...(wantsEvidence(details) ? { evidence: true } : {}), ...(entry.kind === 'session' && untrimmed(details) ? { trimmed: true } : {}), state: 'rejected', http_status: error.httpStatus ?? null, ...details } });
        continue;
      }
      if (!setAside(error, entry.id)) stop(error);
      report.pending++;
    }
  }
  // 3. Pull portal curation, including entries uploaded in this pass.
  if (!report.stopped && checkError && checkError.code !== 'rejected') stop(checkError);
  if (!report.stopped && !checkError && server.observationState && checked.size < stateMax) try {
    await reconcileState(store, server, { max: stateMax - checked.size, counts, checked, budget });
  } catch (error) {
    if (error.code === 'rejected') report.state = 'unsupported';
    else stop(error);
  }
  report.pending += disputed.filter(id => { const sync = store.get(id)?.sync; return sync && !sync.conflict && sync.state !== 'synced'; }).length;
  if (denied && !report.stopped && (report.pending || tombstoneStatus(store).pending)) stop(denied);
  if (failed && !report.stopped) stop(failed);
  const now = Date.now();
  // A 429 or 503 with Retry-After: no background pass before that time (the hooks respect it).
  const retryUntil = report.stopped?.retry_after ? new Date(now + report.stopped.retry_after * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  if (captureDisabled && !pendingEntries(store).length && !tombstoneStatus(store).pending) captureDisabled = null;
  if (later.size) {  // only the ones that still wait
    const waiting = new Set([...pendingEntries(store).map(entry => entry.id), ...readTombstones(store).map(({ item }) => item?.item_id)]);
    for (const id of later) if (!waiting.has(id)) later.delete(id);
  }
  writeSyncState(store, { ...readSyncState(store), capture_disabled: captureDisabled ?? undefined, set_aside: later.size ? [...later] : undefined,
    last_sync_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), last_report: report, retry_until: retryUntil });
  try { store.compactIfWasted(); } catch { /* busy: the next pass */ }
  return report;
}

// Puts rejected entries back to pending (after access to the project was restored).
export function retryRejected(store) {
  const seen = readChecks(store);
  let count = 0;
  for (const record of store.list({ includeSuperseded: true })) {
    const stored = store.get(record.id), entry = stored && { ...stored, ...mended(stored, Boolean(seen[stored.sync?.item_id])) };
    if (entry?.sync?.state === 'rejected') {
      const { event, http_status, server_code, reason, rejected_at, evidence, trimmed, ...sync } = entry.sync;
      // Without a version there is nothing in Kairos to compare with, only an upload that could arrive. With a known text
      // there, it goes up if something is new here since.
      const known = Number.isInteger(sync.version) && !sync.unsure && sync.remote_state === undefined;
      store.patch(entry.id, { sync: { ...sync, state: known ? 'synced' : 'pending', ...(Number.isInteger(sync.version) ? {} : { item_id: undefined }) } });
      count++;
    } else if (entry?.sync?.remote_secret === 'refused' && !entry.sync.remote_deleted && entry.sync.hash === entry.hash) {
      store.patch(entry.id, { sync: { ...entry.sync, hash: null, scrubbed: entry.hash, remote_secret: undefined } });
      count++;
    }
  }
  return count;
}

export function tombstoneStatus(store) {
  const lines = readTombstones(store);
  return { pending: lines.filter(({ item }) => item?.item_id).length, unreadable: lines.filter(({ item }) => item === undefined).length };
}

export function syncStatus(store, tombstones = tombstoneStatus(store)) {
  const entries = entriesOf(store);
  const conflicted = entries.filter(entry => entry.sync?.conflict).map(entry => entry.id), conflicts = conflicted.length;
  const checks = readChecks(store);
  const queue = pendingEntries(store, entries);
  const unknown = queue.filter(e => needsCheck(e) && checks[e.sync.item_id]?.unknown).length;
  const omitted = queue.filter(e => needsCheck(e) && checks[e.sync.item_id]?.omitted).length;
  const pending = queue.length - unknown + tombstones.pending;
  const state = readSyncState(store);
  const captureDisabled = pending ? state.capture_disabled : undefined;
  const rejected = entries.filter(entry => entry.sync?.state === 'rejected');
  let latest = null;
  for (const { sync } of rejected) {
    if (!latest || (sync.rejected_at ?? '') >= (latest.at ?? '')) {
      latest = { reason: sync.reason ?? sync.server_code ?? t('Unknown reason', 'Motivo desconocido'), server_code: sync.server_code ?? null, at: sync.rejected_at ?? null };
    }
  }
  return { pending, conflicts, conflict_ids: conflicted.slice(0, 5), remote_secrets: entries.filter(entry => entry.sync?.remote_secret && !entry.sync.remote_deleted).map(entry => entry.id), unknown, omitted, readRejected: Boolean(state.state_check_rejected),
    rejected: rejected.length, last_rejection: captureDisabled ?? latest, captureDisabled, latestRejected: latest,
    last_sync_at: state.last_sync_at ?? null, last_error: state.last_report?.stopped ?? null, retry_until: state.retry_until ?? null };
}

