// How a consumer finds kairos-mem (CA-73; contracts/cli/v1/README.md, «Descubrimiento»):
// KAIROS_MEM_BIN, then `kairos-mem` in the PATH, then the `bin` of ~/.kairos/install.json.
// Also writes install.json, which a plugin installation needs because it puts nothing in the PATH.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { kairosHome } from './paths.mjs';

const isFile = path => { try { return statSync(path).isFile(); } catch { return false; } };

// A `bin` that is a JavaScript file runs with Node; anything else runs as it is.
export const commandFor = bin => /\.(mjs|cjs|js)$/i.test(bin) ? [process.execPath, bin] : [bin];

export function findKairosMem({ env = process.env, platform = process.platform, home = kairosHome() } = {}) {
  if (env.KAIROS_MEM_BIN) return isFile(env.KAIROS_MEM_BIN) ? { source: 'env', command: commandFor(env.KAIROS_MEM_BIN) } : null;
  const names = platform === 'win32'
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => 'kairos-mem' + ext.toLowerCase())
    : ['kairos-mem'];
  for (const dir of (env.PATH || env.Path || '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return { source: 'path', command: [candidate] };
    }
  }
  try {
    const { bin } = JSON.parse(readFileSync(join(home, 'install.json'), 'utf8'));
    if (typeof bin === 'string' && isAbsolute(bin) && isFile(bin)) return { source: 'install', command: commandFor(bin) };
  } catch { /* no record */ }
  return null;
}

// Writes ~/.kairos/install.json only when it changes. It holds no secret.
export function recordInstallation({ bin, version, contract, installedVia }, { home = kairosHome() } = {}) {
  const record = { bin, version, contract, installed_via: installedVia };
  const file = join(home, 'install.json');
  const text = JSON.stringify(record, null, 2) + '\n';
  try { if (existsSync(file) && readFileSync(file, 'utf8') === text) return false; } catch { /* rewrite */ }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
  return true;
}
