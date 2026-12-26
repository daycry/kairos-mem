// How a consumer finds kairos-mem (CA-73; contracts/cli/v1/README.md, «Descubrimiento»):
// KAIROS_MEM_BIN, then `kairos-mem` in the PATH, then the `bin` of ~/.kairos/install.json and,
// if that one is gone, its `installs`. Also writes install.json, which a plugin installation needs
// because it puts nothing in the PATH. The file is one per user, shared by every client profile:
// it says where the CLI is, never that kairos-mem captures in the current profile or project.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { kairosHome } from './paths.mjs';

// The real path of an existing file, or null. On Windows «x.cmd\.», «x.cmd » or «x.cmd.» look
// extensionless but resolve to the .cmd, which cmd.exe would run (CWE-78): the extension is always
// judged on the resolved name, and the resolved path is what gets launched.
export function resolvedFile(path) {
  try { const real = realpathSync.native(path); return statSync(real).isFile() ? real : null; } catch { return null; }
}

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
  const script = resolvedFile(resolve(dirname(path), match[1]));
  return script && /\.(mjs|cjs|js)$/i.test(script) ? [process.execPath, script] : null;
}

export function findKairosMem({ env = process.env, platform = process.platform, home = kairosHome() } = {}) {
  if (env.KAIROS_MEM_BIN) {
    const bin = resolvedFile(env.KAIROS_MEM_BIN);
    if (!bin) return null;
    if (BATCH.test(bin)) { const command = unwrapShim(bin); return command ? { source: 'env', command } : null; }
    return { source: 'env', command: commandFor(bin) };
  }
  const names = platform === 'win32'
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => 'kairos-mem' + ext.toLowerCase())
    : ['kairos-mem'];
  // A relative folder of the PATH is the current one, which is the project: it is not looked at.
  for (const dir of (env.PATH || env.Path || '').split(delimiter).filter(isAbsolute)) {
    for (const name of names) {
      const candidate = resolvedFile(join(dir, name));
      if (!candidate) continue;
      if (BATCH.test(candidate)) {
        const command = unwrapShim(candidate);
        if (command) return { source: 'path', command };
        continue;  // a shim we cannot unwrap is never run
      }
      return { source: 'path', command: [candidate] };
    }
  }
  const record = readInstallations(home);
  for (const { bin: recorded } of record ? [record, ...record.installs] : []) {
    const bin = usableBin(recorded);
    if (bin) return { source: 'install', command: commandFor(bin) };
  }
  return null;
}

const MAX_INSTALLS = 8;
const MAX_RECORD_BYTES = 64 * 1024;
const DAY = 86400000;
const EXPIRE_DAYS = 30;  // an installation no session has used for this long stops being offered
const usableBin = recorded => {
  const bin = typeof recorded === 'string' && isAbsolute(recorded) ? resolvedFile(recorded) : null;
  return bin && !BATCH.test(bin) ? bin : null;
};

// Semver order, enough for our own versions: a prerelease goes before its release.
export function compareVersions(a, b) {
  const parse = value => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(value ?? ''));
    return match ? { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? null } : { core: [-1, 0, 0], pre: null };
  };
  const x = parse(a), y = parse(b);
  for (let index = 0; index < 3; index++) if (x.core[index] !== y.core[index]) return x.core[index] - y.core[index];
  if (!x.pre || !y.pre) return Number(!x.pre) - Number(!y.pre);
  for (let index = 0; index < Math.max(x.pre.length, y.pre.length); index++) {
    const p = x.pre[index], q = y.pre[index];
    if (p === q) continue;
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const numeric = [p, q].map(part => /^\d+$/.test(part));
    if (numeric[0] && numeric[1]) { if (Number(p) !== Number(q)) return Number(p) - Number(q); continue; }
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const seenAt = item => Date.parse(item.seen_at) || 0;
const byPreference = (a, b) => compareVersions(b.version, a.version) || seenAt(b) - seenAt(a);

// install.json as data that anything may have edited: null when unreadable, and only well-formed
// installs, the preferred one first. A file from before `installs` gives an empty list.
export function readInstallations(home = kairosHome()) {
  let data;
  try {
    const file = join(home, 'install.json');
    if (statSync(file).size > MAX_RECORD_BYTES) return null;
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const installs = (Array.isArray(data.installs) ? data.installs : [])
    .filter(item => item && typeof item === 'object' && typeof item.bin === 'string' && typeof item.version === 'string');
  return { ...data, installs: installs.sort(byPreference).slice(0, 2 * MAX_INSTALLS) };
}

// Writes ~/.kairos/install.json when something changed, or once a day to refresh `seen_at`. It
// holds no secret. The top level is the preferred installation that still exists (the newest
// version, then the last seen), so an older profile never hides a newer one, and an uninstalled
// profile, a pruned plugin version or one unused for 30 days stops being offered. Read, change and
// write take no lock: two starts at once may lose one entry until that profile starts again.
// `bin` is always the absolute path of the real .mjs entry (never an npm shim) and `node` the
// absolute path of the Node that runs it, so a consumer starts `node bin` without any shell.
export function recordInstallation({ bin, version, contract, installedVia, node = process.execPath }, { home = kairosHome(), now = Date.now() } = {}) {
  const file = join(home, 'install.json');
  const previous = readInstallations(home);
  const mine = { bin, node, version, contract, installed_via: installedVia };
  // A Node of someone else's record is only kept if it is there; `node bin` is what consumers run.
  const usableNode = path => typeof path === 'string' && isAbsolute(path) && resolvedFile(path) ? path : node;
  const pick = ({ bin, node, version, contract, installed_via }) => ({ bin, node, version, contract, installed_via });
  // A record from before `installs` still names an installation worth keeping.
  const known = previous ? [...previous.installs, ...(previous.installs.some(item => item.bin === previous.bin) ? [] : [previous])] : [];
  const seen = item => item.seen_at === undefined ? now : seenAt(item);  // a record from before `installs` has no date
  const others = known.filter(item => item.bin !== bin && now - seen(item) < EXPIRE_DAYS * DAY && seen(item) <= now + DAY && usableBin(item.bin))
    .map(item => ({ ...pick(item), node: usableNode(item.node), seen_at: new Date(seen(item)).toISOString() }))
    .sort((a, b) => seenAt(b) - seenAt(a)).slice(0, MAX_INSTALLS - 1);
  const before = previous?.installs.find(item => item.bin === bin);
  // Two profiles may share `bin` with another Node each: that alone is not worth a write per start.
  if (before && usableNode(before.node) === before.node) mine.node = before.node;
  const fresh = before && JSON.stringify(pick(before)) === JSON.stringify(pick(mine)) && now - seenAt(before) < DAY && now >= seenAt(before);
  // Mine first: the sort keeps the order of a tie, and an undated record from before counts as seen now.
  const installs = [{ ...mine, seen_at: fresh ? before.seen_at : new Date(now).toISOString() }, ...others].sort(byPreference);
  const text = JSON.stringify({ ...pick(installs[0]), installs }, null, 2) + '\n';
  try { if (existsSync(file) && readFileSync(file, 'utf8') === text) return false; } catch { /* rewrite */ }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
  return true;
}
