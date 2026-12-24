// A server, or a gateway in front of it, can answer with what it received: the credential never goes on from there.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { run } from '../lib/cli.mjs';
import { ContractError } from '../lib/errors.mjs';
import { knownSecret, scrubMessage, scrubSecrets, scrubValue, serverCodeOf } from '../lib/secrets.mjs';
import { startFakeKairos } from './helpers/fake-kairos.mjs';

const TOKEN = 'mpo_ECHO' + 'zQ7vK2pLm9'.repeat(4);
let kairos, root, home;
before(async () => { kairos = await startFakeKairos(); });
after(() => kairos.close());
beforeEach(() => {
  kairos.reset();
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-secrets-'));
  root = join(home, 'repo');
  mkdirSync(join(root, '.kairos'), { recursive: true });
  writeFileSync(join(root, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' }));
});
async function cli(...args) {
  let err = '';
  const { stdout, text, exit } = await run(args, { cwd: root, stdin: Readable.from([Buffer.from(args[0] === 'memory' ? '{"query":"x","scope":"server"}' : '{"query":"x"}')]), stderr: { write: part => { err += part; } },
    env: { ...process.env, KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url, LOCALAPPDATA: join(home, 'l'), XDG_STATE_HOME: join(home, 's') } });
  return { all: JSON.stringify(stdout ?? null) + (text ?? '') + err, json: stdout, exit };
}
const clean = (text, where) => { for (const form of [TOKEN, TOKEN.toUpperCase(), TOKEN.slice(0, 20), Buffer.from(TOKEN).toString('base64').slice(4, 30)]) assert.equal(text.toLowerCase().includes(form.toLowerCase()), false, where); };
const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath ?? item.path, item.name), 'utf8')).join('\n');
const ECHOES = { whole: `invalid token: Bearer ${TOKEN}`, alone: TOKEN, upper: TOKEN.toUpperCase(), cut: `seen ${TOKEN.slice(0, 24)}`, base64: `got ${Buffer.from(`Bearer ${TOKEN}`).toString('base64')}` };

for (const [name, echo] of Object.entries(ECHOES)) test(`an error that brings back the credential (${name}) shows none of it`, async () => {
  for (const status of [400, 401, 403, 409, 429, 500]) for (const body of [{ error: echo }, { error: { code: echo, message: echo } }]) {
    kairos.state.tool = () => ({ status, body });
    for (const args of [['call', 'search', '--json'], ['memory', 'search', '--json']]) {
      const { all, json, exit } = await cli(...args);
      assert.notEqual(exit, 0);
      assert.equal(json.error.server_code, undefined);
      clean(all, `${args.join(' ')} ${status}`);
    }
  }
  kairos.state.tool = () => ({ rpcError: { code: -1, message: echo, data: { code: echo } } });
  clean((await cli('call', 'search', '--json')).all, 'JSON-RPC');
  kairos.state.authMe = () => ({ status: 401, body: { error: echo } });
  clean((await cli('status', '--json', '--online')).all, 'status');
  clean((await cli('doctor', '--online', '--json')).all, 'doctor');
});

test('an answer that is right and brings the credential in a field shows and keeps none of it', async () => {
  kairos.state.authMe = () => ({ status: 200, body: { actor: { username: TOKEN }, key: { kind: TOKEN, scopes: ['read', TOKEN] }, capabilities: { projects: { 'my-project': { permissions: ['read', 'write'] }, [TOKEN]: {} }, features: { x: TOKEN } } } });
  kairos.state.tool = name => ({ result: { content: [{ type: 'text', text: TOKEN }], isError: false, structuredContent: name === 'capture_policy' ? { capture_mode: TOKEN } : { items: [{ ref: TOKEN, title: 'Good title', category: TOKEN, area: TOKEN }] } } });
  for (const args of [['status', '--json', '--online'], ['doctor', '--online', '--json'], ['memory', 'search', '--json'], ['call', 'search', '--json']]) {
    const { all, exit } = await cli(...args);
    assert.equal(exit, 0, all);
    clean(all, args.join(' '));
  }
  assert.match((await cli('memory', 'search', '--json')).all, /Good title/);
  clean(files(home), 'files');
});

test('a code of the server is a word; what is not a key stays as it is', () => {
  for (const code of ['forbidden', 'invalid_capture_text', 'RateLimited', 'access_denied', 'a.b-c']) assert.equal(serverCodeOf(code), code);
  for (const code of ['two words', 'mpo_abc', 'mp_abc', 'x'.repeat(65), 'a1'.repeat(13), '', 7, null, '\u001b[2J']) assert.equal(serverCodeOf(code), undefined);
  assert.equal(new ContractError('rejected', 'x', { serverCode: 'bad device_code X' }).toJSON().error.server_code, undefined);
  assert.equal(scrubMessage('cannot read /tmp_files1/x and mp_ is a prefix'), 'cannot read /tmp_files1/x and mp_ is a prefix');
  const value = { a: ['mpo_not_a_known_one'], b: undefined };
  assert.equal(scrubValue(value), value);
  assert.equal(scrubValue(undefined), undefined);
  assert.equal(scrubMessage('--project mp_kairos does not match C:/mp_projects/x'), '--project mp_kairos does not match C:/mp_projects/x');
  assert.equal(scrubMessage('seen mp_0123456789abcdef'), 'seen [redacted]');
  knownSecret('short');
  assert.equal(scrubSecrets('short'), 'short');
  knownSecret('a+b(c)$&-known');
  assert.equal(scrubSecrets('x a+b(c)$&-known y'), 'x [redacted] y');
  // Only texts and keys change: what JSON escapes is found, and a number stays a number.
  const odd = 'ab"cd\\ef gh1', digits = '12345678';
  assert.deepEqual(scrubValue({ [odd]: [`got ${odd}`, 912345678, { ok: true, none: null }], text: `n ${digits}` }, [odd, digits]),
    { '[redacted]': ['got [redacted]', 912345678, { ok: true, none: null }], text: 'n [redacted]' });
});

test('doctor warns when the address of Kairos is http and not of this computer', async () => {
  assert.doesNotMatch((await cli('doctor', '--json')).all, /viajan sin cifrar/);
  writeFileSync(join(root, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'http://kairos.example.test', project_id: 'my-project' }));
  assert.match((await cli('doctor', '--json')).all, /viajan sin cifrar/);
});
