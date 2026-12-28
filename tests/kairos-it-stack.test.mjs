import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, fstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { runStack } from '../scripts/kairos-it-stack.mjs';
import { AUTH_ME, observationReply, startFakeKairos } from './helpers/fake-kairos.mjs';

const image = 'ghcr.io/example/server@sha256:' + 'a'.repeat(64);
const token = 'fake-credential-never-print';
const catKey = 'docker compose exec -T memory-api cat /tmp/kairos-it.key';
const removeKey = 'docker compose exec -T memory-api rm -f /tmp/kairos-it.key';
function fixture(t, second = image, ports) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'kairos-it.json');
  writeFileSync(path, JSON.stringify({ services: { 'memory-api': { image }, 'memory-mcp': { image: second, ports } } }));
  return path;
}

test('real credential transfer writes only stdout to the descriptor and rejects nonzero exits', t => {
  const dir = mkdtempSync(join(tmpdir(), 'transfer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'output');
  const moduleUrl = new URL('../scripts/kairos-it-stack.mjs', import.meta.url);
  // Capture the runner's stderr too, so inheriting the child's stderr would fail the test.
  const runner = `
    import { executeCommand } from '${moduleUrl}';
    import { open } from 'node:fs/promises';
    import assert from 'node:assert/strict';
    const file = await open(process.argv[1], 'w');
    const transfer = code => executeCommand(process.execPath, ['-e',
      'process.stdout.write("data"); process.stderr.write("private"); process.exitCode = ' + code
    ], { stdoutFd: file.fd });
    try {
      await transfer(0);
      await assert.rejects(transfer(7), { message: 'Credential transfer failed' });
    } finally { await file.close(); }
  `;
  const log = join(dir, 'log');
  const fd = openSync(log, 'w');
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', runner, path], { stdio: ['ignore', fd, fd] });
  } finally { closeSync(fd); }
  assert.equal(readFileSync(log, 'utf8'), '');
  assert.equal(readFileSync(path, 'utf8'), 'datadata');
});

test('dry run prints the ordered plan without running Docker', t => {
  const output = execFileSync(process.execPath, ['scripts/kairos-it-stack.mjs', '--dry-run', fixture(t)],
    { encoding: 'utf8', env: { ...process.env, KAIROS_MEM_TOKEN: token } });
  assert.match(output, /COMPOSE_PROJECT_NAME=kairos-mem-it-\d+/);
  assert.ok(!output.includes(token));
  assert.ok(!output.includes('compose cp'));
  let index = -1;
  for (const part of ['compose pull', 'up -d --pull never --no-build', '15173/memory-api/health/live',
    'setup/finish', '15173/memory-api/health/ready', '8791/health/live', 'kairos-it-provision',
    catKey, removeKey, 'python vendor/kairos/kairos-it.py', 'KAIROS_MEM_TOKEN=***', 'node tests/lifecycle-live.mjs', 'node tests/erased-live.mjs', 'erase-text', 'node tests/erased-live.mjs', 'issue_token', 'KAIROS_MEM_TOKEN=***', 'node tests/documents-live.mjs',
    'google_login', 'KAIROS_IT_SESSION=***', 'node tests/login-live.mjs', 'compose down --volumes --remove-orphans']) {
    index = output.indexOf(part, index + 1);
    assert.notEqual(index, -1, part);
  }
});

test('rejects a mutable image before any command', async t => {
  await assert.rejects(runStack({ stack: fixture(t, 'example:latest'), execute: assert.fail }), /digest for memory-mcp/);
});

for (const port of ['0.0.0.0:5173:8080', '5173:8080', '${KAIROS_BIND}:5173:8080', 8080,
  { target: 8080, published: '5173' }, { host_ip: '0.0.0.0', target: 8080 }]) {
  test('rejects unsafe port before pull: ' + JSON.stringify(port), async t => {
    const stack = fixture(t, image, ['127.0.0.1:15173:8080', port]);
    await assert.rejects(runStack({ stack, execute: assert.fail }), /loopback port for memory-mcp/);
  });
}

test('a failed down preserves the original step and attaches the cleanup error', async t => {
  const execute = async () => { throw Error(token); };
  await assert.rejects(runStack({ stack: fixture(t), execute }), error => {
    assert.equal(error.message, 'Failed: docker compose pull');
    assert.equal(error.cause.message, 'Failed: docker compose down');
    return true;
  });
});

test('pins every Compose environment, masks child output and cleans up after lifecycle failure', async t => {
  for (const [name, value] of Object.entries({ KAIROS_BIND: '0.0.0.0', KAIROS_PORT: '5173', COMPOSE_DISABLE_ENV_FILE: '0' })) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const stack = fixture(t, image, ['127.0.0.1:15173:8080', '${KAIROS_BIND:-127.0.0.1}:${KAIROS_PORT:-5173}:8080',
    { host_ip: '127.0.0.1', published: '15174', target: 8081 }]);
  const environments = [];
  const commands = [], logs = [];
  let credential, attempts = 0;
  const execute = async (cmd, args, { env, stdoutFd }) => {
    commands.push([cmd, ...args].join(' '));
    if (cmd === 'docker') environments.push([args[1], env.KAIROS_PORT, env.KAIROS_BIND, env.COMPOSE_DISABLE_ENV_FILE]);
    if (commands.at(-1) === catKey) {
      const info = fstatSync(stdoutFd);
      assert.equal(info.size, 0);
      if (process.platform !== 'win32') assert.equal(info.mode & 0o777, 0o600);
      writeFileSync(stdoutFd, ' ' + token + '\r\n');
    }
    if (cmd === 'python') {
      credential = args[args.indexOf('--credential-file') + 1];
      assert.equal(readFileSync(credential, 'utf8'), token);
      return { stdout: token };
    }
    if (cmd === 'node') {
      assert.equal(env.KAIROS_MEM_TOKEN, token);
      assert.equal(env.HOME, env.LOCALAPPDATA);
      assert.equal(env.HOME, env.USERPROFILE);
      throw Object.assign(Error(token), { stderr: 'error ' + token });
    }
  };
  await assert.rejects(runStack({ stack, execute, log: line => logs.push(line),
    fetcher: async () => ({ ok: ++attempts > 1 }) }), { message: 'Failed: node tests/lifecycle-live.mjs' });
  assert.equal(attempts, 3);
  assert.deepEqual(commands.slice(-5, -3), [catKey, removeKey]);
  assert.deepEqual(environments, ['pull', 'up', 'exec', 'exec', 'exec', 'exec', 'exec', 'down']
    .map(command => [command, '15173', '127.0.0.1', '1']));
  assert.deepEqual(logs, ['***', 'error ***']);
  assert.equal(existsSync(credential), false);
  assert.equal(commands.at(-1), 'docker compose down --volumes --remove-orphans');
});

for (const [name, value] of [['failed cat', null], ['blank', ' \r\n'], ['space', token + ' x'],
  ['newline', token + '\nx'], ['tab', token + '\tx']]) {
  test('removes remote key and keeps output private on ' + name, async t => {
    const commands = [], logs = [];
    const execute = async (cmd, args, { stdoutFd, signal }) => {
      commands.push([cmd, ...args].join(' '));
      if (commands.at(-1) === catKey) {
        writeFileSync(stdoutFd, value ?? token);
        if (value === null) throw Object.assign(Error(token), { stdout: token, stderr: token });
      }
      if (commands.at(-1) === removeKey) assert.equal(signal, undefined);
    };
    await assert.rejects(runStack({ stack: fixture(t), execute, fetcher: async () => ({ ok: true }),
      log: line => logs.push(line) }), { message: value === null ? 'Failed: docker compose exec' : 'Invalid Kairos credential' });
    assert.deepEqual(commands.slice(-3), [catKey, removeKey, 'docker compose down --volumes --remove-orphans']);
    assert.deepEqual(logs, []);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(signal + ' cancels startup and leaves teardown uncancelled', async t => {
    const commands = [];
    const execute = async (cmd, args, options) => {
      commands.push(args[1]);
      if (args[1] === 'up') {
        process.emit(signal);
        options.signal.throwIfAborted();
      }
      if (args[1] === 'down') assert.equal(options.signal, undefined);
    };
    await assert.rejects(runStack({ stack: fixture(t), execute }), /Failed: docker compose up/);
    assert.deepEqual(commands, ['pull', 'up', 'down']);
  });
}

for (const mode of ['content', 'excerpt', 'fallback', 'title only', 'leaked secret', 'private text']) {
  test('live lifecycle checks the body via loopback: ' + mode, t => lifecycle(t, mode));
}

async function lifecycle(t, mode) {
  const fake = await startFakeKairos();
  t.after(() => fake.close());
  const home = mkdtempSync(join(tmpdir(), 'live-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const body = structuredClone(AUTH_ME);
  body.capabilities.projects = { 'kairos-ci': { permissions: ['read', 'write'] } };
  body.key.project_ids = ['kairos-ci'];
  body.key.expires_at = null;
  fake.state.authMe = () => ({ status: 200, body });
  let event, fetched = false;
  fake.state.tool = (name, args) => {
    if (name === 'remember') {
      event = args.event;
      return { result: { content: [], structuredContent: { receipt: { status: 'accepted' } }, isError: false } };
    }
    if (name === 'get_observations') {
      const items = [];
      if (args.include_content && event) {
        fetched = true;
        let content = mode === 'title only' ? event.payload.title : event.payload.content;
        if (mode === 'leaked secret') content += ' Sup3rS3cr3t0!!x';
        if (mode === 'private text') content += ' private-lifecycle-text';
        items.push({ id: event.item_id, content });
      }
      return observationReply(args, id => id === event?.item_id ?
        { state: event.event_type === 'delete' ? 'deleted' : 'live', version: event.version } : null, { items });
    }
    if (name === 'search') return { result: { content: [], isError: false, structuredContent: {
      items: [{ item_id: event.item_id, project_id: event.project_id, title: event.payload.title,
        ...(['content', 'excerpt'].includes(mode) ? { [mode]: event.payload.content } : {}) }],
    } } };
    return { status: 400 };
  };
  const run = promisify(execFile)(process.execPath, ['tests/lifecycle-live.mjs'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_STATE_HOME: home,
      KAIROS_MEM_TOKEN: token, KAIROS_MEM_RESOURCE: fake.url }, timeout: 180000,
  });
  if (['title only', 'leaked secret', 'private text'].includes(mode)) {
    await assert.rejects(run, { stderr: /^Failed: search\s*$/ });
    assert.ok(fetched);
    return;
  }
  const { stdout } = await run;
  assert.equal(fetched, mode === 'fallback');
  assert.match(stdout, /ok get_observations deleted/);
  assert.equal(event.event_type, 'delete');
}
