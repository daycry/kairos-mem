// The token store (plan-extraccion.md, section 5.3): one token per canonical resource in
// ~/.kairos/tokens/<sha256(resource)[:16]>.json. Its format is private to kairos-mem.
// CI and processes without a user pass a credential in KAIROS_MEM_TOKEN with its resource in
// KAIROS_MEM_RESOURCE; kairos-mem never stores it and never looks at its format.
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { canonicalResource, kairosHome, resourceKey } from './paths.mjs';
import { ContractError } from './errors.mjs';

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

export function readStored(resource) {
  const file = tokenFile(resource);
  let raw;
  try {
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077)) {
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

// Writes the store entry atomically with 0600. Used by `login` (F1) and by the tests.
// TODO(F1): on Windows, restrict the file to the current user with an ACL (section 5.3).
export function writeToken({ resource, token, expires_at, scope, client_id = 'kairos-mem', issued_at = new Date().toISOString() }) {
  const canonical = canonicalResource(resource);
  if (!canonical || !token) throw new TypeError('writeToken needs a resource and a token');
  const file = tokenFile(canonical);
  mkdirSync(join(kairosHome(), 'tokens'), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify({ resource: canonical, token, expires_at, scope, client_id, issued_at }) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(temporary, 0o600);
  renameSync(temporary, file);
  return file;
}
