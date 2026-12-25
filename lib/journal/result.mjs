// The result of a session: the first paragraph of the last answer of the agent (the Stop hook of
// Claude Code and Codex, afterAgentResponse of Cursor, the end of a turn in OpenCode). What was done
// is said there, not in the prompts. Only that paragraph is kept, redacted and cut, in the log of the
// session, and each answer replaces the one before when the session is written.
import { statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { redact } from '../redact.mjs';
import { projectSettings } from '../settings.mjs';
import { isRealDir, journalDirs } from './paths.mjs';
import { CUT_MARK, capturableText, isoNow, readLog, safeSessionId } from './prompt.mjs';
import { appendRecord } from './log.mjs';
import { hadPrivate, keepText } from './texts.mjs';

export const RESULT_MAX_CHARS = 300;
const RESULT_MIN_CHARS = 25;  // «Hecho.» says nothing
const PRIVATE = /<\s*\/?\s*private\b/i;

// Without the marks of Markdown, which only take room.
const plain = line => line.replace(/<!--.*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1')
  .replace(/^\s*>\s?/, '').replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

// The paragraphs of prose of an answer: no code, tables, headings or rules.
function paragraphs(text) {
  const out = [];
  let lines = [];
  const close = () => { if (lines.length) out.push(lines); lines = []; };
  for (const line of text.replace(/^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, '\n').split('\n')) {
    if (!line.trim() || /^\s*(#{1,6}\s|\||([-*_])(\s*\2){2,}\s*$)/.test(line)) { close(); continue; }
    const item = /^\s*(?:[-*+•]|\d+[.)])\s+/.test(line), clean = plain(line);
    if (clean) lines.push({ item, text: clean });
  }
  close();
  return out.map(block => block.reduce((all, { item, text: piece }) => all ? `${all}${item ? '; ' : ' '}${piece}` : piece, ''));
}

function cut(text) {
  if (text.length <= RESULT_MAX_CHARS) return text;
  const start = text.slice(0, RESULT_MAX_CHARS - 1), sentence = Math.max(...['. ', '? ', '! '].map(end => start.lastIndexOf(end)));
  if (sentence > RESULT_MAX_CHARS / 2) return start.slice(0, sentence + 1);
  const space = start.lastIndexOf(' ');
  return start.slice(0, space > RESULT_MAX_CHARS / 2 ? space : undefined).trimEnd() + '…';
}

export function resultText(message) {
  if (typeof message !== 'string' || PRIVATE.test(message)) return null;
  // Cleaned before it is cut, and again without the Markdown, which could split a secret in two.
  const blocks = paragraphs(capturableText(message).replace(CUT_MARK, ''));
  const first = blocks.findIndex(block => block.length >= RESULT_MIN_CHARS && /\p{L}/u.test(block));
  if (first < 0) return null;
  const whole = blocks[first].endsWith(':') && blocks[first + 1] ? `${blocks[first]} ${blocks[first + 1]}` : blocks[first];
  return cut(redact(whole));
}

// Returns whether something was written. Only for a session with a captured turn.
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
  if (!records.length || hadPrivate(dirs, safeId)) return false;
  const ts = isoNow(now()), result = journal.result ? resultText(message) : null;
  const written = Boolean(result) && result !== last?.texto;
  // `rid` and not `id`: for a version that does not know it, this line is not a turn.
  if (written) appendRecord(file, { ts, rid: randomBytes(8).toString('hex'), resultado: result });
  if (withAi && !PRIVATE.test(message)) keepText(dirs, safeId, 'agente', capturableText(message), ts);
  return written;
}
