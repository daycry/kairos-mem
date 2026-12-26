// One-off: what one person validates reaches another person, against a real Kairos. First with the published 0.10.0,
// then with that same server updated to the images built from a branch. Two users, each with its own home and its own
// `kairos-mem login`; everything goes through the command line and the hooks. Synthetic data only.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url)), bin = join(root, 'bin/kairos-mem.mjs');
const home = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'team-live-')), project = 'kairos-ci', resource = 'http://127.0.0.1:15173';
const stack = JSON.parse(readFileSync(join(root, 'vendor/kairos/kairos-it.json'), 'utf8')), stackFile = join(home, 'stack.json');
const dockerEnv = { ...process.env, COMPOSE_FILE: stackFile, COMPOSE_PROJECT_NAME: 'team-live', KAIROS_PORT: '15173', KAIROS_BIND: '127.0.0.1', COMPOSE_DISABLE_ENV_FILE: '1' };
const snippets = readFileSync(join(root, 'scripts/kairos-it-stack.mjs'), 'utf8');
let failures = 0;
const secrets = [];
const say = text => console.log(secrets.reduce((all, secret) => all.replaceAll(secret, '***'), String(text)));
const hide = secret => { secrets.push(secret); console.log('::add-mask::' + secret); return secret; };
const check = (name, condition, detail) => { if (!condition) failures++; say(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' | ' + JSON.stringify(detail)}`); };
const title = text => say(`\n== ${text}`);

// ---- docker
const docker = async args => {
  try { return (await exec('docker', ['compose', ...args], { env: dockerEnv, timeout: 400000, maxBuffer: 1 << 26 })).stdout; }
  catch (error) { say(String(error.stderr ?? '').slice(-3000)); throw Error('docker compose ' + args.slice(0, 4).join(' ')); }
};
const python = (code, ...args) => docker(['exec', '-T', 'memory-api', 'python', '-c', code, ...args]);
const sql = async text => (await docker(['exec', '-T', 'memory-postgres', 'psql', '-U', 'memory', '-d', 'agent_memory', '-At', '-F', '|', '-c', text])).trim();
async function until(what, ask) { for (let i = 0; i < 90; i++) { try { if (await ask()) return; } catch { /* starting */ } await sleep(1000); } throw Error(what + ' is not ready'); }
const ready = async () => {
  await until('Kairos', async () => (await fetch(resource + '/health/ready', { signal: AbortSignal.timeout(3000) })).ok);
  await until('the MCP', async () => { await exec('docker', ['compose', 'exec', '-T', 'memory-mcp', 'python', '-c', "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8791/health/live', timeout=2).close()"], { env: dockerEnv }); return true; });
};
const store = `import sys
from memory_platform.config import Settings
from memory_platform.store import Store
store = Store(Settings.from_env().dsn)
with store.transaction() as c:
    admin = c.execute('SELECT id FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1').fetchone()
    user = c.execute('SELECT id FROM memory.actors WHERE username=%s', (sys.argv[1],)).fetchone()
actor = {'id': admin['id'], 'credential_type': 'bootstrap'}
`;

// ---- a person: a user of Kairos, with a computer of its own
class Person {
  constructor(name, session) {
    this.name = name; this.session = session; this.home = join(home, name); this.cwd = join(this.home, 'project');
    mkdirSync(this.cwd, { recursive: true });
    const { KAIROS_MEM_TOKEN: _, KAIROS_MEM_RESOURCE: __, ...rest } = process.env;
    this.env = { ...rest, HOME: this.home, USERPROFILE: this.home, LOCALAPPDATA: this.home, XDG_STATE_HOME: join(this.home, 'state'), XDG_CONFIG_HOME: join(this.home, 'config'), KAIROS_HOME: join(this.home, 'kairos'),
      CLAUDE_PROJECT_DIR: this.cwd, KAIROS_MEM_LANG: 'en', KAIROS_MEM_NO_AUTOSYNC: '1' };
  }
  async run(args, input) {
    const running = exec(process.execPath, [bin, ...args], { cwd: this.cwd, env: this.env, timeout: 90000 });
    running.child.stdin.end(input ? JSON.stringify(input) : '');
    try { return (await running).stdout; } catch (error) { if (error.stdout) return error.stdout; throw Error(`${this.name}: kairos-mem ${args.slice(0, 2).join(' ')} (${error.code})`); }
  }
  async cli(args, input) { const text = await this.run([...args, '--json'], input); try { return JSON.parse(text); } catch { throw Error(`${this.name}: no JSON from ${args.slice(0, 2).join(' ')}`); } }
  hook(event, payload) { return this.run(['hook', '--runtime', 'claude', '--event', event], { hook_event_name: event, cwd: this.cwd, ...payload }); }
  start(session) { return this.hook('SessionStart', { session_id: session, source: 'startup' }); }
  answer(session, text) { return this.hook('Stop', { session_id: session, last_assistant_message: text }); }
  async portal(path, body, csrf) {
    const response = await fetch(new URL(path, resource), { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { Cookie: 'memory_session=' + this.session, Origin: resource, ...(body && { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }) }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  async login(level) {
    const child = spawn(process.execPath, [bin, 'login', '--device', '--no-browser', '--json'], { cwd: this.cwd, env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), 90000);
    let out = '', shown = '';
    child.stdout.setEncoding('utf8').on('data', text => { out += text; });
    const closed = once(child, 'close');
    const code = await Promise.race([closed.then(() => null), new Promise(resolve => child.stderr.setEncoding('utf8').on('data', text => { shown += text; const found = /the code ([A-Z]{4}-[A-Z]{4})\b/.exec(shown); if (found) resolve(found[1]); }))]);
    if (!code) throw Error(this.name + ': the login shows no code');
    const csrf = (await this.portal('/v1/auth/me')).body.csrf_token, found = await this.portal('/v1/oauth/device/verify', { user_code: code }, csrf);
    const answer = await this.portal(`/v1/oauth/requests/${found.body.request_id}/decision`, { approve: true, project_ids: [project], level, ttl_days: 90 }, csrf);
    await closed; clearTimeout(timer);
    if (answer.status !== 200) throw Error(`${this.name}: decision ${answer.status}`);
    const result = JSON.parse(out);
    if (result.error) throw Error(`${this.name}: login ${result.error.code}`);
    this.token = hide((await this.cli(['token', '--resource', resource]).catch(() => null))?.token ?? JSON.parse(await this.run(['token', '--resource', resource])).token);
    return result;
  }
  async api(path) { const response = await fetch(resource + path, { headers: { Authorization: 'Bearer ' + this.token }, signal: AbortSignal.timeout(15000) }); return { status: response.status, body: await response.json().catch(() => null) }; }
  stores() { const found = []; const walk = dir => { for (const item of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, item.name); if (item.isDirectory()) { if (item.name !== 'project') walk(path); } else found.push(path); } }; walk(this.home); return found; }
  // The files of this computer that have a text, wherever they are.
  having(text) { return this.stores().filter(path => { try { return readFileSync(path, 'utf8').includes(text); } catch { return false; } }).map(path => path.slice(this.home.length)); }
  copy() { const path = this.stores().find(item => /[\\/]team\.json$/.test(item)); return path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { items: [], hidden: [] }; }
}
const brief = report => report.error ? report.error : { sent: report.sent, pending: report.pending, rejected: report.rejected, stopped: report.stopped?.code ?? null };

let ana, luis, serial = 0;
async function validatedByAna(names, label) {
  const made = {};
  for (const name of names) {
    const saved = await ana.cli(['memory', 'save'], { kind: 'decision', title: `Shared ${label} ${name}`, body: `Synthetic text of ${label} ${name}, decided by the first person`, source: { plugin: 'team-live', id: `${label}-${name}` } });
    await ana.cli(['memory', 'validate', saved.id]);
    made[name] = { id: saved.id, title: `Shared ${label} ${name}` };
  }
  const report = await ana.cli(['sync']);
  let listed = [];
  for (let i = 0; i < 20; i++) {
    listed = (await ana.api(`/v1/notes?project_id=${project}&validation_status=validated&order=recent&limit=50`)).body?.items ?? [];
    if (Object.values(made).every(one => listed.some(item => item.title === one.title))) break;
    await ana.cli(['sync']); await sleep(1000);
  }
  for (const one of Object.values(made)) one.item = listed.find(item => item.title === one.title)?.item_id;
  check('the first person uploads and validates them', report.sent === names.length && Object.values(made).every(one => one.item), brief(report));
  if (!Object.values(made).every(one => one.item)) throw Error('nothing to share');
  return made;
}
const line = (text, one) => new RegExp(`\\[decision · validated · team · \\d{4}-\\d\\d-\\d\\d\\] ${one.title} \\(${one.item} · ~\\d+ tok\\)`).test(text);
const usage = async one => { const { injected, cited } = (await ana.api(`/v1/notes/${one.item}/usage?project_id=${project}`)).body ?? {}; return { injected, cited }; };
const has = one => luis.copy().items.some(item => item.id === one.item);

async function round(label, counts) {
  title(`${label} · 1. What one person validates reaches the other`);
  const made = await validatedByAna(['kept', 'withdrawn', 'deleted', 'erased', 'forgotten'], label), every = Object.values(made);
  const report = await luis.cli(['sync']);
  check('the sync of the second person ends; its own entry cannot go up, because it only reads', !report.error && report.sent === 0 && report.pending >= 1 && report.stopped?.code === 'insufficient_scope', brief(report));
  check('the copy has the five, with the id of Kairos', every.every(has), { items: luis.copy().items.length });
  const session = `luis-${++serial}`, context = await luis.start(session);
  check('its next session says them: «validated · team», with the id of Kairos', every.every(one => line(context, one)), context.split('\\n').filter(text => text.includes('Shared')).slice(0, 2));
  const shown = await luis.run(['memory', 'show', made.kept.item]);
  check('and it can open one', shown.startsWith(made.kept.title) && shown.includes(`Synthetic text of ${label} kept`));
  check('they are not entries of the second person', !(await luis.cli(['memory', 'search'], { query: 'Shared' })).items.some(item => every.some(one => one.item === item.id)) && (await luis.cli(['sync'])).sent === 0);

  title(`${label} · 2. The counts of use`);
  await luis.answer(session, `I followed ${made.kept.item}.`);
  await luis.cli(['sync']);
  if (counts) {
    check('Kairos adds what the second person got and named', JSON.stringify(await usage(made.kept)) === '{"injected":1,"cited":1}', await usage(made.kept));
    check('and only what it got of another one', JSON.stringify(await usage(made.withdrawn)) === '{"injected":1,"cited":0}', await usage(made.withdrawn));
  } else {
    const kept = (await luis.cli(['doctor'])).usage;
    check('this Kairos does not take them: they stay here, and nothing fails', kept.injected >= 5 && kept.cited >= 1, kept);
  }

  title(`${label} · 3. What is withdrawn, deleted, erased or forgotten goes away`);
  await luis.cli(['memory', 'forget', made.forgotten.item, '--confirm']);
  await ana.cli(['memory', 'validate', made.withdrawn.id, '--status', 'observed']);
  await ana.cli(['memory', 'forget', made.deleted.id, '--confirm']);
  const changes = await ana.cli(['sync']);
  const admin = await sql('SELECT username FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1');
  const erased = await docker(['exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'erase-text', '--project', project, '--memory', made.erased.item, '--confirm', '--as', admin, '--reason', 'automated exercise']);
  check('the first person withdraws one and deletes another; an administrator erases a third', !changes.stopped && /"status": "erased"/.test(erased), brief(changes));
  check('until its next sync, the second person still has them', has(made.withdrawn) && has(made.deleted) && has(made.erased) && !has(made.forgotten));
  await luis.cli(['sync']);
  check('after it, only the one that is still validated', has(made.kept) && !every.some(one => one !== made.kept && has(one)), luis.copy().items.map(item => item.title));
  const left = [made.withdrawn, made.deleted, made.erased, made.forgotten].flatMap(one => luis.having(one.title));
  check('and no file of that computer has their text', left.length === 0, left);
  const next = await luis.start(`luis-${++serial}`);
  check('the next session only says that one', line(next, made.kept) && !every.some(one => one !== made.kept && next.includes(one.title)));
  check('the one that the second person forgot is still in Kairos', (await ana.api(`/v1/notes?project_id=${project}&validation_status=validated&order=recent&limit=50`)).body.items.some(item => item.item_id === made.forgotten.item));

  title(`${label} · 4. Without access to the project`);
  await python(store + 'store.remove_member(actor, sys.argv[2], user["id"])', luis.name, project);
  check('Kairos no longer lets it read', [403, 404].includes((await luis.api(`/v1/notes?project_id=${project}&limit=1`)).status));
  const out = await luis.cli(['sync']);
  check('its next sync deletes the copy', luis.copy().items.length === 0 && luis.having('Shared').length === 0, { sync: brief(out), files: luis.having('Shared') });
  check('and its next session has nothing of it', !(await luis.start(`luis-${++serial}`)).includes('Shared'));
  await python(store + 'store.set_member(actor, sys.argv[2], user["id"], "read")', luis.name, project);
  const back = await luis.cli(['sync']);
  check('with access again it comes back, without the forgotten one', has(made.kept) && !has(made.forgotten), brief(back));
  return made;
}

try {
  title('Kairos 0.10.0, as published');
  writeFileSync(stackFile, JSON.stringify(stack));
  await docker(['pull', '-q']);
  await docker(['up', '-d', '--pull', 'never', '--no-build']);
  await until('the api', async () => (await fetch(resource + '/memory-api/health/live')).ok);
  await python(/const setup = `([\s\S]*?)`;/.exec(snippets)[1].replaceAll('${resource}', resource));
  await ready();
  await docker(['exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'kairos-it-provision', '--project', project, '--credential-file', '/tmp/k']);
  await docker(['exec', '-T', 'memory-api', 'rm', '-f', '/tmp/k']);
  const person = /const person = `([\s\S]*?)`;/.exec(snippets)[1], reader = person.replace("['read', 'write', 'publish', 'validate']", "['read']");
  if (reader === person) throw Error('the user of the stack changed');
  ana = new Person('team-ana', hide((await python(person, 'team-ana', project)).trim()));
  luis = new Person('team-luis', hide((await python(reader, 'team-luis', project)).trim()));
  for (const [one, level] of [[ana, 'read_write'], [luis, 'read']]) {
    await exec('git', ['init', '--quiet'], { cwd: one.cwd });
    await one.cli(['setup', '--yes', '--url', resource, '--project', project]);
    const done = await one.login(level);
    check(`${one.name} logs in on its own computer`, done.account === one.name, { scope: done.scope });
  }
  await luis.cli(['memory', 'save'], { kind: 'note', title: 'Own note', body: 'Synthetic note that only its author has', source: { plugin: 'team-live', id: 'own' } });

  const before = await round('0.10.0', false);

  title('The same server, updated to the branch');
  const [api010, mcp010] = ['memory-api', 'memory-mcp'].map(name => stack.services[name].image);
  for (const service of Object.values(stack.services)) { if (service.image === api010) service.image = 'kairos-branch/api'; else if (service.image === mcp010) service.image = 'kairos-branch/mcp'; }
  writeFileSync(stackFile, JSON.stringify(stack));
  await docker(['up', '-d', '--pull', 'never', '--no-build']);
  await ready();
  say('schema ' + await sql('SELECT max(version) FROM memory.schema_versions'));
  for (const one of [ana, luis]) await one.cli(['doctor', '--online']);
  await luis.cli(['sync']);
  const late = await usage(before.kept);
  check('the counts that waited go up now, on the id of Kairos', late.injected >= 1 && late.cited === 1, late);

  await round('branch', true);

  title('5. The logout deletes the copy');
  check('there is a copy', luis.having('Shared').length > 0);
  await luis.cli(['logout']);
  check('and after the logout there is none', luis.having('Shared').length === 0, luis.having('Shared'));
  check('the note of the second person is still on its computer', luis.having('Own note').length > 0);
} catch (error) {
  failures++; say('STOPPED: ' + (error.stack ?? error));
  try { say((await docker(['logs', '--tail', '40', 'memory-api'])).slice(-6000)); } catch { /* nothing to show */ }
} finally {
  try { await docker(['down', '--volumes', '--remove-orphans']); } catch { say('the stack was not removed'); }
}
say(failures ? `\n${failures} failure(s)` : '\nAll the checks passed');
process.exit(failures ? 1 : 0);
