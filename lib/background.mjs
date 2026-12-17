// The only process a hook starts: `kairos-mem sync --background`, detached, when the project has
// a Kairos binding and a valid session. The sync takes its own lock and skips a run within 60 s
// of the previous one. KAIROS_MEM_NO_AUTOSYNC=1 turns it off. Nothing here opens the network.
import { fileURLToPath } from 'node:url';

export async function startBackgroundSync(base, env) {
  if (env.KAIROS_MEM_NO_AUTOSYNC === '1') return;
  try {
    const { projectSettings } = await import('./settings.mjs');
    const settings = projectSettings(base);
    if (!settings.project_root) return;
    const { readBinding } = await import('./binding.mjs');
    const binding = readBinding(settings.project_root);
    if (!binding) return;
    const { credentialFor, isExpired } = await import('./tokens.mjs');
    const credential = credentialFor(binding.resource, env);
    if (!credential || isExpired(credential)) return;
    const { spawn } = await import('node:child_process');
    const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
    spawn(process.execPath, [bin, 'sync', '--background', '--root', settings.project_root], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
  } catch { /* the session never waits for the sync */ }
}
