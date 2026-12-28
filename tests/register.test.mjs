// T-31b: registration of Kairos's remote MCP in clients used without the plugin.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyRegistration, hookCommand, mergeCodex, mergeHooks, mergeOpenCode, mergeOpenCodePlugin, packageRoot, planRegistration, toolProfile } from '../lib/register.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const URL_ = 'https://kairos.example.com/mcp/';
const usage = fn => assert.throws(fn, error => error instanceof ContractError && error.code === 'usage');
let home, env;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-reg-'));
  env = { CODEX_HOME: join(home, 'codex'), XDG_CONFIG_HOME: join(home, 'config'), CLAUDE_CONFIG_DIR: join(home, 'claude'), LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
});

test('Codex: creates, appends, keeps everything else, and is idempotent', () => {
  assert.deepEqual(mergeCodex(null, URL_), { text: `[mcp_servers.kairos]\nurl = "${URL_}"\n`, action: 'create' });
  const existing = 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n';
  const merged = mergeCodex(existing, URL_);
  assert.equal(merged.text, `${existing}\n[mcp_servers.kairos]\nurl = "${URL_}"\n`);
  assert.equal(mergeCodex(merged.text, URL_).action, 'unchanged');
});

test('Codex: another kairos table is only replaced with --replace, and only that table', () => {
  const text = 'a = 1\n[mcp_servers."kairos"]\ncommand = "node"\nargs = ["bridge"]\n[mcp_servers.other]\nurl = "x"\n';
  usage(() => mergeCodex(text, URL_));
  const replaced = mergeCodex(text, URL_, { replace: true }).text;
  assert.equal(replaced, `a = 1\n[mcp_servers.kairos]\nurl = "${URL_}"\n\n[mcp_servers.other]\nurl = "x"\n`);
});

test('an entry from before without the final slash gets it, and keeps the rest', () => {
  const old = URL_.slice(0, -1), header = 'http_headers = { "X-Kairos-Tool-Profile" = "agent" }';
  for (const newline of ['\n', '\r\n']) {
    const text = ['a = 1', '[mcp_servers.kairos]', '# mine', `url = "${old}" # note`, header, '', '[mcp_servers.other]', `url = "${old}"`, ''].join(newline);
    for (const profile of [false, true]) {
      const merged = mergeCodex(text, URL_, { profile });
      assert.deepEqual(merged, { text: text.replaceAll('\r\n', '\n').replace(`"${old}" # note`, `"${URL_}" # note`), action: 'update' });
      assert.equal(mergeCodex(merged.text, URL_, { profile }).action, 'unchanged');
    }
  }
  assert.equal(mergeCodex(`[mcp_servers.kairos]\nurl = "${old}"\n`, URL_, { profile: true }).text, `[mcp_servers.kairos]\nurl = "${URL_}"\n${header}\n`);
  usage(() => mergeCodex(`[mcp_servers.kairos]\nurl = "${old}"\nbearer_token_env_var = "K"\n`, URL_));

  const entry = { type: 'remote', url: old, enabled: false, oauth: { scope: 'read' } }, headers = { 'x-kairos-tool-profile': 'agent' };
  for (const profile of [false, true]) for (const mine of [entry, { ...entry, headers }]) {
    const merged = mergeOpenCode(JSON.stringify({ mcp: { servers: { kairos: mine } } }), URL_, { profile });
    const wanted = { ...mine, url: URL_, ...(profile && !mine.headers ? { headers: { 'X-Kairos-Tool-Profile': 'agent' } } : {}) };
    assert.deepEqual([merged.action, JSON.parse(merged.text).mcp.servers.kairos], ['update', wanted]);
    assert.equal(mergeOpenCode(merged.text, URL_, { profile }).action, 'unchanged');
  }
  usage(() => mergeOpenCode(JSON.stringify({ mcp: { servers: { kairos: { ...entry, headers: { Authorization: 'x' } } } } }), URL_));
  usage(() => mergeOpenCode(JSON.stringify({ mcp: { servers: { kairos: { ...entry, url: 'https://other.example.com/mcp' } } } }), URL_));
});

test('OpenCode: our server goes under mcp.servers, or is updated where version 1 had it; idempotent, no JSONC', () => {
  const created = JSON.parse(mergeOpenCode(null, URL_).text);
  assert.deepEqual(created.mcp, { servers: { kairos: { type: 'remote', url: URL_ } } });
  // The servers of version 1, straight under mcp, which OpenCode 2 also reads: the ones of others stay as they are.
  const other = { type: 'local', command: ['x'] }, added = JSON.parse(mergeOpenCode(JSON.stringify({ mcp: { other }, theme: 'dark' }), URL_).text);
  assert.deepEqual([added.mcp, added.theme], [{ other, servers: { kairos: { type: 'remote', url: URL_ } } }, 'dark']);
  const old = JSON.stringify({ mcp: { other, kairos: { type: 'remote', url: 'https://kairos.example.com/mcp', enabled: false } } }), updated = mergeOpenCode(old, URL_);
  assert.deepEqual(JSON.parse(updated.text).mcp, { other, kairos: { type: 'remote', url: URL_, enabled: false } });
  assert.equal(mergeOpenCode(updated.text, URL_).action, 'unchanged');
  usage(() => mergeOpenCode(JSON.stringify({ mcp: { kairos: other } }), URL_));
  assert.equal(mergeOpenCode(JSON.stringify({ mcp: { servers: { kairos: { type: 'remote', url: URL_, disabled: true } } } }), URL_).action, 'unchanged');
  assert.equal(mergeOpenCode(mergeOpenCode(null, URL_).text, URL_).action, 'unchanged');
  usage(() => mergeOpenCode('{"mcp": {"servers": {"kairos": {"type": "local", "command": ["old"]}}}}', URL_));
  usage(() => mergeOpenCode('{ // comment\n}', URL_));
});

test('Claude Code: its MCP config is never edited (only the command is given); its hooks go to settings.json', () => {
  assert.deepEqual(planRegistration(['claude'], 'https://kairos.example.com', { env, hooks: false }).changes, []);
  const plan = planRegistration(['claude'], 'https://kairos.example.com', { env, bin: '/opt/kairos-mem/bin/kairos-mem.mjs' });
  assert.deepEqual(plan.changes.map(change => change.path), [join(env.CLAUDE_CONFIG_DIR, 'settings.json')]);
  assert.equal(plan.steps[0], `Claude Code: claude mcp add --transport http --scope user kairos ${URL_}  (después, /mcp para iniciar sesión)`);
});

test('an OpenCode config with comments (.jsonc) is left for the user', () => {
  mkdirSync(join(env.XDG_CONFIG_HOME, 'opencode'), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, 'opencode', 'opencode.jsonc'), '{}');
  const plan = planRegistration(['opencode'], 'https://kairos.example.com', { env });
  assert.deepEqual(plan.changes, []);
  assert.match(plan.steps[0], /añade a mano/);
});

test('apply backs up a file it changes and writes it atomically', () => {
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(join(env.CODEX_HOME, 'config.toml'), 'model = "o3"\n');
  const written = applyRegistration(planRegistration(['codex', 'opencode'], 'https://kairos.example.com', { env }), { now: 1 });
  // codex: hooks.json created and config.toml updated; opencode: MCP and plugin in one file.
  assert.deepEqual(written.map(item => [item.client, item.action]), [['codex', 'create'], ['codex', 'update'], ['opencode', 'create']]);
  assert.equal(readFileSync(join(env.CODEX_HOME, 'config.toml.kairos-mem-1.bak'), 'utf8'), 'model = "o3"\n');
  assert.match(readFileSync(join(env.CODEX_HOME, 'config.toml'), 'utf8'), /\[mcp_servers\.kairos\]/);
  assert.ok(existsSync(join(env.XDG_CONFIG_HOME, 'opencode', 'opencode.json')));
  assert.equal(readdirSync(env.CODEX_HOME).some(name => name.endsWith('.tmp')), false);
});

test('as a command: setup --client all previews, then --yes writes and gives the login steps', async () => {
  const repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
  const cli = async (...args) => {
    const child = spawn(process.execPath, [BIN, 'setup', ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    const [code] = await once(child, 'close');
    return { code, json: JSON.parse(out) };
  };
  const binding = ['--url', 'https://kairos.example.com', '--project', 'my-project', '--client', 'all'];
  const preview = await cli(...binding);
  assert.equal(preview.json.status, 'preview');
  assert.deepEqual(preview.json.clients.map(item => item.client), ['claude', 'codex', 'codex', 'opencode', 'cursor', 'cursor']);
  assert.equal(existsSync(join(env.CODEX_HOME, 'config.toml')), false);
  const applied = await cli(...binding, '--yes');
  assert.equal(applied.json.status, 'applied');
  assert.equal(applied.json.next_steps.length, 5);
  assert.ok(existsSync(join(env.CODEX_HOME, 'config.toml')));
  assert.equal((await cli('--client', 'codex')).code, 0);  // the binding is already in the project file
  assert.equal((await cli('--client', 'codex opencode')).code, 0, 'how PowerShell passes codex,opencode');
  assert.equal((await cli(...binding.slice(0, 4), '--client', 'vim')).code, 64);
});

test('hooks: every event gets kairos-mem once, other hooks stay, an old path is replaced, Claude prompt capture is async', () => {
  const bin = '/opt/kairos-mem/bin/kairos-mem.mjs';
  const existing = JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool stop' }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: '"node" "/old/kairos-mem.mjs" hook --runtime claude --event SessionEnd' }] }] } });
  const merged = JSON.parse(mergeHooks(existing, 'claude', { bin, node: 'node' }).text);
  assert.equal(merged.model, 'x');
  assert.deepEqual(merged.hooks.Stop.flatMap(group => group.hooks.map(hook => [hook.command, hook.async])), [['other-tool stop', undefined], [hookCommand('claude', 'Stop', { bin, node: 'node' }), true]]);
  assert.deepEqual(merged.hooks.SessionEnd.flatMap(group => group.hooks.map(hook => hook.command)), [hookCommand('claude', 'SessionEnd', { bin, node: 'node' })]);
  assert.equal(merged.hooks.UserPromptSubmit[0].hooks[0].async, true);
  assert.equal(merged.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact');
  assert.equal(mergeHooks(JSON.stringify(merged), 'claude', { bin, node: 'node' }).action, 'unchanged');
  assert.equal(JSON.parse(mergeHooks(null, 'codex', { bin, node: 'node' }).text).hooks.UserPromptSubmit[0].hooks[0].async, undefined);
  usage(() => mergeHooks('{ // comment', 'claude', { bin }));
  // Codex warns above 3 s: repeating the setup corrects the 5 of before.
  const codex = JSON.parse(mergeHooks(null, 'codex', { bin, node: 'node' }).text);
  assert.deepEqual(Object.values(codex.hooks).map(([group]) => group.hooks[0].timeout), [30, 15, 15, 3]);
  codex.hooks.SessionEnd[0].hooks[0].timeout = 5;
  const corrected = mergeHooks(JSON.stringify(codex), 'codex', { bin, node: 'node' });
  assert.deepEqual([JSON.parse(corrected.text).hooks.SessionEnd.map(group => group.hooks[0].timeout), mergeHooks(corrected.text, 'codex', { bin, node: 'node' }).action], [[3], 'unchanged']);
});

test('hooks: the events kairos-mem no longer uses lose our old entries and keep everyone else\'s', () => {
  const bin = '/opt/kairos-mem/bin/kairos-mem.mjs', options = { bin, node: 'node' };
  const old = event => ({ type: 'command', command: `"node" "/old/kairos-mem.mjs" hook --runtime claude --event ${event}` });
  const current = JSON.parse(mergeHooks(null, 'claude', options).text);
  assert.deepEqual(Object.keys(current.hooks), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
  const other = { type: 'command', command: 'other-tool' };
  current.hooks.PostToolUse = [{ matcher: 'Edit', hooks: [other, old('PostToolUse')] }, { hooks: [old('PostToolUse')] }];
  current.hooks.PreCompact = [{ hooks: [other] }];
  const { text, action } = mergeHooks(JSON.stringify(current), 'claude', options);
  assert.equal(action, 'update');
  const { hooks } = JSON.parse(text);
  assert.deepEqual(hooks.PostToolUse, [{ matcher: 'Edit', hooks: [other] }]);
  assert.deepEqual(hooks.PreCompact, [{ hooks: [other] }]);
  assert.equal(mergeHooks(text, 'claude', options).action, 'unchanged');
});

test('OpenCode loads kairos-mem from its folder, once', () => {
  const merge = (data, root = packageRoot) => { const { text, action } = mergeOpenCodePlugin(data === null ? null : JSON.stringify(data), { root }); return { action, data: JSON.parse(text) }; };
  assert.deepEqual(merge(null).data.plugins, [packageRoot]);
  assert.equal(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).name, '@daycry/kairos-mem');
  assert.deepEqual(merge({ plugins: ['other', { package: 'x' }] }).data.plugins, ['other', { package: 'x' }, packageRoot]);
  // The key of version 1, which OpenCode 2 also loads: the ones of others stay there, and ours moves.
  const old = merge({ plugin: ['other', packageRoot, ['./y.ts', {}]] }).data;
  assert.deepEqual([old.plugin, old.plugins], [['other', ['./y.ts', {}]], [packageRoot]]);
  assert.equal(merge({ plugins: [packageRoot] }).action, 'unchanged');
  // The npm name, a version of the plugin cache that is gone and a duplicate become one entry; others stay.
  for (const old of ['@daycry/kairos-mem', '@daycry/kairos-mem@1.0.0', '/gone/cache/kairos-mem/kairos-mem/1.0.0-alpha.0', 'C:\\gone\\node_modules\\@daycry\\kairos-mem', { package: '@daycry/kairos-mem' }]) {
    assert.deepEqual(merge({ plugins: [old, 'other', packageRoot] }).data.plugins, ['other', packageRoot], JSON.stringify(old));
  }
  // Someone else's are never removed for their name.
  const mine = join(home, 'fork', 'kairos-mem');
  mkdirSync(mine, { recursive: true });
  const theirs = ['my-kairos-memory', '/x/kairos-mem-tools', '/gone/kairos-mem', 'github:other/kairos-mem', 'git+https://github.com/other/kairos-mem', './plugins/kairos-mem', mine];
  assert.deepEqual(merge({ plugins: theirs }).data.plugins, [...theirs, packageRoot]);
  for (const text of ['null', '[]', '{"plugins":"x"}', '{"plugin":{}}']) usage(() => mergeOpenCodePlugin(text));
});

test('without a Kairos server the capture is registered and the MCP is not', () => {
  const plan = planRegistration(['claude', 'codex', 'opencode'], null, { env, bin: '/x/kairos-mem.mjs' });
  assert.deepEqual(plan.changes.map(change => change.client), ['claude', 'codex', 'opencode']);
  for (const change of plan.changes) assert.equal(/mcp_servers|"mcp"|null\/mcp/.test(change.after), false, change.path);
  assert.deepEqual(plan.steps, [plan.steps.find(step => step.includes('/hooks')), 'Memoria solo local. Para añadir el MCP de Kairos, repite con --url y --project.']);
});

test('a config with an unexpected shape is left for the user, never rewritten', () => {
  for (const text of ['[mcp_servers]\nkairos = { url = "https://x/mcp" }\n', '[mcp_servers]\nkairos.url = "https://x/mcp"\n',
    'mcp_servers = { a = { command = "x" } }\n', 'mcp_servers.kairos.url = "https://x/mcp"\n', '[mcp_servers.kairos.env]\nA = "1"\n',
    "[mcp_servers.'kairos']\nurl = \"https://x/mcp\"\n", '["mcp_servers".kairos]\nurl = "https://x/mcp"\n']) usage(() => mergeCodex(text, URL_));
  for (const text of ['[mcp_servers]\nother = { command = "x" }\n', '[tools]\nkairos = true\n']) assert.equal(mergeCodex(text, URL_).action, 'update');
  for (const hooks of [[], 'x', { SessionStart: { hooks: [] } }]) usage(() => mergeHooks(JSON.stringify({ hooks }), 'claude', { bin: '/b/kairos-mem.mjs' }));
  for (const mcp of [[], 'x', { servers: [] }]) usage(() => mergeOpenCode(JSON.stringify({ mcp }), URL_));
});

test('OpenCode: an old entry of ours leaves the other key too, and only ours', () => {
  const merged = JSON.parse(mergeOpenCodePlugin('{"plugin":["@daycry/kairos-mem"],"plugins":["b"]}').text);
  assert.deepEqual([merged.plugin, merged.plugins], [undefined, ['b', packageRoot]]);
  const kept = JSON.parse(mergeOpenCodePlugin(JSON.stringify({ plugin: ['a', '@daycry/kairos-mem'], plugins: [packageRoot] })).text);
  assert.deepEqual([kept.plugin, kept.plugins], [['a'], [packageRoot]]);
});

test('Codex: setup says that its hooks need approval', () => {
  assert.ok(planRegistration(['codex'], null, { env, bin: '/b/kairos-mem.mjs' }).steps.some(step => step.includes('/hooks')));
});

describe('the short list of tools', () => {
  const profile = true, header = 'http_headers = { "X-Kairos-Tool-Profile" = "agent" }';

  test('Codex: it is asked for, added to our entry from before, and never written twice', () => {
    const fresh = mergeCodex(null, URL_, { profile });
    assert.equal(fresh.text, `[mcp_servers.kairos]\nurl = "${URL_}"\n${header}\n`);
    const before = `model = "o3"\n[mcp_servers.kairos]\n# mine\nurl = "${URL_}"\n\n[tools]\na = 1\n`;
    const after = mergeCodex(before, URL_, { profile });
    assert.equal(after.text, before.replace(`"${URL_}"\n`, `"${URL_}"\n${header}\n`));
    for (const options of [{ profile }, {}]) assert.equal(mergeCodex(after.text, URL_, options).action, 'unchanged');
    // Codex rewrites the headers as a table of their own.
    const table = `[mcp_servers.kairos]\nurl = "${URL_}"\n\n[mcp_servers.kairos.http_headers]\nX-Kairos-Tool-Profile = "agent"\n`;
    assert.equal(mergeCodex(table, URL_, { profile }).action, 'unchanged');
    assert.equal(mergeCodex(table, 'https://other.example.com/mcp', { profile, replace: true }).text.includes(header), false);
  });

  test('OpenCode: it is asked for, added to our entry from before, and other headers are left alone', () => {
    const headers = { 'X-Kairos-Tool-Profile': 'agent' };
    const before = JSON.stringify({ mcp: { servers: { kairos: { type: 'remote', url: URL_, enabled: true } } } });
    const after = mergeOpenCode(before, URL_, { profile });
    assert.deepEqual(JSON.parse(after.text).mcp.servers.kairos, { type: 'remote', url: URL_, enabled: true, headers });
    for (const options of [{ profile }, {}]) assert.equal(mergeOpenCode(after.text, URL_, options).action, 'unchanged');
    usage(() => mergeOpenCode(JSON.stringify({ mcp: { servers: { kairos: { type: 'remote', url: URL_, headers: { Authorization: 'x' } } } } }), URL_, { profile }));
  });

  test('only a server that announces it gets it', () => {
    const cache = features => ({ answer: { features } });
    assert.equal(toolProfile(cache({ tool_profiles: ['agent'] })), true);
    for (const value of [null, cache(null), cache({}), cache({ tool_profiles: 'agent' }), cache({ tool_profiles: ['other'] })]) assert.equal(toolProfile(value), false);
    const steps = value => planRegistration(['claude'], 'https://kairos.example.com', { env, bin: BIN, profile: value }).steps[0];
    assert.match(steps(true), /--header "X-Kairos-Tool-Profile: agent"/);
    assert.equal(steps(false).includes('--header'), false);
  });
});

test('where the plugin is on, setup adds no hooks and removes the ones it had added', () => {
  const run = client => planRegistration([client], null, { env, bin: BIN });
  const theirs = { hooks: [{ type: 'command', command: 'other' }] };
  for (const [client, file, on, off] of [
    ['claude', join(env.CLAUDE_CONFIG_DIR, 'settings.json')],
    ['codex', join(env.CODEX_HOME, 'hooks.json'), '[plugins."kairos-mem@kairos-mem"]\nenabled = true\n', '[plugins."kairos-mem@kairos-mem"]\nenabled = false\n[other]\nenabled = true\n'],
  ]) {
    mkdirSync(join(file, '..'), { recursive: true });
    const plugin = enabled => {
      if (client === 'codex') { writeFileSync(join(env.CODEX_HOME, 'config.toml'), enabled ? on : off); return {}; }
      return { enabledPlugins: { 'kairos-mem@kairos-mem': enabled } };
    };
    const before = mergeHooks(JSON.stringify({ ...plugin(false), hooks: { SessionEnd: [theirs] } }), client, { bin: BIN }).text;
    writeFileSync(file, before);
    assert.deepEqual(run(client).changes, [], `${client}: the plugin is off`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(before), ...plugin(true) }));
    const [change] = run(client).changes;
    assert.deepEqual(JSON.parse(change.after).hooks, { SessionEnd: [theirs] }, client);
    writeFileSync(file, change.after);
    assert.deepEqual(run(client).changes, [], client);
    assert.ok(run(client).steps.some(step => step.includes('el plugin kairos-mem está activo')));
  }
});
