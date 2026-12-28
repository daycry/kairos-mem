// The OpenCode plugin: turn capture, the context in every request and the close at the end of each turn,
// all in-process and never throwing into OpenCode.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import plugin, { setup } from '../opencode/kairos-mem.mjs';
import { lastAnswer } from '../opencode/text.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { replay } from '../lib/journal/materialize.mjs';
import { packageRoot } from '../lib/register.mjs';
import { usageSummary } from '../lib/memory/usage.mjs';
import { openStore } from '../lib/store.mjs';

let home, env, repo;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-oc-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  spawnSync('git', ['-C', repo, 'init', '-q']);
});

// Checked against the real 2.0.12 and 2.6.7 with a fake model (scripts/clients-live.mjs): the shape of the
// events below is the one it sends.
function fakeOpenCode(directories, parents = {}, messages = {}) {
  const hooks = {}, disposed = [], queue = [];
  let wake;
  const push = event => { queue.push(event); wake?.(); };
  const ctx = {
    session: {
      get: async ({ sessionID }) => { if (!directories[sessionID]) throw new Error('not found'); return { id: sessionID, location: { directory: directories[sessionID] }, ...(parents[sessionID] ? { parentID: parents[sessionID] } : {}) }; },
      context: async ({ sessionID }) => messages[sessionID] ?? [],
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

test('the module is what OpenCode looks for', () => {
  assert.deepEqual([Object.keys(plugin).sort(), plugin.id, plugin.setup], [['id', 'setup'], 'kairos-mem', setup]);
});

test('the result of the session is the last answer of the agent', async () => {
  const store = openStore(repo, { env }), used = store.put({ kind: 'note', title: 't', body: 'b', source: { plugin: 'p', id: 'x' } }).entry;
  const text = `La cache usa ahora SQLite y sus pruebas pasan (${used.id}).`;
  const messages = [{ type: 'user', text: 'pregunta' }, { type: 'assistant', content: [{ type: 'reasoning', text: 'pienso' }, { type: 'text', text }] }, { type: 'system' }];
  assert.deepEqual([lastAnswer(messages), lastAnswer(messages.slice(0, 1)), lastAnswer(null), lastAnswer([null, { type: 'assistant' }])], [text, '', '', '']);
  const { ctx, hooks, push } = fakeOpenCode({ ses_1: repo }, {}, { ses_1: messages });
  const cleanup = await setup(ctx, { env });
  await hooks.prompt({ sessionID: 'ses_1', prompt: { text: 'Decidimos usar SQLite.' } });
  push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_1' } });
  await until(() => usageSummary(store)?.cited === 1);  // the memory that it names is counted, after the result
  await cleanup();
  const outbox = join(journalDirs(repo, env).queue, 'outbox'), [envelope] = readdirSync(outbox).filter(name => name.endsWith('.json'));
  assert.equal(JSON.parse(readFileSync(join(outbox, envelope), 'utf8')).runtime, 'opencode');
  await replay(repo, { env });
  assert.equal(openStore(repo, { env }).findBySource('kairos-mem', 'session/ses_1').data.journal.resultado, text);
});

test('a session is captured in its own project, and the next one gets its context in every request', async () => {
  const other = join(home, 'other');
  mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  const { ctx, hooks, disposed, push } = fakeOpenCode({ ses_1: repo, ses_2: repo, ses_3: other });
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

test('the start has 1 second for the pending closes, unless the user has set another time', async () => {
  const ids = ['ses_1', 'ses_2', 'ses_3'], { ctx, hooks, push } = fakeOpenCode(Object.fromEntries(ids.map(id => [id, repo])));
  const cleanup = await setup(ctx, { env });
  const start = async sessionID => { const event = { sessionID, system: [] }, began = performance.now(); await hooks.context(event); return { text: event.system.map(part => part.text).join(), ms: performance.now() - began }; };
  await hooks.prompt({ sessionID: 'ses_1', prompt: { text: 'Decidimos usar Bun.' } });
  push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_1' } });
  await until(() => closes(repo) === 1);
  mkdirSync(join(home, '.kairos'));
  const config = join(home, '.kairos', 'config.json');
  writeFileSync(config, JSON.stringify({ journal: { replay: { budget_ms: 0 } } }));
  assert.doesNotMatch((await start('ses_2')).text, /Decidimos usar Bun/);
  assert.equal(closes(repo), 1);
  writeFileSync(config, '{}');
  // Somebody else has the queue and does not let go: the wait shows the time that it has.
  writeFileSync(join(journalDirs(repo, env).queue, '.replay.lock'), JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 't' }));
  const { ms } = await start('ses_3');
  assert.ok(ms >= 950, `${ms} ms`);
  assert.equal(closes(repo), 1);
  await cleanup();
});

const logs = () => readdirSync(journalDirs(repo, env).prompts).filter(name => name.endsWith('.log')).sort();

test('subagents are neither captured nor given context', async () => {
  const { ctx, hooks, push } = fakeOpenCode({ main: repo, child: repo }, { child: 'main' });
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
});

test('a session that moves to another project is captured, and given context, where it is now', async () => {
  const other = join(home, 'moved');
  mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  const directories = { s: repo };
  const { ctx, hooks } = fakeOpenCode(directories);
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
  const { ctx } = fakeOpenCode({});
  ctx.event.subscribe = () => (async function* () { await new Promise(() => {}); yield null; })();
  ctx.session.hook = async () => ({ dispose: () => new Promise(() => {}) });
  const cleanup = await setup(ctx, { env });
  const started = Date.now();
  await cleanup();
  assert.ok(Date.now() - started < 10000);
});

test('an OpenCode that never answers does not block the prompt', async () => {
  const { ctx, hooks } = fakeOpenCode({});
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

test('an unknown session or a strange event never throws and writes nothing', async () => {
  const { ctx, hooks, push } = fakeOpenCode({});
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
