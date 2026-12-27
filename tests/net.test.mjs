// The connection to Kairos (lib/connect.mjs): the address of the server is checked, the connection goes to that
// same address, and the rest behaves like `fetch`.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { fetchAuthMe } from '../lib/authme.mjs';
import { login } from '../lib/auth/login.mjs';
import { ContractError } from '../lib/errors.mjs';
import { MAX_RESPONSE, networkError, readBody } from '../lib/http.mjs';
import { getJson, postJson } from '../lib/kairos-api.mjs';
import { MCPClient } from '../lib/mcp.mjs';
import { checkedLookup, fetcherWith } from '../lib/connect.mjs';
import { kairosFetch } from '../lib/net.mjs';

const LIB = fileURLToPath(new URL('../lib', import.meta.url));
const family = address => address.includes(':') ? 6 : 4;
// A DNS that gives these addresses, one list for each question; the last one is repeated.
function dns(...answers) {
  const asked = [];
  const lookup = (name, options, callback) => {
    const list = answers[Math.min(asked.length, answers.length - 1)].map(address => ({ address, family: family(address) }));
    asked.push(name);
    setImmediate(() => options.all ? callback(null, list) : callback(null, list[0].address, list[0].family));
  };
  return Object.assign(lookup, { asked });
}
async function serve(t, handler) {
  const seen = [];
  const server = createServer((request, response) => { seen.push(request); request.resume(); handler(request, response); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}` };
}
const ok = (request, response) => response.end('{"ok":true}');
const isRefused = pattern => error => error instanceof ContractError && error.code === 'transient' && error.addressRefused === true && pattern.test(error.message);
// What the check leaves of these addresses for this URL, without connecting.
const checked = (url, ...addresses) => new Promise((resolve, reject) => {
  const parsed = new URL(url);
  checkedLookup(parsed, dns(addresses))(parsed.hostname, { all: true }, (error, list) => error ? reject(error) : resolve(list.map(item => item.address)));
});

const FORBIDDEN = ['169.254.169.254', '169.254.0.1', '169.254.10.20', '100.100.100.200', '168.63.129.16', '192.0.0.192', 'fe80::1', 'febf::1', 'fd00:ec2::254',
  '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::169.254.169.254', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1'];

describe('the addresses of the server', () => {
  test('a name at a link-local or cloud metadata address is refused, over http and https', async () => {
    for (const scheme of ['http', 'https']) for (const address of [...FORBIDDEN, 'fe80::1%eth0']) {
      await assert.rejects(checked(`${scheme}://kairos.example`, address), isRefused(/link-local or cloud metadata/), `${scheme} ${address}`);
    }
  });

  test('so is that address written in the url, in any spelling, and without asking the DNS', async () => {
    const lookup = dns(['127.0.0.1']), fetcher = fetcherWith({ lookup });
    for (const host of [...FORBIDDEN.map(address => family(address) === 6 ? `[${address}]` : address), '2852039166', '0xa9.0xfe.0xa9.0xfe', '0251.0376.0251.0376', '169.254.43518']) {
      await assert.rejects(fetcher(`http://${host}/mcp/`), isRefused(/link-local or cloud metadata/), host);
    }
    assert.deepEqual(lookup.asked, []);
  });

  test('the public, private and local addresses are accepted', async () => {
    const good = ['203.0.113.7', '10.0.0.5', '172.16.3.4', '192.168.1.10', '100.64.1.2', '127.0.0.1', '169.253.255.255', '169.255.0.1', '::1', 'fd12::5', 'fec0::1', '2606:4700::1111', '::ffff:10.0.0.5'];
    assert.deepEqual(await checked('http://kairos.example', ...good), good);
    assert.deepEqual(await checked('https://kairos.example', ...good), good);
  });

  test('of a name with several addresses only the good ones are used', async t => {
    const kairos = await serve(t, ok), lookup = dns(['169.254.169.254', '127.0.0.1', 'fe80::1']);
    const response = await fetcherWith({ lookup })(`http://kairos.example:${kairos.port}/`);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(kairos.seen[0].headers.host, `kairos.example:${kairos.port}`);
  });

  test('the connection goes to the address that was checked: the name is asked once', async t => {
    const kairos = await serve(t, ok), lookup = dns(['127.0.0.1'], ['169.254.169.254']);
    const fetcher = fetcherWith({ lookup }), url = `http://changes.example:${kairos.port}/`;
    assert.equal((await (await fetcher(url)).json()).ok, true);
    assert.deepEqual(lookup.asked, ['changes.example']);
    kairos.server.closeAllConnections();
    await new Promise(resolve => setTimeout(resolve, 50));
    // A new connection asks again, and checks again.
    await assert.rejects(fetcher(url), isRefused(/169\.254\.169\.254/));
    assert.equal(kairos.seen.length, 1);
  });

  test('a name that does not exist is still a server that cannot be reached', async () => {
    const lookup = (name, options, callback) => setImmediate(() => callback(Object.assign(new Error('no'), { code: 'ENOTFOUND' })));
    await assert.rejects(postJson({ resource: 'http://none.example', token: 'x' }, '/', {}, { fetcher: fetcherWith({ lookup }) }),
      { code: 'transient', message: 'Kairos could not be reached' });
    await assert.rejects(postJson({ resource: 'http://none.example', token: 'x' }, '/', {}, { fetcher: fetcherWith({ lookup: dns([]) }) }), { code: 'transient' });
  });
});

describe('localhost over http', () => {
  test('is only this computer', async () => {
    for (const host of ['localhost', 'LOCALHOST', 'localhost.', 'kairos.localhost']) for (const address of ['192.168.1.10', '203.0.113.7', '0.0.0.0', 'fd12::5', '::ffff:10.0.0.5']) {
      await assert.rejects(checked(`http://${host}:5173`, address), isRefused(/is not this computer/), `${host} ${address}`);
    }
    for (const address of ['127.0.0.1', '127.0.1.1', '::1', '::ffff:127.0.0.1']) assert.deepEqual(await checked('http://localhost', address), [address]);
    assert.deepEqual(await checked('http://localhost', '192.168.1.10', '::1', '127.0.0.1'), ['::1', '127.0.0.1']);
  });

  test('over https the certificate says who answers, and the other names are not localhost', async () => {
    assert.deepEqual(await checked('https://localhost', '192.168.1.10'), ['192.168.1.10']);
    for (const host of ['localhost.example', 'mylocalhost']) assert.deepEqual(await checked(`http://${host}`, '192.168.1.10'), ['192.168.1.10']);
  });

  test('the localhost of this computer works', async t => {
    const kairos = await serve(t, ok);
    assert.equal((await (await kairosFetch(`http://localhost:${kairos.port}/`)).json()).ok, true);
  });
});

describe('a refused address in each command', () => {
  const credential = { resource: 'http://kairos.example', token: 'kn_test' }, fetcher = fetcherWith({ lookup: dns(['169.254.169.254']) });
  test('nothing was sent, so not even a write is uncertain', async () => {
    const mine = isRefused(/Nothing was sent/);
    await assert.rejects(postJson(credential, '/x', {}, { fetcher }), mine);
    await assert.rejects(getJson(credential, '/x', { fetcher }), mine);
    await assert.rejects(fetchAuthMe(credential, { fetcher }), mine);
    await assert.rejects(new MCPClient(credential, { fetcher, deadline: Date.now() + 5000 }).post({ id: 1 }, { write: true }), mine);
    await assert.rejects(login({ url: credential.resource, fetcher }), mine);
  });
  test('its message carries no credential', async () => {
    await assert.rejects(postJson(credential, '/x', {}, { fetcher }), error => !JSON.stringify(error.toJSON()).includes('kn_test'));
  });
});

describe('redirects', () => {
  test('are not followed by any request with the credential', async t => {
    const other = await serve(t, ok);
    for (const status of [301, 302, 303, 307, 308]) {
      const kairos = await serve(t, (request, response) => { response.writeHead(status, { Location: `${other.url}/x` }); response.end(); });
      const credential = { resource: kairos.url, token: 'kn_test' }, redirected = { code: 'rejected', httpStatus: status };
      await assert.rejects(new MCPClient(credential, { deadline: Date.now() + 5000 }).initialize(), redirected);
      await assert.rejects(getJson(credential, '/v1/notes'), redirected);
      await assert.rejects(postJson(credential, '/v1/x', {}), redirected);
      await assert.rejects(fetchAuthMe(credential), redirected);
      await assert.rejects(login({ url: kairos.url }), redirected);
      assert.equal(kairos.seen.length, 5);
    }
    assert.equal(other.seen.length, 0);
  });
});

describe('the same as fetch', () => {
  test('method, headers and body arrive, and the answer comes back', async t => {
    let body = '';
    const kairos = await serve(t, (request, response) => {
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => { response.writeHead(201, { 'X-Two': ['a', 'b'], 'Retry-After': '7' }); response.end('{"text":"añ€"}'); });
    });
    const response = await kairosFetch(`${kairos.url}/a?b=c%20d`, { method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: '{"é":"€"}' });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('retry-after'), '7');
    assert.equal(response.headers.get('x-two'), 'a, b');
    assert.deepEqual(await response.json(), { text: 'añ€' });
    const [{ method, url, headers }] = kairos.seen;
    assert.deepEqual([method, url, headers.authorization, headers['content-length'], body], ['POST', '/a?b=c%20d', 'Bearer t', '12', '{"é":"€"}']);
  });

  test('a compressed answer is read, and its limit counts what it takes uncompressed', async t => {
    const kairos = await serve(t, (request, response) => {
      assert.equal(request.headers['accept-encoding'], 'gzip');
      response.writeHead(200, { 'Content-Encoding': 'gzip' });
      response.end(gzipSync(request.url === '/big' ? Buffer.alloc(MAX_RESPONSE + 1, 32) : '{"ok":true}'));
    });
    assert.deepEqual(await (await kairosFetch(kairos.url)).json(), { ok: true });
    await assert.rejects(readBody(await kairosFetch(`${kairos.url}/big`), MAX_RESPONSE), { tooLarge: true });
  });

  test('the same connection serves several requests, also after an empty answer', async t => {
    const kairos = await serve(t, (request, response) => { if (request.url === '/empty') { response.writeHead(202, { 'Content-Length': 0 }); response.end(); } else ok(request, response); });
    const ports = new Set();
    for (const path of ['/empty', '/a', '/empty', '/b']) {
      const response = await kairosFetch(kairos.url + path);
      if (path === '/empty') assert.equal(response.body, null); else await response.json();
      ports.add(kairos.seen.at(-1).socket.remotePort);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(ports.size, 1);
  });

  test('the limit of time counts the wait and the body', async t => {
    const kairos = await serve(t, (request, response) => { if (request.url === '/body') { response.writeHead(200, { 'Content-Length': 100 }); response.write('{'); } });
    await assert.rejects(kairosFetch(kairos.url, { signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' });
    await assert.rejects(readBody(await kairosFetch(`${kairos.url}/body`, { signal: AbortSignal.timeout(1500) }), 1000), { name: 'TimeoutError' });
    await assert.rejects(kairosFetch(kairos.url, { signal: AbortSignal.abort() }), { name: 'AbortError' });
    assert.equal(kairos.seen.length, 2);
  });

  test('an answer slower than the idle time of the connection arrives', async t => {
    const kairos = await serve(t, (request, response) => setTimeout(() => ok(request, response), 4600));
    assert.equal((await (await kairosFetch(kairos.url)).json()).ok, true);
  });

  test('a cut is an error, before the answer and in the middle of it', async t => {
    const kairos = await serve(t, (request, response) => { if (request.url === '/body') { response.writeHead(200, { 'Content-Length': 100 }); response.write('{'); setTimeout(() => response.destroy(), 30); } else request.socket.destroy(); });
    const cut = await kairosFetch(kairos.url, { method: 'POST', body: '{}' }).then(() => null, error => error);
    assert.equal(networkError(cut, { sent: true, write: true }).code, 'uncertain');
    await assert.rejects(readBody(await kairosFetch(`${kairos.url}/body`), 1000));
  });

  test('an answer that breaks before anybody reads it, or that nobody reads to its end, ends nothing else', async t => {
    const kairos = await serve(t, (request, response) => {
      if (request.url === '/cut') { response.writeHead(200, { 'Content-Length': 100 }); response.write('{'); setTimeout(() => response.destroy(), 10); } else response.end(Buffer.alloc(300000, 32));
    });
    const cut = await kairosFetch(`${kairos.url}/cut`);
    await new Promise(resolve => setTimeout(resolve, 100));
    await assert.rejects(readBody(cut, 1000));
    const limit = new AbortController(), late = await kairosFetch(kairos.url, { signal: limit.signal });
    limit.abort(new DOMException('late', 'TimeoutError'));
    await new Promise(resolve => setTimeout(resolve, 50));
    await assert.rejects(readBody(late, MAX_RESPONSE), { name: 'TimeoutError' });
    await (await kairosFetch(kairos.url)).body.cancel();
    await assert.rejects(readBody(await kairosFetch(kairos.url), 1000), { tooLarge: true });
    assert.equal((await readBody(await kairosFetch(kairos.url), MAX_RESPONSE)).length, 300000);
  });

  test('a server that is not there was sent nothing', async t => {
    const kairos = await serve(t, ok);
    kairos.server.close();
    await once(kairos.server, 'close');
    for (const url of [kairos.url, `http://localhost:${kairos.port}`]) {
      const error = await kairosFetch(url, { method: 'POST', body: '{}' }).then(() => null, cause => cause);
      assert.equal(networkError(error, { sent: true, write: true }).code, 'transient', url);
    }
  });
});

test('an open connection does not keep the process alive', async t => {
  const kairos = await serve(t, ok);
  const code = `const { kairosFetch } = await import(process.argv[1]); await (await kairosFetch(process.argv[2])).json();
    const read = Date.now(); process.on('exit', () => { process.exitCode = Date.now() - read < 2000 ? 0 : 7; });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, new URL('../lib/net.mjs', import.meta.url).href, kairos.url], { stdio: 'inherit' });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
});

// Only in the versions of Node whose agents take the proxy of the environment.
const [major, minor] = process.versions.node.split('.').map(Number);
test('with the proxy of the environment, the proxy resolves the name', { skip: !(major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21)) }, async t => {
  const proxy = await serve(t, ok);
  const code = `const { kairosFetch } = await import(process.argv[1]); process.stdout.write(await (await kairosFetch('http://kairos.invalid/x')).text());`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, new URL('../lib/net.mjs', import.meta.url).href],
    { env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://localhost:${proxy.port}`, NO_PROXY: '', no_proxy: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  assert.deepEqual(await once(child, 'close'), [0, null]);
  assert.equal(out, '{"ok":true}');
  assert.equal(proxy.seen[0].url, 'http://kairos.invalid/x');
});

test('nothing in lib connects without the check', () => {
  const files = readdirSync(LIB, { recursive: true }).filter(name => name.endsWith('.mjs') && name !== 'connect.mjs');
  assert.ok(files.length > 40);
  for (const name of files) {
    const code = readFileSync(join(LIB, name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /globalThis\.fetch|(?<![\w.'"`])fetch\(|https?\.(request|get)\(|import \{[^}]*\brequest\b[^}]*\} from 'node:https?'|net\.connect/, name);
  }
});
