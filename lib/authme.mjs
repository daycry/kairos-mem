// GET /v1/auth/me (Kairos OAuth clients contract, section 9) and its private cache. `status`
// fills `kind`, `permissions`, `features` and `checked_at` from the last answer kept here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { resourceKey, stateHome } from './paths.mjs';
import { ContractError } from './errors.mjs';
import { kairosFetch } from './net.mjs';
import { httpError, networkError, readBody } from './http.mjs';
import { satisfied } from './permissions.mjs';
import { scrubValue } from './secrets.mjs';

const KINDS = new Set(['oauth', 'ci', 'legacy', 'service']);
const PERMISSIONS = ['read', 'write', 'publish', 'validate', 'admin'];
const cacheFile = (resource, env) => join(stateHome(env), 'auth-me', `${resourceKey(resource)}.json`);

export function readCache(resource, env = process.env) {
  try {
    const data = JSON.parse(readFileSync(cacheFile(resource, env), 'utf8'));
    return data && data.resource === resource && data.answer && typeof data.checked_at === 'string' ? data : null;
  } catch { return null; }
}

function writeCache(resource, answer, checkedAt, env) {
  const file = cacheFile(resource, env);
  mkdirSync(join(stateHome(env), 'auth-me'), { recursive: true });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify({ resource, checked_at: checkedAt, answer }) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
}

// Keeps only what status needs: the answer may grow (G4, G5) and holds data about the user
// (actor) that kairos-mem has no reason to keep.
function reduce(body) {
  const key = body?.key && typeof body.key === 'object' ? body.key : {};
  const capabilities = body?.capabilities && typeof body.capabilities === 'object' ? body.capabilities : {};
  return { key: { kind: key.kind ?? null, expires_at: key.expires_at ?? null, scopes: Array.isArray(key.scopes) ? key.scopes : [] },
    projects: capabilities.projects && typeof capabilities.projects === 'object' ? capabilities.projects : {},
    features: capabilities.features && typeof capabilities.features === 'object' ? capabilities.features : null };
}

export async function fetchAuthMe(credential, { env = process.env, fetcher = kairosFetch, timeoutMs = 12000, now = () => new Date() } = {}) {
  let response;
  try {
    response = await fetcher(`${credential.resource}/v1/auth/me`, { method: 'GET', redirect: 'manual',
      headers: { Accept: 'application/json', Authorization: `Bearer ${credential.token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) { throw networkError(error, { sent: false, write: false }); }
  if (response.status !== 200) throw await httpError(response, { write: false });
  let body;
  try { body = scrubValue(JSON.parse(await readBody(response, 65536)), [credential.token]); }
  catch { throw new ContractError('transient', 'the server answered /v1/auth/me with something that is not JSON', { httpStatus: 200 }); }
  const answer = reduce(body), checkedAt = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  writeCache(credential.resource, answer, checkedAt, env);
  // Whose session it is, for `login` to show: never kept. No control characters reach the terminal.
  const name = body?.actor?.username, account = typeof name === 'string' ? name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(0, 200) || null : null;
  return { resource: credential.resource, checked_at: checkedAt, answer, account };
}

// The project gives the permission, and so do the scopes of the key when they are known. `admin` covers all.
export function mayInProject(cache, projectId, permission) {
  const { permissions, key_scopes: scopes } = serverFields(cache, projectId);
  return Boolean(permissions) && satisfied([permission], permissions) && (!scopes?.length || satisfied([permission], scopes));
}
export const canReadProject = (cache, projectId) => mayInProject(cache, projectId, 'read');

export function observationState(cache, projectId) {
  return cache?.answer?.features?.observation_state === true && canReadProject(cache, projectId);
}

export function observationSupport(cache, projectId, rejected) {
  if (cache && cache.answer.features?.observation_state !== true) return { state_supported: false };
  if (rejected || (cache && !observationState(cache, projectId))) {
    return { state_supported: false, state_reason: 'read_rejected' };
  }
  return { state_supported: cache ? true : null };
}

// The server fields of status for one project, from a cached answer (or nulls without one).
export function serverFields(cache, projectId) {
  if (!cache) return { kind: null, permissions: null, features: null, checked_at: null, key_scopes: null, key_expires_at: null };
  const { answer } = cache;
  const kind = KINDS.has(answer.key?.kind) ? answer.key.kind : null;
  let permissions = null, features = null;
  if (projectId) {
    const granted = answer.projects?.[projectId]?.permissions;
    permissions = Array.isArray(granted) ? PERMISSIONS.filter(item => granted.includes(item)) : [];
    const f = answer.features;
    if (f && typeof f.server_extraction === 'boolean' && Number.isInteger(f.fact_predicates) && f.fact_predicates >= 0) {
      const temporal = f.projects?.[projectId]?.temporal_projection;
      features = { server_extraction: f.server_extraction, fact_predicates: f.fact_predicates,
        temporal_projection: typeof temporal === 'boolean' ? temporal : null };
    }
  }
  return { kind, permissions, features, checked_at: cache.checked_at, key_scopes: answer.key?.scopes ?? null, key_expires_at: answer.key?.expires_at ?? null };
}
