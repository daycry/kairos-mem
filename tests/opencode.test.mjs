// The OpenCode plugin: turn capture, context once per session and the close on session.idle,
// all in-process and never throwing into OpenCode.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import KairosMem, { userText } from '../opencode/kairos-mem.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { replay } from '../lib/journal/materialize.mjs';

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

test('the context is injected once per session, and only in the system prompt', async () => {
  const hooks = await KairosMem({ directory: repo }, { env });
  await hooks['chat.message']({ sessionID: 'ses_1' }, message('Decidimos usar Bun.'));
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } });
  await replay(repo, { env });
  const output = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'ses_2' }, output);
  assert.equal(output.system.length, 1);
  assert.match(output.system[0], /Journal de sesión \(historial citado/);
  await hooks['experimental.chat.system.transform']({ sessionID: 'ses_2' }, output);
  assert.equal(output.system.length, 1);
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
