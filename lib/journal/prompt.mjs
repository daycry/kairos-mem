// Turn capture (UserPromptSubmit), port of custom-agents journal-prompt.py
// (port-journal-spec.md, section 3; port-journal-design.md, section 2).
//
// The text of the turn never reaches the disk: it is redacted and clipped in memory, its
// decisions and pending items are extracted with lexical markers, and only
// {ts, id, decisiones, pendientes, transcript?, raiz?} is appended to the session log, which lives in
// the private state directory, never in the repository. The hook never writes stdout or
// stderr and always exits 0: in UserPromptSubmit stdout becomes context and exit 2 drops the prompt.
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync, writeSync,
  fstatSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';
import { REDACTED, redact, withoutOpenPem } from '../redact.mjs';
import { projectSettings } from '../settings.mjs';
import { localKey, openStore } from '../store.mjs';
import { isRealDir, journalDirs, sessionSource, sessionTree } from './paths.mjs';
import { capturedSessionIds } from './outbox.mjs';
import { acquire } from '../lockfile.mjs';

export const CAPTURE_MAX_CHARS = 4000;
export const REDACTION_MARGIN = 16 * 1024;
export const REDACTION_CAP = 1024 * 1024;
export const LOG_MAX_BYTES = 256 * 1024;
export const LOG_RETENTION_DAYS = 30;
export const MAX_ITEMS = 8;
export const ITEM_MAX_CHARS = 200;
export const RECORD_KEYS = ['ts', 'id', 'decisiones', 'pendientes', 'transcript', 'raiz'];
const DAY = 86400000;
const LOCK_TIMEOUT_MS = 3000;

export const safeSessionId = sid => String(sid).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
export const isoNow = (now = Date.now()) => new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');

const DECISION = /(?<!\w)(?:decid(?:o|imos|ido|ida)|decisi[oó]n|acord(?:amos|ado)|opt(?:amos|o) por|vamos a usar|usaremos|nos quedamos con|eleg(?:imos|ido)|elijo|descart(?:amos|ado)|se descarta|we decided|decided to|decision:|let'?s use|we'?ll (?:use|go with)|go(?:ing)? with|we chose)(?!\w)/iu;
const PENDING = /(?<!\w)(?:pendientes?|queda(?:n)? por|falta(?:n)? por|m[aá]s tarde|en otra sesi[oó]n|para (?:la )?pr[oó]xima|no (?:te )?olvides|no olvidar|recu[eé]rdame|todo:|dej(?:amos|a|ar) para|aparc(?:amos|ado)|pospon(?:emos|er|go)|pending|next session|don'?t forget|remind me|to-?do:)(?!\w)/iu;

// Redacts before clipping, over a growing window, so a secret that crosses the 4000-character
// cut is still whole when it is redacted (section 3.3).
export function capturableText(prompt) {
  const raw = String(prompt).trim();
  let length = CAPTURE_MAX_CHARS + REDACTION_MARGIN, window, text;
  for (;;) {
    window = raw.slice(0, length);
    text = redact(window);
    if (window.length === raw.length || text.length >= CAPTURE_MAX_CHARS + REDACTION_MARGIN) break;
    if (length >= REDACTION_CAP) { text = text.slice(0, Math.max(0, text.length - REDACTION_MARGIN)); break; }
    length = Math.min(length * 2, REDACTION_CAP);
  }
  text = withoutOpenPem(text);
  if (raw.length > window.length || text.length > CAPTURE_MAX_CHARS) text = text.slice(0, CAPTURE_MAX_CHARS).trimEnd() + ' …[recortado]';
  return text;
}

// Normalizes, drops empties, dedups case-insensitively keeping order, clips items and the list.
export function boundItems(items) {
  const seen = new Set(), out = [];
  for (const item of items) {
    const text = String(item).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const key = text.toLowerCase().replace(/[.!?;:, ]+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text.length > ITEM_MAX_CHARS ? text.slice(0, ITEM_MAX_CHARS - 1).trimEnd() + '…' : text);
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}

export function extract(text) {
  const decisions = [], pending = [];
  for (const piece of String(text).split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = piece.replace(/\s+/g, ' ').trim().replace(/^[-*•]\s+/, '');
    if (!sentence || sentence.startsWith('<')) continue;
    if (DECISION.test(sentence)) decisions.push(sentence);
    if (PENDING.test(sentence)) pending.push(sentence);
  }
  return { decisiones: boundItems(decisions), pendientes: boundItems(pending) };
}

export function turnRecord(prompt, { ts = isoNow(), transcript, tree } = {}) {
  const { decisiones, pendientes } = extract(capturableText(prompt));
  const record = { ts, id: randomBytes(8).toString('hex'), decisiones, pendientes };
  if (transcript) record.transcript = transcript;
  // Which working tree it is, as a hash: another clone with the same binding must not recover the
  // session with its own files and commits.
  if (tree) record.raiz = localKey(tree);
  return record;
}

// The transcript path is kept only when it is the session's own .jsonl under the Claude projects
// directory, or its own rollout under the Codex sessions; it is never opened (section 3.5).
export function safeTranscript(path, sessionId, env = process.env) {
  try {
    if (typeof path !== 'string' || path.length > 2000 || !isAbsolute(path) || !path.endsWith('.jsonl')) return null;
    const name = basename(path);
    const codex = name.startsWith('rollout-') && name.endsWith(`-${sessionId}.jsonl`);
    if (!codex && name !== `${sessionId}.jsonl`) return null;
    if (lstatSync(path).isSymbolicLink()) return null;
    const folder = realpathSync.native(codex ? join(env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')
      : join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'));
    const real = realpathSync.native(path);
    const inside = relative(folder, real);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null;
    return statSync(real).isFile() ? path : null;
  } catch { return null; }
}

// Once the idle window has elapsed, only unseen sessions or new turns after recovery qualify.
export function recoverableLog(previous, captured, mtimeMs) {
  if (captured) return false;
  if (!previous) return true;
  const journal = previous.data?.journal;
  return journal?.cierre === 'recuperado_sin_cierre' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(journal.log_hasta ?? '')
    && isoNow(mtimeMs) > journal.log_hasta;
}

export function purgeLogs(dirs, { store, keep = null, olderThanDays = null, now = Date.now() } = {}) {
  const dir = dirs.prompts;
  if (!isRealDir(dir)) return;
  let names;
  try { names = readdirSync(dir); } catch { return; }
  const limit = olderThanDays === null ? null : now - olderThanDays * DAY;
  let captured, queued;
  for (const name of names) {
    const match = /^(.*)\.log(\.lock|\.tmp-[a-f0-9]+)?$/.exec(name);
    if (!match || name === keep || name === keep + '.lock') continue;
    try {
      const file = join(dir, name);
      const info = lstatSync(file);
      if (!info.isFile() || (limit !== null && info.mtimeMs >= limit)) continue;
      if (limit !== null && !match[2]) {
        // Unknown logs can still be recovered. A new segment can also follow an older done envelope.
        queued ??= new Set([...capturedSessionIds(dirs.queue, ['outbox', 'processing'])].map(safeSessionId));
        const sid = match[1];
        if (queued.has(sid)) continue;
        captured ??= new Set([...capturedSessionIds(dirs.queue, ['done'])].map(safeSessionId));
        const source = sessionSource(sid);
        const previous = captured.has(sid) ? null : store?.findBySource(source.plugin, source.id);
        if (recoverableLog(previous, captured.has(sid), info.mtimeMs)) continue;
      }
      rmSync(file, { force: true });
    } catch { /* best effort */ }
  }
}

// Only prompt-driven retention is throttled. Replay and disabling the journal purge immediately.
function purgeOnCapture(dirs, store, keep) {
  const marker = join(dirs.base, 'last-purge');
  const due = () => {
    const info = lstatSync(marker, { throwIfNoEntry: false });
    return !info || (info.isFile() && Date.now() - info.mtimeMs >= 3600000);
  };
  let release;
  try {
    if (!due()) return;
    release = acquire(marker + '.lock', { timeoutMs: 0 });
    if (!release || !due()) return;
    // Replace the marker without writing through a link.
    rmSync(marker, { force: true });
    closeSync(openSync(marker, 'wx', 0o600));
    purgeLogs(dirs, { store, keep, olderThanDays: LOG_RETENTION_DAYS });
  } catch { /* retention is best effort */ }
  finally { release?.(); }
}

function appendLine(file, line) {
  // No O_NOFOLLOW on Windows: a link planted in place of the log is refused before opening.
  try { if (lstatSync(file).isSymbolicLink()) throw Object.assign(new Error('unsafe log'), { code: 'EUNSAFE' }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const fd = openSync(file, 'a', 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw Object.assign(new Error('unsafe log'), { code: 'EUNSAFE' });
    writeSync(fd, line);
  } finally { closeSync(fd); }
}

// Keeps the last half of an oversized log, from its first complete line, atomically. Any failure
// leaves the log as it was (section 3.7).
export function rotate(file) {
  let info;
  try { info = statSync(file); } catch { return; }
  if (info.size <= LOG_MAX_BYTES) return;
  const keep = LOG_MAX_BYTES / 2;
  const fd = openSync(file, 'r');
  let tail;
  try { tail = Buffer.alloc(keep); readSync(fd, tail, 0, keep, info.size - keep); } finally { closeSync(fd); }
  const newline = tail.indexOf(10);
  const content = newline >= 0 ? tail.subarray(newline + 1) : Buffer.alloc(0);
  const temporary = `${file}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    const out = openSync(temporary, 'wx', 0o600);
    try { writeSync(out, content); fsyncSync(out); } finally { closeSync(out); }
    renameSync(temporary, file);
  } catch { rmSync(temporary, { force: true }); }
}

// Captures one turn. Returns the log path, or null when nothing was written.
export function capturePrompt(payload, { root, env = process.env, now = Date.now } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.agent_id === 'string' && payload.agent_id.trim()) return null;  // a subagent (T-09)
  const sessionId = payload.session_id, prompt = payload.prompt;
  if (typeof sessionId !== 'string' || !sessionId.trim() || typeof prompt !== 'string' || !prompt.trim()) return null;
  if (prompt.toLowerCase().includes('<private>')) return null;  // the whole turn stays out
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd();
  try { if (!statSync(base).isDirectory()) return null; } catch { return null; }
  const settings = projectSettings(base);
  if (!settings.project_root) return null;
  let dirs;
  try { dirs = journalDirs(base, env); }
  catch { return null; }  // a broken binding: capturing into a guessed partition could mix projects; doctor reports it
  if (!isRealDir(dirs.prompts)) return null;  // never through a link out of the private state
  // Turning it off is not a pause, but a mistake in the settings is not turning it off.
  if (!settings.journal.on) { if (!settings.capture_problem) purgeLogs(dirs); return null; }
  let store;
  try { store = openStore(base, { env }); } catch { return null; }
  if (!settings.journal.turns) { purgeOnCapture(dirs, store); return null; }
  if (!isRealDir(dirs.prompts, { create: true })) return null;
  const name = `${safeSessionId(sessionId)}.log`;
  const file = join(dirs.prompts, name);
  const transcript = safeTranscript(payload.transcript_path, sessionId, env);
  const record = turnRecord(prompt, { ts: isoNow(now()), transcript, tree: sessionTree(typeof payload.cwd === 'string' ? payload.cwd : null, base, env) ?? settings.project_root });
  const line = JSON.stringify(Object.fromEntries(RECORD_KEYS.filter(key => key in record).map(key => [key, record[key]]))) + '\n';
  let release = null;
  try { release = acquire(`${file}.lock`, { timeoutMs: LOCK_TIMEOUT_MS, retryMs: 20 }); } catch { /* a damaged lock: write anyway */ }
  try { appendLine(file, line); rotate(file); }  // without the lock it still writes: degrade, never block
  finally { release?.(); }
  purgeOnCapture(dirs, store, name);
  return file;
}

// Reads the records of a session log: invalid lines are ignored (section 3.8).
export function readRecords(file) {
  let text;
  try { text = require_text(file); } catch { return []; }
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if (!data || typeof data !== 'object' || typeof data.id !== 'string' || !/^[0-9a-f]{1,64}$/.test(data.id)) continue;
    const list = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, MAX_ITEMS) : [];
    const record = { id: data.id, ts: typeof data.ts === 'string' ? data.ts : '', decisiones: list(data.decisiones), pendientes: list(data.pendientes) };
    if (typeof data.transcript === 'string') record.transcript = data.transcript;
    if (typeof data.raiz === 'string') record.raiz = data.raiz;
    records.push(record);
  }
  return records;
}

function require_text(file) {
  const fd = openSync(file, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 2 * LOG_MAX_BYTES) throw new Error('unsafe');
    const buffer = Buffer.alloc(info.size);
    readSync(fd, buffer, 0, info.size, 0);
    return buffer.toString('utf8');
  } finally { closeSync(fd); }
}

export { REDACTED };
