// How often each memory is given, named in an answer and opened: only ids, days and counts, in
// `usage.json` of the store. Nothing of what was asked or answered, and of a session only a hash,
// until the next day. What was given and named goes up to a Kairos that takes it (its
// POST /v1/projects/{id}/usage); what is opened here does not: Kairos counts what is opened there.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, openStore } from '../store.mjs';
import { acquire, retryBusy } from '../lockfile.mjs';
import { ContractError } from '../errors.mjs';
import { projectSettings } from '../settings.mjs';
import { traceName } from '../journal/trace.mjs';
import { PRIVATE } from '../journal/texts.mjs';
import { TEAM_ID, teamList } from './team.mjs';

export const USAGE_DAYS = 30;         // what Kairos takes, and what doctor counts
export const BATCH_ITEMS = 200;
export const BATCH_COUNT = 100;       // of one memory, one day, in one batch
const BATCHES = 5;                    // in one pass
const CITED = 50;                     // of one answer
// The id of an entry of here, or the one in Kairos of a memory of the team.
const ID = /(?<![0-9A-Za-z_])(?:km_[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9A-Za-z_])/g;
const ONE_ID = new RegExp(`^${ID.source}$`);
const DAY = 86400000;
const [INJECTED, CITED_AT, OPENED, INJECTED_UP, CITED_UP] = [0, 1, 2, 3, 4];

const file = store => join(store.dir, 'usage.json');
const dayOf = time => new Date(time).toISOString().slice(0, 10);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;

// { days: { day: { id: [given, named, opened, given that went up, named that went up] } },
//   sessions: { hash: { day, injected: [id], cited: [id] } }, batch: { event_id, items: [{ id, item_id, day, injected, cited }] } | null,
//   asked, refused, retry_until, dropped }
function read(store, now) {
  let text = '', data = {};
  // Only a file that is not there is empty: one that cannot be read now is an error, or it would be written over.
  try { text = retryBusy(() => readFileSync(file(store), 'utf8'), 300); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { data = object(JSON.parse(text)); } catch { /* damaged: it starts again */ }
  const from = dayOf(now - USAGE_DAYS * DAY), to = dayOf(now + DAY), days = {};
  for (const [day, items] of Object.entries(object(data.days))) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < from || day > to) continue;
    days[day] = Object.fromEntries(Object.entries(object(items)).filter(([id, record]) => ONE_ID.test(id) && Array.isArray(record)).map(([id, record]) => [id, [0, 1, 2, 3, 4].map(at => count(record[at]))]));
  }
  const sessions = Object.fromEntries(Object.entries(object(data.sessions)).filter(([name, seen]) => /^[0-9a-f]+$/.test(name) && seen?.day === dayOf(now) && Array.isArray(seen.injected) && Array.isArray(seen.cited)));
  const items = Array.isArray(data.batch?.items) && typeof data.batch.event_id === 'string' ? data.batch.items.filter(item => item?.day >= from && ONE_ID.test(item.id)) : [];
  return { ...data, days, sessions, batch: items.length ? { event_id: data.batch.event_id, items } : null };
}

// Null when another process has it: a count is never worth making a session wait.
function change(store, action, { now = Date.now(), timeoutMs = 500 } = {}) {
  const release = acquire(join(store.dir, 'usage.lock'), { timeoutMs });
  if (!release) return null;
  try {
    const data = read(store, now), result = action(data);
    if (result !== false) atomicWrite(file(store), JSON.stringify(data) + '\n', release.owns);
    return result;
  } finally { release(); }
}

const recordOf = (data, day, id) => (data.days[day] ??= {})[id] ??= [0, 0, 0, 0, 0];

// Once for each session, memory and day: the context comes again after a compaction, and in OpenCode in each request.
function note(store, sessionId, kind, ids, now) {
  if (!ids.length || !existsSync(store.dir)) return;
  try {
    change(store, data => {
      const day = dayOf(now), seen = data.sessions[traceName(sessionId || 'none')] ??= { day, injected: [], cited: [] };
      const fresh = ids.filter(id => !seen[kind].includes(id));
      if (!fresh.length) return false;
      seen[kind].push(...fresh);
      for (const id of fresh) recordOf(data, day, id)[kind === 'cited' ? CITED_AT : INJECTED]++;
    }, { now });
  } catch { /* the memory works without the counts */ }
}
export const noteInjected = (store, sessionId, ids, { now = Date.now() } = {}) => note(store, sessionId, 'injected', ids, now);

// `memory show`: once a day for each memory, as Kairos counts what is opened there.
export function noteOpened(store, id, { now = Date.now() } = {}) {
  try {
    change(store, data => {
      const record = recordOf(data, dayOf(now), id);
      if (record[OPENED]) return false;
      record[OPENED] = 1;
    }, { now });
  } catch { /* the same */ }
}

// The memories that the last answer of the agent names by their id. The answer itself is not kept.
export function noteCited(payload, { root, env = process.env, now = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object' || (typeof payload.agent_id === 'string' && payload.agent_id.trim())) return;
  const { session_id: sessionId, last_assistant_message: message } = payload;
  if (typeof sessionId !== 'string' || !sessionId.trim() || typeof message !== 'string' || PRIVATE.test(message)) return;
  const ids = [...new Set(message.match(ID))];
  if (!ids.length) return;
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd(), settings = projectSettings(base);
  if (!settings.project_root || !settings.journal.on) return;
  const store = openStore(base, { env }), known = store.index(), team = new Set(teamList(store).items.map(item => item.id));
  note(store, sessionId, 'cited', ids.filter(id => known.has(id) || team.has(id)).slice(0, CITED), now);
}

// ------------------------------------------------------------------ forget and join

const drop = (data, ids) => {
  let found = false;
  const without = list => list.filter(id => !ids.has(id) || !(found = true));
  for (const items of Object.values(data.days)) for (const id of Object.keys(items)) if (ids.has(id)) { delete items[id]; found = true; }
  for (const seen of Object.values(data.sessions)) { seen.injected = without(seen.injected); seen.cited = without(seen.cited); }
  if (data.batch) {
    // With the same event_id: if the batch had arrived, Kairos does not count it again.
    const items = data.batch.items.filter(item => !ids.has(item.id));
    if (items.length !== data.batch.items.length) found = true;
    data.batch = items.length ? { ...data.batch, items } : null;
  }
  return found;
};
// It says so when it cannot, unlike the counts of a session.
function mustChange(store, action, options) {
  let done = null, why = 'another process has them';
  try { done = change(store, action, { timeoutMs: 5000, ...options }); } catch (error) { why = error.message; }
  if (done === null) throw new ContractError('transient', `the counts of use of the memory in ${file(store)} cannot be changed now (${why}); try again`);
}
export function forgetUsage(store, id) {
  if (existsSync(file(store))) mustChange(store, data => drop(data, new Set([id])) && undefined);
}

// Of a store that joins another one. It can be repeated after a cut, so the higher count stays, not the sum.
export function joinUsage(from, to, { now = Date.now() } = {}) {
  if (!existsSync(file(from))) return;
  to.ensure();
  mustChange(to, data => {
    const other = read(from, now);
    for (const [name, theirs] of Object.entries(other.sessions)) {
      const ours = data.sessions[name] ??= { day: theirs.day, injected: [], cited: [] };
      for (const kind of ['injected', 'cited']) ours[kind] = [...new Set([...ours[kind], ...theirs[kind]])];
    }
    for (const [day, items] of Object.entries(other.days)) for (const [id, theirs] of Object.entries(items)) {
      const ours = recordOf(data, day, id);
      for (const at of [INJECTED, CITED_AT, OPENED]) ours[at] = Math.max(ours[at], theirs[at]);
    }
  }, { now });
}

// ------------------------------------------------------------------ doctor

// `rate`: named of given, as Kairos counts it. Named is a minimum: an answer can use a memory and not name it.
export function usageSummary(store, { now = Date.now() } = {}) {
  if (!existsSync(file(store))) return null;
  const data = read(store, now), known = store.index(), total = [0, 0, 0];
  const before = dayOf(now - USAGE_DAYS * DAY);  // 30 days with today, as Kairos: that day still goes up, but is the 31st
  for (const [day, items] of Object.entries(data.days)) if (day > before) for (const [id, record] of Object.entries(items)) if (known.has(id) || TEAM_ID.test(id)) for (const at of [INJECTED, CITED_AT, OPENED]) total[at] += record[at];
  const [injected, cited, opened] = total;
  return { days: USAGE_DAYS, injected, cited, opened, rate: injected ? Math.min(1, cited / injected) : null, ...(count(data.dropped) ? { dropped_batches: data.dropped } : {}) };
}

// ------------------------------------------------------------------ upload

const uploaded = entry => entry?.sync?.version >= 1 && !entry.sync.remote_deleted && typeof entry.sync.item_id === 'string'
  && entry.sync.item_id.length >= 1 && entry.sync.item_id.length <= 200 ? entry.sync.item_id : null;

// The next batch, already in the file before it goes out: after a cut, the same one is sent again.
function nextBatch(store, now) {
  let batch = null;
  store.index();  // if it has to be rebuilt, not with the lock of the counts taken
  change(store, data => {
    const ids = new Set([...Object.values(data.days).flatMap(Object.keys), ...(data.batch?.items ?? []).map(item => item.id)]);
    const index = store.index(), readOne = store.reader();
    const entries = new Map([...ids].map(id => [id, index.has(id) ? readOne(index.get(id)) : null]));
    const changed = drop(data, new Set([...ids].filter(id => !index.has(id) && !TEAM_ID.test(id))));
    if (data.batch) { batch = data.batch; return changed ? undefined : false; }
    const items = [], taken = new Set();
    for (const [day, records] of Object.entries(data.days)) for (const [id, record] of Object.entries(records)) {
      const itemId = TEAM_ID.test(id) ? id : uploaded(entries.get(id)), key = `${itemId}\n${day}`;
      const injected = Math.min(BATCH_COUNT, record[INJECTED] - record[INJECTED_UP]), cited = Math.min(BATCH_COUNT, record[CITED_AT] - record[CITED_UP]);
      if (items.length >= BATCH_ITEMS || !itemId || taken.has(key) || (injected <= 0 && cited <= 0)) continue;
      taken.add(key);
      items.push({ id, item_id: itemId, day, injected: Math.max(0, injected), cited: Math.max(0, cited) });
      record[INJECTED_UP] += Math.max(0, injected);
      record[CITED_UP] += Math.max(0, cited);
    }
    if (!items.length) return changed ? undefined : false;
    batch = data.batch = { event_id: randomUUID(), items };
  }, { now, timeoutMs: 5000 });
  return batch;
}
const waiting = (store, now) => {
  const data = read(store, now);
  return Boolean(data.batch) || Object.values(data.days).some(items => Object.values(items).some(record => record[INJECTED] > record[INJECTED_UP] || record[CITED_AT] > record[CITED_UP]));
};

// After the entries, in the same pass. It never fails nor stops the sync, and keeps what it could not send.
export async function uploadUsage(store, server, { now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const at = now();
  if (!server?.takesUsage || !existsSync(file(store)) || !waiting(store, at)) return;
  const set = changes => change(store, data => { Object.assign(data, changes); }, { now: now(), timeoutMs: 5000 });
  const state = read(store, at);
  const wait = Date.parse(state.retry_until) - at;
  if (wait > 0 && wait <= DAY) return;  // more than a day is a clock that was wrong
  // What Kairos takes is known from the login. It may have been updated since: asked again once a day, at most.
  let support = server.takesUsage();
  if (!support.takes || support.checked_at === state.refused) {
    if (state.asked === dayOf(at)) return;
    set({ asked: dayOf(at) });
    support = await server.takesUsage.ask();
    if (!support.takes) return;
  }
  for (let sent = 0, busy = 0; sent < BATCHES;) {
    const batch = nextBatch(store, now());  // read again for each attempt: `forget` can take a memory out of it
    if (!batch) return;
    try {
      await server.sendUsage({ event_id: batch.event_id, items: batch.items.map(({ item_id, day, injected, cited }) => ({ item_id, day, injected, cited })) });
    } catch (error) {
      const seconds = error.retryAfter ?? 1;
      // Kairos is writing one of those memories: the same batch, in a moment.
      if (error.httpStatus === 503 && error.serverCode === 'store_busy' && busy < 2 && seconds <= 2) { busy++; await pause(seconds * 1000); continue; }
      if ([403, 404, 405].includes(error.httpStatus)) set({ refused: support.checked_at });
      else if ([413, 422].includes(error.httpStatus)) set({ batch: null, dropped: count(state.dropped) + 1 });  // it would refuse it always
      else if (error.retryAfter) set({ retry_until: new Date(now() + Math.min(error.retryAfter * 1000, DAY)).toISOString() });
      return;
    }
    busy = 0; sent++;
    set({ batch: null, retry_until: undefined, refused: undefined });
  }
}
