// SessionEnd capture, port of custom-agents journal-capture.py (port-journal-spec.md, section 4).
// It only writes an envelope to the queue: no transcript, no git, no AI, no network. The
// materialization runs later (replay, at SessionStart). The intention is written first as a
// write-ahead pending file, because the launcher kills the hook long before its timeout.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectSettings } from '../settings.mjs';
import { isRealDir, journalDirs } from './paths.mjs';
import { isoNow, safeSessionId } from './prompt.mjs';
import * as outbox from './outbox.mjs';
import { recordTrace } from './trace.mjs';
import { t } from '../lang.mjs';

export const SCHEMA_VERSION = 1;
export const PROCESS_BUDGET_MS = 350;  // measured from process start: a cold child must fit in ~800 ms
export const PAYLOAD_MAX_CHARS = 64 * 1024;
const STR_MAX = 2000;

export const normalizeReason = value => {
  const reason = String(value || 'manual').toLowerCase().replace(/[^a-z_]+/g, '_').slice(0, 40);
  return reason || 'other';
};

// One read of the session log gives both the content hash and the sequence, so they always
// describe the same snapshot even if another capture appends in between.
export function logSnapshot(file) {
  let bytes = Buffer.alloc(0);
  try { bytes = readFileSync(file); } catch { /* no turns */ }
  const newlines = bytes.reduce((count, byte) => count + (byte === 10), 0);
  const sequence = newlines + (bytes.length && bytes[bytes.length - 1] !== 10 ? 1 : 0);
  return { hash: createHash('sha256').update(bytes).digest('hex'), sequence };
}

// event_id hashes the log content, not the sequence: a log that rotated could repeat a sequence
// already in done/ (spec 4.3). The same close with no new turns gives the same id.
export const eventId = (sessionId, reason, logHash) =>
  createHash('sha256').update(`${sessionId}|${reason}|${SCHEMA_VERSION}|${logHash}`).digest('hex').slice(0, 16);

function pluginVersion() {
  try { return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

// Saves the envelope as pending/<event_id>.json with an exclusive create and no fsync (fsync is
// what stalls). An existing pending file counts only if it is ours: same event and session.
export function savePending(dir, envelope) {
  if (!isRealDir(dir, { create: true })) return null;
  const file = join(dir, `${envelope.event_id}.json`);
  let fd;
  try { fd = openSync(file, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST' && !(error.code === 'EPERM' || error.code === 'EACCES')) throw error;
    try {
      if (!statSync(file).isFile()) return null;
      const existing = JSON.parse(readFileSync(file, 'utf8'));
      return existing?.event_id === envelope.event_id && existing.session_id === envelope.session_id ? file : null;
    } catch { return null; }
  }
  try { writeSync(fd, JSON.stringify(envelope)); }
  catch (error) { closeSync(fd); fd = null; rmSync(file, { force: true }); throw error; }
  finally { if (fd !== null) closeSync(fd); }
  return file;
}

// Builds and publishes the envelope. Returns {event_id, published, pending} or null when there
// is nothing to capture. `stderr` receives the only two messages this step may print.
export function captureEnd(payload, { root, env = process.env, runtime = null, stderr = null, now = Date.now,
  elapsed = () => performance.now() } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id.trim().slice(0, 200) : '';
  if (!sessionId) return null;
  if (typeof payload.agent_id === 'string' && payload.agent_id.trim()) return null;  // subagent
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd();
  try { if (!statSync(base).isDirectory()) return null; } catch { return null; }
  const settings = projectSettings(base);
  if (!settings.project_root) return null;
  // A broken binding captures nothing, so it leaves no trace: another plugin must keep that session.
  let dirs = null;
  if (settings.journal.on) try { dirs = journalDirs(base, env); } catch { return null; }
  // Again at the close (the session may have started before the plugin was enabled), and first:
  // the launcher may kill the hook in the middle of what follows.
  recordTrace(sessionId, { env, captureOn: settings.journal.on, now: now() });
  if (!settings.journal.on) return null;
  const reason = normalizeReason(payload.reason);
  const snapshot = logSnapshot(join(dirs.prompts, `${safeSessionId(sessionId)}.log`));
  const envelope = {
    schema_version: SCHEMA_VERSION,
    event_id: eventId(sessionId, reason, snapshot.hash),
    session_id: sessionId,
    hook_event_name: typeof payload.hook_event_name === 'string' && payload.hook_event_name ? payload.hook_event_name.slice(0, 64) : 'SessionEnd',
    reason,
    cwd: String(payload.cwd ?? base).slice(0, STR_MAX),
    transcript_path: typeof payload.transcript_path === 'string' ? payload.transcript_path.slice(0, STR_MAX) : '',
    captured_at: isoNow(now()),
    plugin_version: pluginVersion(),
    sequence: snapshot.sequence,
  };
  if (runtime) envelope.runtime = runtime;
  let pending = null;
  try { pending = savePending(dirs.pending, envelope); } catch { pending = null; }
  // Out of budget already: the pending file is enough, replay publishes it at the next start.
  if (pending && elapsed() > PROCESS_BUDGET_MS) return { event_id: envelope.event_id, published: false, pending: true };
  try {
    outbox.write(dirs.queue, envelope.event_id, envelope);
    if (pending) rmSync(pending, { force: true });
    return { event_id: envelope.event_id, published: true, pending: false };
  } catch {
    stderr?.write(pending
      ? t('journal: the capture could not be published on close; it waits for the next start\n', 'journal: la captura no se pudo publicar al cerrar; queda pendiente para el próximo arranque\n')
      : t('journal: capture skipped, its storage is unsafe or not available\n', 'journal: captura omitida por almacenamiento inseguro o no disponible\n'));
    return { event_id: envelope.event_id, published: false, pending: Boolean(pending) };
  }
}
