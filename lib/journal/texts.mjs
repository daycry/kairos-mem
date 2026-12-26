// The texts that wait for the AI summary (journal.ai_summary, off by default): the prompts and the
// final answers of a Claude Code session, redacted and cut, in the private state. They exist only
// while that setting is on, and go away with the summary, with the session or after a week.
//
// Here is also which sessions had a <private> turn: from then on their answers can repeat what was
// private, so none is kept. That is an empty file, with or without the AI summary, and not in the
// folder of the project: a project that gets its binding in the middle of a session changes folder.
import { closeSync, lstatSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isRealDir } from './paths.mjs';
import { appendRecord, readPrivate } from './log.mjs';
import { acquire } from '../lockfile.mjs';
import { stateHome } from '../paths.mjs';

const DAY = 86400000;
export const TEXT_RETENTION_DAYS = 7;
const PRIVATE_RETENTION_DAYS = 45;
const HEAD_BYTES = 32 * 1024;  // of a session too long to keep whole, how it began
export const PRIVATE = /<\s*(?:\/\s*)?private\b/i;  // linear: it runs on a whole answer
const names = dir => { try { return isRealDir(dir) ? readdirSync(dir) : []; } catch { return []; } };

export const textFile = (dirs, safeId) => join(dirs.texts, `${safeId}.jsonl`);
export const waitingTexts = dirs => names(dirs.texts).filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -6));

export function keepText(dirs, safeId, who, text, ts) {
  if (text && isRealDir(dirs.texts, { create: true })) appendRecord(textFile(dirs, safeId), { ts, de: who, texto: text }, HEAD_BYTES);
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
// Returns whether it could.
export function dropRead(dirs, safeId, last) {
  const file = textFile(dirs, safeId), release = acquire(`${file}.lock`, { timeoutMs: 3000, retryMs: 20 });
  if (!release) return false;
  try {
    const lines = readPrivate(file).split('\n').filter(Boolean), rest = lines.slice(lines.lastIndexOf(last) + 1);
    if (!rest.length) { rmSync(file, { force: true }); return true; }
    const temporary = `${file}.tmp-${randomBytes(6).toString('hex')}`;
    writeFileSync(temporary, rest.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    if (!release.owns()) { rmSync(temporary, { force: true }); return false; }
    renameSync(temporary, file);
    return true;
  } finally { release(); }
}

const olderThan = (dir, days, now) => {
  for (const name of names(dir)) {
    try { if (now - lstatSync(join(dir, name)).mtimeMs > days * DAY) rmSync(join(dir, name), { force: true }); } catch { /* the next time */ }
  }
};

// With the summary off, nothing waits for it. Of the other projects, which may never be opened again,
// it goes when it is old, or at once if the user has turned the summary off for all of them.
export function purgeTexts(dirs, { env = process.env, on, everywhere = false, now = Date.now() }) {
  const state = stateHome(env), journals = join(state, 'journal');
  if (!on) dropAll(dirs.texts);
  for (const key of names(journals)) {
    const texts = join(journals, key, 'texts');
    if (!isRealDir(join(journals, key))) continue;
    if (everywhere) dropAll(texts); else olderThan(texts, TEXT_RETENTION_DAYS, now);
  }
  olderThan(join(state, 'private'), PRIVATE_RETENTION_DAYS, now);
}
const dropAll = dir => { if (names(dir).length) rmSync(dir, { recursive: true, force: true }); };

const privateMark = (env, safeId) => join(stateHome(env), 'private', createHash('sha256').update(safeId).digest('hex').slice(0, 32));
export function markPrivate(env, safeId) {
  const file = privateMark(env, safeId);
  if (!isRealDir(stateHome(env), { create: true }) || !isRealDir(join(stateHome(env), 'private'), { create: true })) return;
  try { closeSync(openSync(file, 'wx', 0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
}
// In doubt it was private.
export function hadPrivate(env, safeId) {
  try { return Boolean(lstatSync(privateMark(env, safeId), { throwIfNoEntry: false })); } catch { return true; }
}
