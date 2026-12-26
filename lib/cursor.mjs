// What Cursor's hooks send, in the shape the journal reads. Checked against its documentation, not
// against a running Cursor (2026-12-23): https://cursor.com/docs/hooks.
//
// Cursor also runs the hooks of ~/.claude/settings.json, on by default, and each installation of ours
// adds its own: the same event can arrive twice. So what says that it is Cursor is the payload, not
// --runtime, and only the first call for each event counts.
import { closeSync, lstatSync, openSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { stateHome } from './paths.mjs';
import { isRealDir } from './journal/paths.mjs';
import { projectSettings } from './settings.mjs';

const REPEAT_MS = 60000;    // two hooks of one event start together, even on a very loaded machine
const KEEP_MS = 86400000;

export const isCursor = payload => typeof payload?.cursor_version === 'string';

function folder(path) {
  if (typeof path !== 'string' || !path) return null;
  const clean = process.platform === 'win32' ? path.replace(/^\/(?=[A-Za-z]:)/, '') : path;  // the path of a file:// address
  if (!isAbsolute(clean)) return null;
  try { return statSync(clean).isDirectory() ? clean : null; } catch { return null; }
}

// The project and the payload, or a null root when Cursor does not say which one it is: the folder of
// the process is that of the plugin or ~/.cursor, never the project. With several folders open, the first one
// that is a project.
// Left out: the transcript, whose format is not documented; the user's email; and the name of the event,
// which the queue only takes as Claude Code writes it.
export function fromCursor(payload, env = process.env) {
  const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
  const folders = [env.CURSOR_PROJECT_DIR, env.CLAUDE_PROJECT_DIR, ...roots].map(folder).filter(Boolean);
  const root = folders.find(path => projectSettings(path).project_root) ?? folders[0] ?? null;
  const { prompt, reason, text } = payload;
  return { root, payload: { session_id: payload.session_id ?? payload.conversation_id, prompt, reason, last_assistant_message: text, cwd: root ?? undefined } };
}

// Whether this is the first call for that event. An exclusive create decides between two processes. In
// doubt it says yes: a repeated turn is better than a lost one.
export function firstCall(event, payload, { env = process.env, now = Date.now() } = {}) {
  const session = payload.session_id ?? payload.conversation_id, generation = payload.generation_id;
  if (typeof session !== 'string' || !session) return true;
  // Two equal prompts in a row are two turns: without the id of the turn they cannot be told apart.
  if (event === 'UserPromptSubmit' && (typeof generation !== 'string' || !generation)) return true;
  const dir = join(stateHome(env), 'cursor');
  try {
    if (!isRealDir(stateHome(env)) || !isRealDir(dir, { create: true })) return true;
    for (const name of readdirSync(dir)) {
      if (!/^[0-9a-f]{32}$/.test(name)) continue;
      try { if (now - lstatSync(join(dir, name)).mtimeMs > KEEP_MS) rmSync(join(dir, name), { force: true }); } catch { /* another process did it */ }
    }
    const turn = event === 'UserPromptSubmit' ? generation : '';
    const file = join(dir, createHash('sha256').update(`${event}\n${session}\n${turn}`).digest('hex').slice(0, 32));
    try { closeSync(openSync(file, 'wx', 0o600)); return true; }
    catch (error) { if (error.code !== 'EEXIST') return true; }
    if (event === 'UserPromptSubmit' || now - lstatSync(file).mtimeMs <= REPEAT_MS) return false;
    utimesSync(file, now / 1000, now / 1000);
    return true;
  } catch { return true; }
}
