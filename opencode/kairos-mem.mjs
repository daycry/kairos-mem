// The kairos-mem plugin for OpenCode V1 and V2 (plan §6). It runs inside OpenCode, so it calls the
// journal directly instead of a hook process. What each version offers, and what it does here:
//   V1 chat.message                        V2 session hook `prompt`          → the turn capture (only its decisions and pending items)
//   V1 experimental.chat.system.transform  V2 session hook `context`         → the memory context, in every request of the session
//   V1 event session.idle                  V2 event session.execution.succeeded → the session close (an idempotent envelope),
//      and then its last answer, read with V1 client.session.messages and V2 session.context
// The system prompt is rebuilt for every request: the context is computed once per session and the
// same text goes in each time, so the model does not forget it and the prompt cache still matches.
// Subagents have a session of their own whose prompts the model writes: they are never captured nor
// given context (CA-79). A failure is swallowed: memory never breaks a session, nor makes it wait
// for an answer that does not come. Of a turn, only its decisions and pending items reach the disk, and of
// the last answer, its first paragraph.
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { captureEnd } from '../lib/journal/end.mjs';
import { captureResult } from '../lib/journal/result.mjs';
import { sessionStartContext } from '../lib/journal/context.mjs';
import { noteCited } from '../lib/memory/usage.mjs';
import { startBackgroundSync } from '../lib/background.mjs';
import { lastAnswer, userText } from './text.mjs';

const SESSION = /^[A-Za-z0-9_.:-]{1,200}$/;
const MAX_SESSIONS = 500;  // a V2 server lives for days and serves many
const LOOKUP_MS = 1500;
const CLEANUP_MS = 1500;
const validId = id => typeof id === 'string' && SESSION.test(id);
const safe = async action => { try { return await action(); } catch { return undefined; } };

// The result of an action, or undefined when it fails or takes too long.
async function within(ms, action) {
  let timer;
  const answer = await Promise.race([safe(action), new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
  return answer;
}
// What OpenCode knows of a session.
async function lookup(ask) {
  const answer = await within(LOOKUP_MS, ask);
  return answer?.data ?? answer;
}

// The three steps, whatever the version. `directory` is the folder of that session now.
function journal(env) {
  const contexts = new Map();
  return {
    prompt: (sessionId, directory, prompt) => prompt.trim()
      && safe(() => capturePrompt({ session_id: sessionId, prompt: prompt.slice(0, 64 * 1024), hook_event_name: 'UserPromptSubmit' }, { root: directory, env })),
    context(sessionId, directory) {
      const key = `${sessionId}\n${directory}`;  // a session can move to another project
      let text = contexts.get(key);
      if (text === undefined) {
        text = safe(() => sessionStartContext({ session_id: sessionId, source: 'startup' }, { root: directory, env }))
          .then(async value => { await startBackgroundSync(directory, env); return value; });
        contexts.set(key, text);
        if (contexts.size > MAX_SESSIONS) contexts.delete(contexts.keys().next().value);
      }
      return text;
    },
    // In-process: no hook launcher kills us, so the 350 ms budget of a cold hook does not apply.
    async close(sessionId, directory, messages) {
      // The close first: `opencode run` can end while the answer is read. The entry is built later, from the log.
      await safe(() => captureEnd({ session_id: sessionId, reason: 'idle', cwd: directory }, { root: directory, env, runtime: 'opencode', elapsed: () => 0 }));
      const answer = lastAnswer(await lookup(messages));
      await safe(() => captureResult({ session_id: sessionId, last_assistant_message: answer }, { root: directory, env, runtime: 'opencode' }));
      await safe(() => noteCited({ session_id: sessionId, last_assistant_message: answer }, { root: directory, env }));
      await startBackgroundSync(directory, env);
    },
  };
}

export const KairosMem = async (ctx = {}, { env = process.env } = {}) => {
  const root = ctx.directory ?? ctx.worktree ?? process.cwd();
  const memory = journal(env), subagents = new Map();
  // The parent of a session never changes. Without an answer it counts as the user's own.
  const ours = async sessionId => {
    if (!validId(sessionId)) return false;
    if (!subagents.has(sessionId)) {
      const info = ctx.client?.session?.get ? await lookup(() => ctx.client.session.get({ path: { id: sessionId } })) : undefined;
      if (!info?.id) return true;
      subagents.set(sessionId, Boolean(info.parentID));
      if (subagents.size > MAX_SESSIONS) subagents.delete(subagents.keys().next().value);
    }
    return !subagents.get(sessionId);
  };
  return {
    'chat.message': (input, output) => safe(async () => {
      if ((output?.message?.role ?? 'user') === 'user' && await ours(input?.sessionID)) await memory.prompt(input.sessionID, root, userText(output));
    }),
    'experimental.chat.system.transform': (input, output) => safe(async () => {
      if (!Array.isArray(output?.system) || !await ours(input?.sessionID)) return;
      const text = await memory.context(input.sessionID, root);
      if (text && !output.system.includes(text)) output.system.push(text);
    }),
    event: ({ event } = {}) => safe(async () => {
      if (event?.type === 'session.idle' && await ours(event.properties?.sessionID)) await memory.close(event.properties.sessionID, root, () => ctx.client?.session?.messages?.({ path: { id: event.properties.sessionID } }));
    }),
  };
};

export async function setup(ctx, { env = process.env } = {}) {
  const memory = journal(env), registrations = [];
  // One V2 server hosts several projects and a session can move between them: its folder is asked
  // each time, never kept nor taken from the plugin. The question stays inside the process.
  const folderOf = async sessionId => {
    if (!validId(sessionId)) return null;
    const info = await lookup(() => ctx.session.get({ sessionID: sessionId }));
    if (!info || info.parentID) return null;
    const directory = info.location?.directory ?? info.directory;
    return typeof directory === 'string' && directory ? directory : null;
  };
  registrations.push(await ctx.session.hook('prompt', event => safe(async () => {
    if (typeof event.prompt?.text !== 'string') return;
    const directory = await folderOf(event.sessionID);
    if (directory) await memory.prompt(event.sessionID, directory, event.prompt.text);
  })));
  registrations.push(await ctx.session.hook('context', event => safe(async () => {
    if (!Array.isArray(event.system)) return;
    const directory = await folderOf(event.sessionID);
    if (!directory) return;
    const text = await memory.context(event.sessionID, directory);
    if (text && !event.system.some(part => part?.text === text)) event.system.push({ type: 'text', text });
  })));
  const controller = new AbortController();
  const events = safe(async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
      if (event?.type !== 'session.execution.succeeded') continue;
      const sessionId = event.data?.sessionID, directory = await folderOf(sessionId);
      if (directory) await memory.close(sessionId, directory, () => ctx.session.context?.({ sessionID: sessionId }));
    }
  });
  // OpenCode waits for this to exit, and its event stream may not end when it is aborted.
  return async () => {
    controller.abort();
    await within(CLEANUP_MS, () => Promise.allSettled([...registrations.map(async registration => registration?.dispose?.()), events]));
  };
}

// V2 reads `id` and `setup`; V1 calls `server`.
export default { id: 'kairos-mem', setup, server: KairosMem };
