// A cross-process lock file: created with O_EXCL and holding {pid, host, at, token}. A lock of a
// process of this host that died, of another host older than STALE_MS, or empty and older than
// 5 s is reaped; the reaping moves the file aside and checks the token first, so a fresh lock
// that replaced the stale one is put back, not deleted. A lock path that is not a file is damaged.
import { closeSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

export const STALE_MS = 30000;
export const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function readLock(path) {
  try { const owner = JSON.parse(readFileSync(path, 'utf8')); return owner && typeof owner === 'object' ? owner : null; }
  catch { return null; }  // missing, or being written right now
}

// On this host a lock is stale only when its process is gone: a long replay (git, enrichers, AI)
// may hold it for more than STALE_MS and must not lose it. A lock of another host, which cannot
// be checked, is stale after STALE_MS.
function isStale(owner) {
  if (owner.host === hostname() && Number.isInteger(owner.pid)) {
    if (owner.pid === process.pid) return false;
    try { process.kill(owner.pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  }
  return !Number.isFinite(owner.at) || Date.now() - owner.at > STALE_MS;
}

// A lock that is not a file can never be released by anyone: it is damaged, not busy.
export class DamagedLockError extends Error {
  constructor(path) { super(`damaged lock ${path}`); this.code = 'ELOCKDAMAGED'; this.path = path; }
}

function reap(path) {
  let info;
  try { info = lstatSync(path); } catch { return true; }  // gone: retry
  if (!info.isFile()) throw new DamagedLockError(path);
  let owner = readLock(path);
  // An empty or unreadable lock file older than a few seconds was left by a writer that died
  // between creating and filling it (ENOSPC, a kill): nobody will ever release it.
  if (!owner) { if (Date.now() - info.mtimeMs < 5000) return false; owner = { token: undefined }; }
  else if (!isStale(owner)) return false;
  const aside = `${path}.reap.${randomBytes(6).toString('hex')}`;
  try { renameSync(path, aside); } catch { return true; }  // gone or changing: just retry
  if (readLock(aside)?.token !== owner.token) {
    try { linkSync(aside, path); } catch { /* a newer lock exists */ }
  }
  try { unlinkSync(aside); } catch { /* best effort */ }
  return true;
}

// Tries to take the lock until `timeoutMs`. Returns a release function, or null when the lock
// could not be taken in time. Throws only for errors that are not contention.
export function acquire(path, { timeoutMs = 2000, retryMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let fd;
    try { fd = openSync(path, 'wx', 0o600); }
    catch (error) {
      // On Windows a lock file another process is deleting answers EPERM for a moment: busy too.
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY', 'EISDIR'].includes(error.code)) throw error;
      // On Windows creating over a directory answers EPERM, not EEXIST.
      let isFile = true;
      try { isFile = lstatSync(path).isFile(); } catch { /* gone */ }
      if (!isFile) throw new DamagedLockError(path);
      if (error.code === 'EEXIST' && reap(path)) continue;
      if (Date.now() >= deadline) return null;
      sleep(retryMs);
      continue;
    }
    const token = randomBytes(8).toString('hex');
    try { writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), token })); } finally { closeSync(fd); }
    // Only our own lock is removed: if it was taken over meanwhile, the new one stays.
    return () => { if (readLock(path)?.token === token) { try { unlinkSync(path); } catch { /* already gone */ } } };
  }
}
