// The texts that wait for the AI summary (journal.ai_summary, off by default): the prompts and the
// final answers of a Claude Code session, redacted and cut, in the private state. They exist only
// while that setting is on, and go away with the summary, with the session or after a week.
//
// Here is also which sessions had a <private> turn: from then on their answers can repeat what was
// private, so none is kept. That is an empty file, and it exists with or without the AI summary.
import { closeSync, lstatSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isRealDir } from './paths.mjs';
import { appendRecord, readPrivate } from './log.mjs';
import { acquire } from '../lockfile.mjs';

const DAY = 86400000;
export const TEXT_RETENTION_DAYS = 7;
const PRIVATE_RETENTION_DAYS = 45;
const names = dir => { try { return isRealDir(dir) ? readdirSync(dir) : []; } catch { return []; } };

export const textFile = (dirs, safeId) => join(dirs.texts, `${safeId}.jsonl`);
export const waitingTexts = dirs => names(dirs.texts).filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -6));

export function keepText(dirs, safeId, who, text, ts) {
  if (text && isRealDir(dirs.texts, { create: true })) appendRecord(textFile(dirs, safeId), { ts, de: who, texto: text });
}

export function readTexts(dirs, safeId) {
  let text;
  try { text = readPrivate(textFile(dirs, safeId)); } catch { return { lines: 0, items: [] }; }
  const lines = text.split('\n').filter(Boolean), items = [];
  for (const line of lines) {
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if ((data?.de === 'usuario' || data?.de === 'agente') && typeof data.texto === 'string') items.push({ de: data.de, texto: data.texto });
  }
  return { lines: lines.length, last: lines.at(-1), items };
}

export const dropTexts = (dirs, safeId) => { if (isRealDir(dirs.texts)) rmSync(textFile(dirs, safeId), { force: true }); };

// Drops what is already in a summary, up to the line `last`, and keeps what arrived meanwhile.
export function dropRead(dirs, safeId, last) {
  const file = textFile(dirs, safeId), release = acquire(`${file}.lock`, { timeoutMs: 3000, retryMs: 20 });
  if (!release) return;
  try {
    const lines = readPrivate(file).split('\n').filter(Boolean), rest = lines.slice(lines.lastIndexOf(last) + 1);
    if (!rest.length) { rmSync(file, { force: true }); return; }
    const temporary = `${file}.tmp-${randomBytes(6).toString('hex')}`;
    writeFileSync(temporary, rest.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    if (release.owns()) renameSync(temporary, file); else rmSync(temporary, { force: true });
  } finally { release(); }
}

const olderThan = (dir, days, now) => {
  for (const name of names(dir)) {
    try { if (now - lstatSync(join(dir, name)).mtimeMs > days * DAY) rmSync(join(dir, name), { force: true }); } catch { /* the next time */ }
  }
};

// With the summary off, nothing waits for it.
export function purgeTexts(dirs, { on, now = Date.now() }) {
  if (on) olderThan(dirs.texts, TEXT_RETENTION_DAYS, now);
  else if (names(dirs.texts).length) rmSync(dirs.texts, { recursive: true, force: true });
  olderThan(dirs.privates, PRIVATE_RETENTION_DAYS, now);
}

export function markPrivate(dirs, safeId) {
  if (!isRealDir(dirs.privates, { create: true })) return;
  try { closeSync(openSync(join(dirs.privates, `${safeId}.private`), 'wx', 0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
}
// In doubt it was private.
export function hadPrivate(dirs, safeId) {
  try { return Boolean(lstatSync(join(dirs.privates, `${safeId}.private`), { throwIfNoEntry: false })); } catch { return true; }
}
