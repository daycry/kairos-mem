// One-off: the counts of use against a real Kairos. It starts the published 0.10.0, and then updates
// that same server to the images built from a branch (kairos-branch/api and kairos-branch/mcp).
import { execFile, spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url)), bin = join(root, 'bin/kairos-mem.mjs');
const home = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'usage-live-')), cwd = join(home, 'project');
const project = 'kairos-ci', server = { host: '127.0.0.1', port: 15173 }, DAY = 86400000;
const stack = JSON.parse(readFileSync(join(root, 'vendor/kairos/kairos-it.json'), 'utf8')), stackFile = join(home, 'stack.json');
const dockerEnv = { ...process.env, COMPOSE_FILE: stackFile, COMPOSE_PROJECT_NAME: 'usage-live', KAIROS_PORT: '15173', KAIROS_BIND: '127.0.0.1', COMPOSE_DISABLE_ENV_FILE: '1' };
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, KAIROS_MEM_LANG: 'en' });
let token = '', failures = 0;
const say = text => console.log(token ? String(text).replaceAll(token, '***') : String(text));
const check = (name, condition, detail) => { if (!condition) failures++; say(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' | ' + JSON.stringify(detail)}`); };
const title = text => say(`\n== ${text}`);
const day = (at = 0) => new Date(Date.now() + at * DAY).toISOString().slice(0, 10);

// ---- docker
const docker = async (args, quiet = true) => {
  try { return (await exec('docker', ['compose', ...args], { env: dockerEnv, timeout: 400000, maxBuffer: 1 << 26 })).stdout; }
  catch (error) { if (!quiet) say(String(error.stderr ?? '').slice(-3000)); throw Error('docker compose ' + args.slice(0, 4).join(' ')); }
};
const sql = async text => (await docker(['exec', '-T', 'memory-postgres', 'psql', '-U', 'memory', '-d', 'agent_memory', '-At', '-F', '|', '-c', text], false)).trim();
async function ready() {
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch('http://127.0.0.1:15173/health/ready', { signal: AbortSignal.timeout(3000) })).ok) return; } catch { /* starting */ }
    await sleep(1000);
  }
  throw Error('Kairos is not ready');
}
async function mcpReady() {
  for (let i = 0; i < 60; i++) {
    try { await docker(['exec', '-T', 'memory-mcp', 'python', '-c', "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8791/health/live', timeout=2).close()"]); return; } catch { await sleep(1000); }
  }
  throw Error('the MCP is not ready');
}

// ---- a proxy that writes down every request, and can cut the answer
const log = [];
let mode = 'pass', onAnswer = () => {};
const proxy = createServer((incoming, outgoing) => {
  const chunks = [];
  incoming.on('data', chunk => chunks.push(chunk)).on('end', () => {
    const body = Buffer.concat(chunks), usage = incoming.method === 'POST' && /\/usage$/.test(incoming.url);
    const entry = { method: incoming.method, url: incoming.url, body: usage ? JSON.parse(body) : null, status: null, answer: null };
    log.push(entry);
    if (usage && mode === 'lose') { entry.status = 'lost before Kairos'; return incoming.socket.destroy(); }
    const forward = httpRequest({ ...server, method: incoming.method, path: incoming.url, headers: { ...incoming.headers, host: '127.0.0.1:15173', 'accept-encoding': 'identity' } }, reply => {
      const parts = [];
      reply.on('data', part => parts.push(part)).on('end', () => {
        const text = Buffer.concat(parts);
        entry.status = reply.statusCode;
        if (usage) { entry.answer = JSON.parse(text); entry.retry = reply.headers['retry-after']; onAnswer(entry); }
        if (usage && mode === 'cut') return incoming.socket.destroy();
        const headers = { ...reply.headers }; delete headers['transfer-encoding'];
        outgoing.writeHead(reply.statusCode, { ...headers, 'content-length': text.length }); outgoing.end(text);
      });
    });
    forward.on('error', () => outgoing.destroy()); forward.end(body);
  });
});
await new Promise(resolve => proxy.listen(15180, '127.0.0.1', resolve));
const resource = 'http://127.0.0.1:15180';
const usageCalls = () => log.filter(entry => entry.body);

// ---- kairos-mem and Kairos
async function cli(args, input) {
  const running = exec(process.execPath, [bin, ...args, '--json'], { cwd, env: { ...process.env, KAIROS_MEM_RESOURCE: resource, KAIROS_MEM_TOKEN: token }, timeout: 60000 });
  running.child.stdin.end(input ? JSON.stringify(input) : '');
  try { return JSON.parse((await running).stdout); } catch (error) { try { return JSON.parse(error.stdout); } catch { throw Error('kairos-mem ' + args.join(' ')); } }
}
const api = async (path, options = {}) => { const response = await fetch('http://127.0.0.1:15173' + path, { ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }); return { status: response.status, body: await response.json().catch(() => null) }; };
const brief = report => ({ sent: report.sent, duplicates: report.duplicates, deleted: report.deleted, rejected: report.rejected, pending: report.pending, stopped: report.stopped, codes: report.rejections?.map(item => item.server_code) });

let store, usage, context;
const local = () => JSON.parse(readFileSync(join(store.dir, 'usage.json'), 'utf8'));
const sums = (id, from = day(-30)) => { let injected = 0, cited = 0; for (const [at, items] of Object.entries(local().days)) if (at >= from && items[id]) { injected += items[id][0]; cited += items[id][1]; } return { injected, cited }; };
const itemOf = id => store.get(id).sync.item_id;
const remote = async item => (await api(`/v1/notes/${item}/usage?project_id=${project}`));
const both = async id => { const { injected, cited } = (await remote(itemOf(id))).body; return { kairos: { injected, cited }, here: sums(id) }; };
const same = ({ kairos, here }) => kairos.injected === here.injected && kairos.cited === here.cited;
const session = async (id, text = '') => { await context({ session_id: id, source: 'startup' }, { root: cwd }); if (text) usage.noteCited({ session_id: id, last_assistant_message: text }, { root: cwd }); };

try {
  title('Kairos 0.10.0, as published');
  writeFileSync(stackFile, JSON.stringify(stack));
  await docker(['pull', '-q'], false);
  await docker(['up', '-d', '--pull', 'never', '--no-build'], false);
  for (let i = 0; i < 90; i++) { try { if ((await fetch('http://127.0.0.1:15173/memory-api/health/live')).ok) break; } catch { /* starting */ } await sleep(1000); }
  const setup = /const setup = `([\s\S]*?)`;/.exec(readFileSync(join(root, 'scripts/kairos-it-stack.mjs'), 'utf8'))[1].replaceAll('${resource}', 'http://127.0.0.1:15173');
  await docker(['exec', '-T', 'memory-api', 'python', '-c', setup], false);
  await ready(); await mcpReady();
  await docker(['exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'kairos-it-provision', '--project', project, '--credential-file', '/tmp/k'], false);
  // That key only reads and writes, and a validated memory needs `validate`: use one of CI, with every permission.
  const ciTokens = /const ciTokens = `([\s\S]*?)`;/.exec(readFileSync(join(root, 'scripts/kairos-it-stack.mjs'), 'utf8'))[1];
  token = (await docker(['exec', '-T', 'memory-api', 'python', '-c', ciTokens, project])).trim().split(/\s+/)[0];
  if (!/^mpo_[\w-]{20,}$/.test(token)) throw Error('no key');
  await docker(['exec', '-T', 'memory-api', 'rm', '-f', '/tmp/k']);
  console.log('::add-mask::' + token);
  say('schema ' + await sql('SELECT max(version) FROM memory.schema_versions'));

  mkdirSync(cwd, { recursive: true });
  await exec('git', ['init', '--quiet'], { cwd });
  await cli(['setup', '--yes', '--url', resource, '--project', project]);
  ({ openStore: store } = await import('../lib/store.mjs')); store = store(cwd);
  usage = await import('../lib/memory/usage.mjs');
  ({ sessionStartContext: context } = await import('../lib/journal/context.mjs'));
  const ids = {};
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    ids[name] = (await cli(['memory', 'save'], { kind: 'decision', title: `Synthetic decision ${name}`, body: `Synthetic body of ${name} for the test`, source: { plugin: 'usage-live', id: name } })).id;
    await cli(['memory', 'validate', ids[name]]);
  }
  const all = Object.values(ids);
  usage.noteInjected(store, 'old', all, { now: Date.now() - 35 * DAY });
  usage.noteInjected(store, 'p1', all, { now: Date.now() - 30 * DAY });
  usage.noteInjected(store, 'p2', [ids.a, ids.b], { now: Date.now() - 12 * DAY });
  usage.noteInjected(store, 'p3', [ids.a], { now: Date.now() - 12 * DAY });
  await session('s1', `I followed ${ids.a} and ${ids.b}.`);
  await cli(['memory', 'show', ids.a]);
  say('days here: ' + Object.keys(local().days).join(', '));

  title('6a. Against 0.10.0: no call to the route');
  const first = await cli(['sync']); await cli(['sync']); await cli(['sync']);
  check('the entries are in Kairos', first.sent === 5 && !first.stopped, brief(first));
  if (first.sent !== 5) throw Error('nothing to count');
  check('no call to /usage in three syncs', usageCalls().length === 0, { usage: usageCalls().length, auth_me: log.filter(entry => entry.url === '/v1/auth/me').length });
  const before = await cli(['doctor']);
  say('doctor: ' + JSON.stringify(before.usage));

  title('6b. The same server, updated to the branch');
  const api010 = stack.services['memory-api'].image, mcp010 = stack.services['memory-mcp'].image;
  for (const service of Object.values(stack.services)) { if (service.image === api010) service.image = 'kairos-branch/api'; else if (service.image === mcp010) service.image = 'kairos-branch/mcp'; }
  writeFileSync(stackFile, JSON.stringify(stack));
  await docker(['up', '-d', '--pull', 'never', '--no-build'], false);
  await ready(); await mcpReady();
  say('schema ' + await sql('SELECT max(version) FROM memory.schema_versions'));
  const me = (await api('/v1/auth/me')).body;
  check('it announces usage', me.capabilities.features.usage === true, me.capabilities.features.usage);
  await cli(['sync']);
  check('the same day, without asking again, nothing goes up yet (once a day)', usageCalls().length === 0, usageCalls().length);
  await cli(['doctor', '--online']);
  const up = await cli(['sync']);
  check('after `doctor --online` the last 30 days go up in one batch', usageCalls().length === 1 && !up.stopped, usageCalls().map(call => ({ status: call.status, answer: { ...call.answer, event_id: '…' }, items: call.body.items.length, days: [...new Set(call.body.items.map(item => item.day))].sort() })));
  check('the body has only ids, days and numbers', !/Synthetic|usage-live|km_|s1/.test(JSON.stringify(usageCalls()[0].body)), usageCalls()[0].body.items[0]);
  check('and nothing older than 30 days', usageCalls()[0].body.items.every(item => item.day >= day(-30)));

  title('1. The same counts on both sides');
  for (const [name, id] of Object.entries(ids)) { const pair = await both(id); check(`GET /notes/{${name}}/usage`, same(pair), pair); }
  const total = (await api(`/v1/projects/${project}/usage?days=30`)).body, mine = (await cli(['doctor'])).usage;
  check('7. GET /usage?days=30 and doctor', total.injected === mine.injected && total.cited === mine.cited && Math.abs(total.rate - mine.rate) < 0.0001, { kairos: total, doctor: mine });

  title('2. The same event_id again');
  const again = await api(`/v1/projects/${project}/usage`, { method: 'POST', body: JSON.stringify(usageCalls()[0].body) });
  check('duplicate, and nothing added', again.body.duplicate === true && again.body.accepted === 0 && same(await both(ids.a)), again.body);
  const calls = usageCalls().length; await cli(['sync']);
  check('a sync with nothing new sends nothing', usageCalls().length === calls);

  title('3a. The answer is lost after Kairos saved it');
  await session('s2', `Again ${ids.c}.`);
  mode = 'cut'; const cut = await cli(['sync']); mode = 'pass';
  check('the sync does not fail, and the batch waits', !cut.stopped && local().batch !== null, brief(cut));
  await session('s3');  // later counts are not added to that batch
  await cli(['sync']);
  const [one, two, three] = usageCalls().slice(-3);
  check('the same event_id and body, answered as a duplicate', JSON.stringify(one.body) === JSON.stringify(two.body) && two.answer.duplicate === true, { first: { ...one.answer, event_id: '…' }, second: { ...two.answer, event_id: '…' } });
  check('the later counts go in another batch', three.body.event_id !== two.body.event_id && three.answer.duplicate === false);
  for (const name of ['a', 'c']) { const pair = await both(ids[name]); check(`${name} counted once`, same(pair), pair); }

  title('3b. The request never arrives');
  await session('s4'); mode = 'lose'; await cli(['sync']); mode = 'pass'; await cli(['sync']);
  const [lost, arrived] = usageCalls().slice(-2);
  check('the same batch, saved now', JSON.stringify(lost.body) === JSON.stringify(arrived.body) && arrived.answer.duplicate === false && same(await both(ids.a)), { ...arrived.answer, event_id: '…' });

  title('3c. A memory that is taken: 503 store_busy');
  const hold = async () => {
    const psql = spawn('docker', ['compose', 'exec', '-T', 'memory-postgres', 'psql', '-U', 'memory', '-d', 'agent_memory', '-At'], { env: dockerEnv });
    let out = ''; psql.stdout.on('data', part => { out += part; });
    psql.stdin.write(`BEGIN;\nSELECT 'held' FROM memory.memory_items WHERE project_id='${project}' AND id='${itemOf(ids.b)}' FOR UPDATE;\n`);
    for (let i = 0; i < 100 && !out.includes('held'); i++) await sleep(100);
    if (!out.includes('held')) throw Error('the row is not held');
    return async () => { psql.stdin.end('ROLLBACK;\n'); await new Promise(resolve => psql.on('close', resolve)); };
  };
  await session('s5');
  let release = await hold(), from = usageCalls().length;
  onAnswer = entry => { if (entry.status === 503) { onAnswer = () => {}; release(); } };
  const short = await cli(['sync']);
  let tries = usageCalls().slice(from);
  check('released after the first 503: the same batch goes in, in the same sync', tries.length >= 2 && tries[0].status === 503 && tries.at(-1).status === 200 && new Set(tries.map(entry => JSON.stringify(entry.body))).size === 1 && !short.stopped, tries.map(entry => [entry.status, entry.retry ?? null, entry.answer.error?.code ?? entry.answer.accepted]));
  await session('s6'); release = await hold(); from = usageCalls().length;
  const long = await cli(['sync']); tries = usageCalls().slice(from);
  check('held all the time: three attempts, and the batch waits', tries.length === 3 && tries.every(entry => entry.status === 503) && local().batch !== null && !long.stopped, tries.map(entry => entry.status));
  await release();
  const soon = usageCalls().length; await cli(['sync']);
  check('a sync at once respects the Retry-After of 1 s', usageCalls().length === soon, { retry_after: tries.at(-1).retry });
  await sleep(1500); await cli(['sync']);
  check('the next sync saves it with the same event_id', usageCalls().at(-1).body.event_id === tries[0].body.event_id && same(await both(ids.b)), await both(ids.b));

  title('4a. Forgotten in kairos-mem with its counts in the waiting batch');
  await session('s7'); mode = 'lose'; await cli(['sync']); mode = 'pass';
  const gone = itemOf(ids.d), rows = async item => await sql(`SELECT count(*), coalesce(sum(injected),0) FROM memory.item_usage WHERE project_id='${project}' AND item_id='${item}'`);
  const kept = await rows(gone);
  check('it was in the batch', local().batch.items.some(item => item.id === ids.d));
  await cli(['memory', 'forget', ids.d, '--confirm']);
  const event = local().batch.event_id, forgotten = await cli(['sync']);
  check('the batch goes without it, with the same event_id', usageCalls().at(-1).body.event_id === event && !usageCalls().at(-1).body.items.some(item => item.item_id === gone), brief(forgotten));
  check('nothing of it is added in Kairos, which no longer shows it', kept === await rows(gone) && (await remote(gone)).status === 404, { 'rows|given': kept });
  check('nothing of it stays here', !JSON.stringify(local()).includes(ids.d));

  title('4b. Erased for good in Kairos, with its counts in the waiting batch');
  const admin = await sql("SELECT username FROM memory.actors WHERE is_admin AND NOT disabled LIMIT 1");
  const erase = async item => /"status": "erased"/.test(await docker(['exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'erase-text', '--project', project, '--memory', item, '--confirm', '--as', admin, '--reason', 'automated exercise'], false));
  await session('s8'); mode = 'lose'; await cli(['sync']); mode = 'pass';
  const erased = itemOf(ids.e);
  say('rows|given before: ' + await rows(erased));
  check('erase-text erases it', await erase(erased));
  check('its use is gone', await rows(erased) === '0|0', await rows(erased));
  await cli(['sync']);
  const late = usageCalls().at(-1);
  check('the waiting batch brings it, and Kairos ignores it', late.body.items.some(item => item.item_id === erased) && late.answer.ignored >= 1 && await rows(erased) === '0|0', { ...late.answer, event_id: '…', rows: await rows(erased) });
  await session('s9'); await cli(['sync']); await cli(['sync']);
  check('nor does it come back with the next sessions', await rows(erased) === '0|0', { sent_again: usageCalls().at(-1).body.items.some(item => item.item_id === erased) });
  check('erasing also the one forgotten in 4a removes its use', await erase(gone) && await rows(gone) === '0|0');

  title('5. The syncs do not count as openings');
  const opened = async () => { await docker(['restart', 'memory-api'], false); await ready(); await mcpReady(); return Number(await sql(`SELECT coalesce(sum(opened),0) FROM memory.item_usage WHERE project_id='${project}'`)); };
  check('opened is 0 after all the syncs', await opened() === 0, { states_asked: log.filter(entry => entry.url.startsWith('/mcp')).length, sent: usageCalls().some(call => call.body.items.some(item => 'opened' in item)) });
  await cli(['call', 'get_observations'], { project_id: project, ids: [itemOf(ids.a)] });
  const control = await opened();
  check('and reading one memory by its id does count, so the measure works', control === 1, control);

  title('7. The rate at the end');
  const last = (await api(`/v1/projects/${project}/usage?days=30`)).body, shown = (await cli(['doctor'])).usage, only = sums(ids.e, day(-29));
  check('the difference is the memory erased in Kairos, whose counts are still here', last.injected + only.injected === shown.injected && last.cited + only.cited === shown.cited, { kairos: last, doctor: shown, erased: only });
  say(`calls to /usage: ${usageCalls().length}; statuses: ${usageCalls().map(entry => entry.status).join(', ')}`);
} catch (error) {
  failures++; say('STOPPED: ' + (error.stack ?? error));
  try { say((await docker(['logs', '--tail', '40', 'memory-migrate', 'memory-api'])).slice(-6000)); } catch { /* nothing to show */ }
} finally {
  proxy.close(); proxy.closeAllConnections();
  try { await docker(['down', '--volumes', '--remove-orphans']); } catch { say('the stack was not removed'); }
}
say(failures ? `\n${failures} failure(s)` : '\nAll the checks passed');
process.exit(failures ? 1 : 0);
