// The result of a session: the first paragraph of the last answer of the agent (the Stop hook of
// Claude Code and Codex, afterAgentResponse of Cursor, the end of a turn in OpenCode). What was done
// is said there, not in the prompts. Only that paragraph is kept, redacted and cut, in the log of the
// session, and each answer replaces the one before when the session is written.
import { statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { head } from '../cut.mjs';
import { redact } from '../redact.mjs';
import { projectSettings } from '../settings.mjs';
import { openStore } from '../store.mjs';
import { isRealDir, journalDirs, sessionSource } from './paths.mjs';
import { CUT_MARK, capturableText, isoNow, readLog, safeSessionId } from './prompt.mjs';
import { appendRecord } from './log.mjs';
import { PRIVATE, hadPrivate, keepText } from './texts.mjs';

export const RESULT_MAX_CHARS = 300;
const RESULT_MIN_CHARS = 25;  // «Hecho.» says nothing

const FENCE = /^\s*(`{3,}|~{3,})([^`]*)$/;
const ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const RULE = /^\s*([-*_=])(?:\s*\1)*\s*$/;         // a rule, or the line under a heading
const TABLE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const TAGS = /<\/?(?:details|summary|br|p|div|span|b|i|em|strong|code|pre|sub|sup|h[1-6]|img|a|table|t[rdh]|thead|tbody|ul|ol|li)\b[^<>]*>/gi;

// Without the marks of Markdown, which only take room. What is between backticks stays as it is.
const plain = line => line.replace(ITEM, '').split(/(`+[^`]+`+)/).map((piece, index) => index % 2 ? piece.replace(/^`+|`+$/g, '')
  : piece.replace(TAGS, ' ').replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, '').replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/(^|[^\p{L}\p{N}_*])(\*\*|__)(?=\S)|(?<=\S)(\*\*|__)(?![\p{L}\p{N}_*])/gu, '$1')).join('').replace(/\s+/g, ' ').trim();

// The paragraphs of prose of an answer: no code, tables, headings or rules.
function paragraphs(text) {
  const out = [];
  let lines = [], fence = null;
  const close = () => { if (lines.length) out.push(lines); lines = []; };
  for (const raw of text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const line = raw.replace(/^(?:\s{0,3}>\s?)+/, ''), mark = FENCE.exec(line);
    if (fence) { if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null; continue; }
    if (mark) { close(); fence = mark[1]; continue; }
    // The line above was a heading, or the names of the columns of a table.
    if (lines.length && (TABLE.test(line) || /^\s*(?:=+|-+)\s*$/.test(line))) { lines.pop(); close(); if (TABLE.test(line)) lines.table = true; continue; }
    if (!line.trim() || /^\s*(?:#{1,6}\s|\|)/.test(line) || RULE.test(line)) { close(); continue; }
    if (lines.table) continue;
    const item = ITEM.test(line);
    if (!item && !lines.length && /^(?: {4}|\t)/.test(line)) continue;  // code by its indentation
    const clean = plain(line);
    if (clean) lines.push({ item, text: clean });
  }
  close();
  return out.map(block => block.reduce((all, { item, text: piece }) => !all ? piece : `${all}${item && !all.endsWith(':') ? ';' : ''} ${piece}`, ''));
}

function cut(text) {
  if (text.length <= RESULT_MAX_CHARS) return text;
  const start = head(text, RESULT_MAX_CHARS - 1), sentence = Math.max(...['. ', '? ', '! '].map(end => start.lastIndexOf(end)));
  if (sentence > RESULT_MAX_CHARS / 2) return start.slice(0, sentence + 1);
  const space = start.lastIndexOf(' ');
  return start.slice(0, space > RESULT_MAX_CHARS / 2 ? space : undefined).trimEnd() + '…';
}

export function resultText(message) {
  if (typeof message !== 'string' || PRIVATE.test(message)) return null;
  const blocks = paragraphs(capturableText(message).replace(CUT_MARK, ''));
  const first = blocks.findIndex(block => block.length >= RESULT_MIN_CHARS && /\p{L}/u.test(block));
  if (first < 0) return null;
  const whole = blocks[first].endsWith(':') && blocks[first + 1] ? `${blocks[first]} ${blocks[first + 1]}` : blocks[first];
  // It was redacted before the cut. Again now, also without the marks that are left: they could split a secret.
  const bare = whole.replace(/\*\*|__/g, ''), clean = redact(bare);
  return cut(clean === bare ? redact(whole) : clean);
}

// Returns whether something was written. Only for a session with a captured turn, in its log or, if that
// was written while the agent worked, in its entry.
export function captureResult(payload, { root, env = process.env, runtime = null, now = Date.now } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (typeof payload.agent_id === 'string' && payload.agent_id.trim()) return false;  // a subagent
  const { session_id: sessionId, last_assistant_message: message } = payload;
  if (typeof sessionId !== 'string' || !sessionId.trim() || typeof message !== 'string' || !message.trim()) return false;
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd();
  try { if (!statSync(base).isDirectory()) return false; } catch { return false; }
  const { project_root: project, journal } = projectSettings(base);
  if (!project || !journal.on || !journal.turns) return false;
  const withAi = Boolean(journal.ai_summary) && runtime === 'claude';
  if (!journal.result && !withAi) return false;
  const dirs = journalDirs(base, env), safeId = safeSessionId(sessionId), file = join(dirs.prompts, `${safeId}.log`);
  if (!isRealDir(dirs.prompts)) return false;
  const { records, resultado: last } = readLog(file);
  if (hadPrivate(env, safeId)) return false;
  if (!records.length) {
    const source = sessionSource(sessionId);
    if (!openStore(base, { env }).findBySource(source.plugin, source.id) || !isRealDir(dirs.prompts, { create: true })) return false;
  }
  const ts = isoNow(now()), result = journal.result ? resultText(message) : null;
  const written = Boolean(result) && result !== last?.texto;
  // `rid` and not `id`: for a version that does not know it, this line is not a turn.
  if (written) appendRecord(file, { ts, rid: randomBytes(8).toString('hex'), resultado: result });
  if (withAi && !PRIVATE.test(message)) keepText(dirs, safeId, 'agente', capturableText(message), ts);
  return written;
}
