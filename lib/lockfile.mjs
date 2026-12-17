// A cross-process lock file: created with O_EXCL and holding {pid, host, at, token}. A lock of a
// process that died, or older than STALE_MS, is reaped; the reaping moves the file aside and
// checks the token first, so a fresh lock that replaced the stale one is put back, not deleted.
import { closeSync, linkSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

export const STALE_MS = 30000;
export const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function readLock(path) {
  try { const owner = JSON.parse(readFileSync(path, 'utf8')); return owner && typeof owner === 'object' ? owner : null; }
  catch { return null; }  // missing, or being written right now
}

function isStale(owner) {
  if (!Number.isFinite(owner.at) || Date.now() - owner.at > STALE_MS) return true;
  if (owner.host === hostname() && Number.isInteger(owner.pid) && owner.pid !== process.pid) {
    try { process.kill(owner.pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  }
  return false;
}

function reap(path) {
  const owner = readLock(path);
  if (!owner || !isStale(owner)) return false;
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
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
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
