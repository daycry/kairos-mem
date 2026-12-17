// How a consumer finds kairos-mem (CA-73; contracts/cli/v1/README.md, «Descubrimiento»):
// KAIROS_MEM_BIN, then `kairos-mem` in the PATH, then the `bin` of ~/.kairos/install.json.
// Also writes install.json, which a plugin installation needs because it puts nothing in the PATH.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { kairosHome } from './paths.mjs';

const isFile = path => { try { return statSync(path).isFile(); } catch { return false; } };

// A `bin` that is a JavaScript file runs with Node; anything else runs as it is.
export const commandFor = bin => /\.(mjs|cjs|js)$/i.test(bin) ? [process.execPath, bin] : [bin];

// On Windows a .cmd or .bat always runs through cmd.exe, which does not escape & ^ % in the
// arguments (CWE-78), and killing it on a deadline leaves the node grandchild running. So a
// batch shim is never run: the script an npm shim wraps is run with Node instead, and a shim
// whose script cannot be found is not usable.
const BATCH = /\.(cmd|bat)$/i;
export function unwrapShim(path) {
  let text;
  try { text = readFileSync(path, 'latin1').slice(0, 8192); } catch { return null; }
  const match = /"%~?dp0%[\\/]?([^"%<>|&^]+\.(?:mjs|cjs|js))"/i.exec(text);
  if (!match) return null;
  const script = resolve(dirname(path), match[1]);
  return isFile(script) ? [process.execPath, script] : null;
}

export function findKairosMem({ env = process.env, platform = process.platform, home = kairosHome() } = {}) {
  if (env.KAIROS_MEM_BIN) {
    const bin = env.KAIROS_MEM_BIN;
    if (!isFile(bin)) return null;
    if (BATCH.test(bin)) { const command = unwrapShim(bin); return command ? { source: 'env', command } : null; }
    return { source: 'env', command: commandFor(bin) };
  }
  const names = platform === 'win32'
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => 'kairos-mem' + ext.toLowerCase())
    : ['kairos-mem'];
  for (const dir of (env.PATH || env.Path || '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (!isFile(candidate)) continue;
      if (BATCH.test(candidate)) {
        const command = unwrapShim(candidate);
        if (command) return { source: 'path', command };
        continue;  // a shim we cannot unwrap is never run
      }
      return { source: 'path', command: [candidate] };
    }
  }
  try {
    const { bin } = JSON.parse(readFileSync(join(home, 'install.json'), 'utf8'));
    if (typeof bin === 'string' && isAbsolute(bin) && isFile(bin) && !BATCH.test(bin)) return { source: 'install', command: commandFor(bin) };
  } catch { /* no record */ }
  return null;
}

// Writes ~/.kairos/install.json only when it changes. It holds no secret.
// `bin` is always the absolute path of the real .mjs entry (never an npm shim) and `node` the
// absolute path of the Node that runs it, so a consumer starts `node bin` without any shell.
export function recordInstallation({ bin, version, contract, installedVia, node = process.execPath }, { home = kairosHome() } = {}) {
  const record = { bin, node, version, contract, installed_via: installedVia };
  const file = join(home, 'install.json');
  const text = JSON.stringify(record, null, 2) + '\n';
  try { if (existsSync(file) && readFileSync(file, 'utf8') === text) return false; } catch { /* rewrite */ }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
  return true;
}
