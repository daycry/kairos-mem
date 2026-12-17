// SessionStart: materialize what is pending within a budget, then reinject the recent history
// as quoted context (port-journal-spec.md section 11.3, adapted). Without an initiative from an
// enricher, kairos-mem reinjects the latest entries, as claude-mem does (design §7, CA-78).
import { projectSettings } from '../settings.mjs';
import { openStore } from '../store.mjs';
import { replay } from './materialize.mjs';
import { latestEntries, publicEntry, replayWarningLine, selectedText } from './select.mjs';

export const CONTEXT_MAX_CHARS = 9500;
const REINJECT = new Set(['startup', 'resume']);

export async function sessionStartContext(payload, { root, env = process.env, home } = {}) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? data.cwd ?? process.cwd();
  const settings = projectSettings(base);
  if (!settings.git_root || !settings.journal.on) return '';
  const source = typeof data.source === 'string' ? data.source : 'startup';
  const sessionId = typeof data.session_id === 'string' ? data.session_id : '';
  if (source === 'drain') { await replay(base, { env, home, budgetMs: settings.journal.replay.budget_ms, max: settings.journal.replay.max, source: 'resume' }); return ''; }
  const result = await replay(base, { env, home, budgetMs: settings.journal.replay.budget_ms, max: settings.journal.replay.max,
    conRecover: true, currentSessionId: sessionId, source });
  const parts = [];
  const warning = replayWarningLine(result);
  if (warning) parts.push(warning);
  if (settings.context !== 'off' && REINJECT.has(source)) {
    const entries = latestEntries(openStore(base, { env }), 2);
    if (entries.length) parts.push(selectedText({ status: 'ok', entries: entries.map(publicEntry) }));
  }
  const text = parts.join('\n\n');
  return text.length > CONTEXT_MAX_CHARS ? text.slice(0, CONTEXT_MAX_CHARS - 1).trimEnd() + '…' : text;
}
