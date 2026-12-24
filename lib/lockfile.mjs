// A cross-process lock file: created with O_EXCL and holding {pid, host, at, token}. A lock of a
// process of this host that died, of another host older than STALE_MS, or empty and older than
// 5 s is reaped; the reaping moves the file aside and checks the token first, so a fresh lock
// that replaced the stale one is put back, not deleted. A lock path that is not a file is damaged.
import { closeSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

export const STALE_MS = 30000;
export const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows refuses for a moment to replace a file another process has open: retry briefly.
// By time, not by attempts: how long a pause of 20 ms takes depends on the clock of each computer.
export function retryBusy(action, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return action(); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || Date.now() >= deadline) throw error;
      sleep(20);
    }
  }
}

export function readLock(path) {
  try { const owner = JSON.parse(readFileSync(path, 'utf8')); return owner && typeof owner === 'object' ? owner : null; }
  catch { return null; }  // missing, or being written right now
}

const LEASE_MS = 24 * 60 * 60 * 1000;
// For a holder that works asynchronously, so that it renews its lock every STALE_MS / 3.
export const RENEWED_LEASE_MS = 5 * 60 * 1000;

// The lease also bounds the lifetime of a lock whose PID was reused.
export function isStale(owner, now = Date.now(), leaseMs = LEASE_MS) {
  if (!Number.isFinite(owner.at) || now - owner.at > leaseMs) return true;
  if (owner.host === hostname() && Number.isInteger(owner.pid)) {
    if (owner.pid === process.pid) return false;
    try { process.kill(owner.pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  }
  return now - owner.at > STALE_MS;
}

// A lock that is not a file can never be released by anyone: it is damaged, not busy.
export class DamagedLockError extends Error {
  constructor(path) { super(`damaged lock ${path}`); this.code = 'ELOCKDAMAGED'; this.path = path; }
}

function reap(path, leaseMs) {
  let info;
  try { info = lstatSync(path); } catch { return true; }  // gone: retry
  if (!info.isFile()) throw new DamagedLockError(path);
  let owner = readLock(path);
  // An empty or unreadable lock file older than a few seconds was left by a writer that died
  // between creating and filling it (ENOSPC, a kill): nobody will ever release it.
  if (!owner) { if (Date.now() - info.mtimeMs < 5000) return false; owner = { token: undefined }; }
  else if (!isStale(owner, Date.now(), leaseMs)) return false;
  const aside = `${path}.reap.${randomBytes(6).toString('hex')}`;
  try { renameSync(path, aside); } catch { return true; }  // gone or changing: just retry
  const moved = readLock(aside);
  const stat = lstatSync(aside);
  if (moved?.token !== owner.token || moved?.at !== owner.at ||
      (!owner.token && (stat.ino !== info.ino || stat.mtimeMs !== info.mtimeMs))) {
    try { linkSync(aside, path); } catch { /* a newer lock exists */ }
  }
  try { unlinkSync(aside); } catch { /* best effort */ }
  return true;
}

// Tries to take the lock until `timeoutMs`. Returns a release function, or null when the lock
// could not be taken in time. Throws only for errors that are not contention.
export function acquire(path, { timeoutMs = 2000, retryMs = 15, leaseMs } = {}) {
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
      if (error.code === 'EEXIST' && reap(path, leaseMs)) continue;
      if (Date.now() >= deadline) return null;
      sleep(retryMs);
      continue;
    }
    const token = randomBytes(8).toString('hex');
    try { writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), token })); } finally { closeSync(fd); }
    const owns = () => readLock(path)?.token === token;
    const renew = () => {
      let handle;
      try {
        // Check and update the same inode, even if the path changes during renewal.
        handle = openSync(path, 'r+');
        const owner = JSON.parse(readFileSync(handle, 'utf8'));
        if (owner.token !== token) return false;
        writeSync(handle, JSON.stringify({ ...owner, at: Date.now() }), 0, 'utf8');
        return true;
      } catch { return false; }
      finally { if (handle !== undefined) closeSync(handle); }
    };
    const timer = setInterval(renew, STALE_MS / 3);
    timer.unref();
    const release = () => {
      clearInterval(timer);
      if (owns()) { try { unlinkSync(path); } catch { /* already gone */ } }
    };
    release.owns = owns;
    release.renew = renew;
    release.relocate = destination => { path = destination; };
    return release;
  }
}
