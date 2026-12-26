// The real binary against a simulated Kairos: every contract command, every typed error and its
// exit code (contracts/cli/v1), checked against the published schemas. Each test gets its own
// home directory, so no test sees the user's ~/.kairos.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { EXIT, SCHEMAS, validate } from './helpers/json-schema.mjs';
import { AUTH_ME, SESSION_ID, startFakeKairos } from './helpers/fake-kairos.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const TOKEN = 'mpo_TEST_' + randomBytes(12).toString('hex');  // a fake token, never a real one
const LATER = '2027-03-16T10:00:00Z';
const EARLIER = '2020-01-01T00:00:00Z';

let kairos, home, project;

function environment(extra = {}) {
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_STATE_HOME: join(home, 'state'),
    PATH: process.env.PATH ?? process.env.Path ?? '' };
  for (const name of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name];
  return { ...env, ...extra };
}

// Runs the binary; checks that stdout is one JSON object (or empty) and that no output carries
// the token, except the stdout of `token`.
async function cli(args, { stdin, env, cwd = project } = {}) {
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env: environment(env), stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});  // a command that reads nothing can finish before this is written
  child.stdin.end(stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin));
  const [exit] = await once(child, 'close');
  assert.ok(!stderr.includes(TOKEN), 'stderr carries the token');
  if (args[0] !== 'token') assert.ok(!stdout.includes(TOKEN), 'stdout carries the token');
  const lines = stdout.split('\n').filter(Boolean);
  assert.ok(lines.length <= 1, `stdout has ${lines.length} lines: ${stdout}`);
  return { exit, json: lines.length ? JSON.parse(lines[0]) : undefined, stderr };
}

function expectOK({ exit, json, stderr }, schema) {
  assert.equal(exit, 0, `exit ${exit}: ${JSON.stringify(json)} ${stderr}`);
  assert.deepEqual(validate(SCHEMAS[schema], json), []);
  return json;
}

function expectError({ exit, json }, code, extra = {}) {
  assert.deepEqual(validate(SCHEMAS.error, json), [], JSON.stringify(json));
  assert.equal(json.error.code, code, json.error.message);
  assert.equal(exit, EXIT.errors[code]);
  for (const [name, value] of Object.entries(extra)) assert.equal(json.error[name], value, name);
  return json.error;
}

function bind(dir, { url = kairos.url, project_id = 'my-project', capture = 'summary' } = {}) {
  mkdirSync(join(dir, '.kairos'), { recursive: true });
  writeFileSync(join(dir, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url, project_id, capture, context: 'auto' }));
}

async function login({ expires_at = LATER, scope = 'read write', resource = kairos.url } = {}) {
  const { writeToken } = await import('../lib/tokens.mjs');
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home; process.env.USERPROFILE = home;  // os.homedir() follows these
  try { return writeToken({ resource, token: TOKEN, expires_at, scope }); }
  finally { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
}

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-home-'));
  project = join(home, 'work', 'my-project');
  mkdirSync(project, { recursive: true });
  kairos.reset();
  kairos.state.authMe = () => ({ status: 200, body: AUTH_ME });
  kairos.state.initialize = () => null;
  kairos.state.tool = () => ({ result: { content: [{ type: 'text', text: '{"items": []}' }], structuredContent: { items: [] }, isError: false } });
});

describe('version', () => {
  test('prints the package version and contract 1', async () => {
    const json = expectOK(await cli(['version', '--json']), 'version');
    assert.deepEqual(json, { version: PACKAGE.version, contract: '1', contracts: { cli: '1', memory: '1', enricher: '1' } });
  });
  test('without --json is a usage error', async () => { expectError(await cli(['version']), 'usage'); });
});

describe('status', () => {
  test('without a binding: nulls and no capture', async () => {
    const json = expectOK(await cli(['status', '--json']), 'status');
    assert.deepEqual(json, { logged_in: false, resource: null, project_id: null, scopes: [], expires_at: null, capture: false,
      kind: null, permissions: null, features: null, checked_at: null });
  });

  test('with a binding and no login: the binding, logged out', async () => {
    bind(project, { url: kairos.url + '/' });
    const json = expectOK(await cli(['status', '--json', '--root', project], { cwd: home }), 'status');
    assert.equal(json.logged_in, false);
    assert.equal(json.resource, kairos.url);
    assert.equal(json.project_id, 'my-project');
    assert.equal(json.capture, true);
    assert.equal(json.permissions, null);
  });

  test('capture off in the binding means kairos-mem does not capture', async () => {
    bind(project, { capture: 'off' });
    assert.equal(expectOK(await cli(['status', '--json']), 'status').capture, false);
  });

  test('logged in, offline: no network and no server fields yet', async () => {
    bind(project); await login({ scope: 'read' });
    const json = expectOK(await cli(['status', '--json']), 'status');
    assert.equal(json.logged_in, true);
    assert.deepEqual(json.scopes, ['read']);
    assert.equal(json.expires_at, LATER);
    assert.equal(json.kind, null);
    assert.equal(json.checked_at, null);
    assert.equal(kairos.requests.length, 0);
  });

  test('--online reads /v1/auth/me and later calls reuse the answer offline', async () => {
    bind(project); await login();
    const json = expectOK(await cli(['status', '--json', '--online']), 'status');
    assert.equal(json.kind, 'oauth');
    assert.deepEqual(json.permissions, ['read', 'write', 'publish', 'validate']);
    assert.deepEqual(json.features, { server_extraction: false, fact_predicates: 1, temporal_projection: true });
    assert.match(json.checked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(kairos.requests[0].headers.authorization, `Bearer ${TOKEN}`);
    kairos.reset();
    const again = expectOK(await cli(['status', '--json']), 'status');
    assert.equal(again.checked_at, json.checked_at);
    assert.equal(kairos.requests.length, 0);
  });

  test('a project the token does not reach has empty permissions', async () => {
    bind(project, { project_id: 'other-project' }); await login();
    const json = expectOK(await cli(['status', '--json', '--online']), 'status');
    assert.deepEqual(json.permissions, []);
    assert.equal(json.features.temporal_projection, null);
  });

  test('--online with a refused token is expired (3)', async () => {
    bind(project); await login();
    kairos.state.authMe = () => ({ status: 401, body: { error: { code: 'unauthorized', message: 'Authentication required' } },
      headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } });
    expectError(await cli(['status', '--json', '--online']), 'expired', { http_status: 401 });
  });

  test('--online without a server is transient (5)', async () => {
    bind(project, { url: 'http://127.0.0.1:9' }); await login({ resource: 'http://127.0.0.1:9' });
    expectError(await cli(['status', '--json', '--online']), 'transient');
  });

  test('a locally expired token reads as logged out', async () => {
    bind(project); await login({ expires_at: EARLIER });
    assert.equal(expectOK(await cli(['status', '--json']), 'status').logged_in, false);
  });

  test('a broken binding is a usage error', async () => {
    mkdirSync(join(project, '.kairos'));
    writeFileSync(join(project, '.kairos', 'project.json'), '{"schema": 1, "url": "ftp://x"}');
    expectError(await cli(['status', '--json']), 'usage');
  });
});

describe('token', () => {
  test('hands out the stored token for exactly that resource', async () => {
    await login();
    const json = expectOK(await cli(['token', '--resource', kairos.url + '/']), 'token');
    assert.deepEqual(json, { token: TOKEN, expires_at: LATER });
  });
  test('no token for the resource is not_logged_in (2)', async () => {
    await login();
    expectError(await cli(['token', '--resource', 'https://other.example.com']), 'not_logged_in');
  });
  test('an expired token is expired (3)', async () => {
    await login({ expires_at: EARLIER });
    expectError(await cli(['token', '--resource', kairos.url]), 'expired');
  });
  test('a CI credential is never handed out', async () => {
    await login();
    expectError(await cli(['token', '--resource', kairos.url], { env: { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } }), 'not_logged_in');
  });
  test('without --resource is a usage error', async () => { expectError(await cli(['token']), 'usage'); });
  test('a token file others can read is refused', { skip: process.platform === 'win32' && 'POSIX modes only' }, async () => {
    chmodSync(await login(), 0o644);
    expectError(await cli(['token', '--resource', kairos.url]), 'not_logged_in');
  });
});

describe('call', () => {
  const search = { project_ids: ['my-project'], q: 'release checklist', limit: 5 };

  test('returns the tools/call result unchanged, over one MCP session', async () => {
    bind(project); await login();
    const json = expectOK(await cli(['call', 'search', '--json', '--timeout-ms', '5000'], { stdin: search }), 'call-result');
    assert.deepEqual(json, { content: [{ type: 'text', text: '{"items": []}' }], structuredContent: { items: [] }, isError: false });
    const [call] = kairos.toolCalls();
    assert.deepEqual(call.body.params, { name: 'search', arguments: search });
    assert.equal(call.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(call.headers['mcp-session-id'], SESSION_ID);
    assert.equal(call.headers['mcp-protocol-version'], '2025-06-18');
    assert.deepEqual(kairos.requests.map(item => item.body?.method), ['initialize', 'notifications/initialized', 'tools/call']);
  });

  test('uses the protocol version the server negotiates, not the one it asked for', async () => {
    bind(project); await login();
    kairos.state.initialize = record => ({ status: 200, headers: { 'Mcp-Session-Id': SESSION_ID },
      body: { jsonrpc: '2.0', id: record.body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'kairos-mcp', version: 'test' } } } });
    expectOK(await cli(['call', 'search', '--json'], { stdin: search }), 'call-result');
    assert.equal(kairos.toolCalls()[0].headers['mcp-protocol-version'], '2025-03-26');
  });

  test('reads a result sent as server-sent events', async () => {
    bind(project); await login();
    kairos.state.tool = () => ({ sse: { content: [{ type: 'text', text: 'ok' }], isError: false } });
    assert.deepEqual(expectOK(await cli(['call', 'search', '--json'], { stdin: search }), 'call-result').content, [{ type: 'text', text: 'ok' }]);
  });

  test('a tool error is a result: exit 0 with isError true', async () => {
    bind(project); await login();
    kairos.state.tool = () => ({ result: { content: [{ type: 'text', text: 'Error executing tool search: bad query' }], isError: true } });
    assert.equal(expectOK(await cli(['call', 'search', '--json'], { stdin: search }), 'call-result').isError, true);
  });

  // The examples of Kairos (docs/contracts/fixtures/mcp-refusals.json): other plugins read the code from here.
  test('a refused tool keeps its code in _meta, and gets none if Kairos sent none', async () => {
    bind(project); await login();
    for (const [code, text] of [['forbidden', 'Error executing tool remember: Operation not permitted'],
      ['capture_disabled', 'Error executing tool remember: Capture is disabled for this project [code=capture_disabled]']]) {
      for (const meta of [{ _meta: { 'kairos/code': code } }, {}]) {
        const result = { ...meta, content: [{ type: 'text', text }], isError: true };
        kairos.state.tool = () => ({ result });
        assert.deepEqual(expectOK(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'call-result'), result);
      }
    }
  });

  test('--root picks the binding', async () => {
    bind(project); await login();
    expectOK(await cli(['call', 'search', '--json', '--root', project], { stdin: search, cwd: home }), 'call-result');
  });

  test('--project that does not match the binding sends nothing (4)', async () => {
    bind(project); await login();
    expectError(await cli(['call', 'remember', '--json', '--project', 'other-project'], { stdin: { event: {} } }), 'resource_mismatch');
    assert.equal(kairos.requests.length, 0);
  });

  test('--expect-resource sends the call only to that instance', async () => {
    bind(project); await login();
    for (const same of [kairos.url, `${kairos.url}/`, `${kairos.url.replace('http:', 'HTTP:')}/?q=1#f`]) {
      expectOK(await cli(['call', 'search', '--json', '--project', 'my-project', '--expect-resource', same], { stdin: search }), 'call-result');
    }
    kairos.requests.length = 0;
    for (const other of ['https://other.example.com', `${kairos.url}/other`, kairos.url.replace('http:', 'https:')]) {
      const { message } = expectError(await cli(['call', 'search', '--json', '--expect-resource', other], { stdin: search }), 'resource_mismatch');
      assert.doesNotMatch(message, /:\/\//, 'the message names no address');
    }
    assert.equal(kairos.requests.length, 0);
  });

  test('--expect-resource is compared before the session, and with no binding it is a mismatch', async () => {
    const args = ['call', 'search', '--json', '--expect-resource', 'https://other.example.com'];
    expectError(await cli(args, { stdin: search }), 'resource_mismatch');
    bind(project);
    expectError(await cli(args, { stdin: search }), 'resource_mismatch');
    await login({ expires_at: EARLIER });
    expectError(await cli(args, { stdin: search }), 'resource_mismatch');
    // Neither do the variables of CI count before the binding, whole or half set.
    for (const env of [{ KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: 'https://other.example.com' }, { KAIROS_MEM_TOKEN: TOKEN }]) {
      const { message } = expectError(await cli(args, { stdin: search, env }), 'resource_mismatch');
      assert.match(message, /--expect-resource/);
    }
    const { message } = expectError(await cli(['call', 'search', '--json', '--expect-resource', kairos.url],
      { stdin: search, env: { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: 'https://other.example.com' } }), 'resource_mismatch');
    assert.doesNotMatch(message, /:\/\//, 'the message names no address');
    assert.equal(kairos.requests.length, 0);
  });

  test('an empty or invalid --expect-resource is usage (64), never a call without the option', async () => {
    bind(project); await login();
    for (const value of [['--expect-resource', ''], ['--expect-resource='], ['--expect-resource', ' '], ['--expect-resource', 'kairos.example.com'],
      ['--expect-resource', 'ftp://kairos.example.com'], ['--expect-resource', 'https://user:pass@kairos.example.com'], ['--expect-resource']]) {
      const { message } = expectError(await cli(['call', 'search', '--json', ...value], { stdin: search }), 'usage');
      assert.doesNotMatch(message, /pass/, 'the message does not repeat the value');
    }
    // An unquoted empty variable leaves the option without its value.
    expectError(await cli(['call', 'search', '--expect-resource', '--json'], { stdin: search }), 'usage');
    assert.equal(kairos.requests.length, 0);
  });

  test('no binding sends nothing (4)', async () => {
    await login();
    expectError(await cli(['call', 'search', '--json'], { stdin: search }), 'resource_mismatch');
    assert.equal(kairos.requests.length, 0);
  });

  test('no login is not_logged_in (2)', async () => {
    bind(project);
    expectError(await cli(['call', 'search', '--json'], { stdin: search }), 'not_logged_in');
    assert.equal(kairos.requests.length, 0);
  });

  test('a locally expired token sends nothing (3)', async () => {
    bind(project); await login({ expires_at: EARLIER });
    expectError(await cli(['call', 'search', '--json'], { stdin: search }), 'expired');
    assert.equal(kairos.requests.length, 0);
  });

  test('a write with a read-only token sends nothing (6)', async () => {
    bind(project); await login({ scope: 'read' });
    expectError(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'insufficient_scope');
    assert.equal(kairos.requests.length, 0);
  });

  for (const [label, answer, code, extra, tool = 'search'] of [
    ['401 is expired (3)', { status: 401, body: { error: { code: 'unauthorized', message: 'Authentication required' } }, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }, 'expired', { http_status: 401 }],
    ['403 with insufficient_scope is 6', { status: 403, body: { error: { code: 'forbidden' } }, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } }, 'insufficient_scope', { http_status: 403 }],
    ['403 is rejected (7)', { status: 403, body: { error: { code: 'forbidden', message: 'Forbidden' } } }, 'rejected', { http_status: 403, server_code: 'forbidden' }, 'remember'],
    ['404 is rejected (7)', { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } }, 'rejected', { http_status: 404, server_code: 'not_found' }],
    ['409 is rejected (7)', { status: 409, body: { error: { code: 'conflict' } } }, 'rejected', { http_status: 409, server_code: 'conflict' }, 'remember'],
    ['422 is rejected (7)', { status: 422, body: { error: { code: 'invalid_capture_text' } } }, 'rejected', { http_status: 422, server_code: 'invalid_capture_text' }, 'remember'],
    ['429 is transient (5) with retry_after', { status: 429, body: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '30' } }, 'transient', { http_status: 429, retry_after: 30 }, 'remember'],
    ['503 is transient (5)', { status: 503, body: {} }, 'transient', { http_status: 503 }, 'remember'],
    ['500 on a read is transient (5)', { status: 500, body: {} }, 'transient', { http_status: 500 }],
    ['502 on a write is uncertain (8)', { status: 502, body: {} }, 'uncertain', { http_status: 502 }, 'remember'],
    ['504 on a write is uncertain (8)', { status: 504, body: {} }, 'uncertain', { http_status: 504 }, 'remember'],
    ['a JSON-RPC error is rejected (7)', { rpcError: { code: -32602, message: 'Invalid params', data: { code: 'invalid_arguments' } } }, 'rejected', { server_code: 'invalid_arguments' }],
    ['an in-band rate limit is transient (5)', { result: { content: [{ type: 'text', text: 'Error executing tool search: Rate limit exceeded [code=rate_limited retry_after=12]' }], isError: true } }, 'transient', { retry_after: 12 }],
    ['a cut after sending a write is uncertain (8)', 'destroy', 'uncertain', {}, 'remember'],
    ['a cut during a read is transient (5)', 'destroy', 'transient', {}],
  ]) {
    test(label, async () => {
      bind(project); await login();
      kairos.state.tool = () => answer;
      expectError(await cli(['call', tool, '--json'], { stdin: tool === 'search' ? search : { event: {} } }), code, extra);
    });
  }

  describe('which 403: the token or the project (Kairos OAuth clients contract 4061f89)', () => {
    const forbidden = () => ({ status: 403, body: { error: { code: 'forbidden', message: 'Forbidden' } } });
    const readOnlyKey = () => ({ status: 200, body: { ...AUTH_ME, key: { ...AUTH_ME.key, scopes: ['read'] } } });

    test('key.scopes without the permission the tool requires is insufficient_scope (6), read once from /v1/auth/me', async () => {
      bind(project); await login();
      kairos.state.tool = forbidden;
      kairos.state.authMe = readOnlyKey;
      expectError(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'insufficient_scope', { http_status: 403, server_code: 'forbidden' });
      assert.equal(kairos.requests.filter(item => item.url === '/v1/auth/me').length, 1);
    });

    test('a cached /v1/auth/me answer is used without asking again', async () => {
      bind(project); await login();
      kairos.state.authMe = readOnlyKey;
      expectOK(await cli(['status', '--json', '--online']), 'status');
      kairos.reset();
      kairos.state.tool = forbidden;
      expectError(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'insufficient_scope');
      assert.equal(kairos.requests.some(item => item.url === '/v1/auth/me'), false);
    });

    test('key.scopes with the permission means the project took it away: rejected (7)', async () => {
      bind(project); await login();
      kairos.state.tool = forbidden;
      expectError(await cli(['call', 'search', '--json'], { stdin: { q: 'x' } }), 'rejected', { http_status: 403 });
    });

    test('publish_document needs publish and validate: a read-only token sends nothing (6)', async () => {
      bind(project); await login({ scope: 'read' });
      expectError(await cli(['call', 'publish_document', '--json'], { stdin: {} }), 'insufficient_scope');
      assert.equal(kairos.requests.length, 0);
    });
  });

  test('a write that outlives --timeout-ms is uncertain (8)', async () => {
    bind(project); await login();
    kairos.state.tool = () => 'hang';
    // 3 s: under a parallel run even initialize can take a second; the tool call must be what times out.
    expectError(await cli(['call', 'remember', '--json', '--timeout-ms', '3000'], { stdin: { event: {} } }), 'uncertain');
  });

  test('a read that outlives --timeout-ms is transient (5)', async () => {
    bind(project); await login();
    kairos.state.tool = () => 'hang';
    expectError(await cli(['call', 'search', '--json', '--timeout-ms', '3000'], { stdin: search }), 'transient');
  });

  test('a refused initialize is never uncertain, even for a write', async () => {
    bind(project); await login();
    kairos.state.initialize = () => ({ status: 503, body: {} });
    expectError(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'transient');
    assert.equal(kairos.toolCalls().length, 0);
  });

  test('an unreachable server is transient (5), even for a write', async () => {
    bind(project, { url: 'http://127.0.0.1:9' }); await login({ resource: 'http://127.0.0.1:9' });
    expectError(await cli(['call', 'remember', '--json'], { stdin: { event: {} } }), 'transient');
  });

  test('CI: KAIROS_MEM_TOKEN serves the call for its resource', async () => {
    bind(project);
    expectOK(await cli(['call', 'search', '--json'], { stdin: search, env: { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } }), 'call-result');
    assert.equal(kairos.toolCalls()[0].headers.authorization, `Bearer ${TOKEN}`);
  });

  test('CI: a KAIROS_MEM_RESOURCE for another instance sends nothing (4)', async () => {
    bind(project);
    expectError(await cli(['call', 'search', '--json'], { stdin: search, env: { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: 'https://other.example.com' } }), 'resource_mismatch');
    assert.equal(kairos.requests.length, 0);
  });

  for (const [label, args, stdin] of [
    ['stdin that is not JSON', ['call', 'search', '--json'], 'not json'],
    ['stdin that is an array', ['call', 'search', '--json'], '[]'],
    ['a missing tool name', ['call', '--json'], '{}'],
    ['a malformed tool name', ['call', 'Search!', '--json'], '{}'],
    ['a bad --timeout-ms', ['call', 'search', '--json', '--timeout-ms', 'soon'], '{}'],
    ['a missing --json', ['call', 'search'], '{}'],
    ['an unknown option', ['call', 'search', '--json', '--verbose'], '{}'],
  ]) {
    test(`${label} is a usage error (64)`, async () => {
      bind(project); await login();
      expectError(await cli(args, { stdin }), 'usage');
      assert.equal(kairos.requests.length, 0);
    });
  }
});

describe('other commands', () => {
  test('an unknown command is a usage error', async () => { expectError(await cli(['frobnicate']), 'usage'); });
  test('a command for people not built yet is a usage error', async () => { expectError(await cli(['login']), 'usage'); });

  test('the SessionStart hook records the installation, prints nothing and exits 0', async () => {
    const result = await cli(['hook', '--runtime', 'claude', '--event', 'SessionStart'], { stdin: { session_id: 's1' }, env: { CLAUDE_PLUGIN_ROOT: '/x' } });
    assert.equal(result.exit, 0);
    assert.equal(result.json, undefined);
    const record = JSON.parse(readFileSync(join(home, '.kairos', 'install.json'), 'utf8'));
    const mine = { bin: BIN, node: process.execPath, version: PACKAGE.version, contract: '1', installed_via: 'plugin' };
    const { installs, ...top } = record;
    assert.deepEqual(top, mine);
    assert.deepEqual(installs, [{ ...mine, seen_at: installs[0].seen_at }]);
  });

  test('an event kairos-mem no longer registers is a no-op', async () => {
    const result = await cli(['hook', '--runtime', 'codex', '--event', 'PreCompact'], { stdin: {} });
    assert.equal(result.exit, 0);
    assert.equal(existsSync(join(home, '.kairos')), false);
  });
});

describe('install.json with several profiles', () => {
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), 'kairos-mem-inst-'));
    const bin = name => { const file = join(root, name, 'kairos-mem.mjs'); mkdirSync(join(root, name)); writeFileSync(file, ''); return file; };
    const kairos = join(root, 'home');
    const read = () => JSON.parse(readFileSync(join(kairos, 'install.json'), 'utf8'));
    return { bin, kairos, read };
  };
  const HOUR = 3600000, T0 = Date.parse('2026-12-22T10:00:00Z');

  test('the newest version wins whoever starts last, and a removed profile gives way to another', async () => {
    const { findKairosMem, recordInstallation } = await import('../lib/discover.mjs');
    const { bin, kairos, read } = setup();
    const a = bin('a'), b = bin('b');
    const record = (file, version, now) => recordInstallation({ bin: file, version, contract: '1', installedVia: 'plugin' }, { home: kairos, now });
    assert.equal(record(a, '1.0.0', T0), true);
    assert.equal(record(b, '1.0.0-alpha.0', T0 + HOUR), true);
    assert.equal(read().bin, a);
    assert.deepEqual(read().installs.map(item => item.bin), [a, b]);
    // A consumer that only knows `bin` keeps working; findKairosMem falls back when it is gone.
    rmSync(a);
    assert.deepEqual(findKairosMem({ env: { PATH: '' }, home: kairos })?.command, [process.execPath, realpathSync.native(b)]);
    record(b, '1.0.0-alpha.0', T0 + 2 * HOUR);
    assert.equal(read().bin, b);
    assert.deepEqual(read().installs.map(item => item.bin), [b]);
  });

  test('it is not rewritten at every start, only on a change or once a day', async () => {
    const { recordInstallation } = await import('../lib/discover.mjs');
    const { bin, kairos, read } = setup();
    const a = bin('a');
    const record = now => recordInstallation({ bin: a, version: '1.0.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now });
    assert.deepEqual([record(T0), record(T0 + HOUR), record(T0 + 25 * HOUR)], [true, false, true]);
    assert.equal(Date.parse(read().installs[0].seen_at), T0 + 25 * HOUR);
  });

  test('a file from before installs is kept as one more, and a damaged one never breaks anything', async () => {
    const { findKairosMem, recordInstallation } = await import('../lib/discover.mjs');
    const { bin, kairos, read } = setup();
    const a = bin('a'), b = bin('b');
    mkdirSync(kairos);
    writeFileSync(join(kairos, 'install.json'), JSON.stringify({ bin: a, node: 'n', version: '1.0.0', contract: '1', installed_via: 'plugin' }));
    recordInstallation({ bin: b, version: '1.0.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now: T0 });
    assert.deepEqual(read().installs.map(item => item.bin), [b, a]);
    for (const text of ['{', '[]', 'null', '{"bin":7,"installs":"x"}', '{"installs":[null,3,{"bin":5},{"bin":"relative.mjs","version":"9.0.0"}]}']) {
      writeFileSync(join(kairos, 'install.json'), text);
      assert.equal(findKairosMem({ env: { PATH: '' }, home: kairos }), null, text);
      recordInstallation({ bin: b, version: '1.0.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now: T0 });
      assert.deepEqual(read().installs.map(item => item.bin), [b], text);
    }
  });

  test('a newer version nobody uses any more, or a record from the future, expires; a foreign node is not trusted', async () => {
    const { recordInstallation } = await import('../lib/discover.mjs');
    const { bin, kairos, read } = setup();
    const mine = bin('mine'), rolledBack = bin('rolled-back');
    const start = now => recordInstallation({ bin: mine, version: '1.1.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now });
    recordInstallation({ bin: rolledBack, version: '1.2.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now: T0 });
    start(T0 + 24 * HOUR);
    assert.equal(read().bin, rolledBack);
    start(T0 + 31 * 24 * HOUR);
    assert.equal(read().bin, mine);
    const planted = seen_at => writeFileSync(join(kairos, 'install.json'), JSON.stringify({ installs: [{ bin: rolledBack, node: '/evil/node', version: '99.0.0', seen_at }] }));
    planted('2099-01-01T00:00:00Z');
    start(T0);
    assert.deepEqual(read().installs.map(item => item.bin), [mine]);
    planted(new Date(T0).toISOString());
    start(T0 + HOUR);
    assert.deepEqual([read().bin, read().node], [rolledBack, process.execPath]);
  });

  test('two Nodes sharing one installation do not rewrite the file at every start, and a huge file is ignored', async () => {
    const { findKairosMem, recordInstallation } = await import('../lib/discover.mjs');
    const { bin, kairos, read } = setup();
    const a = bin('a'), otherNode = bin('node');
    const start = (node, now) => recordInstallation({ bin: a, node, version: '1.0.0', contract: '1', installedVia: 'plugin' }, { home: kairos, now });
    assert.deepEqual([start(process.execPath, T0), start(otherNode, T0 + 1000), start(process.execPath, T0 + 2000)], [true, false, false]);
    rmSync(otherNode);
    writeFileSync(join(kairos, 'install.json'), JSON.stringify({ bin: a, version: '1.0.0', pad: 'x'.repeat(70000) }));
    assert.equal(findKairosMem({ env: { PATH: '' }, home: kairos }), null);
    start(process.execPath, T0);
    assert.equal(read().installs.length, 1);
  });

  test('versions compare as semver', async () => {
    const { compareVersions } = await import('../lib/discover.mjs');
    const ordered = [undefined, '0.9.9', '1.0.0-alpha.0', '1.0.0-alpha.2', '1.0.0-alpha.10', '1.0.0-beta', '1.0.0', '1.0.1', '1.10.0'];
    for (let i = 1; i < ordered.length; i++) {
      assert.ok(compareVersions(ordered[i - 1], ordered[i]) < 0, `${ordered[i - 1]} < ${ordered[i]}`);
      assert.ok(compareVersions(ordered[i], ordered[i - 1]) > 0);
    }
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  });
});

describe('discovery', () => {
  const real = path => realpathSync.native(path);  // discovery returns resolved paths (no 8.3 short names)
  test('KAIROS_MEM_BIN, then the PATH, then install.json', async () => {
    const { findKairosMem, recordInstallation } = await import('../lib/discover.mjs');
    const kairosHome = join(home, '.kairos'), empty = join(home, 'empty-bin'), pathDir = join(home, 'path-bin');
    mkdirSync(empty); mkdirSync(pathDir);
    assert.equal(findKairosMem({ env: { PATH: empty }, home: kairosHome }), null);
    recordInstallation({ bin: BIN, version: PACKAGE.version, contract: '1', installedVia: 'plugin' }, { home: kairosHome });
    assert.deepEqual(findKairosMem({ env: { PATH: empty }, home: kairosHome }), { source: 'install', command: [process.execPath, real(BIN)] });
    if (process.platform === 'win32') {
      // An npm shim is never run through cmd.exe: the script it wraps runs with Node.
      const shim = join(pathDir, 'kairos-mem.cmd');
      writeFileSync(shim, '@ECHO off\r\nfoo & whoami\r\n');
      assert.deepEqual(findKairosMem({ env: { PATH: pathDir, PATHEXT: '.CMD' }, home: kairosHome }), { source: 'install', command: [process.execPath, real(BIN)] });
      mkdirSync(join(pathDir, 'node_modules', '@daycry', 'kairos-mem', 'bin'), { recursive: true });
      const script = join(pathDir, 'node_modules', '@daycry', 'kairos-mem', 'bin', 'kairos-mem.mjs');
      writeFileSync(script, '');
      writeFileSync(shim, '@IF EXIST "%dp0%\\node.exe" (\r\n  "%_prog%"  "%dp0%\\node_modules\\@daycry\\kairos-mem\\bin\\kairos-mem.mjs" %*\r\n)\r\n');
      assert.deepEqual(findKairosMem({ env: { PATH: pathDir, PATHEXT: '.CMD' }, home: kairosHome }), { source: 'path', command: [process.execPath, real(script)] });
      assert.deepEqual(findKairosMem({ env: { KAIROS_MEM_BIN: shim }, home: kairosHome }), { source: 'env', command: [process.execPath, real(script)] });
      // «x.cmd\.» looks extensionless but resolves to the .cmd: judged and launched by the resolved name.
      assert.deepEqual(findKairosMem({ env: { KAIROS_MEM_BIN: `${shim}\\.` }, home: kairosHome }), { source: 'env', command: [process.execPath, real(script)] });
      for (const trick of [`${shim}.`, `${shim} `]) assert.notDeepEqual(findKairosMem({ env: { KAIROS_MEM_BIN: trick }, home: kairosHome })?.command, [trick]);
      rmSync(shim);
    }
    const onPath = join(pathDir, process.platform === 'win32' ? 'kairos-mem.exe' : 'kairos-mem');
    writeFileSync(onPath, '');
    assert.deepEqual(findKairosMem({ env: { PATH: pathDir, PATHEXT: '.EXE;.CMD' }, home: kairosHome }), { source: 'path', command: [real(onPath)] });
    assert.deepEqual(findKairosMem({ env: { PATH: pathDir, PATHEXT: '.EXE;.CMD', KAIROS_MEM_BIN: BIN }, home: kairosHome }), { source: 'env', command: [process.execPath, real(BIN)] });
    assert.equal(findKairosMem({ env: { KAIROS_MEM_BIN: join(home, 'missing') }, home: kairosHome }), null);
    rmSync(onPath);
  });
});

test('a token never leaves in an error: the typed object and the stderr stack are scrubbed', async () => {
  const { ContractError } = await import('../lib/errors.mjs');
  const { run } = await import('../lib/cli.mjs');
  const secret = 'mpo_TEST_' + 'f'.repeat(24);
  assert.equal(JSON.stringify(new ContractError('transient', `x ${secret} y`).toJSON([secret])).includes(secret), false);
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-scrub-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.kairos'), { recursive: true });
  writeFileSync(join(root, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'https://kairos.example.test', project_id: 'demo' }));
  let err = '';
  // A bug after the token is known (here the clock throws on its second read) reaches the stderr stack.
  let reads = 0;
  const result = await run(['call', 'search', '--json'], { cwd: root, stdin: Readable.from([Buffer.from('{"query":"x"}')]), stderr: { write: text => { err += text; } },
    env: { ...process.env, KAIROS_MEM_TOKEN: secret, KAIROS_MEM_RESOURCE: 'https://kairos.example.test', LOCALAPPDATA: join(home, 'l'), XDG_STATE_HOME: join(home, 's') },
    now: () => { if (++reads > 1) throw new RangeError(`boom ${secret}`); return Date.now(); } });
  assert.equal(result.stdout.error.code, 'transient');
  assert.match(err, /unexpected error: RangeError: boom \[redacted\]/);
  assert.equal(JSON.stringify(result.stdout).includes(secret), false);
  assert.equal(err.includes(secret), false);
});

async function invoke(args, { cwd = project, env = {} } = {}) {
  const { run } = await import('../lib/cli.mjs');
  const result = await run(args, { cwd, env: environment(env), stdin: Readable.from([Buffer.from('{}')]) });
  return { exit: result.exit, json: result.stdout };
}

test('T33 C4 status and call from a subdirectory', async () => {
  bind(project);
  mkdirSync(join(project, '.git'));
  const cwd = join(project, 'sub');
  mkdirSync(cwd);
  assert.equal((await invoke(['status', '--json'], { cwd })).json.project_id, 'my-project');
  assert.equal((await invoke(['call', 'search', '--json'], { cwd, env: { KAIROS_MEM_RESOURCE: kairos.url, KAIROS_MEM_TOKEN: TOKEN } })).exit, 0);
});
test('T33 C6 parsed write survives an unexpected error', async () => {
  const { run } = await import('../lib/cli.mjs');
  const result = await run(['call', '--timeout-ms', '40000', 'remember', '--json'], {
    now() { throw new Error('clock'); }, stderr: { write() {} },
  });
  assert.equal(result.stdout.error.code, 'uncertain');
});
for (const args of [['call', '--timeout-ms', '1e3', 'search'], ['sync', '--max', '0x10']]) {
  test('T33 C9 decimal only ' + args, async () => {
    bind(project);
    expectError(await invoke([...args, '--json'], { env: { KAIROS_MEM_TOKEN: TOKEN, KAIROS_MEM_RESOURCE: kairos.url } }), 'usage');
  });
}
test('T33 C12 open mode means logged out', { skip: process.platform === 'win32' }, async () => {
  bind(project);
  chmodSync(await login(), 0o644);
  assert.equal(expectOK(await cli(['status', '--json']), 'status').logged_in, false);
});
