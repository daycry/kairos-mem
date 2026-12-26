// Where kairos-mem keeps its files (plan-extraccion.md, sections 4 and 5.3).
// ~/.kairos/ holds install.json and tokens/; the private state (the cached /v1/auth/me answer,
// later the outbox) lives under the platform's state directory. None of these paths is interface.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const kairosHome = () => join(homedir(), '.kairos');

export function stateHome(env = process.env, platform = process.platform) {
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'kairos-mem');
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'kairos-mem');
}

// Canonical resource (RFC 8707) as Kairos normalizes it (Kairos OAuth clients contract, section 2):
// scheme and host in lower case, no default port, no trailing slash, no query and no fragment.
export function canonicalResource(value) {
  let url;
  try { url = new URL(String(value)); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;  // URL already lower-cases scheme and host and drops default ports
}

// Whether the token and the memory would cross a network without encryption.
export const plainHttp = resource => { const { protocol, hostname } = new URL(resource); return protocol === 'http:' && !/^(127(\.\d+){3}|\[::1\]|localhost|.+\.localhost)$/.test(hostname); };

export const resourceKey = resource => createHash('sha256').update(resource).digest('hex').slice(0, 16);
