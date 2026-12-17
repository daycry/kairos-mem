// T-31b: register Kairos's MCP as a remote HTTP server in clients used without the plugin
// (plan §6, «El MCP de Kairos»). Each client then runs its own OAuth (P-06): kairos-mem never
// hands it its token and never adds a header. Formats checked against the current docs
// (2026-12-17): Codex `[mcp_servers.<name>] url` in ~/.codex/config.toml, login with
// `codex mcp login`; OpenCode `mcp.servers.<name> {type: "remote", url}` in
// ~/.config/opencode/opencode.json, login with `opencode mcp auth`; Claude Code with
// `claude mcp add --transport http --scope user`, which kairos-mem only prints: it never edits
// ~/.claude.json and never runs a client's executable.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { usage } from './errors.mjs';

export const CLIENTS = ['claude', 'codex', 'opencode'];
export const SERVER_NAME = 'kairos';

export const codexConfig = env => join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
export const openCodeConfig = env => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode', 'opencode.json');

const tomlString = value => JSON.stringify(value);

// Replaces or appends the [mcp_servers.kairos] table, leaving every other line as it was.
export function mergeCodex(text, url, { replace = false } = {}) {
  const lines = text === null ? [] : text.replace(/\r\n/g, '\n').split('\n');
  const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"kairos"|kairos)\s*\]\s*(?:#.*)?$/;
  const start = lines.findIndex(line => header.test(line));
  const table = [`[mcp_servers.${SERVER_NAME}]`, `url = ${tomlString(url)}`];
  if (start < 0) {
    const body = lines.join('\n').replace(/\n*$/, '');
    return { text: (body ? body + '\n\n' : '') + table.join('\n') + '\n', action: text === null ? 'create' : 'update' };
  }
  let end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
  if (end < 0) end = lines.length;
  const current = lines.slice(start + 1, end).map(line => /^\s*url\s*=\s*"([^"]*)"/.exec(line)?.[1]).find(Boolean);
  const onlyUrl = lines.slice(start + 1, end).every(line => !line.trim() || line.trim().startsWith('#') || /^\s*url\s*=/.test(line));
  if (current === url && onlyUrl) return { text, action: 'unchanged' };
  if (!replace) throw usage(`${codexConfig(process.env)} already has [mcp_servers.${SERVER_NAME}] with other settings: review it or pass --replace`);
  const next = [...lines.slice(0, start), ...table, ...(end < lines.length ? [''] : []), ...lines.slice(end)];
  return { text: next.join('\n').replace(/\n*$/, '\n'), action: 'update' };
}

export function mergeOpenCode(text, url, { replace = false } = {}) {
  let data = {};
  if (text !== null) {
    try { data = JSON.parse(text); } catch { throw usage('opencode.json is not plain JSON (comments?): add the Kairos MCP by hand'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw usage('opencode.json is not a JSON object');
  }
  const desired = { type: 'remote', url };
  const mcp = data.mcp && typeof data.mcp === 'object' ? data.mcp : {};
  // V2 keeps servers under mcp.servers; an older config with entries straight under mcp keeps its style.
  const legacyStyle = !mcp.servers && Object.values(mcp).some(item => item && typeof item === 'object' && 'type' in item);
  const holder = legacyStyle ? mcp : (mcp.servers && typeof mcp.servers === 'object' ? mcp.servers : {});
  const current = holder[SERVER_NAME];
  if (current && current.type === 'remote' && current.url === url && Object.keys(current).every(key => ['type', 'url', 'enabled', 'oauth'].includes(key))) return { text, action: 'unchanged' };
  if (current && !replace) throw usage(`opencode.json already has an MCP named ${SERVER_NAME} with other settings: review it or pass --replace`);
  holder[SERVER_NAME] = desired;
  data.mcp = legacyStyle ? holder : { ...mcp, servers: holder };
  if (!data.$schema) data.$schema = 'https://opencode.ai/config.json';
  return { text: JSON.stringify(data, null, 2) + '\n', action: text === null ? 'create' : 'update' };
}

const read = path => { try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

export function planRegistration(clients, resource, { env = process.env, replace = false } = {}) {
  const url = `${resource}/mcp`;
  const changes = [], steps = [];
  for (const client of clients) {
    if (!CLIENTS.includes(client)) throw usage(`--client must be ${CLIENTS.join(', ')} or all`);
    if (client === 'claude') {
      steps.push(`Claude Code: claude mcp add --transport http --scope user ${SERVER_NAME} ${url}  (después, /mcp para iniciar sesión)`);
      continue;
    }
    const path = client === 'codex' ? codexConfig(env) : openCodeConfig(env);
    if (client === 'opencode' && existsSync(`${path}c`)) { steps.push(`OpenCode: tu configuración es ${path}c (con comentarios); añade a mano mcp.servers.${SERVER_NAME} = {"type": "remote", "url": "${url}"}`); continue; }
    const before = read(path);
    const merged = client === 'codex' ? mergeCodex(before, url, { replace }) : mergeOpenCode(before, url, { replace });
    if (merged.action !== 'unchanged') changes.push({ client, path, before, after: merged.text, action: merged.action });
    steps.push(client === 'codex' ? `Codex: codex mcp login ${SERVER_NAME}` : `OpenCode: opencode mcp auth ${SERVER_NAME}`);
  }
  return { url, changes, steps };
}

// Writes each change atomically, after a backup of the previous file next to it.
export function applyRegistration(plan, { now = Date.now() } = {}) {
  for (const change of plan.changes) {
    mkdirSync(dirname(change.path), { recursive: true });
    if (change.before !== null) copyFileSync(change.path, `${change.path}.kairos-mem-${now}.bak`);
    const temporary = `${change.path}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(temporary, change.after);
    renameSync(temporary, change.path);
  }
  return plan.changes.map(({ client, path, action }) => ({ client, path, action }));
}
