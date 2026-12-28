// SessionStart: materialize what is pending within a budget, then reinject the recent history
// as quoted context (port-journal-spec.md section 11.3, adapted). Without an initiative from an
// enricher, kairos-mem reinjects the latest entries, as claude-mem does (design §7, CA-78).
import { readBinding } from '../binding.mjs';
import { projectSettings } from '../settings.mjs';
import { openStore } from '../store.mjs';
import { recordTrace } from './trace.mjs';
import { replay } from './materialize.mjs';
import { replayWarningLine } from './select.mjs';
import { memoryContext } from '../memory/context.mjs';
import { noteInjected } from '../memory/usage.mjs';
import { t } from '../lang.mjs';

// Paid at the start of every session. Measured with synthetic sessions (2026-12-22): 1,019
// characters with short ones, 2,208 with ordinary ones and 3,428 with very loaded ones.
export const CONTEXT_MAX_CHARS = 4000;
// After /clear and after a compaction the model no longer has the context that it got at the start.
const REINJECT = new Set(['startup', 'resume', 'clear', 'compact']);

export async function sessionStartContext(payload, { root, env = process.env, home, replayBudgetMs } = {}) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const base = root ?? env.CLAUDE_PROJECT_DIR ?? data.cwd ?? process.cwd();
  const settings = projectSettings(base, { replayBudgetMs });
  if (!settings.project_root) return '';
  // With a broken binding nothing can be captured (it says which partition is the project's): say so.
  try { readBinding(settings.project_root); }
  catch { return settings.journal.on || settings.capture_problem ? t('kairos-mem: .kairos/project.json is not valid, so nothing is captured or remembered in this project. Tell the user: `kairos-mem doctor` gives the detail.', 'kairos-mem: .kairos/project.json no es válido, así que en este proyecto no se captura ni se recuerda nada. Avisa al usuario: `kairos-mem doctor` da el detalle.') : ''; }
  // Before the replay, which removes the logs of a project whose capture is off.
  if (settings.capture_problem) return t(`kairos-mem: ${settings.capture_problem}. Tell the user: \`kairos-mem doctor\` gives the detail.`, `kairos-mem: ${settings.capture_problem}. Avisa al usuario: \`kairos-mem doctor\` da el detalle.`);
  const source = typeof data.source === 'string' ? data.source : 'startup';
  const sessionId = typeof data.session_id === 'string' ? data.session_id : '';
  recordTrace(sessionId, { env, captureOn: settings.journal.on });
  // Off is not a pause: replay with recover removes the capture logs.
  if (!settings.journal.on) { await replay(base, { env, home, conRecover: true, currentSessionId: '' }); return ''; }
  const budget = { budgetMs: settings.journal.replay.budget_ms, max: settings.journal.replay.max };
  if (source === 'drain') { await replay(base, { env, home, ...budget, source: 'resume' }); return ''; }
  const result = await replay(base, { env, home, ...budget, conRecover: true, currentSessionId: sessionId, source });
  const parts = [];
  const warning = replayWarningLine(result);
  if (warning) parts.push(warning);
  if (settings.context !== 'off' && REINJECT.has(source)) {
    const budget = CONTEXT_MAX_CHARS - (warning ? warning.length + 2 : 0);
    const store = openStore(base, { env });
    const { text, items } = memoryContext(store, { purpose: source === 'resume' ? 'resume' : 'session_start', maxChars: budget });
    if (text) { parts.push(text); noteInjected(store, sessionId, items); }
  }
  const text = parts.join('\n\n');
  return text.length > CONTEXT_MAX_CHARS ? text.slice(0, CONTEXT_MAX_CHARS - 1).trimEnd() + '…' : text;
}
