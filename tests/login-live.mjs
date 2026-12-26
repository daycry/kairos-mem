// The two logins of kairos-mem against an isolated integration server (scripts/kairos-it-stack.mjs).
// The person is a user of that server, with a session that the operator of the stack opened.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const { KAIROS_MEM_RESOURCE: resource, KAIROS_IT_SESSION: session, KAIROS_IT_USER: user, ...rest } = process.env;
const project = process.env.KAIROS_MEM_PROJECT || 'kairos-ci';
const cwd = mkdtempSync(join(tmpdir(), 'kairos-login-'));
const env = { ...rest, KAIROS_MEM_LANG: 'en' };
delete env.KAIROS_MEM_TOKEN;
let step = 'git init', detail = '';
const ok = () => { console.log('ok ' + step); detail = ''; };
function check(condition, what) {
  if (!condition) throw Error(what);
}

// Only the code of an error is kept: its text could repeat what was sent.
const parsed = (code, stdout) => {
  const body = JSON.parse(stdout);
  if (body.error) detail = body.error.code;
  return { code, body };
};
const cli = (args, input) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [bin, ...args, ...(args[0] === 'token' ? [] : ['--json'])], { cwd, env, timeout: 30000 }, (error, stdout) => {
    try { resolve(parsed(error ? error.code : 0, stdout)); } catch { reject(Error('no JSON')); }
  });
  child.stdin.end(input ? JSON.stringify(input) : '');
});

async function portal(path, body, csrf) {
  const response = await fetch(new URL(path, resource), { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { Cookie: 'memory_session=' + session, Origin: resource, ...(body && { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }) },
    body: body && JSON.stringify(body) });
  return { status: response.status, location: response.headers.get('location'), body: await response.json().catch(() => null) };
}

async function decide(id, decision) {
  const { body: me } = await portal('/v1/auth/me');
  const asked = await portal('/v1/oauth/requests/' + id);
  check(asked.status === 200 && asked.body.client.kind === 'first_party' && asked.body.projects.some(row => row.id === project), 'consent ' + asked.status);
  const answer = await portal(`/v1/oauth/requests/${id}/decision`, decision, me.csrf_token);
  check(answer.status === 200, 'decision ' + answer.status);
  return answer.body.redirect_to;
}

// What the person does with what the terminal shows.
async function withCode(text, decision) {
  const { body: me } = await portal('/v1/auth/me');
  const found = await portal('/v1/oauth/device/verify', { user_code: text }, me.csrf_token);
  check(found.status === 200, 'verify ' + found.status);
  await decide(found.body.request_id, decision);
}
async function withBrowser(text, decision) {
  const page = await portal(text);
  check(page.status === 302, 'authorize ' + page.status);
  const back = await decide(new URL(page.location, resource).searchParams.get('request'), decision);
  const answer = await fetch(back, { signal: AbortSignal.timeout(15000) });
  check(answer.status === 200, 'callback ' + answer.status);
}

async function login(args, shown, person, decision) {
  const child = spawn(process.execPath, [bin, 'login', '--no-browser', '--json', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => child.kill(), 90000);
  try {
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    const closed = once(child, 'close');
    const text = await Promise.race([closed.then(() => null), new Promise(resolve => {
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; const found = shown.exec(stderr); if (found) resolve(found[1]); });
    })]);
    if (text) await person(text, decision);
    const [code] = await closed, result = parsed(code, stdout);
    check(text, 'nothing shown');
    return result;
  } finally { clearTimeout(timer); child.kill(); }
}
const device = decision => login(['--device'], /the code ([A-Z]{4}-[A-Z]{4})\b/, withCode, decision);
const browser = decision => login([], /^(http\S+)\n/m, withBrowser, decision);
const approve = level => ({ approve: true, project_ids: [project], level, ttl_days: 90 });
const token = async () => (await cli(['token', '--resource', resource])).body.token;
const accepted = async value => (await fetch(resource + '/v1/auth/me', { headers: { Authorization: 'Bearer ' + value }, signal: AbortSignal.timeout(15000) })).status;
const save = () => cli(['memory', 'save'], { kind: 'note', title: 'login entry',
  source: { plugin: 'kairos-mem', id: 'login-' + randomUUID() }, body: 'Synthetic entry of the login test.' });

try {
  execFileSync('git', ['init', '--quiet'], { cwd, stdio: 'pipe' });
  check(session && user && /^http:\/\/127\.0\.0\.1:\d+$/.test(resource), 'environment');
  check((await cli(['setup', '--yes', '--url', resource, '--project', project])).code === 0, 'setup');
  ok();

  step = 'login --device';
  let done = await device(approve('read_write'));
  check(done.code === 0 && done.body.scope === 'read write' && done.body.account === user && !('previous_revoked' in done.body), 'result');
  check(['read', 'write'].every(permission => done.body.project.permissions.includes(permission)), 'permissions');
  const first = await token();
  check(first?.startsWith('mpo_') && await accepted(first) === 200, 'token');
  ok();

  step = 'sync with the session';
  check((await save()).code === 0, 'save');
  done = await cli(['sync']);
  check(done.body.sent === 1 && !done.body.stopped, 'sent');
  ok();

  step = 'login --device, read only: the previous session is closed';
  done = await device(approve('read'));
  check(done.code === 0 && done.body.scope === 'read' && done.body.previous_revoked === true, 'result');
  check(await accepted(first) === 401, 'previous token');
  ok();

  step = 'without write permission the entries wait';
  check((await save()).code === 0, 'save');
  done = await cli(['sync']);
  check(done.body.sent === 0 && done.body.rejected === 0 && done.body.pending === 1 && done.body.stopped?.code === 'insufficient_scope', 'waiting');
  ok();

  step = 'login with the browser';
  done = await browser(approve('read_write'));
  check(done.code === 0 && done.body.scope === 'read write' && done.body.previous_revoked === true, 'result');
  ok();

  step = 'the waiting entry goes up';
  done = await cli(['sync']);
  check(done.body.sent === 1 && !done.body.stopped, 'sent');
  ok();

  step = 'a declined login keeps the session';
  const last = await token();
  check((await device({ approve: false })).body.error?.server_code === 'access_denied', 'device');
  check((await browser({ approve: false })).body.error?.server_code === 'access_denied', 'browser');
  check(await token() === last && await accepted(last) === 200, 'session');
  ok();

  step = 'logout';
  done = await cli(['logout']);
  check(done.body.revoked === true && await accepted(last) === 401, 'revoked');
  check((await cli(['status'])).body.logged_in === false, 'status');
  ok();
} catch (error) {
  // Errors of the processes can contain credentials: only the text of the checks is shown.
  console.error(`Failed: ${step} (${/^[a-z ]+( \d{3})?$/i.test(error.message) ? error.message : error.name}${detail && ', ' + detail})`);
  process.exitCode = 1;
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
