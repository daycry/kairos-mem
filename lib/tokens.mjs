// The token store (plan-extraccion.md, section 5.3): one token per canonical resource in
// ~/.kairos/tokens/<sha256(resource)[:16]>.json. Its format is private to kairos-mem.
// CI and processes without a user pass a credential in KAIROS_MEM_TOKEN with its resource in
// KAIROS_MEM_RESOURCE; kairos-mem never stores it and never looks at its format.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { canonicalResource, kairosHome, resourceKey } from './paths.mjs';
import { execFileSync } from 'node:child_process';
import { ContractError } from './errors.mjs';

function windowsCommand(name, args) {
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', name + '.exe');
  return execFileSync(executable, args, { windowsHide: true, timeout: 10000, encoding: 'utf8' });
}

let cachedSid;
const aclCache = new Map();

function currentSid() {
  if (cachedSid) return cachedSid;
  const csv = windowsCommand('whoami', ['/user', '/fo', 'csv', '/nh']);
  const sid = /,\s*"(S-1-\d+(?:-\d+)+)"\s*$/i.exec(csv)?.[1];
  if (!sid) throw new Error('cannot identify the current Windows user');
  cachedSid = sid;
  return sid;
}

// /save returns SDDL in UTF-16LE. Display names in the normal listing depend on the locale.
function privateAcl(file, sid) {
  const snapshot = file + '.' + randomBytes(8).toString('hex') + '.acl';
  try {
    windowsCommand('icacls', [file, '/save', snapshot, '/q']);
    const descriptor = readFileSync(snapshot, 'utf16le').split(/\r?\n/)[1];
    const allowed = new Set([sid, 'SY', 'S-1-5-18', 'BA', 'S-1-5-32-544']);
    const entries = descriptor?.match(/\([^()]*\)/g) ?? [];
    // SDDL writes well-known domain-relative accounts as aliases: the built-in Administrator (RID 500,
    // the user of the GitHub runners) appears as LA, never as its full SID.
    const alias = id => (id === 'LA' && /-500$/.test(sid)) || (id === 'LG' && /-501$/.test(sid)) ? sid : id;
    const trustees = entries.map(ace => alias(ace.slice(1, -1).split(';')[5]));
    return trustees.includes(sid) && trustees.every(id => allowed.has(id));
  } finally { rmSync(snapshot, { force: true }); }
}

// The trustee SIDs of a file's ACL (for diagnostics: SIDs, never names or contents).
function aclTrustees(file) {
  const snapshot = file + '.' + randomBytes(8).toString('hex') + '.acl';
  try {
    windowsCommand('icacls', [file, '/save', snapshot, '/q']);
    const descriptor = readFileSync(snapshot, 'utf16le').split(/\r?\n/)[1] ?? '';
    return [descriptor.slice(0, 120)];
  } catch (error) { return [`icacls failed: ${error.code ?? error.status ?? 'error'}`]; }
  finally { rmSync(snapshot, { force: true }); }
}

function storedAcl(file, { mtimeMs, size, ctimeMs, ino }) {
  // A permissions change can update the NTFS change time without touching the contents.
  const cached = aclCache.get(file);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size && cached.ctimeMs === ctimeMs && cached.ino === ino) return cached.allowed;
  const allowed = privateAcl(file, currentSid());
  aclCache.set(file, { mtimeMs, size, ctimeMs, ino, allowed });
  return allowed;
}

function restrictToUser(file) {
  const sid = currentSid();
  windowsCommand('icacls', [file, '/inheritance:r', '/grant:r', '*' + sid + ':F']);
  if (!privateAcl(file, sid)) throw new Error(`unexpected token permissions: ${aclTrustees(file).join(' ')}`);
}

const SCOPES = ['read', 'write'];
export const tokenFile = resource => join(kairosHome(), 'tokens', `${resourceKey(resource)}.json`);
const scopeList = value => SCOPES.filter(scope => String(value ?? '').split(/\s+/).includes(scope));

export function envCredential(env = process.env) {
  const token = env.KAIROS_MEM_TOKEN, raw = env.KAIROS_MEM_RESOURCE;
  if (!token && !raw) return null;
  if (!token || !raw) throw new ContractError('usage', 'KAIROS_MEM_TOKEN and KAIROS_MEM_RESOURCE go together');
  const resource = canonicalResource(raw);
  if (!resource) throw new ContractError('usage', 'KAIROS_MEM_RESOURCE is not an http(s) URL');
  return { source: 'env', resource, token, expires_at: null, scopes: null };
}

export function readStored(resource, { checkPermissions = true } = {}) {
  const file = tokenFile(resource);
  let raw;
  try {
    const info = statSync(file);
    if (checkPermissions && (process.platform === 'win32' ? !storedAcl(file, info) : info.mode & 0o077)) {
      // A token others can read is treated as lost: `login` writes a new one with 0600.
      throw new ContractError('not_logged_in', 'the stored token is readable by other users; run kairos-mem login');
    }
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (error.code === 'ENOENT') return null;
    throw new ContractError('not_logged_in', `cannot read the stored token (${error.code}); run kairos-mem login`);
  }
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || data.resource !== resource || typeof data.token !== 'string' || !data.token) return null;
  const expires = typeof data.expires_at === 'string' && !Number.isNaN(Date.parse(data.expires_at)) ? data.expires_at : null;
  return { source: 'store', resource, token: data.token, expires_at: expires, scopes: scopeList(data.scope) };
}

// The credential for `resource`, or null. With KAIROS_MEM_TOKEN set, only that credential counts,
// and asking for another resource is a mismatch: CI never falls back to a stored login.
export function credentialFor(resource, env = process.env) {
  const fromEnv = envCredential(env);
  if (fromEnv) {
    if (fromEnv.resource !== resource) {
      throw new ContractError('resource_mismatch', `KAIROS_MEM_RESOURCE is ${fromEnv.resource}, not ${resource}; nothing was sent`);
    }
    return fromEnv;
  }
  return readStored(resource);
}

export const isExpired = (credential, now = Date.now()) => credential.expires_at !== null && Date.parse(credential.expires_at) <= now;

// Writes the store entry atomically with 0600; on Windows the file gets an ACL for the current
// user only (icacls, argv without a shell). Used by `login` and by the tests.
export function writeToken({ resource, token, expires_at, scope, client_id = 'kairos-mem', issued_at = new Date().toISOString() }) {
  const canonical = canonicalResource(resource);
  if (!canonical || !token) throw new TypeError('writeToken needs a resource and a token');
  const file = tokenFile(canonical);
  mkdirSync(join(kairosHome(), 'tokens'), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 });
    if (process.platform === 'win32') {
      try { restrictToUser(temporary); }
      catch (error) {
        // The cause names the step that failed (whoami, icacls or the resulting ACL), never the token.
        const cause = String(error?.message ?? error).split(/\r?\n/)[0].slice(0, 160);
        throw new ContractError('transient', `cannot protect the token file (${cause}); check Windows permissions and run kairos-mem login`);
      }
    } else chmodSync(temporary, 0o600);
    writeFileSync(temporary, JSON.stringify({ resource: canonical, token, expires_at, scope, client_id, issued_at }) + '\n', { mode: 0o600 });
    renameSync(temporary, file);
    aclCache.delete(file);
    return file;
  } finally { rmSync(temporary, { force: true }); }
}
