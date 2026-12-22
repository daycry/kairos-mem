// The kairos-mem plugin for OpenCode V1 and V2 (plan §6). It runs inside OpenCode, so it calls the
// journal directly instead of a hook process. What each version offers, and what it does here:
//   V1 chat.message                        V2 session hook `prompt`          → the turn capture (only its decisions and pending items)
//   V1 experimental.chat.system.transform  V2 session hook `context`         → the memory context, in every request of the session
//   V1 event session.idle                  V2 event session.execution.succeeded → the session close (an idempotent envelope)
// The system prompt is rebuilt for every request: the context is computed once per session and the
// same text goes in each time, so the model does not forget it and the prompt cache still matches.
// A failure is swallowed: memory never breaks a session. The text of a turn never reaches disk.
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { sessionStartContext } from '../lib/journal/context.mjs';
import { userText } from './text.mjs';

const SESSION = /^[A-Za-z0-9_.:-]{1,200}$/;
const MAX_SESSIONS = 500;  // a V2 server lives for days and serves many
const validId = id => typeof id === 'string' && SESSION.test(id);
const safe = async action => { try { return await action(); } catch { return undefined; } };

// The three steps, whatever the version. `directory` is the folder of that session.
function journal(env) {
  const contexts = new Map();
  return {
    prompt: (sessionId, directory, prompt) => prompt.trim()
      && safe(() => capturePrompt({ session_id: sessionId, prompt: prompt.slice(0, 64 * 1024), hook_event_name: 'UserPromptSubmit' }, { root: directory, env })),
    context(sessionId, directory) {
      let text = contexts.get(sessionId);
      if (text === undefined) {
        text = safe(() => sessionStartContext({ session_id: sessionId, source: 'startup' }, { root: directory, env }));
        contexts.set(sessionId, text);
        if (contexts.size > MAX_SESSIONS) contexts.delete(contexts.keys().next().value);
      }
      return text;
    },
    // In-process: no hook launcher kills us, so the 350 ms budget of a cold hook does not apply.
    close: (sessionId, directory) => safe(() => captureEnd({ session_id: sessionId, reason: 'idle', cwd: directory }, { root: directory, env, runtime: 'opencode', elapsed: () => 0 })),
  };
}

export const KairosMem = async (ctx = {}, { env = process.env } = {}) => {
  const root = ctx.directory ?? ctx.worktree ?? process.cwd();
  const memory = journal(env);
  return {
    'chat.message': async (input, output) => {
      if (validId(input?.sessionID) && (output?.message?.role ?? 'user') === 'user') await memory.prompt(input.sessionID, root, userText(output));
    },
    'experimental.chat.system.transform': async (input, output) => {
      if (!validId(input?.sessionID) || !Array.isArray(output?.system)) return;
      const text = await memory.context(input.sessionID, root);
      if (text && !output.system.includes(text)) output.system.push(text);
    },
    event: async ({ event } = {}) => {
      if (event?.type === 'session.idle' && validId(event.properties?.sessionID)) await memory.close(event.properties.sessionID, root);
    },
  };
};

export async function setup(ctx, { env = process.env } = {}) {
  const memory = journal(env), directories = new Map(), registrations = [];
  // One V2 server hosts several projects: the folder comes from the session, never from the plugin.
  const directoryOf = async sessionId => {
    if (!validId(sessionId)) return null;
    if (directories.has(sessionId)) return directories.get(sessionId);
    const answer = await safe(() => ctx.session.get({ sessionID: sessionId }));
    const info = answer?.data ?? answer;
    const directory = info?.location?.directory ?? info?.directory;
    if (typeof directory !== 'string' || !directory) return null;
    directories.set(sessionId, directory);
    if (directories.size > MAX_SESSIONS) directories.delete(directories.keys().next().value);
    return directory;
  };
  registrations.push(await ctx.session.hook('prompt', event => safe(async () => {
    const directory = await directoryOf(event.sessionID);
    if (directory && typeof event.prompt?.text === 'string') await memory.prompt(event.sessionID, directory, event.prompt.text);
  })));
  registrations.push(await ctx.session.hook('context', event => safe(async () => {
    const directory = await directoryOf(event.sessionID);
    if (!directory || !Array.isArray(event.system)) return;
    const text = await memory.context(event.sessionID, directory);
    if (text && !event.system.some(part => part?.text === text)) event.system.push({ type: 'text', text });
  })));
  const controller = new AbortController();
  const events = safe(async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
      if (event?.type !== 'session.execution.succeeded') continue;
      const sessionId = event.data?.sessionID, directory = await directoryOf(sessionId);
      if (directory) await memory.close(sessionId, directory);
    }
  });
  return async () => {
    controller.abort();
    await Promise.allSettled(registrations.map(async registration => registration?.dispose?.()));
    await events;
  };
}

// V2 reads `id` and `setup`; V1 calls `server`.
export default { id: 'kairos-mem', setup, server: KairosMem };
