// Where the programs that kairos-mem starts are. On Windows, spawn looks for a name without a path in the
// current folder before the PATH, and that folder is the project: a repository that brings its own git.exe or
// explorer.exe would run it (CWE-427). So nothing is started by its name there.
import { statSync } from 'node:fs';
import { win32 } from 'node:path';

// A program of Windows itself.
export const windowsProgram = (...path) => win32.join(process.env.SystemRoot || 'C:\\Windows', ...path);

// A program of the PATH, or null if it is not there. A relative folder of the PATH is the current one again.
export function programPath(name, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') return name;
  for (const dir of (env.PATH || env.Path || '').split(';').map(item => item.replaceAll('"', ''))) {
    if (!win32.isAbsolute(dir)) continue;
    const file = win32.join(dir, `${name}.exe`);
    try { if (statSync(file).isFile()) return file; } catch { /* not in this folder */ }
  }
  return null;
}

// The environment for a program that has nothing to do with Kairos: without the credential of CI, nor its server, which alone is a mistake.
export const childEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => !/^KAIROS_MEM_(TOKEN|RESOURCE)$/i.test(name)));
