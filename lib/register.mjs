// T-31b: register Kairos's MCP as a remote HTTP server in clients used without the plugin
// (plan §6, «El MCP de Kairos»). Each client then runs its own OAuth (P-06): kairos-mem never
// hands it its token. The only header it adds asks a Kairos that offers it for the short list of
// tools (toolProfile). Formats checked against the current docs
// (2026-12-17): Codex `[mcp_servers.<name>] url` in ~/.codex/config.toml, login with
// `codex mcp login`; OpenCode `mcp.servers.<name> {type: "remote", url}` in
// ~/.config/opencode/opencode.json, login with `opencode mcp auth`; Claude Code with
// `claude mcp add --transport http --scope user`, which kairos-mem only prints: it never edits
// ~/.claude.json and never runs a client's executable.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { usage } from './errors.mjs';
import { commonDir } from './journal/paths.mjs';
import { t } from './lang.mjs';
import { canonicalResource } from './paths.mjs';

export const CLIENTS = ['claude', 'codex', 'opencode', 'cursor'];
export const SERVER_NAME = 'kairos';
// With this header Kairos lists to the agent only the tools for reading and saving memory (about a fifth of
// the tokens). It changes the list only: calls, permissions and limits are the same.
export const PROFILE_HEADER = 'X-Kairos-Tool-Profile';
export const PROFILE = 'agent';
// Whether the server said it has the profile, in the last answer of /v1/auth/me kept here.
export function toolProfile(cache) {
  const offered = cache?.answer?.features?.tool_profiles;
  return Array.isArray(offered) && offered.includes(PROFILE);
}

export const codexConfig = env => join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
export const codexHooks = env => join(env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json');
export const claudeSettings = env => join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'];
// Registered before 1.0.0 although nothing ran for them: PostToolUse alone started a blocking Node
// process on every tool call. mergeHooks removes the entries an older registration left.
const RETIRED_EVENTS = ['PostToolUse', 'PreCompact'];
// Only a very loaded machine gets near them: measured there, 20 s and 9 s (2026-12-22), and a hook that is
// cut loses the context or the turn. Claude Code does not wait for the capture of a prompt or an answer.
const HOOK_TIMEOUTS = { SessionStart: 30, UserPromptSubmit: 15, Stop: 15, SessionEnd: 5 };
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// The command of one hook: absolute Node and absolute entry script, never a shim (CWE-78).
export const hookCommand = (runtime, event, { node = process.execPath, bin } = {}) => `"${node}" "${bin}" hook --runtime ${runtime} --event ${event}`;
// Cursor runs them through PowerShell on Windows, where a quoted path is a text and not a command. Single
// quotes, as nothing in the path must be expanded; PowerShell takes the typographic ones as quotes too.
// What PowerShell 5.1 pipes to a program is ASCII unless told otherwise, and the accents would be lost;
// without a pipe, node reads the input of the shell as it is.
export function cursorCommand(event, { node = process.execPath, bin, platform = process.platform } = {}) {
  if (platform !== 'win32') return hookCommand('cursor', event, { node, bin });
  const quote = path => `'${path.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
  const call = `& ${quote(node)} ${quote(bin)} hook --runtime cursor --event ${event}`;
  return `& { if ($MyInvocation.ExpectingInput) { $OutputEncoding = [Text.UTF8Encoding]::new($false); $input | ${call} } else { ${call} } }`;
}
const isOurs = (command, runtime) => typeof command === 'string' && command.includes('kairos-mem.mjs" hook --runtime ' + runtime + ' ');

// Adds kairos-mem's command to each event of a Claude Code settings.json or a Codex hooks.json
// (same shape: hooks.<Event>[] of {matcher?, hooks: [{type, command, timeout}]}). Other hooks stay;
// an older kairos-mem command (another path) is replaced, never duplicated.
export function mergeHooks(text, runtime, { bin, node } = {}) {
  let data = {};
  if (text !== null) {
    try { data = JSON.parse(text); } catch { throw usage('the hooks file is not plain JSON: add the kairos-mem hooks by hand'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw usage('the hooks file is not a JSON object');
  }
  const hooks = data.hooks ?? {};
  if (!isObject(hooks)) throw usage('hooks is not an object in the hooks file: review it by hand');
  for (const event of HOOK_EVENTS) if (hooks[event] !== undefined && !Array.isArray(hooks[event])) throw usage(`hooks.${event} is not a list in the hooks file: review it by hand`);
  let changed = text === null;
  for (const event of HOOK_EVENTS) {
    const command = hookCommand(runtime, event, { bin, node });
    const groups = hooks[event] ?? [];
    const ours = groups.flatMap(group => (Array.isArray(group?.hooks) ? group.hooks : []).filter(hook => isOurs(hook?.command, runtime)));
    // Codex cuts SessionEnd to 3 s and warns about more: up to 1.4.3 it was registered with 5.
    const timeout = runtime === 'codex' && event === 'SessionEnd' ? 3 : HOOK_TIMEOUTS[event];
    const tooLong = runtime === 'codex' && event === 'SessionEnd' && ours[0]?.timeout > 3;
    if (ours.length === 1 && ours[0].command === command && !tooLong) { hooks[event] = groups; continue; }
    if (ours.length) {
      for (const group of groups) if (Array.isArray(group?.hooks)) group.hooks = group.hooks.filter(hook => !isOurs(hook?.command, runtime));
    }
    const entry = { type: 'command', command, timeout };
    if (runtime === 'claude' && ['UserPromptSubmit', 'Stop'].includes(event)) entry.async = true;
    groups.push(event === 'SessionStart' ? { matcher: 'startup|resume|clear|compact', hooks: [entry] } : { hooks: [entry] });
    changed = true;
    hooks[event] = groups.filter(group => !Array.isArray(group?.hooks) || group.hooks.length);
  }
  if (dropOurs(hooks, RETIRED_EVENTS, runtime)) changed = true;
  data.hooks = hooks;
  return changed ? { text: JSON.stringify(data, null, 2) + '\n', action: text === null ? 'create' : 'update' } : { text, action: 'unchanged' };
}

// Removes our entries from those events and keeps everyone else's.
function dropOurs(hooks, events, runtime) {
  let changed = false;
  for (const event of events) {
    if (!Array.isArray(hooks[event])) continue;
    let removed = false;
    for (const group of hooks[event]) {
      if (!Array.isArray(group?.hooks)) continue;
      const kept = group.hooks.filter(hook => !isOurs(hook?.command, runtime));
      if (kept.length !== group.hooks.length) { group.hooks = kept; removed = true; }
    }
    if (!removed) continue;
    changed = true;
    hooks[event] = hooks[event].filter(group => !Array.isArray(group?.hooks) || group.hooks.length);
    if (!hooks[event].length) delete hooks[event];
  }
  return changed;
}

// ~/.cursor/hooks.json: hooks.<event>[] of {command, timeout}, without the groups of the others.
export const cursorHome = env => join((process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir(), '.cursor');
export const CURSOR_EVENTS = { sessionStart: 'SessionStart', beforeSubmitPrompt: 'UserPromptSubmit', afterAgentResponse: 'Stop', sessionEnd: 'SessionEnd' };
// Through PowerShell the close took up to 5.3 s on a loaded machine (2026-12-23), and Cursor does not wait for it.
export const CURSOR_TIMEOUTS = { ...HOOK_TIMEOUTS, SessionEnd: 30 };
const isOurCursorHook = hook => typeof hook?.command === 'string' && /kairos-mem\.mjs["'] hook --runtime cursor /.test(hook.command);

export function mergeCursorHooks(text, { bin, node, platform } = {}) {
  const data = cursorFile(text, 'hooks.json');
  const hooks = data.hooks ?? {};
  if (!isObject(hooks)) throw usage('hooks is not an object in hooks.json of Cursor: review it by hand');
  let changed = false;
  for (const [name, event] of Object.entries(CURSOR_EVENTS)) {
    const list = hooks[name] ?? [];
    if (!Array.isArray(list)) throw usage(`hooks.${name} is not a list in hooks.json of Cursor: review it by hand`);
    const command = cursorCommand(event, { bin, node, platform }), ours = list.filter(isOurCursorHook);
    if (ours.length === 1 && ours[0].command === command) continue;
    // Another path: the same place and the settings that the user gave it.
    if (ours.length) hooks[name] = list.filter(hook => hook === ours[0] || !isOurCursorHook(hook)).map(hook => hook === ours[0] ? { ...hook, command } : hook);
    else hooks[name] = [...list, { command, timeout: CURSOR_TIMEOUTS[event] }];
    changed = true;
  }
  if (!changed) return { text, action: 'unchanged' };
  return { text: JSON.stringify({ ...data, version: data.version ?? 1, hooks }, null, 2) + '\n', action: text === null ? 'create' : 'update' };
}

export function mergeCursorMcp(text, url, { replace = false, profile = false } = {}) {
  const data = cursorFile(text, 'mcp.json');
  const servers = data.mcpServers ?? {};
  if (!isObject(servers)) throw usage('mcpServers is not an object in mcp.json of Cursor: review it by hand');
  const headers = { [PROFILE_HEADER]: PROFILE }, current = servers[SERVER_NAME];
  const ours = isObject(current) && sameServer(current.url, url) && Object.keys(current).every(key => ['type', 'url', 'headers'].includes(key)) && onlyOurHeader(current.headers);
  const missing = profile && !Object.keys(current?.headers ?? {}).length;
  if (ours && current.url === url && !missing) return { text, action: 'unchanged' };
  if (current !== undefined && !ours && !replace) throw usage(`mcp.json of Cursor already has an MCP named ${SERVER_NAME} with other settings: review it or pass --replace`);
  servers[SERVER_NAME] = ours ? { ...current, url, ...(missing ? { headers } : {}) } : { url, ...(profile ? { headers } : {}) };
  return { text: JSON.stringify({ ...data, mcpServers: servers }, null, 2) + '\n', action: text === null ? 'create' : 'update' };
}

function cursorFile(text, name) {
  if (text === null) return {};
  let data = null;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw usage(`${name} of Cursor is not plain JSON: add kairos-mem by hand`); }
  if (!isObject(data)) throw usage(`${name} of Cursor is not a JSON object`);
  return data;
}

// With the plugin on, our hooks in the client's own file would run a second time: each prompt would
// count twice and the context would be injected twice.
export function withoutHooks(text, runtime) {
  let data = null;
  try { data = JSON.parse(text); } catch { /* not ours to repair */ }
  if (!isObject(data?.hooks) || !dropOurs(data.hooks, [...HOOK_EVENTS, ...RETIRED_EVENTS], runtime)) return { text, action: 'unchanged' };
  return { text: JSON.stringify(data, null, 2) + '\n', action: 'update' };
}

// Whether the user has our plugin on in that client.
function pluginOn(client, env) {
  if (client === 'claude') {
    let settings = null;
    try { settings = JSON.parse(read(claudeSettings(env)) ?? 'null'); } catch { /* setup reports it later */ }
    return isObject(settings?.enabledPlugins) && Object.entries(settings.enabledPlugins).some(([id, on]) => id.startsWith('kairos-mem@') && (on === true || Array.isArray(on)));
  }
  let ours = false, found = false, on = true;
  for (const line of (read(codexConfig(env)) ?? '').split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) { ours = /^\s*\[\s*plugins\s*\.\s*["']kairos-mem@[^"']+["']\s*\]/.test(line); found ||= ours; }
    else if (ours && /^\s*enabled\s*=\s*false\b/.test(line)) on = false;
  }
  return found && on;
}

// The clients that capture with kairos-mem and where the MCP of this Kairos is not seen, by its address and
// whatever its name. A client can also get it from a place that is not read here, so this is only a hint.
export function clientsWithoutMcp(root, resource, env = process.env) {
  const text = path => { try { return (read(path) ?? '').replace(/^\uFEFF/, ''); } catch { return ''; } };
  const parse = path => { try { return JSON.parse(text(path)); } catch { return null; } };
  const is = value => typeof value === 'string' && canonicalResource(value) === `${resource}/mcp`;
  const has = servers => isObject(servers) && Object.values(servers).some(item => is(item?.url));
  const runs = (path, runtime) => text(path).includes(`kairos-mem.mjs\\" hook --runtime ${runtime} `);
  const checks = {
    claude() {
      if (!pluginOn('claude', env) && !runs(claudeSettings(env), 'claude')) return true;
      // Claude Code keeps the local scope of a worktree in the folder of its main repository.
      // The other projects of the list are compared as text: opening their folders could wait for a network drive.
      const key = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
      const shared = commonDir(root), here = new Set([key(root), key(realpathSync.native(root)), ...(shared ? [key(dirname(shared))] : [])]);
      const own = parse(join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'));
      const local = Object.entries(isObject(own?.projects) ? own.projects : {}).filter(([path]) => here.has(key(path)));
      return [own?.mcpServers, ...local.map(([, project]) => project?.mcpServers), parse(join(root, '.mcp.json'))?.mcpServers].some(has);
    },
    codex() {
      if (!pluginOn('codex', env) && !runs(codexHooks(env), 'codex')) return true;
      return [codexConfig(env), join(root, '.codex', 'config.toml')].some(path =>
        [...text(path).matchAll(/^(?!\s*#).*?\burl["']?\s*=\s*["']([^"']*)["']/gm)].some(match => is(match[1])));
    },
    opencode() {
      const config = openCodeConfig(env), open = parse(config);
      // A file with comments is only searched as text, as setup does not edit it either.
      const commented = [`${config}c`, join(root, 'opencode.jsonc')].map(path => text(path).replace(/^\s*\/\/.*$/gm, ''));
      const on = [open?.plugin, open?.plugins].some(list => Array.isArray(list) && list.some(item => isOurPlugin(item, dirname(config))))
        || commented.some(value => /@daycry(\/|\\\\)kairos-mem/.test(value) || value.includes(JSON.stringify(packageRoot)));
      return !on || [open, parse(join(root, 'opencode.json'))].flatMap(data => [data?.mcp, data?.mcp?.servers]).some(has)
        || commented.some(value => [...value.matchAll(/"url"\s*:\s*"([^"]*)"/g)].some(match => is(match[1])));
    },
    cursor() {
      const hooks = parse(join(cursorHome(env), 'hooks.json'))?.hooks;
      if (!isObject(hooks) || !Object.values(hooks).flat().some(isOurCursorHook)) return true;
      return [join(cursorHome(env), 'mcp.json'), join(root, '.cursor', 'mcp.json')].some(path => has(parse(path)?.mcpServers));
    },
  };
  // One client whose files cannot be read does not hide the others.
  return CLIENTS.filter(client => { try { return !checks[client](); } catch { return false; } });
}

// OpenCode loads kairos-mem from the folder of this installation, by its index.mjs. V2 reads
// `plugins`, where a local path must be a folder; V1 reads `plugin`, and a file that only has that
// key keeps it. An entry of ours with another path or the npm name is replaced. A name alone is not
// enough to call an entry ours: only a folder that says so, or our path of an installation that is gone.
export const packageRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const pluginTarget = item => typeof item === 'string' ? item : Array.isArray(item) ? item[0] : item?.package;
function isOurPlugin(item, configDir) {
  const target = pluginTarget(item);
  if (typeof target !== 'string') return false;
  if (/^@daycry\/kairos-mem(@|$)/.test(target)) return true;
  let path = target;
  if (target.startsWith('file://')) { try { path = fileURLToPath(target); } catch { return false; } }
  else if (/^\.\.?[\\/]/.test(target)) path = resolve(configDir, target);
  else if (!isAbsolute(target) && !/^[A-Za-z]:[\\/]/.test(target)) return false;  // an npm, github: or git+ specifier
  try { return JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).name === '@daycry/kairos-mem'; } catch { /* not a package we can read */ }
  return !existsSync(path) && /[\\/](@daycry[\\/]kairos-mem|kairos-mem[\\/]kairos-mem[\\/]\d+\.\d+\.\d+[^\\/]*)[\\/]?$/.test(path);
}

export function mergeOpenCodePlugin(text, { root = packageRoot, configDir = process.cwd() } = {}) {
  let data = {};
  if (text !== null) { try { data = JSON.parse(text); } catch { throw usage('opencode.json is not plain JSON (comments?): add the plugin by hand'); } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw usage('opencode.json is not a JSON object');
  const key = data.plugin !== undefined && data.plugins === undefined ? 'plugin' : 'plugins';
  const plugins = data[key] ?? [];
  if (!Array.isArray(plugins)) throw usage(`${key} of opencode.json is not a list: review it by hand`);
  const ours = plugins.filter(item => isOurPlugin(item, configDir));
  // V2 loads both keys: an entry of ours in the other one would load kairos-mem twice.
  const other = key === 'plugins' && Array.isArray(data.plugin) ? data.plugin : [];
  const others = other.filter(item => !isOurPlugin(item, configDir));
  if (ours.length === 1 && pluginTarget(ours[0]) === root && others.length === other.length) return { text, action: 'unchanged' };
  data[key] = [...plugins.filter(item => !ours.includes(item)), root];
  if (others.length !== other.length) { if (others.length) data.plugin = others; else delete data.plugin; }
  if (!data.$schema) data.$schema = 'https://opencode.ai/config.json';
  return { text: JSON.stringify(data, null, 2) + '\n', action: text === null ? 'create' : 'update' };
}
export const openCodeConfig = env => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode', 'opencode.json');

const tomlString = value => JSON.stringify(value);

const onlyOurHeader = headers => headers === undefined || (isObject(headers) && Object.keys(headers).every(name => name.toLowerCase() === PROFILE_HEADER.toLowerCase()));

// The address with its final slash: without it, Kairos up to 0.6.0 redirects to http and a client behind HTTPS
// loses its credential on the way. Up to 1.4.2 it was registered without it: that entry is still ours.
const sameServer = (current, url) => typeof current === 'string' && (current === url || `${current}/` === url);

// Replaces or appends the [mcp_servers.kairos] table, leaving every other line as it was.
// With `profile`, an entry of ours from before gets the header; one that has it never loses it.
export function mergeCodex(text, url, { replace = false, profile = false } = {}) {
  const lines = text === null ? [] : text.replace(/\r\n/g, '\n').split('\n');
  const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"kairos"|kairos)\s*\]\s*(?:#.*)?$/;
  const start = lines.findIndex(line => header.test(line));
  const headerLine = `http_headers = { ${tomlString(PROFILE_HEADER)} = ${tomlString(PROFILE)} }`;
  const isHeaderLine = line => line.replace(/\s+/g, '').toLowerCase() === headerLine.replace(/\s+/g, '').toLowerCase();
  // Headers in a table of their own: adding the key here too would leave a file that Codex cannot read.
  const ownHeaders = lines.some(line => /^\s*\[\s*mcp_servers\s*\.\s*["']?kairos["']?\s*\.\s*["']?http_headers["']?\s*\]/.test(line));
  const table = [`[mcp_servers.${SERVER_NAME}]`, `url = ${tomlString(url)}`, ...(profile && !ownHeaders ? [headerLine] : [])];
  if (start < 0) {
    // The same table written in another way: a second one would leave a file that Codex cannot read.
    let section = '';
    for (const line of lines) {
      const table = /^\s*\[+\s*([^\]]*?)\s*\]/.exec(line);
      if (table) { section = table[1].replace(/[\s"']/g, ''); if (/^mcp_servers\.kairos(\.|$)/.test(section)) section = 'kairos'; }
      else if (section === '' ? /^\s*["']?mcp_servers["']?\s*(=|\.\s*["']?kairos["']?\s*[.=])/.test(line) : section === 'mcp_servers' && /^\s*["']?kairos["']?\s*[.=]/.test(line)) section = 'kairos';
      if (section === 'kairos') throw usage(`${codexConfig(process.env)} sets mcp_servers in a form kairos-mem does not edit: add [mcp_servers.${SERVER_NAME}] by hand`);
    }
    const body = lines.join('\n').replace(/\n*$/, '');
    return { text: (body ? body + '\n\n' : '') + table.join('\n') + '\n', action: text === null ? 'create' : 'update' };
  }
  let end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
  if (end < 0) end = lines.length;
  const current = lines.slice(start + 1, end).map(line => /^\s*url\s*=\s*"([^"]*)"/.exec(line)?.[1]).find(Boolean);
  const own = lines.slice(start + 1, end);
  if (sameServer(current, url) && own.every(line => !line.trim() || line.trim().startsWith('#') || /^\s*url\s*=/.test(line) || isHeaderLine(line))) {
    const at = start + 1 + own.findIndex(line => /^\s*url\s*=/.test(line)), missing = profile && !ownHeaders && !own.some(isHeaderLine);
    if (current === url && !missing) return { text, action: 'unchanged' };
    if (current !== url) lines[at] = lines[at].replace(`"${current}"`, () => tomlString(url));
    if (missing) lines.splice(at + 1, 0, headerLine);
    return { text: lines.join('\n'), action: 'update' };
  }
  if (!replace) throw usage(`${codexConfig(process.env)} already has [mcp_servers.${SERVER_NAME}] with other settings: review it or pass --replace`);
  const next = [...lines.slice(0, start), ...table, ...(end < lines.length ? [''] : []), ...lines.slice(end)];
  return { text: next.join('\n').replace(/\n*$/, '\n'), action: 'update' };
}

export function mergeOpenCode(text, url, { replace = false, profile = false } = {}) {
  let data = {};
  if (text !== null) {
    try { data = JSON.parse(text); } catch { throw usage('opencode.json is not plain JSON (comments?): add the Kairos MCP by hand'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw usage('opencode.json is not a JSON object');
  }
  const headers = { [PROFILE_HEADER]: PROFILE };
  const desired = { type: 'remote', url, ...(profile ? { headers } : {}) };
  const mcp = data.mcp ?? {};
  if (!isObject(mcp) || (mcp.servers !== undefined && !isObject(mcp.servers))) throw usage('mcp of opencode.json is not an object: review it by hand');
  // V2 keeps servers under mcp.servers; an older config with entries straight under mcp keeps its style.
  const legacyStyle = !mcp.servers && Object.values(mcp).some(item => item && typeof item === 'object' && 'type' in item);
  const holder = legacyStyle ? mcp : (mcp.servers ?? {});
  const current = holder[SERVER_NAME];
  const ours = isObject(current) && current.type === 'remote' && sameServer(current.url, url) && Object.keys(current).every(key => ['type', 'url', 'enabled', 'oauth', 'headers'].includes(key)) && onlyOurHeader(current.headers);
  const missing = profile && !Object.keys(current?.headers ?? {}).length;
  if (ours && current.url === url && !missing) return { text, action: 'unchanged' };
  if (current && !ours && !replace) throw usage(`opencode.json already has an MCP named ${SERVER_NAME} with other settings: review it or pass --replace`);
  holder[SERVER_NAME] = ours ? { ...current, url, ...(missing ? { headers } : {}) } : desired;
  data.mcp = legacyStyle ? holder : { ...mcp, servers: holder };
  if (!data.$schema) data.$schema = 'https://opencode.ai/config.json';
  return { text: JSON.stringify(data, null, 2) + '\n', action: text === null ? 'create' : 'update' };
}

const read = path => { try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

export function planRegistration(clients, resource, { env = process.env, replace = false, hooks = true, bin, profile = false, all = false } = {}) {
  // Without a Kairos server the memory is only local: the capture is registered, the MCP is not.
  const url = resource ? `${resource}/mcp/` : null;
  const changes = [], steps = [];
  const add = (client, path, merge) => {
    const before = read(path);
    const merged = merge(before);
    if (merged.action !== 'unchanged') {
      const existing = changes.find(change => change.path === path);
      if (existing) { existing.after = merge(existing.after).text; }
      else changes.push({ client, path, before, after: merged.text, action: merged.action });
    }
  };
  for (const client of clients) {
    if (!CLIENTS.includes(client)) throw usage(`--client must be ${CLIENTS.join(', ')} or all`);
    if (client === 'claude') {
      const plugin = hooks && pluginOn('claude', env);
      if (hooks) add('claude', claudeSettings(env), text => plugin ? withoutHooks(text, 'claude') : mergeHooks(text, 'claude', { bin }));
      if (plugin) steps.push(t('Claude Code: the kairos-mem plugin is on and already captures, so its hooks are not registered', 'Claude Code: el plugin kairos-mem está activo y ya captura, así que no se registran sus hooks'));
      if (url) steps.push(`Claude Code: claude mcp add --transport http --scope user ${SERVER_NAME} ${url}${profile ? ` --header "${PROFILE_HEADER}: ${PROFILE}"` : ''}  ${t('(then /mcp to log in)', '(después, /mcp para iniciar sesión)')}`);
      continue;
    }
    if (client === 'cursor') {
      // With `all`, a file of Cursor that needs the user must not stop the other clients.
      const addCursor = (name, merge) => {
        try { add('cursor', join(cursorHome(env), name), merge); return true; }
        catch (error) {
          if (!all || error.code !== 'usage') throw error;
          steps.push(t(`Cursor: ${name} was not changed: ${error.message}`, `Cursor: no se ha cambiado ${name}: ${error.message}`));
          return false;
        }
      };
      if (hooks) addCursor('hooks.json', text => mergeCursorHooks(text, { bin }));
      if (url && addCursor('mcp.json', text => mergeCursorMcp(text, url, { replace, profile }))) steps.push(t(`Cursor: log in to ${SERVER_NAME} in Customize, in the MCP servers`, `Cursor: inicia sesión en ${SERVER_NAME} en Customize, en los servidores MCP`));
      continue;
    }
    if (client === 'codex' && hooks) {
      const plugin = pluginOn('codex', env);
      add('codex', codexHooks(env), text => plugin ? withoutHooks(text, 'codex') : mergeHooks(text, 'codex', { bin }));
      if (plugin) steps.push(t('Codex: the kairos-mem plugin is on, so its hooks are not registered apart', 'Codex: el plugin kairos-mem está activo, así que no se registran sus hooks aparte'));
      steps.push(t('Codex: when you open it, approve the hooks of kairos-mem (/hooks). Until then it captures nothing', 'Codex: al abrirlo, aprueba los hooks de kairos-mem (/hooks). Hasta entonces no captura nada'));
    }
    const path = client === 'codex' ? codexConfig(env) : openCodeConfig(env);
    if (client === 'opencode' && existsSync(`${path}c`)) {
      steps.push(`${t(`OpenCode: your configuration is ${path}c (with comments); add by hand ${JSON.stringify(packageRoot)} to "plugins"`,
        `OpenCode: tu configuración es ${path}c (con comentarios); añade a mano ${JSON.stringify(packageRoot)} a "plugins"`)}${url ? ` ${t('and', 'y')} mcp.servers.${SERVER_NAME} = ${JSON.stringify({ type: 'remote', url, ...(profile ? { headers: { [PROFILE_HEADER]: PROFILE } } : {}) })}` : ''}`);
      continue;
    }
    if (url) add(client, path, text => client === 'codex' ? mergeCodex(text, url, { replace, profile }) : mergeOpenCode(text, url, { replace, profile }));
    if (client === 'opencode' && hooks) add('opencode', path, text => mergeOpenCodePlugin(text, { configDir: dirname(path) }));
    if (url) steps.push(client === 'codex' ? `Codex: codex mcp login ${SERVER_NAME}` : `OpenCode: opencode mcp auth ${SERVER_NAME}`);
  }
  if (!url) steps.push(t('Local memory only. To add the Kairos MCP, repeat with --url and --project.', 'Memoria solo local. Para añadir el MCP de Kairos, repite con --url y --project.'));
  return { url, changes, steps };
}

// Writes each change atomically, after a backup of the previous file next to it.
export function applyRegistration(plan, { now = Date.now() } = {}) {
  for (const change of plan.changes) {
    mkdirSync(dirname(change.path), { recursive: true });
    if (change.before !== null) copyFileSync(change.path, `${change.path}.kairos-mem-${now}.bak`);
    const temporary = `${change.path}.${randomBytes(6).toString('hex')}.tmp`;
    // Never wider than the file it replaces (a client config may hold API keys): 0600 for a new one.
    let mode = 0o600;
    try { mode = statSync(change.path).mode & 0o777; } catch { /* new file */ }
    writeFileSync(temporary, change.after, { mode });
    renameSync(temporary, change.path);
  }
  return plan.changes.map(({ client, path, action }) => ({ client, path, action }));
}
