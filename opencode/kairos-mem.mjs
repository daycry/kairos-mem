// The kairos-mem plugin for OpenCode (plan §6; port of the 0.4 client's opencode.mjs adapter).
// It runs inside OpenCode, so it calls the journal directly instead of a hook process:
//   chat.message (a user message)        → the turn capture (only its decisions and pending items)
//   experimental.chat.system.transform   → the memory context, once per session
//   event session.idle                   → the session close (an idempotent envelope)
// A failure is swallowed: memory never breaks a session. The text of a turn never reaches disk.
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { sessionStartContext } from '../lib/journal/context.mjs';

const SESSION = /^[A-Za-z0-9_.:-]{1,200}$/;

// The user's text of a message, from its parts; attachments and tool output never count.
export function userText(output) {
  const parts = Array.isArray(output?.parts) ? output.parts : [];
  return parts.filter(part => part?.type === 'text' && typeof part.text === 'string' && !part.synthetic).map(part => part.text).join('\n').slice(0, 64 * 1024);
}

export const KairosMem = async (ctx = {}, { env = process.env } = {}) => {
  const root = ctx.directory ?? ctx.worktree ?? process.cwd();
  const injected = new Set();
  const safe = async action => { try { return await action(); } catch { return undefined; } };
  return {
    'chat.message': async (input, output) => {
      const sessionId = input?.sessionID;
      const role = output?.message?.role ?? 'user';
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || role !== 'user') return;
      const prompt = userText(output);
      if (!prompt.trim()) return;
      await safe(() => capturePrompt({ session_id: sessionId, prompt, hook_event_name: 'UserPromptSubmit' }, { root, env }));
    },
    'experimental.chat.system.transform': async (input, output) => {
      const sessionId = input?.sessionID;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || injected.has(sessionId) || !Array.isArray(output?.system)) return;
      injected.add(sessionId);
      const text = await safe(() => sessionStartContext({ session_id: sessionId, source: 'startup' }, { root, env }));
      if (text) output.system.push(text);
    },
    event: async ({ event } = {}) => {
      if (event?.type !== 'session.idle') return;
      const sessionId = event.properties?.sessionID;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId)) return;
      // In-process: no hook launcher kills us, so the 350 ms budget of a cold hook does not apply.
      await safe(() => captureEnd({ session_id: sessionId, reason: 'idle', cwd: root }, { root, env, runtime: 'opencode', elapsed: () => 0 }));
    },
  };
};

export default KairosMem;
