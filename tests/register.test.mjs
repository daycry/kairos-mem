// T-31b: registration of Kairos's remote MCP in clients used without the plugin.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyRegistration, hookCommand, mergeCodex, mergeHooks, mergeOpenCode, mergeOpenCodePlugin, planRegistration } from '../lib/register.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const URL_ = 'https://kairos.example.com/mcp';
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

test('OpenCode: V2 servers by default, the older style when the file uses it, idempotent, no JSONC', () => {
  const created = JSON.parse(mergeOpenCode(null, URL_).text);
  assert.deepEqual(created.mcp, { servers: { kairos: { type: 'remote', url: URL_ } } });
  const v1 = JSON.stringify({ mcp: { other: { type: 'local', command: ['x'] } }, theme: 'dark' });
  const kept = JSON.parse(mergeOpenCode(v1, URL_).text);
  assert.deepEqual(kept.mcp.kairos, { type: 'remote', url: URL_ });
  assert.equal(kept.theme, 'dark');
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
  assert.deepEqual(preview.json.clients.map(item => item.client), ['claude', 'codex', 'codex', 'opencode']);
  assert.equal(existsSync(join(env.CODEX_HOME, 'config.toml')), false);
  const applied = await cli(...binding, '--yes');
  assert.equal(applied.json.status, 'applied');
  assert.equal(applied.json.next_steps.length, 3);
  assert.ok(existsSync(join(env.CODEX_HOME, 'config.toml')));
  assert.equal((await cli('--client', 'codex')).code, 0);  // the binding is already in the project file
  assert.equal((await cli(...binding.slice(0, 4), '--client', 'vim')).code, 64);
});

test('hooks: every event gets kairos-mem once, other hooks stay, an old path is replaced, Claude prompt capture is async', () => {
  const bin = '/opt/kairos-mem/bin/kairos-mem.mjs';
  const existing = JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool stop' }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: '"node" "/old/kairos-mem.mjs" hook --runtime claude --event SessionEnd' }] }] } });
  const merged = JSON.parse(mergeHooks(existing, 'claude', { bin, node: 'node' }).text);
  assert.equal(merged.model, 'x');
  assert.deepEqual(merged.hooks.Stop.flatMap(group => group.hooks.map(hook => hook.command)), ['other-tool stop', hookCommand('claude', 'Stop', { bin, node: 'node' })]);
  assert.deepEqual(merged.hooks.SessionEnd.flatMap(group => group.hooks.map(hook => hook.command)), [hookCommand('claude', 'SessionEnd', { bin, node: 'node' })]);
  assert.equal(merged.hooks.UserPromptSubmit[0].hooks[0].async, true);
  assert.equal(merged.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact');
  assert.equal(mergeHooks(JSON.stringify(merged), 'claude', { bin, node: 'node' }).action, 'unchanged');
  assert.equal(JSON.parse(mergeHooks(null, 'codex', { bin, node: 'node' }).text).hooks.UserPromptSubmit[0].hooks[0].async, undefined);
  usage(() => mergeHooks('{ // comment', 'claude', { bin }));
});

test('OpenCode loads kairos-mem as an npm plugin, once', () => {
  const merged = JSON.parse(mergeOpenCodePlugin(JSON.stringify({ plugin: ['other'] })).text);
  assert.deepEqual(merged.plugin, ['other', '@daycry/kairos-mem']);
  assert.equal(mergeOpenCodePlugin(JSON.stringify(merged)).action, 'unchanged');
  assert.equal(mergeOpenCodePlugin(JSON.stringify({ plugin: ['@daycry/kairos-mem@1.0.0'] })).action, 'unchanged');
});
