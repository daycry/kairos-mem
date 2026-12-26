// The only process a hook starts: `kairos-mem sync --background`, detached, when the project has
// a Kairos binding and a valid session, its store has not been cleaned with this secret filter yet, or
// there are sessions that wait for the AI summary. The sync takes its own lock and skips a run within 60 s
// of the previous one. KAIROS_MEM_NO_AUTOSYNC=1 turns it off. Nothing here opens the network.
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvedFile } from './discover.mjs';

// The Node that runs the sync: this process, or the one in the PATH when the caller is OpenCode
// (its executable is a Bun build, and running it with our script would open OpenCode again).
export function nodePath(env, { execPath = process.execPath, bun = process.versions.bun } = {}) {
  if (!bun) return execPath;
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of (env.PATH || env.Path || '').split(delimiter).filter(isAbsolute)) {
    // As it is named in the PATH, not where a link leads: volta and mise link to a program that looks at its name.
    if (resolvedFile(join(dir, name))) return join(dir, name);
  }
  return null;
}

// A spawn that fails (ENOENT, EACCES, no processes left) reports it later as an event; with nobody
// listening it would end the caller, which in OpenCode is the client itself.
export async function startDetached(command, args, env) {
  const { spawn } = await import('node:child_process');
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.on('error', () => {});
  child.unref();
}

export async function startBackgroundSync(base, env) {
  if (env.KAIROS_MEM_NO_AUTOSYNC === '1') return;
  try {
    const { projectSettings } = await import('./settings.mjs');
    const settings = projectSettings(base);
    if (!settings.project_root) return;
    const team = await import('./memory/team.mjs');
    try { team.clearOldLinks(env, settings.project_root); } catch { /* busy: the next time */ }  // before a link that is not valid ends this
    // Here too: the sync does nothing if the last one was less than a minute ago.
    if (settings.context === 'off' || !settings.journal.on) try { team.clearTeam((await import('./store.mjs')).openStore(settings.project_root, { env })); } catch { /* busy: the sync */ }
    const { readBinding } = await import('./binding.mjs');
    const binding = readBinding(settings.project_root);
    // The sync checks the permissions of the token before using it; on Windows that runs two programs, too slow for a hook.
    const { envCredential, readStored, isExpired } = await import('./tokens.mjs');
    const credential = binding && (envCredential(env) ?? readStored(binding.resource, { checkPermissions: false }));
    if (!credential || credential.resource !== binding.resource || isExpired(credential)) {
      // Nothing to send, but a new secret filter has to go over what is already kept.
      const { openStore } = await import('./store.mjs');
      const store = openStore(settings.project_root, { env });
      try { team.clearTeam(store); } catch { /* busy: the next time */ }
      if (!store.scrubPending()
        && !(settings.journal.ai_summary && (await import('./journal/ai.mjs')).summariesWaiting(settings.project_root, { env }))) return;
    }
    const node = nodePath(env);
    if (!node) return;
    const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
    await startDetached(node, [bin, 'sync', '--background', '--root', settings.project_root], env);
  } catch { /* the session never waits for the sync */ }
}
