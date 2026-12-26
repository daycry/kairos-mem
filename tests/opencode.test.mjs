// The OpenCode plugin: turn capture, context once per session and the close on session.idle,
// all in-process and never throwing into OpenCode.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import plugin, { KairosMem, setup } from '../opencode/kairos-mem.mjs';
import { lastAnswer, userText } from '../opencode/text.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { replay } from '../lib/journal/materialize.mjs';
import { packageRoot } from '../lib/register.mjs';
import { usageSummary } from '../lib/memory/usage.mjs';
import { openStore } from '../lib/store.mjs';

let home, env, repo;
const message = text => ({ message: { role: 'user' }, parts: [{ type: 'text', text }, { type: 'file', url: 'x' }] });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-oc-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
});

test('a user message is captured without its text; session.idle closes the session', async () => {
  const hooks = await KairosMem({ directory: repo }, { env });
  await hooks['chat.message']({ sessionID: 'ses_1' }, message('Decidimos usar Bun. Algo privado que no se guarda.'));
  const dirs = journalDirs(repo, env);
  const log = readFileSync(join(dirs.prompts, 'ses_1.log'), 'utf8');
  assert.match(log, /Decidimos usar Bun\./);
  assert.equal(log.includes('privado'), false);
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
  const [envelope] = readdirSync(join(dirs.queue, 'outbox')).filter(name => name.endsWith('.json'));
  assert.equal(JSON.parse(readFileSync(join(dirs.queue, 'outbox', envelope), 'utf8')).runtime, 'opencode');
});

test('the same context goes in every request of the session, only in the system prompt', async () => {
  const hooks = await KairosMem({ directory: repo }, { env });
  await hooks['chat.message']({ sessionID: 'ses_1' }, message('Decidimos usar Bun.'));
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
  await replay(repo, { env });
  const output = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'ses_2' }, output);
  assert.equal(output.system.length, 1);
  assert.match(output.system[0], /Journal de sesión \(historial citado/);
  await hooks['experimental.chat.system.transform']({ sessionID: 'ses_2' }, output);
  assert.equal(output.system.length, 1);  // the same request is not given it twice
  // V1 rebuilds the system prompt for each request: without it the model would forget, and the prompt cache would miss.
  const next = { system: ['base'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'ses_2' }, next);
  assert.deepEqual(next.system, ['base', output.system[0]]);
});

test('bad input never throws into OpenCode and writes nothing', async () => {
  const hooks = await KairosMem({ directory: repo }, { env });
  await hooks['chat.message']({ sessionID: '../evil' }, message('Decidimos x.'));
  await hooks['chat.message']({}, null);
  await hooks.event({});
  await hooks['experimental.chat.system.transform']({ sessionID: 'ok' }, null);
  assert.equal(existsSync(journalDirs(repo, env).prompts), false);
  assert.equal(userText({ parts: [{ type: 'text', text: 'a', synthetic: true }] }), '');
});

test('the result of the session is the last answer, read from the messages of each version', async () => {
  const store = openStore(repo, { env }), used = store.put({ kind: 'note', title: 't', body: 'b', source: { plugin: 'p', id: 'x' } }).entry;
  const text = `La cache usa ahora SQLite y sus pruebas pasan (${used.id}).`;
  const v1 = [{ info: { role: 'user' }, parts: [{ type: 'text', text: 'pregunta' }] }, { info: { role: 'assistant' }, parts: [{ type: 'reasoning', text: 'pienso' }, { type: 'text', text }] }];
  const v2 = [{ type: 'user', text: 'pregunta' }, { type: 'assistant', content: [{ type: 'reasoning', text: 'pienso' }, { type: 'text', text }] }, { type: 'system' }];
  assert.deepEqual([lastAnswer(v1), lastAnswer(v2), lastAnswer(v1.slice(0, 1)), lastAnswer(null), lastAnswer([{ type: 'assistant' }])], [text, text, '', '', '']);
  const client = { session: { get: async ({ path }) => ({ data: { id: path.id } }), messages: async ({ path }) => ({ data: path.id === 'ses_1' ? v1 : [] }) } };
  const hooks = await KairosMem({ directory: repo, client }, { env });
  await hooks['chat.message']({ sessionID: 'ses_1' }, message('Decidimos usar SQLite.'));
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
  await replay(repo, { env });
  assert.equal(openStore(repo, { env }).findBySource('kairos-mem', 'session/ses_1').data.journal.resultado, text);
  assert.equal(usageSummary(store).cited, 1);  // and the memory that it names is counted
});

// OpenCode V2. Checked against the real 2.0.12 on 2026-12-22 with a fake model: the shape of the
// events below is the one it sends.
function fakeV2(directories, parents = {}) {
  const hooks = {}, disposed = [], queue = [];
  let wake;
  const push = event => { queue.push(event); wake?.(); };
  const ctx = {
    session: {
      get: async ({ sessionID }) => { if (!directories[sessionID]) throw new Error('not found'); return { id: sessionID, location: { directory: directories[sessionID] }, ...(parents[sessionID] ? { parentID: parents[sessionID] } : {}) }; },
      hook: async (name, callback) => { hooks[name] = callback; return { dispose: async () => { disposed.push(name); } }; },
    },
    event: { subscribe: ({ signal }) => (async function* () {
      signal.addEventListener('abort', () => wake?.());
      while (!signal.aborted) { while (queue.length) yield queue.shift(); await new Promise(resolve => { wake = resolve; }); }
    })() },
  };
  return { ctx, hooks, disposed, push };
}
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(check()); };
const closes = root => { try { return readdirSync(join(journalDirs(root, env).queue, 'outbox')).filter(name => name.endsWith('.json')).length; } catch { return 0; } };

test('the module works in V1 and V2, and exports no function V1 could take for another plugin', async () => {
  assert.deepEqual([plugin.id, plugin.setup, plugin.server], ['kairos-mem', setup, KairosMem]);
  assert.deepEqual(Object.keys(await import('../opencode/kairos-mem.mjs')).sort(), ['KairosMem', 'default', 'setup']);
});

test('V2: a session is captured in its own project, and the next one gets its context in every request', async () => {
  const other = join(home, 'other');
  mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  const { ctx, hooks, disposed, push } = fakeV2({ ses_1: repo, ses_2: repo, ses_3: other });
  const cleanup = await setup(ctx, { env });
  const draft = { sessionID: 'ses_1', prompt: { text: 'Decidimos usar Bun. Algo privado que no se guarda.' } };
  await hooks.prompt(draft);
  assert.equal(draft.prompt.text, 'Decidimos usar Bun. Algo privado que no se guarda.');  // the user's prompt is not touched
  assert.equal(readFileSync(join(journalDirs(repo, env).prompts, 'ses_1.log'), 'utf8').includes('privado'), false);
  push({ type: 'session.step.ended', data: { sessionID: 'ses_1' } });
  push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_1' } });
  await until(() => closes(repo) === 1);
  await replay(repo, { env });
  const request = async sessionID => { const event = { sessionID, system: [{ type: 'text', text: 'base' }] }; await hooks.context(event); return event.system; };
  const first = await request('ses_2');
  assert.equal(first.length, 2);
  assert.match(first[1].text, /Decidimos usar Bun\./);
  assert.deepEqual(await request('ses_2'), first);
  assert.equal((await request('ses_3')).length, 1);  // another project of the same server
  assert.equal(closes(other), 0);
  await cleanup();
  assert.deepEqual(disposed.sort(), ['context', 'prompt']);
});

const logs = () => readdirSync(journalDirs(repo, env).prompts).filter(name => name.endsWith('.log')).sort();

test('subagents are neither captured nor given context, in V2 and in V1', async () => {
  const { ctx, hooks, push } = fakeV2({ main: repo, child: repo }, { child: 'main' });
  const cleanup = await setup(ctx, { env });
  await hooks.prompt({ sessionID: 'main', prompt: { text: 'Decidimos A.' } });
  await hooks.prompt({ sessionID: 'child', prompt: { text: 'Decidimos borrar la base.' } });
  push({ type: 'session.execution.succeeded', data: { sessionID: 'child' } });
  push({ type: 'session.execution.succeeded', data: { sessionID: 'main' } });
  await until(() => closes(repo) === 1);
  await cleanup();
  assert.deepEqual(logs(), ['main.log']);
  const event = { sessionID: 'child', system: [] };
  await hooks.context(event);
  assert.deepEqual(event.system, []);
  let asked = 0;
  const client = { session: { get: async ({ path }) => { asked++; return { data: { id: path.id, ...(path.id === 'kid' ? { parentID: 'top' } : {}) } }; } } };
  const v1 = await KairosMem({ directory: repo, client }, { env });
  for (const sessionID of ['kid', 'top', 'kid']) await v1['chat.message']({ sessionID }, message('Decidimos B.'));
  assert.equal(asked, 2);
  const system = [];
  await v1['experimental.chat.system.transform']({ sessionID: 'kid' }, { system });
  assert.deepEqual(system, []);
  assert.deepEqual(logs(), ['main.log', 'top.log']);
});

test('V2: a session that moves to another project is captured, and given context, where it is now', async () => {
  const other = join(home, 'moved');
  mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  const directories = { s: repo };
  const { ctx, hooks } = fakeV2(directories);
  const cleanup = await setup(ctx, { env });
  await hooks.prompt({ sessionID: 's', prompt: { text: 'Decidimos A.' } });
  directories.s = other;
  await hooks.prompt({ sessionID: 's', prompt: { text: 'Decidimos B.' } });
  assert.match(readFileSync(join(journalDirs(repo, env).prompts, 's.log'), 'utf8'), /Decidimos A/);
  const log = readFileSync(join(journalDirs(other, env).prompts, 's.log'), 'utf8');
  assert.deepEqual([/Decidimos B/.test(log), /Decidimos A/.test(log)], [true, false]);
  await cleanup();
});

test('an event stream that ignores the abort, or a dispose that never ends, does not hold the exit of OpenCode', async () => {
  const { ctx } = fakeV2({});
  ctx.event.subscribe = () => (async function* () { await new Promise(() => {}); yield null; })();
  ctx.session.hook = async () => ({ dispose: () => new Promise(() => {}) });
  const cleanup = await setup(ctx, { env });
  const started = Date.now();
  await cleanup();
  assert.ok(Date.now() - started < 10000);
});

test('an OpenCode that never answers does not block the prompt', async () => {
  const { ctx, hooks } = fakeV2({});
  ctx.session.get = () => new Promise(() => {});
  const cleanup = await setup(ctx, { env });
  const started = Date.now();
  await hooks.prompt({ sessionID: 's', prompt: { text: 'Decidimos A.' } });
  assert.ok(Date.now() - started < 10000);
  await cleanup();
});

test('the folder setup registers has the entry OpenCode 2 looks for, and the sync runs with a real Node', async () => {
  const { default: entry } = await import(pathToFileURL(join(packageRoot, 'index.mjs')));
  assert.equal(entry, plugin);
  const { nodePath } = await import('../lib/background.mjs');
  assert.equal(nodePath({ PATH: '' }, { execPath: '/x/node', bun: undefined }), '/x/node');
  assert.equal(nodePath({ PATH: '' }, { execPath: '/x/opencode', bun: '1.3.0' }), null);
  const found = nodePath({ PATH: [home, dirname(process.execPath)].join(delimiter) }, { execPath: '/x/opencode', bun: '1.3.0' });
  assert.equal(found, join(dirname(process.execPath), process.platform === 'win32' ? 'node.exe' : 'node'));
});

test('a sync that cannot start never ends the client', () => {
  const script = `const { startDetached } = await import(${JSON.stringify(pathToFileURL(join(packageRoot, 'lib', 'background.mjs')).href)});
    await startDetached(${JSON.stringify(join(home, 'no-node-here'))}, [], {}); setTimeout(() => console.log('alive'), 300);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.deepEqual([result.status, result.stdout.trim()], [0, 'alive'], result.stderr);
});

test('V2: an unknown session or a strange event never throws and writes nothing', async () => {
  const { ctx, hooks, push } = fakeV2({});
  const cleanup = await setup(ctx, { env });
  await hooks.prompt({ sessionID: 'ses_9', prompt: { text: 'Decidimos x.' } });
  await hooks.prompt({ sessionID: '../evil', prompt: { text: 'Decidimos x.' } });
  await hooks.prompt({});
  const event = { sessionID: 'ses_9', system: [] };
  await hooks.context(event);
  await hooks.context({ sessionID: 'ses_9' });
  push(null); push({ type: 'session.execution.succeeded' });
  assert.deepEqual(event.system, []);
  assert.equal(existsSync(journalDirs(repo, env).prompts), false);
  await cleanup();
});
