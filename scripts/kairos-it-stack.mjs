// Run only with explicit local approval. Dry runs never start a subprocess.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const file = join(root, 'vendor/kairos/kairos-it.json');
const resource = 'http://127.0.0.1:15173';
const project = 'kairos-ci';
const key = '/tmp/kairos-it.key';

async function readStack(path) {
  const bytes = await readFile(path);
  const { services, include } = JSON.parse(bytes);
  if (include || !services || !Object.keys(services).length) throw Error('Expected a rendered Compose stack');
  for (const [name, service] of Object.entries(services)) {
    if (service?.extends || typeof service?.image !== 'string' || !/^[^@$\s]+@sha256:[a-f0-9]{64}$/i.test(service.image)) {
      throw Error('Expected an image pinned by sha256 digest for ' + name);
    }
    if (service.ports !== undefined && !Array.isArray(service.ports)) throw Error('Invalid ports for ' + name);
    for (const port of service.ports ?? []) {
      const local = typeof port === 'string'
        ? port.startsWith('127.0.0.1:') || port.startsWith('${KAIROS_BIND:-127.0.0.1}:')
        : port?.host_ip === '127.0.0.1';
      if (!local) throw Error('Expected a loopback port for ' + name);
    }
  }
  if (path === file) {
    const source = JSON.parse(await readFile(join(root, 'vendor/kairos/SOURCE.json'), 'utf8'));
    if (source.files['kairos-it.json']?.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
      throw Error('kairos-it.json does not match SOURCE.json');
    }
  }
  return path;
}

const setup = `import json, secrets, urllib.request
try:
    from first_run import CODE
except ModuleNotFoundError as error:
    if error.name != 'first_run':
        raise
    from memory_platform.first_run import CODE
# A synthetic Google client: nobody logs in with Google here.
body = dict(code=CODE.read_text().strip(), client_id='123456789012-kairosit.apps.googleusercontent.com',
            client_secret=secrets.token_urlsafe(24), email='kairos-it@example.com', provider='off')
headers = {'Origin': '${resource}', 'Host': '127.0.0.1:15173', 'Content-Type': 'application/json'}
request = urllib.request.Request('http://127.0.0.1:8790/setup/finish', json.dumps(body).encode(), headers)
urllib.request.urlopen(request, timeout=15).close()`;

// The person that approves the logins of tests/login-live.mjs: a user of this disposable stack with a synthetic
// Google identity, and the session that the answer of Google would open.
const user = 'kairos-it-person';
const person = `import sys
from memory_platform import oidc
from memory_platform.auth import Auth
from memory_platform.config import Settings
from memory_platform.store import Store
name, project = sys.argv[1:]
store = Store(Settings.from_env().dsn)
with store.transaction() as c:
    admin = c.execute('SELECT id FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1').fetchone()
store.create_user({'id': admin['id'], 'credential_type': 'bootstrap'},
                  {'username': name, 'project_ids': [project], 'scopes': ['read', 'write', 'publish', 'validate']})
with store.transaction() as c:
    c.execute('INSERT INTO memory.actor_identities(issuer,subject,actor_id) SELECT %s,%s,id FROM memory.actors WHERE username=%s',
              (oidc.ISSUER, name, name))
print(Auth(store).google_login({'sub': name}))`;

// Two CI tokens, as the portal issues them, for tests/documents-live.mjs: one that can do everything there, and one that only reads.
const ciTokens = `import sys
from memory_platform.config import Settings
from memory_platform.store import Store
store = Store(Settings.from_env().dsn)
with store.transaction() as c:
    admin = c.execute('SELECT id FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1').fetchone()
    for name, scopes in (('documents-live', ['publish', 'read', 'validate', 'write']), ('documents-live-reader', ['read'])):
        print(store.issue_token(c, {'id': admin['id'], 'credential_type': 'bootstrap'}, 'ci', name, [sys.argv[1]], scopes, 90)['token'])`;

// The administrator that answers for an erasure.
const administrator = `from memory_platform.config import Settings
from memory_platform.store import Store
with Store(Settings.from_env().dsn).transaction() as c:
    print(c.execute('SELECT username FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1').fetchone()['username'])`;

const exec = promisify(execFile);
export async function executeCommand(cmd, args, { stdoutFd, ...options }) {
  if (stdoutFd === undefined) return exec(cmd, args, options);
  const child = spawn(cmd, args, { ...options, stdio: ['ignore', stdoutFd, 'ignore'] });
  const [code] = await once(child, 'close');
  if (code !== 0) throw Error('Credential transfer failed');
}

export async function runStack({ dryRun = false, stack = file, execute = executeCommand, fetcher = fetch, log = console.log } = {}) {
  const env = { ...process.env, COMPOSE_FILE: await readStack(stack), COMPOSE_PROJECT_NAME: 'kairos-mem-it-' + process.pid,
    KAIROS_PORT: '15173', KAIROS_BIND: '127.0.0.1', COMPOSE_DISABLE_ENV_FILE: '1' };
  delete env.KAIROS_MEM_TOKEN;
  const home = dryRun ? '<temp>' : await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'kairos-it-'));
  const credential = join(home, 'kairos-it.key');
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let token, session, ci, reader;
  const mask = text => [token, session, ci, reader].filter(Boolean).reduce((all, secret) => all.replaceAll(secret, '***'), text);

  async function run(cmd, args, { childEnv = env, cleanup = false, timeout = 300000, report = false, stdoutFd } = {}) {
    if (dryRun) {
      const added = Object.keys(childEnv).filter(name => /^KAIROS_(MEM_TOKEN|MEM_RESOURCE|IT_)/.test(name) && childEnv[name] !== env[name]);
      log(added.map(name => name + '=' + (name === 'KAIROS_MEM_RESOURCE' ? resource : '***') + ' ').join('') +
        [cmd, ...args].map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' '));
      return;
    }
    const signal = cleanup ? undefined : controller.signal;
    signal?.throwIfAborted();
    try {
      const result = await execute(cmd, args, { cwd: root, env: childEnv, timeout, signal, stdoutFd });
      if (report && result?.stdout) log(mask(result.stdout.trimEnd()));
      return result?.stdout;
    } catch (error) {
      // Never forward raw process errors or provisioning output.
      if (report) for (const stream of [error.stdout, error.stderr]) if (stream) log(mask(stream.trimEnd()));
      throw Error('Failed: ' + [cmd, ...args.slice(0, 2)].join(' '));
    }
  }
  const compose = (...args) => run('docker', ['compose', ...args]);
  async function waitFor(url, service) {
    if (dryRun) log('wait for ' + url);
    for (let attempt = 0; attempt < 60; attempt++) {
      controller.signal.throwIfAborted();
      try {
        if (service) {
          await run('docker', ['compose', 'exec', '-T', service, 'python', '-c',
            `import urllib.request; urllib.request.urlopen('${url}', timeout=2).close()`], { timeout: 5000 });
        } else if (!dryRun) {
          const response = await fetcher(url, { signal: AbortSignal.timeout(2000), redirect: 'error' });
          await response.body?.cancel();
          if (!response.ok) throw Error('Not ready');
        }
        return;
      } catch {
        await sleep(1000, undefined, { signal: controller.signal });
      }
    }
    throw Error('Timed out waiting for ' + url);
  }

  let failure;
  try {
    if (dryRun) log('COMPOSE_FILE=' + stack + ' COMPOSE_PROJECT_NAME=' + env.COMPOSE_PROJECT_NAME +
      ' KAIROS_PORT=' + env.KAIROS_PORT + ' KAIROS_BIND=' + env.KAIROS_BIND + ' COMPOSE_DISABLE_ENV_FILE=1');
    await compose('pull');
    await compose('up', '-d', '--pull', 'never', '--no-build');
    await waitFor(resource + '/memory-api/health/live');
    await compose('exec', '-T', 'memory-api', 'python', '-c', setup);
    await waitFor(resource + '/memory-api/health/ready');
    await waitFor('http://127.0.0.1:8791/health/live', 'memory-mcp');
    await compose('exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'kairos-it-provision',
      '--project', project, '--credential-file', key);
    try {
      const output = dryRun ? undefined : await open(credential, 'wx', 0o600);
      try {
        await run('docker', ['compose', 'exec', '-T', 'memory-api', 'cat', key], { stdoutFd: output?.fd });
      } finally {
        await output?.close();
      }
    } finally {
      await run('docker', ['compose', 'exec', '-T', 'memory-api', 'rm', '-f', key], { cleanup: true });
    }
    if (!dryRun) {
      const raw = await readFile(credential, 'utf8');
      token = raw.trim();
      if (!token || /\s/.test(token)) throw Error('Invalid Kairos credential');
      if (raw !== token) await writeFile(credential, token);
    }
    await run('python', ['vendor/kairos/kairos-it.py', '--base-url', resource, '--credential-file', credential,
      '--project', project], { report: true });
    const own = { ...env, KAIROS_MEM_RESOURCE: resource, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_STATE_HOME: home };
    await run('node', ['tests/lifecycle-live.mjs'], { report: true, childEnv: { ...own, KAIROS_MEM_TOKEN: dryRun ? '***' : token } });
    // An administrator erases for good the text of an event that kairos-mem sent, between the two halves of the test.
    const erased = { report: true, childEnv: { ...own, KAIROS_MEM_TOKEN: dryRun ? '***' : token } };
    const folder = join(home, 'erased');
    const event = (await run('node', ['tests/erased-live.mjs', 'send', folder], erased))?.match(/^event ([\w:.-]+)$/m)?.[1] ?? '<event>';
    const admin = (await compose('exec', '-T', 'memory-api', 'python', '-c', administrator))?.trim() ?? '<admin>';
    // Kairos refuses a reason that repeats words of the text, and this one is of kairos-mem.
    const answer = await run('docker', ['compose', 'exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'erase-text', '--event', event,
      '--confirm', '--as', admin, '--reason', 'automated exercise'], { report: true });
    if (!dryRun && !/"status": "erased"/.test(answer ?? '')) throw Error('erase-text erased nothing');
    await run('node', ['tests/erased-live.mjs', 'check', folder], erased);
    [ci, reader] = (await compose('exec', '-T', 'memory-api', 'python', '-c', ciTokens, project))?.trim().split(/\s+/) ?? [];
    if (!dryRun && ![ci, reader].every(value => /^mpo_[\w-]{20,}$/.test(value ?? ''))) throw Error('Invalid CI token');
    await run('node', ['tests/documents-live.mjs'], { report: true, childEnv: { ...own, KAIROS_MEM_TOKEN: ci ?? '***', KAIROS_IT_READER: reader ?? '***' } });
    session = (await compose('exec', '-T', 'memory-api', 'python', '-c', person, user, project))?.trim();
    if (!dryRun && !/^[\w-]{20,}$/.test(session ?? '')) throw Error('Invalid Kairos session');
    await run('node', ['tests/login-live.mjs'], { report: true, childEnv: { ...own, KAIROS_IT_SESSION: session ?? '***', KAIROS_IT_USER: user } });
  } catch (error) {
    failure = error;
  } finally {
    try {
      if (!dryRun) await rm(home, { recursive: true, force: true });
    } catch (error) {
      failure ??= error;
    }
    try {
      await run('docker', ['compose', 'down', '--volumes', '--remove-orphans'], { cleanup: true });
    } catch (error) {
      if (failure) failure.cause = error;
      else failure = error;
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
  if (failure) throw failure;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [option, fixture, ...extra] = process.argv.slice(2);
  if ((option !== undefined && option !== '--dry-run') || extra.length) {
    console.error('Usage: node scripts/kairos-it-stack.mjs [--dry-run [fixture]]');
    process.exitCode = 1;
  } else {
    runStack({ dryRun: option === '--dry-run', stack: fixture && resolve(fixture) }).catch(error => {
      console.error(error.message);
      if (error.cause) console.error(error.cause.message);
      process.exitCode = 1;
    });
  }
}
