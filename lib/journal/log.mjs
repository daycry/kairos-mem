// Writing in the private files of a session: one line at a time, never through a link, and bounded.
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { acquire } from '../lockfile.mjs';

export const LOG_MAX_BYTES = 256 * 1024;
const LOCK_TIMEOUT_MS = 3000;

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

// Without the lock it still writes: degrade, never block.
export function appendRecord(file, record) {
  let release = null;
  try { release = acquire(`${file}.lock`, { timeoutMs: LOCK_TIMEOUT_MS, retryMs: 20 }); } catch { /* a damaged lock: write anyway */ }
  try { appendLine(file, JSON.stringify(record) + '\n'); rotate(file); }
  finally { release?.(); }
}

// The text of a file of the private state, or an error if it is not a plain file of a size of ours.
export function readPrivate(file) {
  const fd = openSync(file, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 2 * LOG_MAX_BYTES) throw new Error('unsafe');
    const buffer = Buffer.alloc(info.size);
    readSync(fd, buffer, 0, info.size, 0);
    return buffer.toString('utf8');
  } finally { closeSync(fd); }
}
