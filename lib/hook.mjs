// Entry point of the plugin hooks: `kairos-mem hook --runtime R --event E`. Loaded on its own so
// a hook does not pay for the whole CLI. A hook never fails the agent's session: it always exits
// 0 and, for UserPromptSubmit and Stop, never writes stdout or stderr (stdout there becomes context, or
// a decision to go on).
import { fileURLToPath } from 'node:url';
import { CONTRACT, VERSION } from './version.mjs';
import { recordInstallation } from './discover.mjs';
import { firstCall, fromCursor, isCursor } from './cursor.mjs';

const RUNTIMES = new Set(['claude', 'codex', 'opencode', 'cursor']);

// After SessionStart and SessionEnd, the upload to Kairos runs as a detached process
// (lib/background.mjs); the hook itself never opens the network nor waits for it.
function parse(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const match = /^--(runtime|event)(?:=(.*))?$/.exec(args[index]);
    if (match) options[match[1]] = match[2] ?? args[++index];
  }
  return options;
}

async function readPayload(stdin, maximum) {
  if (stdin.isTTY) return null;
  const chunks = [];
  let size = 0, over = false;
  for await (const chunk of stdin) { size += chunk.length; if (size > maximum) over = true; else chunks.push(chunk); }
  if (over) return { tooLarge: true };
  // PowerShell, which runs the hooks of Cursor on Windows, can put a BOM before the JSON.
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

export async function runHook(args, context) {
  const { runtime, event } = parse(args);
  let root = context.env.CLAUDE_PROJECT_DIR || undefined;
  let runtimeName = RUNTIMES.has(runtime) ? runtime : null;
  const adapted = payload => {
    if (payload?.tooLarge) return payload;
    if (!isCursor(payload)) return runtime === 'cursor' ? { skip: true } : payload;
    const cursor = fromCursor(payload, context.env);
    if (!cursor.root) return { skip: true };
    // Closing twice gives the same envelope, and the same answer twice is one result.
    if (['SessionStart', 'UserPromptSubmit'].includes(event) && !firstCall(event, payload, { env: context.env })) return { skip: true };
    runtimeName = 'cursor'; root = cursor.root;
    return cursor.payload;
  };
  // The session that kairos-mem itself starts for the AI summary (claude -p) is an internal
  // request of the app: it is never captured nor given context (CA-79).
  if (context.env.KAIROS_MEM_JOURNAL_IA === '0') {
    if (!context.stdin.isTTY) for await (const _ of context.stdin) { /* drain */ }
    return 0;
  }
  try {
    if (event === 'UserPromptSubmit') {
      const payload = adapted(await readPayload(context.stdin, 32 * 1024 * 1024));
      try { (await import('./journal/prompt.mjs')).capturePrompt(payload?.tooLarge || payload?.skip ? null : payload, { env: context.env, root, runtime: runtimeName }); } catch { /* never blocks */ }
      return 0;
    }
    if (event === 'Stop') {
      const payload = adapted(await readPayload(context.stdin, 32 * 1024 * 1024));
      const answer = payload?.tooLarge || payload?.skip ? null : payload;
      try { (await import('./journal/result.mjs')).captureResult(answer, { env: context.env, root, runtime: runtimeName }); } catch { /* never blocks */ }
      try { (await import('./memory/usage.mjs')).noteCited(answer, { env: context.env, root }); } catch { /* never blocks */ }
      return 0;
    }
    if (event === 'SessionEnd') {
      const { captureEnd, PAYLOAD_MAX_CHARS } = await import('./journal/end.mjs');
      const payload = adapted(await readPayload(context.stdin, PAYLOAD_MAX_CHARS));
      if (payload?.skip) return 0;
      if (payload?.tooLarge) { context.stderr.write('journal: payload exceeds capture limit; use journal recover\n'); return 0; }
      try { captureEnd(payload, { env: context.env, root, runtime: runtimeName, stderr: context.stderr }); } catch { /* never blocks */ }
      await (await import('./background.mjs')).startBackgroundSync(root ?? payload?.cwd ?? process.cwd(), context.env);
      return 0;
    }
    if (event === 'SessionStart') {
      const payload = adapted(await readPayload(context.stdin, 2 * 1024 * 1024));
      let text = '';
      const session = runtimeName === 'codex' && typeof payload?.session_id === 'string' ? payload.session_id : '';
      const { contextJustGiven, markContextGiven } = await import('./journal/trace.mjs');
      if (!payload?.tooLarge && !payload?.skip && !(session && payload.source === 'compact' && contextJustGiven(session, context))) try { text = await (await import('./journal/context.mjs')).sessionStartContext(payload, { env: context.env, root }); } catch { text = ''; }
      if (text && session) markContextGiven(session, context);
      if (text) context.stdout.write(JSON.stringify(runtime === 'cursor' ? { additional_context: text }
        : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }) + '\n');
      // After the context, which must not wait for it: this reads the paths other profiles left.
      try {
        const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
        recordInstallation({ bin, version: VERSION, contract: CONTRACT,
          installedVia: context.env.CLAUDE_PLUGIN_ROOT || context.env.PLUGIN_ROOT || context.env.CURSOR_PLUGIN_ROOT ? 'plugin' : 'npm' });
      } catch (error) { context.stderr.write(`kairos-mem: could not record the installation (${error.code ?? error.message})\n`); }
      if (payload?.tooLarge || payload?.skip) return 0;
      await (await import('./background.mjs')).startBackgroundSync(root ?? payload?.cwd ?? process.cwd(), context.env);
      return 0;
    }
    // Any other event (an older registration still calls PostToolUse and PreCompact): nothing to do.
    if (!context.stdin.isTTY) for await (const _ of context.stdin) { /* drain the hook payload */ }
  } catch { /* never blocks */ }
  return 0;
}
