// F3: kairos-mem login (loopback with PKCE, device flow) and logout, against the simulated
// authorization server of the Kairos OAuth clients contract.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTH_ME, startFakeKairos } from './helpers/fake-kairos.mjs';
import { login, logout } from '../lib/auth/login.mjs';
import { readStored, tokenFile } from '../lib/tokens.mjs';
import { ContractError } from '../lib/errors.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const saved = { ...process.env };
let kairos, home, env, repo, said, seenAuthorize;

// A browser that follows the authorization redirect back to the loopback callback.
const browser = async url => {
  seenAuthorize = new URL(url);
  const answer = await fetch(url, { redirect: 'manual' });
  const location = answer.headers.get('location');
  if (location) await fetch(location);
};

before(async () => { kairos = await startFakeKairos(); });
after(async () => { await kairos.close(); Object.assign(process.env, { HOME: saved.HOME, USERPROFILE: saved.USERPROFILE }); });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-login-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(repo);
  said = [];
  kairos.reset();
  kairos.state.consent = () => ({ approve: true, scope: null });
  kairos.state.devicePolls = 1;
  kairos.oauth.revoked.length = 0;
  kairos.state.metadata = () => ({});
  kairos.state.deviceAnswer = () => ({});
  kairos.state.revokeStatus = kairos.state.deviceStatus = 200;
});

test('loopback with PKCE: exact /callback, S256, the resource, iss checked; the token goes to the store, never to the messages', async () => {
  const result = await login({ url: kairos.url + '/', projectId: 'my-project', env, browser, say: text => said.push(text) });
  assert.deepEqual([result.status, result.resource, result.scope], ['logged_in', kairos.url, 'read write']);
  assert.match(result.expires_at, /Z$/);
  const q = seenAuthorize.searchParams;
  assert.deepEqual([q.get('client_id'), q.get('code_challenge_method'), q.get('resource'), q.get('scope'), q.get('response_type')],
    ['kairos-mem', 'S256', kairos.url, 'read write', 'code']);
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  const stored = readStored(kairos.url);
  assert.deepEqual([stored.scopes, stored.token.startsWith('mpo_FAKE_')], [['read', 'write'], true]);
  assert.equal(said.join('\n').includes(stored.token), false);
  assert.ok(said.some(text => text.includes('marca el proyecto «my-project»')));
  assert.deepEqual(result.project.permissions, ['read', 'write', 'publish', 'validate']);
});

test('a reduced consent is what is stored: the answer decides, not the request', async () => {
  kairos.state.consent = () => ({ approve: true, scope: 'read' });
  const result = await login({ url: kairos.url, env, browser });
  assert.equal(result.scope, 'read');
  assert.deepEqual(readStored(kairos.url).scopes, ['read']);
});

test('a server without this login says so at once, and no browser opens', async () => {
  const answers = [[() => new Response('{"detail":"Not Found"}', { status: 404 }), 'rejected'], [() => new Response('<html>portal</html>'), 'rejected'], [() => Response.json({}), 'rejected'], [() => Response.json({ token_endpoint: `${kairos.url}/oauth/token` }), 'rejected'],
    [() => new Response('null'), 'rejected'], [() => new Response(null, { status: 302, headers: { Location: '/login' } }), 'rejected'], [() => new Response('{"token_endpoint":"' + 'x'.repeat(70000) + '"}'), 'rejected'], [() => new Response('', { status: 503 }), 'transient'], [() => { throw new TypeError('fetch failed'); }, 'transient']];
  for (const [answer, code] of answers) for (const useDevice of [false, true]) {
    const asked = [];
    await assert.rejects(login({ url: kairos.url, env, useDevice, fetcher: async url => { asked.push(url); return answer(); }, browser: () => assert.fail('the browser opened'), say: text => said.push(text) }),
      error => error instanceof ContractError && error.code === code && (error.httpStatus !== 302 || /redirect \(302\): check --url/.test(error.message)));
    assert.deepEqual(asked, [`${kairos.url}/.well-known/oauth-authorization-server`]);
  }
  assert.deepEqual(said, []);
  assert.equal(readStored(kairos.url), null);
});

test('a server that knows itself by another address says which one at once, and no browser opens', async () => {
  for (const [issuer, said1] of [['https://kairos.example.com/', 'its address is https://kairos.example.com, not http://127.0.0.1:'], ['nothing', 'its address is another one, not']]) {
    kairos.state.metadata = () => ({ issuer });
    for (const useDevice of [false, true]) {
      kairos.reset();
      await assert.rejects(login({ url: kairos.url, env, useDevice, browser: () => assert.fail('the browser opened') }), error => error.code === 'rejected' && error.message.includes(said1));
      assert.equal(kairos.requests.length, 1);
    }
  }
});

test('the addresses come from what the server publishes, and only those of the same server', async () => {
  const asked = [];
  // Stands for a server with other paths: it publishes them, and the usual ones are not asked.
  const fetcher = async (url, options) => { asked.push(new URL(url).pathname); return fetch(url.replace('/v2/auth/', '/oauth/'), options); };
  const moved = own => Object.fromEntries([['authorization_endpoint', 'authorize'], ['token_endpoint', 'token'], ['device_authorization_endpoint', 'device_authorization'], ['revocation_endpoint', 'revoke']].map(([key, path]) => [key, `${own}/v2/auth/${path}`]));
  kairos.state.metadata = moved;
  await login({ url: kairos.url, env, fetcher, browser: url => { assert.equal(new URL(url).pathname, '/v2/auth/authorize'); return browser(url.replace('/v2/auth/', '/oauth/')); } });
  assert.equal((await logout({ url: kairos.url, fetcher })).revoked, true);
  await login({ url: kairos.url, env, fetcher, useDevice: true, sleep: async () => {} });
  assert.deepEqual(asked.filter(path => path.startsWith('/oauth/')), []);
  assert.deepEqual([...new Set(asked.filter(path => path.startsWith('/v2/')))].sort(), ['/v2/auth/device_authorization', '/v2/auth/revoke', '/v2/auth/token']);

  for (const name of Object.keys(moved(''))) for (const foreign of ['https://evil.example.com/oauth/x', 'http://127.0.0.1:1/x', 'file:///x', '/oauth/x', 7]) {
    kairos.state.metadata = () => ({ [name]: foreign });
    kairos.reset();
    await assert.rejects(login({ url: kairos.url, env, browser: () => assert.fail('the browser opened') }), error => error.code === 'rejected');
    assert.equal(kairos.requests.length, 1);
  }
});

test('an optional address with the value null is one that is not there', async () => {
  kairos.state.metadata = () => ({ revocation_endpoint: null, device_authorization_endpoint: null });
  assert.equal((await login({ url: kairos.url, env, browser })).status, 'logged_in');
});

test('the callback is compared with the issuer as the server writes it', async () => {
  kairos.state.metadata = own => ({ issuer: `${own}/` });
  const withSlash = async url => {
    const location = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location'));
    assert.equal((await fetch(location)).status, 400);  // without the slash it is not the issuer
    location.searchParams.set('iss', `${kairos.url}/`);
    assert.equal((await fetch(location)).status, 200);
  };
  assert.equal((await login({ url: kairos.url, env, browser: withSlash })).status, 'logged_in');
});

test('device flow: only a page of the same server and a plain code reach the terminal', async () => {
  for (const answer of [{ verification_uri: 'https://evil.example.com/device' }, { verification_uri: undefined }, { user_code: 'A\u001b[2J' }, { user_code: undefined }, { device_code: undefined }]) {
    kairos.state.deviceAnswer = () => answer;
    await assert.rejects(login({ url: kairos.url, env, useDevice: true, say: text => said.push(text), sleep: async () => assert.fail('it went on') }), error => error.code === 'rejected' && /is not valid/.test(error.message));
  }
  assert.deepEqual(said, []);
  kairos.state.deviceAnswer = () => ({ verification_uri: `${kairos.url}/app/device?a=\u001b[2J`, verification_uri_complete: 'https://evil.example.com/' });
  await login({ url: kairos.url, env, useDevice: true, say: text => said.push(text), sleep: async () => {} });
  assert.equal(/\u001b|evil/.test(said.join('')), false);
});

test('a server with only one of the two ways names the other', async () => {
  kairos.state.metadata = () => ({ device_authorization_endpoint: undefined });
  await assert.rejects(login({ url: kairos.url, env, useDevice: true }), /without --device/);
  kairos.state.metadata = () => ({ authorization_endpoint: undefined });
  await assert.rejects(login({ url: kairos.url, env, browser: () => assert.fail('the browser opened') }), /login --device/);
});

test('logout still revokes when the addresses are wrong or cannot be read; a server that is down only loses the local token', async () => {
  await login({ url: kairos.url, env, browser });
  const token = readStored(kairos.url).token;
  kairos.state.metadata = () => ({ issuer: 'https://kairos.example.com' });
  assert.equal((await logout({ url: kairos.url })).revoked, true);
  assert.equal(kairos.oauth.revoked.at(-1), token);
  kairos.state.metadata = () => ({});
  await login({ url: kairos.url, env, browser });
  const cut = async (url, options) => { if (url.includes('/.well-known/')) throw new TypeError('fetch failed'); return fetch(url, options); };
  assert.equal((await logout({ url: kairos.url, fetcher: cut })).revoked, true);
  await login({ url: kairos.url, env, browser });
  assert.deepEqual(await logout({ url: kairos.url, fetcher: async () => { throw new TypeError('fetch failed'); } }), { status: 'logged_out', resource: kairos.url, revoked: false, had_session: true });
  assert.equal(existsSync(tokenFile(kairos.url)), false);
});

test('a new login revokes the session that it replaces, and only once the new one is stored', async () => {
  const options = { url: kairos.url, env, browser, say: text => said.push(text) };
  assert.equal(Object.hasOwn(await login(options), 'previous_revoked'), false);
  const first = readStored(kairos.url).token;
  kairos.state.consent = () => ({ approve: false });
  await assert.rejects(login(options));
  assert.deepEqual([readStored(kairos.url).token, kairos.oauth.revoked], [first, []]);  // a declined login changes nothing
  kairos.state.consent = () => ({ approve: true, scope: null });
  assert.equal((await login({ ...options, useDevice: true, sleep: async () => {} })).previous_revoked, true);
  const second = readStored(kairos.url).token;
  assert.deepEqual([second === first, kairos.oauth.revoked], [false, [first]]);
  // It cannot be revoked: the new session stays, and the message has no token.
  kairos.state.revokeStatus = 503;
  said.length = 0;
  assert.deepEqual([(await login(options)).previous_revoked, readStored(kairos.url).token === second], [false, false]);
  assert.match(said.join('\n'), /la anterior no se pudo cerrar en Kairos/);
  assert.equal(said.join('\n').includes(second), false);
});

test('a server that publishes the login with a code but does not have it yet says so', async () => {
  kairos.state.deviceStatus = 404;
  await assert.rejects(login({ url: kairos.url, env, useDevice: true }), error => error.code === 'rejected' && /does not offer the login with a code/.test(error.message));
});

test('a declined consent is a refusal and stores nothing', async () => {
  kairos.state.consent = () => ({ approve: false });
  await assert.rejects(login({ url: kairos.url, env, browser }), error => error instanceof ContractError && error.code === 'rejected' && error.serverCode === 'access_denied');
  assert.equal(readStored(kairos.url), null);
});

test('a callback with a foreign state is discarded; the login waits for its own', async () => {
  const forged = async url => {
    const answer = await fetch(url, { redirect: 'manual' });
    const location = new URL(answer.headers.get('location'));
    const bad = new URL(location); bad.searchParams.set('state', 'forged');
    assert.equal((await fetch(bad)).status, 400);
    const otherIss = new URL(location); otherIss.searchParams.set('iss', 'https://evil.example.com');
    assert.equal((await fetch(otherIss)).status, 400);
    const otherPath = new URL(location); otherPath.pathname = '/other';
    assert.equal((await fetch(otherPath)).status, 404);  // only the exact /callback, even with a valid state
    await fetch(location);
  };
  assert.equal((await login({ url: kairos.url, env, browser: forged })).status, 'logged_in');
});

test('device flow: shows the code, polls past authorization_pending, and stores the token', async () => {
  kairos.state.devicePolls = 2;
  const sleeps = [];
  const result = await login({ url: kairos.url, env, useDevice: true, say: text => said.push(text), sleep: async ms => { sleeps.push(ms); } });
  assert.equal(result.status, 'logged_in');
  assert.equal(sleeps.length, 3);
  assert.ok(said.some(text => text.includes('BCDF-GHJK') && text.includes('/app/device')));
  assert.ok(readStored(kairos.url));
});

test('device flow: a cut or a busy server does not end it; the wait grows up to 30 s, until the code expires', async () => {
  kairos.state.devicePolls = 0;
  const sleeps = [], bad = ['cut', 503, 429, 503, 503, 503, 503];
  const fetcher = async (url, options) => {
    if (!url.endsWith('/oauth/token') || !bad.length) return fetch(url, options);
    const next = bad.shift();
    if (next === 'cut') throw new TypeError('fetch failed');
    return new Response('{}', Array.isArray(next) ? { status: next[0], headers: { 'Retry-After': next[1] } } : { status: next });
  };
  const device = more => login({ url: kairos.url, env, useDevice: true, fetcher, sleep: async ms => { sleeps.push(ms / 1000); }, ...more });
  assert.equal((await device()).status, 'logged_in');
  assert.deepEqual(sleeps, [1, 2, 4, 8, 16, 30, 30, 30]);
  // What the server asks for is waited once, and never past the end of the code.
  sleeps.length = 0;
  kairos.state.devicePolls = 1;
  bad.push([429, '45']);
  assert.equal((await device()).status, 'logged_in');
  assert.deepEqual(sleeps.slice(0, 3), [1, 45, 2]);
  let clock = Date.now();
  const start = clock;
  bad.push([503, '3600']);
  await assert.rejects(device({ now: () => clock, sleep: async ms => { clock += ms; } }), error => error.serverCode === 'expired_token');
  assert.ok(clock - start <= 900000);
  bad.push(...Array(100).fill(503));
  await assert.rejects(device({ now: () => clock, sleep: async ms => { clock += ms; } }), error => error.serverCode === 'expired_token');
});

test('says whose session it is, without control characters, and keeps the name nowhere', async () => {
  const me = kairos.state.authMe;
  kairos.state.authMe = () => ({ status: 200, body: { ...AUTH_ME, actor: { username: 'ana\u001b[31m\u202e@example.org' } } });
  try {
    const result = await login({ url: kairos.url, env, browser, say: text => said.push(text) });
    assert.equal(result.account, 'ana[31m@example.org');
    assert.ok(said.includes('Sesión iniciada como ana[31m@example.org.'));
    const kept = readdirSync(home, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => readFileSync(join(item.parentPath ?? item.path, item.name), 'utf8')).join('');
    assert.ok(kept.includes('mpo_FAKE_'));
    assert.equal(kept.includes('example.org'), false);
  } finally { kairos.state.authMe = me; }
});

test('a token answer without scope has the one that was asked for', async () => {
  const fetcher = async (url, options) => {
    const answer = await fetch(url, options);
    if (!url.endsWith('/oauth/token')) return answer;
    const { scope, ...body } = await answer.json();
    return new Response(JSON.stringify(body), { status: answer.status });
  };
  assert.equal((await login({ url: kairos.url, env, browser, fetcher, say: () => {} })).scope, 'read write');
  assert.deepEqual(readStored(kairos.url).scopes, ['read', 'write']);
});

test('device flow: slow_down adds 5 s to every later wait (RFC 8628 §3.5)', async () => {
  kairos.state.devicePolls = 1;
  const sleeps = [], slow = [true, true];
  const fetcher = async (url, options) => url.endsWith('/oauth/token') && slow.pop()
    ? new Response(JSON.stringify({ error: 'slow_down' }), { status: 400, headers: { 'content-type': 'application/json' } }) : fetch(url, options);
  const result = await login({ url: kairos.url, env, useDevice: true, fetcher, sleep: async ms => { sleeps.push(ms / 1000); } });
  assert.equal(result.status, 'logged_in');
  assert.deepEqual(sleeps, [1, 6, 11, 11]);
});

test('device flow: a declined code stops with access_denied', async () => {
  kairos.state.consent = () => ({ approve: false });
  await assert.rejects(login({ url: kairos.url, env, useDevice: true, sleep: async () => {} }), error => error.serverCode === 'access_denied');
});

test('logout revokes at the server (RFC 7009) and removes the local token', async () => {
  await login({ url: kairos.url, env, browser });
  const token = readStored(kairos.url).token;
  const result = await logout({ url: kairos.url });
  assert.deepEqual([result.revoked, result.had_session], [true, true]);
  assert.deepEqual(kairos.oauth.revoked, [token]);
  assert.equal(existsSync(tokenFile(kairos.url)), false);
  assert.equal((await logout({ url: kairos.url })).had_session, false);
});

test('as commands: login --device from the project binding, then status, then logout; the token never reaches stdout', async () => {
  spawnSync('git', ['-C', repo, 'init', '-q']);
  mkdirSync(join(repo, '.kairos'));
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: kairos.url, project_id: 'my-project' }));
  const cli = async (...args) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    const [code] = await once(child, 'close');
    return { code, json: out ? JSON.parse(out) : undefined, out, err };
  };
  const logged = await cli('login', '--device', '--json');
  assert.equal(logged.code, 0, logged.err);
  assert.equal(logged.json.status, 'logged_in');
  assert.match(logged.err, /BCDF-GHJK/);
  const token = kairos.oauth.tokens.at(-1);
  assert.equal(logged.out.includes(token) || logged.err.includes(token), false);
  assert.equal((await cli('status', '--json')).json.logged_in, true);
  assert.equal((await cli('logout', '--json')).json.revoked, true);
  assert.equal((await cli('status', '--json')).json.logged_in, false);
  assert.equal((await cli('login', '--scope', 'admin')).code, 64);
});

test('the browser opens without a shell: the URL is one argument, & included', async () => {
  const { browserCommand } = await import('../lib/auth/login.mjs');
  const url = 'https://kairos.example.test/oauth/authorize?a=1&b=2';
  for (const [platform, command] of [['win32', `${process.env.SystemRoot || 'C:\\Windows'}\\explorer.exe`], ['darwin', 'open'], ['linux', 'xdg-open']]) {
    const [bin, args, options] = browserCommand(url, platform);
    assert.deepEqual([bin, args], [command, [url]]);
    assert.equal(options.shell, undefined);
  }
});

test('T33 S1 insecure ACL is rejected and logout still revokes', { skip: process.platform !== 'win32' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeToken } = await import('../lib/tokens.mjs');
  const file = writeToken({ resource: kairos.url, token: 'test-token' });
  assert.equal(readStored(kairos.url).token, 'test-token');
  execFileSync(join(process.env.SystemRoot, 'System32', 'icacls.exe'), [file, '/grant', '*S-1-1-0:R'], { stdio: 'ignore' });
  assert.throws(() => readStored(kairos.url), { code: 'not_logged_in' });
  assert.equal((await logout({ url: kairos.url })).revoked, true);
  assert.equal(existsSync(file), false);
});
test('T33 S1 failed protection leaves no token', { skip: process.platform !== 'win32' }, async () => {
  const { writeToken } = await import('../lib/tokens.mjs');
  const original = process.env.SystemRoot;
  try {
    process.env.SystemRoot = home;
    assert.throws(() => writeToken({ resource: kairos.url, token: 'unprotected' }), ContractError);
    assert.equal(existsSync(tokenFile(kairos.url)), false);
  } finally { process.env.SystemRoot = original; }
});
test('T33 S2 exposed token is revoked and removed', { skip: process.platform === 'win32' }, async () => {
  const { chmodSync } = await import('node:fs');
  await login({ url: kairos.url, env, browser });
  const file = tokenFile(kairos.url);
  chmodSync(file, 0o644);
  assert.equal((await logout({ url: kairos.url })).revoked, true);
  assert.equal(existsSync(file), false);
});
test('T33 E2 invalid device timers default to 900 and 5 seconds', async () => {
  let time = 0;
  const fetcher = async url => url.endsWith('oauth-authorization-server') ? Response.json({ issuer: kairos.url, token_endpoint: `${kairos.url}/oauth/token`, device_authorization_endpoint: `${kairos.url}/oauth/device_authorization` }) : url.endsWith('device_authorization')
    ? Response.json({ device_code: 'd', user_code: 'BCDF-GHJK', verification_uri: `${kairos.url}/app/device`, expires_in: 'bad', interval: 1.5 })
    : Response.json({ error: 'authorization_pending' }, { status: 400 });
  await assert.rejects(login({ url: kairos.url, useDevice: true, fetcher, now: () => time,
    sleep: async ms => { assert.equal(ms, 5000); time += ms; assert.ok(time <= 900000); } }), { serverCode: 'expired_token' });
  assert.equal(time, 900000);
});

test('T33 S1 ACL inspection uses numeric trustees and accepts only privileged groups', { skip: process.platform !== 'win32' }, async t => {
  const { default: child } = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  const { writeToken, readStored } = await import('../lib/tokens.mjs?mock-acl');
  const commands = [];
  let extra = '';
  t.mock.method(child, 'execFileSync', (exe, args) => {
    commands.push(args);
    if (exe.endsWith('whoami.exe')) return '"domain\\user","S-1-5-21-123"';
    if (args[1] === '/inheritance:r') return '';
    assert.equal(args[1], '/save');
    writeFileSync(args[2], 'token\r\nD:P(A;;FA;;;S-1-5-21-123)(A;;FA;;;SY)(A;;FA;;;BA)' + extra + '\r\n', 'utf16le');
  });
  syncBuiltinESMExports();
  try {
    const file = writeToken({ resource: kairos.url, token: 'test' });
    assert.deepEqual(commands[0], ['/user', '/fo', 'csv', '/nh']);
    assert.deepEqual(commands[1].slice(1), ['/inheritance:r', '/grant:r', '*S-1-5-21-123:F']);
    assert.equal(readStored(kairos.url).token, 'test');
    assert.equal(readStored(kairos.url).token, 'test');
    assert.equal(commands.length, 4); // one whoami, one grant, two saves (temporary and final)
    extra = '(A;ID;FR;;;S-1-1-0)';
    writeFileSync(file, ' ', { flag: 'a' });
    assert.throws(() => readStored(kairos.url), { code: 'not_logged_in' });
    assert.throws(() => readStored(kairos.url), { code: 'not_logged_in' });
    assert.equal(commands.length, 5);
    extra = '';
    utimesSync(file, 1000000000, 1000000000);
    assert.equal(readStored(kairos.url).token, 'test');
    assert.equal(commands.length, 6);
    extra = '(A;ID;FR;;;S-1-1-0)';
    writeFileSync(file, ' ', { flag: 'a' });
    assert.throws(() => readStored(kairos.url), { code: 'not_logged_in' });
    assert.equal((await logout({ url: kairos.url })).revoked, true);
    assert.equal(kairos.oauth.revoked.at(-1), 'test');
    assert.equal(existsSync(file), false);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

// The GitHub Windows runners log in as the built-in Administrator (RID 500): SDDL writes it as LA.
test('the built-in Administrator appears as LA in SDDL and is accepted as the user', { skip: process.platform !== 'win32' }, async t => {
  const { default: child } = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  t.mock.method(child, 'execFileSync', (exe, args) => {
    if (exe.endsWith('whoami.exe')) return '"host\\admin","S-1-5-21-1-2-3-500"\r\n';
    if (args[1] === '/inheritance:r') return '';
    writeFileSync(args[2], 'token\r\nD:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;LA)\r\n', 'utf16le');
  });
  syncBuiltinESMExports();
  try {
    const fresh = await import(`../lib/tokens.mjs?administrator=${Date.now()}`);
    fresh.writeToken({ resource: kairos.url, token: 'admin-token' });
    assert.equal(fresh.readStored(kairos.url).token, 'admin-token');
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

const callbackOf = url => new URL(new URL(url).searchParams.get('redirect_uri'));
const live = () => kairos.oauth.tokens.filter(token => !kairos.oauth.revoked.includes(token));

test('a request that is not a URL does not end the login', async () => {
  const { connect } = await import('node:net');
  const odd = async url => {
    const { hostname, port } = callbackOf(url);
    for (const target of ['//', 'http://[', '*']) {
      const socket = connect(port, hostname);
      socket.end(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      let text = ''; for await (const chunk of socket) text += chunk;
      assert.match(text, /^HTTP\/1\.1 40[04]/);
    }
    await browser(url);
  };
  assert.equal((await login({ url: kairos.url, env, browser: odd })).status, 'logged_in');
});

test('the page of the browser says how the login ended, not how it began', async () => {
  const seen = [];
  const watching = async url => {
    const location = (await fetch(url, { redirect: 'manual' })).headers.get('location');
    callback = location;
    const page = await fetch(location);
    seen.push([page.status, await page.text()]);
  };
  let done, callback;
  // While the code is being exchanged the page waits, and the same callback again is not another answer.
  const twice = async (url, options) => { if (url.endsWith('/oauth/token')) { assert.deepEqual(seen, []); const page = await fetch(callback); seen.push([page.status, await page.text()]); } return fetch(url, options); };
  await login({ url: kairos.url, env, fetcher: twice, browser: url => { done = watching(url); } });
  await done;
  assert.deepEqual(seen.map(([status]) => status).sort(), [200, 400]);
  assert.match(seen.find(([status]) => status === 200)[1], /ya tiene acceso/);
  assert.match(seen.find(([status]) => status === 400)[1], /ya tiene su respuesta/);
  seen.length = 0;
  const refusing = (url, options) => url.endsWith('/oauth/token') ? Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 })) : fetch(url, options);
  await assert.rejects(login({ url: kairos.url, env, fetcher: refusing, browser: url => { done = watching(url); } }), { serverCode: 'invalid_grant' });
  await done;
  assert.equal(seen.some(([, text]) => /ya tiene acceso/.test(text)), false);
  assert.ok(seen.some(([, text]) => /No se pudo completar/.test(text)));
});

test('a connection that asks nothing does not keep the login alive', async () => {
  const { connect } = await import('node:net');
  let socket;
  const preconnecting = async url => { const { hostname, port } = callbackOf(url); socket = connect(port, hostname); socket.on('error', () => {}); await once(socket, 'connect'); await browser(url); };
  await login({ url: kairos.url, env, browser: preconnecting });
  if (!socket.closed) await Promise.race([once(socket, 'close'), new Promise((_, reject) => setTimeout(() => reject(new Error('still open')), 5000).unref())]);
});

test('a session that cannot be stored is closed in Kairos, and the way to do it by hand is said if it cannot', async () => {
  mkdirSync(join(home, '.kairos', 'tokens', 'x'), { recursive: true });
  mkdirSync(tokenFile(kairos.url));  // a folder where the file goes
  for (const useDevice of [false, true]) await assert.rejects(login({ url: kairos.url, env, browser, useDevice, sleep: async () => {} }), error => error instanceof ContractError && error.code === 'transient' && /cannot store the session/.test(error.message));
  assert.deepEqual([kairos.oauth.revoked.length, live().filter(token => kairos.oauth.tokens.slice(-2).includes(token))], [2, []]);
  kairos.state.revokeStatus = 503;
  await assert.rejects(login({ url: kairos.url, env, browser, say: text => said.push(text) }), { code: 'transient' });
  assert.ok(said.some(text => /no se pudo guardar ni cerrar/.test(text)));
  assert.equal(said.join('').includes(kairos.oauth.tokens.at(-1)), false);
});

test('a session is closed in Kairos although the open connection was lost, and a server that does not answer is asked once', async () => {
  await login({ url: kairos.url, env, browser });
  let asked = 0;
  const cutOnce = (url, options) => { if (url.endsWith('/oauth/revoke') && !asked++) throw new TypeError('fetch failed'); return fetch(url, options); };
  assert.equal((await login({ url: kairos.url, env, browser, fetcher: cutOnce })).previous_revoked, true);
  assert.equal(asked, 2);
  asked = 0;
  const real = Date.now, start = real();
  const silent = async (url, options) => { if (!url.endsWith('/oauth/revoke')) return fetch(url, options); asked++; Date.now = () => start + 60000; throw new TypeError('timed out'); };
  try { assert.equal((await logout({ url: kairos.url, fetcher: silent })).revoked, false); } finally { Date.now = real; }
  assert.equal(asked, 1);
});

test('a token answer without a valid end date is refused, and that session is closed', async () => {
  kairos.state.expiresIn = 0;
  try {
    await assert.rejects(login({ url: kairos.url, env, browser }), { code: 'rejected' });
    assert.equal(kairos.oauth.revoked.at(-1), kairos.oauth.tokens.at(-1));
    kairos.state.expiresIn = 1e300;
    assert.match((await login({ url: kairos.url, env, browser })).expires_at, /^21\d\d-/);
  } finally { kairos.state.expiresIn = 7776000; }
});

test('the replaced session is closed before anything else is asked', async () => {
  await login({ url: kairos.url, env, browser });
  kairos.reset();
  await login({ url: kairos.url, env, browser });
  const paths = kairos.requests.map(item => item.url);
  assert.ok(paths.indexOf('/oauth/revoke') > 0 && paths.indexOf('/oauth/revoke') < paths.indexOf('/v1/auth/me'), paths.join(' '));
});

test('logout never removes the session that another login has just stored', async () => {
  const { writeToken } = await import('../lib/tokens.mjs');
  await login({ url: kairos.url, env, browser });
  const first = kairos.oauth.tokens.at(-1);
  const meanwhile = async (url, options) => { if (url.endsWith('/oauth/revoke')) writeToken({ resource: kairos.url, token: 'mpo_FAKE_the_new_one', scope: 'read' }); return fetch(url, options); };
  assert.equal((await logout({ url: kairos.url, fetcher: meanwhile })).revoked, true);
  assert.equal(kairos.oauth.revoked.at(-1), first);
  assert.equal(readStored(kairos.url).token, 'mpo_FAKE_the_new_one');
  writeFileSync(`${tokenFile(kairos.url)}.abc.tmp`, 'left by a login that was cut');
  await logout({ url: kairos.url });
  assert.deepEqual(readdirSync(join(home, '.kairos', 'tokens')), []);
});

test('a lock left by a process that was cut does not block the login, although its PID is now of another program', async () => {
  mkdirSync(join(home, '.kairos', 'tokens'), { recursive: true });
  const lock = `${tokenFile(kairos.url)}.lock`;
  writeFileSync(lock, JSON.stringify({ pid: process.ppid, host: hostname(), at: Date.now() - 6 * 60000, token: 'old' }));
  assert.equal((await login({ url: kairos.url, env, browser })).status, 'logged_in');
  assert.equal(existsSync(lock), false);
});

test('several logins at the same time leave one session: the last one stored', async () => {
  const code = `import { login } from ${JSON.stringify(new URL('../lib/auth/login.mjs', import.meta.url).href)};
    await login({ url: ${JSON.stringify(kairos.url)}, useDevice: true, sleep: async () => {} });`;
  const before = kairos.oauth.tokens.length;
  const ends = await Promise.all(Array.from({ length: 3 }, async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env, KAIROS_MEM_LANG: 'es' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; child.stderr.on('data', chunk => { err += chunk; });
    return [(await once(child, 'close'))[0], err];
  }));
  assert.deepEqual(ends, Array(3).fill([0, '']));
  const mine = kairos.oauth.tokens.slice(before);
  assert.equal(mine.length, 3);
  assert.deepEqual(mine.filter(token => !kairos.oauth.revoked.includes(token)), [readStored(kairos.url).token]);
});

test('Windows: a process that reads the token does not stop a login from storing the new one', { skip: process.platform !== 'win32' }, async () => {
  const { closeSync, openSync } = await import('node:fs');
  const { writeToken } = await import('../lib/tokens.mjs');
  const file = writeToken({ resource: kairos.url, token: 'mpo_FAKE_old_one', scope: 'read' });
  const reader = spawn(process.execPath, ['-e', `const fs = require('fs'); fs.openSync(${JSON.stringify(file)}, 'r'); console.log('open'); setTimeout(() => {}, 2500);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(reader.stdout, 'data');
  const closed = once(reader, 'close');
  writeToken({ resource: kairos.url, token: 'mpo_FAKE_new_one', scope: 'read' });
  assert.equal(readStored(kairos.url).token, 'mpo_FAKE_new_one');
  await closed;
});

test('an answer that is too large, cut or not an object is no session, and a cut one does not end the code', async () => {
  const cut = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"error":')); controller.error(new Error('cut')); } }), { status: 400 });
  const on = answer => { let first = true; return (url, options) => { if (url.endsWith('/oauth/token') && first) { first = false; return Promise.resolve(answer()); } return fetch(url, options); }; };
  for (const [answer, code] of [[() => new Response('null'), 'rejected'], [() => new Response('[1]'), 'rejected'], [() => new Response('{"access_token":"' + 'x'.repeat(70000) + '"}'), 'rejected'], [cut, 'transient']]) {
    await assert.rejects(login({ url: kairos.url, env, browser, fetcher: on(answer) }), error => error instanceof ContractError && error.code === code);
  }
  assert.equal((await login({ url: kairos.url, env, useDevice: true, sleep: async () => {}, fetcher: on(cut) })).status, 'logged_in');
});

test('an http address that is not of this computer has a warning in login', async () => {
  const { plainHttp } = await import('../lib/paths.mjs');
  assert.deepEqual(['http://kairos.example.test', 'http://127.0.0.1:8000', 'http://[::1]:8000', 'http://localhost', 'http://app.localhost', 'https://kairos.example.test', 'http://127.0.0.1.example.test', 'http://localhost.example.test'].map(plainHttp), [true, false, false, false, false, false, true, true]);
  const far = 'http://kairos.example.test', near = (url, options) => { const to = String(url).replace(far, kairos.url); return fetch(to, options); };
  kairos.state.metadata = () => Object.fromEntries([['issuer', ''], ['token_endpoint', '/oauth/token'], ['authorization_endpoint', '/oauth/authorize'], ['device_authorization_endpoint', '/oauth/device_authorization'], ['revocation_endpoint', '/oauth/revoke']].map(([key, path]) => [key, far + path]));
  kairos.state.deviceAnswer = () => ({ verification_uri: `${far}/app/device`, verification_uri_complete: undefined });
  await login({ url: far, env, useDevice: true, fetcher: near, say: text => said.push(text), sleep: async () => {} });
  assert.match(said[0], /viajan sin cifrar/);
  said.length = 0;
  kairos.state.metadata = () => ({}); kairos.state.deviceAnswer = () => ({});
  await login({ url: kairos.url, env, browser, say: text => said.push(text) });
  assert.equal(said.some(text => /sin cifrar/.test(text)), false);
});

test('the secrets of a login that a server repeats in an error are not shown', async () => {
  for (const useDevice of [false, true]) {
    const echo = async (url, options) => url.endsWith('/oauth/token') ? Response.json({ error: `bad ${options.body}` }, { status: 400 }) : fetch(url, options);
    const error = await login({ url: kairos.url, env, browser, useDevice, sleep: async () => {}, fetcher: echo }).then(() => assert.fail('logged in'), item => item);
    assert.deepEqual(error.toJSON().error, { code: 'rejected', message: 'the login was refused (400)', http_status: 400 });
  }
});
