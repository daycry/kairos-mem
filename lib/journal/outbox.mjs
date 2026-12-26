// The journal queue, port of what the custom-agents journal uses from outbox.py
// (port-journal-spec.md, section 5). Four folders under the private state directory:
// outbox/ (pending), processing/ (claimed), done/ (materialized, with a manifest) and
// dead-letter/ (dropped, with its cause). At-least-once delivery, made safe by the store's
// idempotency by session_id. Folders 0700, files 0600 (the queue holds paths and session ids).
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync,
  utimesSync, writeFileSync, writeSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { acquire } from '../lockfile.mjs';
import { t } from '../lang.mjs';

export const FOLDERS = ['outbox', 'processing', 'done', 'dead-letter'];
export const PROCESSING_TTL_S = 600;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_S = 60;
export const BACKOFF_MAX_S = 3600;
export const CLAIMING_TTL_S = 30;
export const TMP_ORPHAN_S = 600;
const KEY = /^[A-Za-z0-9._-]{1,64}$/;
const DEGRADED_DURABILITY = '.durabilidad-degradada';
const DEGRADED_CLAIM = '.reclamacion-degradada';
const RECOVERED_CLAIMING = '.claiming-recuperados';

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isEnvelope = name => name.endsWith('.json') && !name.startsWith('.tmp-') && !name.endsWith('.manifest.json') && !name.endsWith('.causa.json');
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const list = dir => { try { return readdirSync(dir); } catch { return []; } };
const isPlainFile = path => { try { const info = lstatSync(path); return info.isFile() && info.nlink === 1; } catch { return false; } };

// A folder of the queue must be a real directory, never a link or a junction.
function ensureDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error(`unsafe queue folder ${path}`), { code: 'EUNSAFE' });
}

export function init(dir) {
  ensureDir(dir);
  for (const folder of FOLDERS) ensureDir(join(dir, folder));
  return dir;
}

function writeFileDurable(dir, path, content) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeSync(fd, content);
    try { fsyncSync(fd); } catch { try { writeFileSync(join(dir, DEGRADED_DURABILITY), ''); } catch { /* best effort */ } }
  } finally { closeSync(fd); }
}

// True when the key is already anywhere in the queue.
export function exists(dir, key) {
  const name = `${key}.json`;
  return FOLDERS.some(folder => isPlainFile(join(dir, folder, name))) || isPlainFile(join(dir, 'processing', `${name}.claiming`));
}

// Publishes `payload` as outbox/<key>.json unless the key is already anywhere in the queue
// (CA-03): returns the existing path then. A second producer never overwrites the first: the
// temporary file is linked to its final name, which fails if the name exists.
export function write(dir, key, payload) {
  if (!KEY.test(key)) throw new TypeError(`invalid queue key ${key}`);
  init(dir);
  const name = `${key}.json`;
  for (const folder of FOLDERS) { const existing = join(dir, folder, name); if (isPlainFile(existing)) return existing; }
  if (isPlainFile(join(dir, 'processing', `${name}.claiming`))) return join(dir, 'processing', `${name}.claiming`);
  const target = join(dir, 'outbox', name);
  const temporary = join(dir, 'outbox', `.tmp-${randomBytes(6).toString('hex')}`);
  writeFileDurable(dir, temporary, JSON.stringify(payload, null, 2));
  try { linkSync(temporary, target); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { rmSync(temporary, { force: true }); }
  return target;
}

const attemptsFile = (dir, folder, name) => join(dir, folder, `${name}.intentos`);
function readAttempts(dir, folder, name) {
  const data = readJSON(attemptsFile(dir, folder, name));
  return { intentos: Number.isInteger(data?.intentos) && data.intentos >= 0 ? data.intentos : 0, no_antes_de: Number(data?.no_antes_de) };
}

function backoffUntil(value, now) {
  // A value that is not a finite number, or more than BACKOFF_MAX_S away, counts as no backoff.
  if (!Number.isFinite(value) || value - now / 1000 > BACKOFF_MAX_S) return 0;
  return value;
}

function moveSidecars(dir, from, to, name, suffixes = ['.intentos', '.claimed_at']) {
  for (const suffix of suffixes) {
    try { renameSync(join(dir, from, name + suffix), join(dir, to, name + suffix)); } catch { /* none */ }
  }
}

function sweepProcessing(dir, errors, now) {
  for (const name of list(join(dir, 'processing'))) {
    const path = join(dir, 'processing', name);
    try {
      if (name.endsWith('.claiming')) {
        if (now - statSync(path).mtimeMs > CLAIMING_TTL_S * 1000) {
          renameSync(path, join(dir, 'outbox', name.slice(0, -'.claiming'.length)));
          writeFileSync(join(dir, RECOVERED_CLAIMING), '');
        }
        continue;
      }
      if (!isEnvelope(name)) continue;
      const claimedAt = readJSON(join(dir, 'processing', `${name}.claimed_at`))?.at ?? statSync(path).mtimeMs;
      if (now - claimedAt <= PROCESSING_TTL_S * 1000) continue;
      const attempts = readAttempts(dir, 'processing', name).intentos + 1;
      if (attempts >= MAX_ATTEMPTS) { deadLetter({ dir, key: name.slice(0, -5), name, path }, t('no retries left', 'reintentos agotados'), attempts); continue; }
      writeFileSync(attemptsFile(dir, 'processing', name), JSON.stringify({ intentos: attempts, no_antes_de: 0 }), { mode: 0o600 });
      renameSync(path, join(dir, 'outbox', name));
      moveSidecars(dir, 'processing', 'outbox', name, ['.intentos']);
      rmSync(join(dir, 'processing', `${name}.claimed_at`), { force: true });
    } catch (error) { errors.push({ event_id: null, causa: `${t('sweep of processing', 'barrido de processing')}: ${error.code ?? error.message}` }); }
  }
}

// Claims the oldest ready envelope. Returns {dir, key, name, path, payload} or null.
export function claim(dir, errors = [], { now = Date.now() } = {}) {
  init(dir);
  const release = acquire(join(dir, '.claim.lock'), { timeoutMs: 0 });
  if (!release) return null;
  try {
    sweepProcessing(dir, errors, now);
    const candidates = list(join(dir, 'outbox')).filter(isEnvelope).map(name => {
      const path = join(dir, 'outbox', name);
      try { const info = lstatSync(path); return info.isFile() && info.nlink === 1 ? { name, path, mtime: info.mtimeMs, size: info.size } : null; }
      catch { return null; }
    }).filter(Boolean).sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
    for (const candidate of candidates) {
      if (backoffUntil(readAttempts(dir, 'outbox', candidate.name).no_antes_de, now) * 1000 > now) continue;
      if (candidate.size === 0 && now - candidate.mtime <= CLAIMING_TTL_S * 1000) continue;
      const claiming = join(dir, 'processing', `${candidate.name}.claiming`);
      renameSync(candidate.path, claiming);
      try { utimesSync(claiming, new Date(now), new Date(now)); }
      catch {
        renameSync(claiming, candidate.path);
        try { writeFileSync(join(dir, DEGRADED_CLAIM), ''); } catch { /* best effort */ }
        continue;
      }
      const path = join(dir, 'processing', candidate.name);
      renameSync(claiming, path);
      writeFileSync(join(dir, 'processing', `${candidate.name}.claimed_at`), JSON.stringify({ at: now }), { mode: 0o600 });
      moveSidecars(dir, 'outbox', 'processing', candidate.name, ['.intentos']);
      return { dir, key: candidate.name.slice(0, -5), name: candidate.name, path, payload: readJSON(path) };
    }
    return null;
  } finally { release(); }
}

// Writes the manifest first: if that fails the item stays in processing/ and is retried.
export function complete(item, manifest, { now = Date.now() } = {}) {
  const content = readFileSync(item.path);
  const record = { ...manifest, hash: createHash('sha256').update(content).digest('hex'), completado_en: iso(now) };
  writeFileSync(join(item.dir, 'done', `${item.name}.manifest.json`), JSON.stringify(record, null, 2), { mode: 0o600 });
  renameSync(item.path, join(item.dir, 'done', item.name));
  for (const suffix of ['.intentos', '.claimed_at']) rmSync(join(item.dir, 'processing', item.name + suffix), { force: true });
}

export function deadLetter(item, cause, attempts, { now = Date.now() } = {}) {
  const tries = attempts ?? readAttempts(item.dir, 'processing', item.name).intentos + 1;
  renameSync(item.path, join(item.dir, 'dead-letter', item.name));
  writeFileSync(join(item.dir, 'dead-letter', `${item.name}.causa.json`), JSON.stringify({ causa: cause, intentos: tries, en: iso(now) }, null, 2), { mode: 0o600 });
  for (const suffix of ['.intentos', '.claimed_at']) rmSync(join(item.dir, 'processing', item.name + suffix), { force: true });
}

// Back to outbox/ with an exponential-ish backoff, or to dead-letter/ after MAX_ATTEMPTS.
export function requeueOrDeadLetter(item, cause, { now = Date.now() } = {}) {
  try {
    const attempts = readAttempts(item.dir, 'processing', item.name).intentos + 1;
    if (attempts >= MAX_ATTEMPTS) { deadLetter(item, `${cause} (${t('no retries left', 'reintentos agotados')})`, attempts, { now }); return 'dead_letter'; }
    const until = Math.min(now / 1000 + BACKOFF_S * attempts, now / 1000 + BACKOFF_MAX_S);
    writeFileSync(attemptsFile(item.dir, 'processing', item.name), JSON.stringify({ intentos: attempts, no_antes_de: until }), { mode: 0o600 });
    renameSync(item.path, join(item.dir, 'outbox', item.name));
    moveSidecars(item.dir, 'processing', 'outbox', item.name, ['.intentos']);
    rmSync(join(item.dir, 'processing', `${item.name}.claimed_at`), { force: true });
    return 'reencolado';
  } catch { return 'error'; }
}

export function inBackoff(dir, { now = Date.now() } = {}) {
  let count = 0, next = null;
  for (const name of list(join(dir, 'outbox')).filter(isEnvelope)) {
    const until = backoffUntil(readAttempts(dir, 'outbox', name).no_antes_de, now);
    if (until * 1000 > now) { count++; if (next === null || until < next) next = until; }
  }
  return { count, next: next === null ? null : iso(next * 1000) };
}

export function retryDeadLetter(dir) {
  let moved = 0;
  for (const name of list(join(dir, 'dead-letter')).filter(isEnvelope)) {
    try {
      renameSync(join(dir, 'dead-letter', name), join(dir, 'outbox', name));
      for (const suffix of ['.causa.json', '.intentos']) rmSync(join(dir, 'dead-letter', name + suffix), { force: true });
      rmSync(attemptsFile(dir, 'outbox', name), { force: true });
      moved++;
    } catch { /* leave it */ }
  }
  return moved;
}

export function retryNow(dir, { now = Date.now() } = {}) {
  let released = 0;
  for (const name of list(join(dir, 'outbox')).filter(isEnvelope)) {
    const attempts = readAttempts(dir, 'outbox', name);
    if (backoffUntil(attempts.no_antes_de, now) * 1000 > now) released++;
    if (attempts.no_antes_de) writeFileSync(attemptsFile(dir, 'outbox', name), JSON.stringify({ intentos: attempts.intentos, no_antes_de: 0 }), { mode: 0o600 });
  }
  return released;
}

export function state(dir, { now = Date.now() } = {}) {
  const count = folder => list(join(dir, folder)).filter(isEnvelope).length;
  const flag = name => { try { statSync(join(dir, name)); return true; } catch { return false; } };
  return { outbox: count('outbox'), processing: count('processing'), done: count('done'), 'dead-letter': count('dead-letter'),
    durabilidad: flag(DEGRADED_DURABILITY) ? 'degradada' : 'ok', permisos: 'ok', reclamacion: flag(DEGRADED_CLAIM) ? 'degradada' : 'ok',
    en_backoff: inBackoff(dir, { now }).count, recuperados_claiming: flag(RECOVERED_CLAIMING) ? 1 : 0 };
}

// Removes done/ envelopes (and their sidecars) completed more than `days` ago. Never dead-letter/.
export function purgeDone(dir, days = 30, { now = Date.now() } = {}) {
  const limit = now - days * 86400000;
  for (const name of list(join(dir, 'done'))) {
    if (!name.endsWith('.manifest.json')) continue;
    const completed = Date.parse(readJSON(join(dir, 'done', name))?.completado_en ?? '');
    if (!Number.isFinite(completed) || completed >= limit) continue;
    const envelope = name.slice(0, -'.manifest.json'.length);
    rmSync(join(dir, 'done', envelope), { force: true });
    rmSync(join(dir, 'done', name), { force: true });
  }
}

export function cleanOrphanTemps(dir, { now = Date.now() } = {}) {
  for (const folder of ['outbox', 'processing']) {
    for (const name of list(join(dir, folder))) {
      if (!name.startsWith('.tmp-')) continue;
      try { if (now - statSync(join(dir, folder, name)).mtimeMs > TMP_ORPHAN_S * 1000) rmSync(join(dir, folder, name), { force: true }); } catch { /* gone */ }
    }
  }
}

export function purge(dir, confirm) {
  if (!confirm) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

// The session ids of every envelope in outbox/, processing/ and done/ (recover's index).
// The closes a hook could not publish in time (journal/<partition>/pending/).
export function pendingSessionIds(dir) {
  return new Set(list(dir).filter(name => /^[0-9a-f]{16}\.json$/.test(name)).map(name => readJSON(join(dir, name))?.session_id).filter(sid => typeof sid === 'string'));
}

// The manifest of a session discarded without an envelope (recovered from its log): `status` shows it.
const discardFile = (dir, sessionId) => join(dir, 'done', `${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}.json.manifest.json`);
export const clearDiscard = (dir, sessionId) => rmSync(discardFile(dir, sessionId), { force: true });
export function recordDiscard(dir, sessionId, manifest, { now = Date.now() } = {}) {
  mkdirSync(join(dir, 'done'), { recursive: true, mode: 0o700 });
  writeFileSync(discardFile(dir, sessionId), JSON.stringify({ ...manifest, session_id: sessionId, completado_en: iso(now) }, null, 2), { mode: 0o600 });
}

export function capturedSessionIds(dir, folders = ['outbox', 'processing', 'done']) {
  const ids = new Set();
  for (const folder of folders) {
    for (const name of list(join(dir, folder)).filter(isEnvelope)) {
      const sid = readJSON(join(dir, folder, name))?.session_id;
      if (typeof sid === 'string') ids.add(sid);
    }
  }
  return ids;
}
