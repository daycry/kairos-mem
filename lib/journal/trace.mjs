// Did kairos-mem's hooks run in this session? (CLI contract v1, `status --session-id`). Another
// plugin that also keeps a journal asks this before writing its own entry, so it must rest on
// facts, not on configuration, and «no» must mean that it is known: whatever could make it wrong
// restarts the record instead, and the answer is «unknown».
//
// Every session start and close leaves an empty file named after the hash of the session id. They
// live in one folder per user, not per project: the ids are unique, and a session does not change
// folder when its project gets a binding. They outlive the 30 days of the capture logs and of done/,
// and also cover a session that left no entry because the filter discarded it or the user forgot it.
import { closeSync, lstatSync, openSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { stateHome } from '../paths.mjs';
import { isRealDir, journalDirs, sessionSource } from './paths.mjs';
import { capturedSessionIds, pendingSessionIds } from './outbox.mjs';
import { safeSessionId } from './prompt.mjs';

const DAY = 86400000;
export const TRACE_RETENTION_DAYS = 45;
const SINCE = 'since';  // its mtime is the moment from which a missing trace means «it did not run»
const TRACE = /^[0-9a-f]{32}(\.off|\.context)?$/;
const TWICE_MS = 3000;

export const tracesDir = (env = process.env) => join(stateHome(env), 'sessions');
export const traceName = sessionId => createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
const mtime = file => { const info = lstatSync(file, { throwIfNoEntry: false }); return info?.isFile() ? info.mtimeMs : null; };
const setTime = (file, at) => utimesSync(file, at / 1000, at / 1000);

// Creates the file or renews its date. An exclusive create never follows a link.
function touch(file, now) {
  if (mtime(file) === null) {
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST' || mtime(file) === null) throw error; }  // another process has just made it
  }
  setTime(file, now);
}

// Best effort: a hook never fails because of it. `captureOn` false leaves another mark: the hooks
// ran but the user wants nothing kept, which is neither «captured» nor «did not run».
export function recordTrace(sessionId, { env = process.env, captureOn = true, now = Date.now() } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) return;
  const dir = tracesDir(env), since = join(dir, SINCE);
  try {
    if (!isRealDir(stateHome(env)) || !isRealDir(dir, { create: true })) return;
    if (mtime(since) === null) touch(since, now);
    touch(join(dir, traceName(sessionId) + (captureOn ? '' : '.off')), now);
  } catch {
    // This session has no trace, so its absence proves nothing: the record starts again later.
    try { rmSync(since, { force: true }); } catch { /* nothing else can be done */ }
    return;
  }
  try {
    let forgotten = 0;
    for (const name of readdirSync(dir)) {
      if (!TRACE.test(name)) continue;
      const file = join(dir, name), at = mtime(file);
      if (at === null || now - at <= TRACE_RETENTION_DAYS * DAY) continue;
      rmSync(file, { force: true });
      forgotten = Math.max(forgotten, at);
    }
    // Nothing can be said any more of the time of a removed trace, even if the clock had jumped.
    if (forgotten && mtime(since) !== null && mtime(since) <= forgotten) setTime(since, forgotten + 1000);
  } catch { /* the next start tries again */ }
}

// When Codex resumes a session and compacts it at once, it runs the start hooks twice in a row, one for each
// reason: the second one would repeat the context. `started`: when this process began.
const contextMark = (sessionId, env) => join(tracesDir(env), `${traceName(sessionId)}.context`);
export function contextJustGiven(sessionId, { env = process.env, started = performance.timeOrigin } = {}) {
  try { const at = mtime(contextMark(sessionId, env)); return at !== null && Math.abs(started - at) < TWICE_MS; } catch { return false; }
}
export function markContextGiven(sessionId, { env = process.env, now = Date.now() } = {}) {
  try { if (isRealDir(stateHome(env)) && isRealDir(tracesDir(env))) touch(contextMark(sessionId, env), now); } catch { /* the context could come twice */ }
}

// true: the hooks ran in that session with the capture on. false: they did not run, and it can be
// told because the record already existed at `at`, a moment of the session. null: unknown.
export function sessionCaptured(root, sessionId, { env = process.env, at = null, now = Date.now(), store = null } = {}) {
  try {
    const dir = tracesDir(env), trace = join(dir, traceName(sessionId));
    if (!isRealDir(stateHome(env)) || !isRealDir(dir)) return null;
    if (mtime(trace) !== null) return true;
    // Sessions from before the traces, or whose trace could not be written.
    const dirs = journalDirs(root, env), source = sessionSource(sessionId);
    if (mtime(join(dirs.prompts, `${safeSessionId(sessionId)}.log`)) !== null) return true;
    if (capturedSessionIds(dirs.queue).has(sessionId) || pendingSessionIds(dirs.pending).has(sessionId)) return true;
    if (store?.findBySource(source.plugin, source.id)) return true;
    if (mtime(`${trace}.off`) !== null) return null;
    if (at === null || at > now || now - at > TRACE_RETENTION_DAYS * DAY) return null;
    const since = mtime(join(dir, SINCE));
    return since !== null && since <= at ? false : null;
  } catch { return null; }
}
