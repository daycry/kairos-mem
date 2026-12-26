// Cursor: its hooks with the payloads its documentation describes (https://cursor.com/docs/hooks,
// 2026-12-23). No test here runs a real Cursor.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstCall, fromCursor } from '../lib/cursor.mjs';
import { CURSOR_EVENTS, applyRegistration, cursorCommand, cursorHome, mergeCursorHooks, mergeCursorMcp, planRegistration } from '../lib/register.mjs';
import { ContractError } from '../lib/errors.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { readRecords } from '../lib/journal/prompt.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const URL_ = 'https://kairos.example.com/mcp/';
const WINDOWS = process.platform === 'win32';
const usage = fn => assert.throws(fn, error => error instanceof ContractError && error.code === 'usage');
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let home, repo, elsewhere, env;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-cursor-'));
  repo = join(home, 'repo'); elsewhere = join(home, 'elsewhere');
  mkdirSync(repo); mkdirSync(elsewhere);
  spawnSync('git', ['init', '-q'], { cwd: repo });
  // On a loaded machine the 300 ms of the replay leave the close for the next start.
  mkdirSync(join(home, '.kairos'));
  writeFileSync(join(home, '.kairos', 'config.json'), JSON.stringify({ journal: { replay: { budget_ms: 5000 } } }));
  env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
});
after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });

// The base fields of every hook, plus those of each one.
const base = (more = {}) => ({ conversation_id: 'conv-1', generation_id: 'gen-1', model: 'm', cursor_version: '3.1.0',
  workspace_roots: [repo], user_email: 'someone@example.com', transcript_path: join(home, 'conv-1.jsonl'), ...more });
const start = (id = 'conv-1', more) => base({ hook_event_name: 'sessionStart', conversation_id: id, session_id: id, is_background_agent: false, composer_mode: 'agent', ...more });
const turn = (prompt, generation = 'gen-1', id = 'conv-1') => base({ hook_event_name: 'beforeSubmitPrompt', conversation_id: id, generation_id: generation, prompt, attachments: [] });
const end = (id = 'conv-1') => base({ hook_event_name: 'sessionEnd', conversation_id: id, session_id: id, reason: 'user_close', duration_ms: 10, final_status: 'completed' });

function finish(child, body) {
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  child.stdin.end(typeof body === 'string' ? body : JSON.stringify(body));
  return once(child, 'close').then(([code]) => ({ code, out, err }));
}
// Outside the project, as Cursor starts the hooks of a user or of a plugin.
const childEnv = extra => {
  const all = { ...process.env, ...env, KAIROS_MEM_LANG: 'en', ...extra };
  for (const key of ['CLAUDE_PROJECT_DIR', 'CURSOR_PROJECT_DIR']) if (!extra?.[key]) delete all[key];
  return all;
};
const hook = (event, body, { runtime = 'cursor', extra, cwd = elsewhere } = {}) =>
  finish(spawn(process.execPath, [BIN, 'hook', '--runtime', runtime, '--event', event], { cwd, env: childEnv(extra) }), body);
const turns = (id = 'conv-1') => readRecords(join(journalDirs(repo, env).prompts, `${id}.log`));
const stateFiles = () => { const dir = WINDOWS ? env.LOCALAPPDATA : env.XDG_STATE_HOME;
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(name => join(dir, String(name))).filter(name => statSync(name).isFile()) : []; };
// A close that ran out of its 350 ms stays in pending/, and for 5 s a start leaves it to the hook that wrote it.
const settle = () => { const { pending } = journalDirs(repo, env), old = new Date(Date.now() - 60000);
  for (const name of existsSync(pending) ? readdirSync(pending) : []) utimesSync(join(pending, name), old, old); };
const QUIET = { code: 0, out: '', err: '' };

describe('the hooks', () => {
  test('a session is captured and the next one gets it, without the email nor the transcript', async () => {
    assert.deepEqual(await hook('SessionStart', start()), QUIET);
    assert.deepEqual(await hook('UserPromptSubmit', turn('We decided to use SQLite for the cache.')), QUIET);
    assert.deepEqual(await hook('Stop', base({ hook_event_name: 'afterAgentResponse', text: 'The cache uses SQLite now and its tests pass.' })), QUIET);
    assert.deepEqual(await hook('Stop', base({ hook_event_name: 'stop', status: 'completed', loop_count: 0 }), { runtime: 'claude' }), QUIET);
    assert.deepEqual(await hook('SessionEnd', end()), QUIET);
    settle();
    const next = await hook('SessionStart', start('conv-2'));
    const answer = JSON.parse(next.out);
    assert.deepEqual([next.code, next.err, Object.keys(answer)], [0, '', ['additional_context']]);
    assert.match(answer.additional_context, /We decided to use SQLite for the cache/);
    assert.match(answer.additional_context, /result \(quote of the agent\): The cache uses SQLite now and its tests pass\./);
    const text = stateFiles().map(name => readFileSync(name, 'utf8')).join('\n');
    assert.match(text, /"runtime":"cursor"/);
    const found = await finish(spawn(process.execPath, [BIN, 'memory', 'journal', 'select', '--runtime', 'cursor'], { cwd: repo, env: childEnv() }), '');
    assert.deepEqual([found.code, /SQLite/.test(found.out)], [0, true]);
    assert.doesNotMatch(text, /someone@example\.com|conv-1\.jsonl/);
  });

  test('the hooks of Claude Code that Cursor also runs do not count twice', async () => {
    const both = (event, body) => Promise.all(['cursor', 'claude'].map(runtime => hook(event, body, { runtime, extra: { CLAUDE_PROJECT_DIR: repo } })));
    await both('SessionStart', start());
    await both('UserPromptSubmit', turn('We decided A.', 'gen-1'));
    await both('UserPromptSubmit', turn('We decided A.', 'gen-2'));
    assert.equal(turns().length, 2);
    await both('SessionEnd', end());
    settle();
    const outputs = (await both('SessionStart', start('conv-2'))).map(result => result.out).filter(Boolean);
    assert.equal(outputs.length, 1);
    assert.match(outputs[0], /We decided A/);
  });

  test('with only the hooks of Claude Code, the session is of Cursor and the answer has their format', async () => {
    const options = { runtime: 'claude', extra: { CLAUDE_PROJECT_DIR: repo } };
    await hook('UserPromptSubmit', turn('We decided B.'), options);
    await hook('SessionEnd', end(), options);
    settle();
    const answer = JSON.parse((await hook('SessionStart', start('conv-2'), options)).out);
    assert.match(answer.hookSpecificOutput.additionalContext, /We decided B/);
    assert.match(stateFiles().map(name => readFileSync(name, 'utf8')).join('\n'), /"runtime":"cursor"/);
  });

  test('without a project, or with something else, nothing is captured in the folder of the process', async () => {
    const lost = { workspace_roots: [] };
    for (const body of [{ ...turn('We decided C.'), ...lost }, { ...turn('We decided C.'), workspace_roots: [join(home, 'gone')] },
      { session_id: 'conv-1', prompt: 'We decided C.', cwd: repo }, 'not json', '', '[]']) assert.deepEqual(await hook('UserPromptSubmit', body, { cwd: repo }), QUIET);
    assert.deepEqual(await hook('SessionEnd', { ...end(), ...lost }, { cwd: repo }), QUIET);
    assert.deepEqual(await hook('SessionStart', { ...start(), ...lost }, { cwd: repo }), QUIET);
    assert.equal(turns().length, 0);
    assert.equal(existsSync(journalDirs(repo, env).queue), false);
  });

  test('a start from the plugin is recorded as such', async () => {
    await hook('SessionStart', start(), { extra: { CURSOR_PLUGIN_ROOT: join(BIN, '..', '..') } });
    assert.match(readFileSync(join(home, '.kairos', 'install.json'), 'utf8'), /"plugin"/);
  });

  test('CURSOR_PROJECT_DIR comes first, and a BOM before the JSON is ignored', async () => {
    const body = '\uFEFF' + JSON.stringify({ ...turn('We decided D.'), workspace_roots: [elsewhere] }) + '\r\n';
    assert.deepEqual(await hook('UserPromptSubmit', body, { extra: { CURSOR_PROJECT_DIR: repo } }), QUIET);
    assert.equal(turns().length, 1);
  });

  test('the registered command runs in the shell that Cursor uses, from a path with spaces and quotes', async () => {
    // In sh the path goes in double quotes, as in the other clients, so there it has no dollar.
    const folder = join(home, WINDOWS ? "it's O’Brien's $HOME copy" : "it's O’Brien's copy"), plain = join(home, 'copy');
    for (const name of ['bin', 'lib', 'vendor', 'contracts', 'package.json']) cpSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), join(plain, name), { recursive: true });
    renameSync(plain, folder);  // cpSync of Node 22 on Windows writes to another path when it has a ’
    const bin = join(folder, 'bin', 'kairos-mem.mjs');
    const command = cursorCommand('UserPromptSubmit', { bin });
    const said = 'La decisión: usar SQLite en la caché.';
    // On Windows, both ways of giving it the event: a pipe of PowerShell, and the input of the shell itself.
    const file = join(home, 'event.json');
    writeFileSync(file, JSON.stringify(turn(said, 'gen-1')));
    const shells = WINDOWS ? [`Get-Content -Raw -Encoding UTF8 '${file}' | ${command}`, command] : [command];
    for (const [index, line] of shells.entries()) {
      const child = WINDOWS ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', line], { cwd: elsewhere, env: childEnv() })
        : spawn('/bin/sh', ['-c', line], { cwd: elsewhere, env: childEnv() });
      assert.deepEqual(await finish(child, turn(said, `gen-${shells.length - 1 + index}`)), QUIET);
    }
    assert.deepEqual(turns().map(record => record.decisiones), shells.map(() => [said]));
  });
});

test('the project: the first folder that is one, and only an absolute path', () => {
  const root = roots => fromCursor(base({ workspace_roots: roots }), {}).root;
  assert.deepEqual([root([elsewhere, repo]), root([elsewhere]), root(['.', '..']), root([7, null, repo])], [repo, elsewhere, null, repo]);
  // Capture off is an answer of that project: the next one does not take its place.
  const off = join(home, 'off');
  mkdirSync(join(off, '.kairos'), { recursive: true });
  writeFileSync(join(off, '.kairos', 'project.json'), JSON.stringify({ schema: 1, capture: 'off' }));
  assert.equal(root([off, repo]), off);
});

test('the project: a path of a file address is accepted on Windows', () => {
  assert.equal(fromCursor(base(), {}).root, repo);
  if (WINDOWS) assert.equal(fromCursor(base({ workspace_roots: ['/' + repo.replaceAll('\\', '/')] }), {}).root, repo.replaceAll('\\', '/'));
  assert.equal(fromCursor(base({ workspace_roots: 'x' }), {}).root, null);
  assert.equal(fromCursor(base(), {}).payload.session_id, 'conv-1');
});

test('the first call: again after a while for a start, never for a turn, and always in doubt', () => {
  const dir = join(WINDOWS ? env.LOCALAPPDATA : env.XDG_STATE_HOME, 'kairos-mem', 'cursor');
  const now = Date.now(), first = (event, body, at = now) => firstCall(event, body, { env, now: at });
  assert.deepEqual([first('SessionStart', start()), first('SessionStart', start()), first('SessionStart', start('conv-2'))], [true, false, true]);
  assert.deepEqual([first('SessionStart', start(), now + 61000), first('SessionStart', start(), now + 62000)], [true, false]);
  assert.deepEqual([first('UserPromptSubmit', turn('x')), first('UserPromptSubmit', turn('x'), now + 3600000)], [true, false]);
  assert.deepEqual([first('UserPromptSubmit', turn('x', '')), first('UserPromptSubmit', turn('x', ''))], [true, true]);
  assert.deepEqual([first('SessionStart', {}), first('SessionStart', {})], [true, true]);
  // Only what is ours and older than a day goes away.
  const old = new Date(now - 2 * 86400000);
  writeFileSync(join(dir, 'notes.txt'), '');
  for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
  first('SessionStart', start('conv-3'));
  assert.deepEqual(readdirSync(dir).filter(name => name.length !== 32), ['notes.txt']);
  assert.equal(readdirSync(dir).length, 2);
});

describe('setup --client cursor', () => {
  const bin = '/opt/kairos-mem/bin/kairos-mem.mjs';

  test('adds the hooks, keeps the others, replaces ours and is idempotent', () => {
    const created = mergeCursorHooks(null, { bin });
    assert.equal(created.action, 'create');
    const data = JSON.parse(created.text);
    assert.deepEqual([data.version, Object.keys(data.hooks)], [1, Object.keys(CURSOR_EVENTS)]);
    assert.equal(mergeCursorHooks(created.text, { bin }).action, 'unchanged');
    const mine = { command: './audit.sh', loop_limit: 3 };
    assert.deepEqual(Object.values(data.hooks).map(([hook]) => hook.timeout), [30, 15, 15, 30]);
    const [own] = data.hooks.sessionStart;
    const before = '\uFEFF' + JSON.stringify({ version: 1, other: true, hooks: { stop: [mine], sessionStart: [{ ...own, timeout: 60 }, mine, own] } });
    const after = JSON.parse(mergeCursorHooks(before, { bin: '/new/kairos-mem.mjs' }).text);
    assert.deepEqual([after.other, after.hooks.stop, after.hooks.sessionStart.length, after.hooks.sessionStart[0].timeout, after.hooks.sessionStart[1]], [true, [mine], 2, 60, mine]);
    assert.match(after.hooks.sessionStart[0].command, /\/new\/kairos-mem\.mjs/);
    for (const text of ['// x\n{}', '[]', '{"hooks":[]}', '{"hooks":{"sessionStart":{}}}']) usage(() => mergeCursorHooks(text, { bin }));
  });

  test('the command: a call with single quotes on Windows, as the others elsewhere', () => {
    assert.ok(cursorCommand('SessionEnd', { node: "C:\\it's\\node.exe", bin: 'C:\\O’B\\kairos-mem.mjs', platform: 'win32' })
      .includes("{ & 'C:\\it''s\\node.exe' 'C:\\O’’B\\kairos-mem.mjs' hook --runtime cursor --event SessionEnd }"));
    assert.equal(cursorCommand('SessionEnd', { node: '/n', bin, platform: 'linux' }), `"/n" "${bin}" hook --runtime cursor --event SessionEnd`);
    for (const platform of ['win32', 'linux']) {
      const { text } = mergeCursorHooks(null, { bin, platform });
      assert.equal(JSON.parse(mergeCursorHooks(text, { bin: '/new/kairos-mem.mjs', platform }).text).hooks.sessionEnd.length, 1);
    }
  });

  test('the MCP server: created, corrected, and never over someone else’s', () => {
    const headers = { 'X-Kairos-Tool-Profile': 'agent' };
    assert.deepEqual(JSON.parse(mergeCursorMcp(null, URL_).text), { mcpServers: { kairos: { url: URL_ } } });
    const other = { mcpServers: { other: { command: 'x' }, kairos: { url: URL_.slice(0, -1) } } };
    const merged = mergeCursorMcp(JSON.stringify(other), URL_, { profile: true });
    assert.deepEqual(JSON.parse(merged.text).mcpServers, { other: { command: 'x' }, kairos: { url: URL_, headers } });
    for (const profile of [false, true]) assert.equal(mergeCursorMcp(merged.text, URL_, { profile }).action, 'unchanged');
    const keyed = JSON.stringify({ mcpServers: { kairos: { url: URL_, headers: { Authorization: 'Bearer ${env:K}' } } } });
    usage(() => mergeCursorMcp(keyed, URL_));
    assert.deepEqual(JSON.parse(mergeCursorMcp(keyed, URL_, { replace: true }).text).mcpServers.kairos, { url: URL_ });
    for (const text of ['{', '[]', '{"mcpServers":[]}']) usage(() => mergeCursorMcp(text, URL_));
  });

  test('writes in ~/.cursor, and the MCP only in a linked project', () => {
    assert.equal(cursorHome(env), join(home, '.cursor'));
    const local = planRegistration(['cursor'], null, { env, bin });
    assert.deepEqual(local.changes.map(change => change.path), [join(home, '.cursor', 'hooks.json')]);
    applyRegistration(planRegistration(['cursor'], 'https://kairos.example.com', { env, bin }));
    assert.deepEqual(readdirSync(join(home, '.cursor')).sort(), ['hooks.json', 'mcp.json']);
    assert.deepEqual(planRegistration(['cursor'], 'https://kairos.example.com', { env, bin }).changes, []);
    const [change] = planRegistration(['cursor'], 'https://kairos.example.com', { env, bin, profile: true }).changes;
    assert.deepEqual(JSON.parse(change.after).mcpServers.kairos.headers, { 'X-Kairos-Tool-Profile': 'agent' });
  });

  test('a file of Cursor that needs the user stops --client cursor, but not all', () => {
    mkdirSync(join(home, '.cursor'));
    writeFileSync(join(home, '.cursor', 'mcp.json'), '{ // mine\n}');
    usage(() => planRegistration(['cursor'], 'https://kairos.example.com', { env, bin }));
    const { changes, steps } = planRegistration(['cursor'], 'https://kairos.example.com', { env, bin, all: true });
    assert.deepEqual(changes.map(change => change.path), [join(home, '.cursor', 'hooks.json')]);
    assert.ok(steps.some(step => step.startsWith('Cursor:') && step.includes('mcp.json')));
    assert.equal(steps.some(step => step.includes('Customize')), false);
    // The command itself: only `all` goes on.
    const setup = client => spawnSync(process.execPath, [BIN, 'setup', '--client', client, '--url', 'https://kairos.example.com', '--project', 'p', '--json'], { cwd: repo, encoding: 'utf8', env: childEnv({ CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude') }) });
    assert.deepEqual([setup('cursor').status, setup('all').status], [64, 0]);
  });
});
