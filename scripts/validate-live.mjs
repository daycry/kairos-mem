// One-off: what 1.10.0 could not send goes up by itself with the new version, against the published Kairos 0.10.0.
import { execFile } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url));
const home = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'validate-live-')), cwd = join(home, 'project'), project = 'kairos-ci', resource = 'http://127.0.0.1:15173', front = 'http://127.0.0.1:15174';
const dockerEnv = { ...process.env, COMPOSE_FILE: join(root, 'vendor/kairos/kairos-it.json'), COMPOSE_PROJECT_NAME: 'validate-live', KAIROS_PORT: '15173', KAIROS_BIND: '127.0.0.1', COMPOSE_DISABLE_ENV_FILE: '1' };
const keys = {};
let failures = 0;
const say = text => console.log(Object.values(keys).reduce((all, key) => all.replaceAll(key, '***'), String(text)));
const check = (name, condition, detail) => { if (!condition) failures++; say(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' | ' + JSON.stringify(detail)}`); };
const docker = async args => { try { return (await exec('docker', ['compose', ...args], { env: dockerEnv, timeout: 400000, maxBuffer: 1 << 26 })).stdout; } catch { throw Error('docker compose ' + args.slice(0, 4).join(' ')); } };
const python = (code, ...args) => docker(['exec', '-T', 'memory-api', 'python', '-c', code, ...args]);
const sql = async text => (await docker(['exec', '-T', 'memory-postgres', 'psql', '-U', 'memory', '-d', 'agent_memory', '-At', '-F', '|', '-c', text])).trim();
const up = async path => { for (let i = 0; i < 90; i++) { try { if ((await fetch(resource + path, { signal: AbortSignal.timeout(3000) })).ok) return; } catch { /* starting */ } await sleep(1000); } throw Error('not ready'); };
async function cli(version, key, args, input) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, KAIROS_MEM_LANG: 'en', KAIROS_MEM_RESOURCE: front, KAIROS_MEM_TOKEN: keys[key] };
  const running = exec(process.execPath, [join(version === 'old' ? process.env.OLD_CLI : root, 'bin/kairos-mem.mjs'), ...args, '--json'], { cwd, env, timeout: 60000 });
  running.child.stdin.end(input ? JSON.stringify(input) : '');
  try { return JSON.parse((await running).stdout); } catch (error) { try { return JSON.parse(error.stdout); } catch { throw Error('kairos-mem ' + args.join(' ')); } }
}
const brief = ({ sent, duplicates, reconciled, rejected, pending, rejections, stopped }) => ({ sent, duplicates, reconciled, rejected, pending, why: rejections.map(item => [item.server_code, item.reason, item.count]), stopped: stopped?.code ?? null });
const warnings = async key => (await cli('new', key, ['doctor'])).warnings.filter(text => /rejected/.test(text));
const versions = () => sql(`SELECT i.payload->>'title', i.version, i.payload->>'validation_status', i.payload->>'evidence', (SELECT count(*) FROM memory.item_versions v WHERE v.project_id=i.project_id AND v.item_id=i.id) FROM memory.memory_items i WHERE i.project_id='${project}' ORDER BY 1`);

// In front of Kairos: with `lose`, an upload never arrives and its connection is cut.
let lose = false, lost = 0;
const proxy = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part);
  const body = Buffer.concat(parts);
  if (lose && /"name"\s*:\s*"remember"/.test(body.toString())) { lost++; req.socket.destroy(); return; }
  const next = request(resource + req.url, { method: req.method, headers: { ...req.headers, host: '127.0.0.1:15173' } }, reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
  next.on('error', () => res.destroy()); next.end(body);
}).listen(15174, '127.0.0.1');
const cutting = async run => { lose = true; try { return await run(); } finally { lose = false; } };

try {
  const source = readFileSync(join(root, 'scripts/kairos-it-stack.mjs'), 'utf8'), part = name => new RegExp('const ' + name + ' = `([\\s\\S]*?)`;').exec(source)[1].replaceAll('${resource}', resource);
  await docker(['pull', '-q']); await docker(['up', '-d', '--pull', 'never', '--no-build']);
  await up('/memory-api/health/live'); await python(part('setup')); await up('/health/ready');
  for (let i = 0; i < 60; i++) { try { await docker(['exec', '-T', 'memory-mcp', 'python', '-c', "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8791/health/live', timeout=2).close()"]); break; } catch { await sleep(1000); } }
  await docker(['exec', '-T', 'memory-api', 'python', '-m', 'memory_platform.admin', 'kairos-it-provision', '--project', project, '--credential-file', '/tmp/k']);
  keys.writer = (await docker(['exec', '-T', 'memory-api', 'cat', '/tmp/k'])).trim();
  await docker(['exec', '-T', 'memory-api', 'rm', '-f', '/tmp/k']);
  keys.full = (await python(part('ciTokens'), project)).trim().split(/\s+/)[0];
  for (const key of Object.values(keys)) { if (!/^\S{20,}$/.test(key)) throw Error('no key'); console.log('::add-mask::' + key); }

  mkdirSync(cwd, { recursive: true }); await exec('git', ['init', '--quiet'], { cwd });
  await cli('old', 'full', ['setup', '--yes', '--url', front, '--project', project]);
  const ids = {}, save = async (version, name) => { ids[name] = (await cli(version, 'full', ['memory', 'save'], { kind: 'decision', title: name, body: `Synthetic text of ${name}`, source: { plugin: 'validate-live', id: name } })).id; };
  say('\n== 1.10.0, as published: ' + (await cli('old', 'full', ['version'])).version);
  for (const name of ['a new', 'b sent before', 'c never validated']) await save('old', name);
  await cli('old', 'full', ['memory', 'validate', ids['a new']]);
  say(JSON.stringify(brief(await cli('old', 'full', ['sync']))));
  await cli('old', 'full', ['memory', 'validate', ids['b sent before']]);
  say(JSON.stringify(brief(await cli('old', 'full', ['sync']))));
  await save('old', 'd without permission'); await cli('old', 'full', ['memory', 'validate', ids['d without permission']]);
  say(JSON.stringify(brief(await cli('old', 'writer', ['sync']))));
  const validated = async name => { await save('old', name); await cli('old', 'full', ['memory', 'validate', ids[name]]); };
  const cutSync = async () => { const before = lost; const report = await cutting(() => cli('old', 'full', ['sync'])); say(JSON.stringify({ uploads_lost: lost - before, uncertain: report.uncertain, ...brief(report) })); };
  await validated('g cut and refused'); await cutSync();
  for (let i = 0; i < 4; i++) {
    const report = await cli('old', 'full', ['sync']); say(JSON.stringify({ ...brief(report), stopped: report.stopped }));
    if (report.rejected) break;
    await sleep(30000);
  }
  check('cut, and then refused by 1.10.0', (await cli('old', 'full', ['memory', 'status'])).sync.rejected === 4);
  await sleep(30000); await save('old', 'h second one cut'); await cli('old', 'full', ['sync']); await cli('old', 'full', ['memory', 'validate', ids['h second one cut']]);
  await validated('f first one cut'); await cutSync();
  say('doctor of 1.10.0: ' + JSON.stringify((await cli('old', 'full', ['doctor'])).warnings.filter(text => /rejected/.test(text))));
  say('in Kairos (title|version|state|evidence|versions kept):\n' + await versions());

  say('\n== the new version: ' + (await cli('new', 'full', ['version'])).version);
  const first = await cli('new', 'full', ['sync']);
  check('what was refused for the evidence goes up by itself', first.sent === 5 && !first.duplicates && !first.rejected && !first.stopped, brief(first));
  for (let i = 0; i < 2; i++) { const again = await cli('new', 'full', ['sync']); check('and only once', !again.sent && !again.duplicates && !again.rejected && !again.pending, brief(again)); }
  check('what was refused for the permission waits for the user, and doctor names it', (await cli('new', 'full', ['memory', 'status'])).sync.rejected === 1 && /"validate" permission/.test(await warnings('full')), await warnings('full'));
  say('in Kairos:\n' + await versions());
  const lines = (await versions()).split('\n');
  check('no copies: one entry each, with one version more only for the two that were already there', lines.length === 6 && /^f first one cut\|1\|validated\|\[.*\]\|1$/.test(lines[3]) && /^g cut and refused\|1\|validated\|\[.*\]\|1$/.test(lines[4]) && /^h second one cut\|2\|validated\|\[.*\]\|2$/.test(lines[5]) && /^a new\|1\|validated\|\[.*\]\|1$/.test(lines[0]) && /^b sent before\|2\|validated\|\[.*\]\|2$/.test(lines[1]) && /^c never validated\|1\|observed\|.*\|1$/.test(lines[2]));

  say('\n== a key that cannot validate');
  await save('new', 'e without permission'); await cli('new', 'writer', ['memory', 'validate', ids['e without permission']]);
  const refused = await cli('new', 'writer', ['sync']); check('it is refused, and says it', refused.rejected === 1 && !refused.stopped, brief(refused));
  for (let i = 0; i < 2; i++) { const again = await cli('new', 'writer', ['sync']); check('and it does not insist', !again.sent && !again.rejected && !again.pending, brief(again)); }
  const retried = await cli('new', 'full', ['sync', '--retry-rejected']);
  check('with the permission, --retry-rejected sends both', retried.sent === 2 && !retried.rejected, brief(retried));
  check('and nothing is left', (await warnings('full')).length === 0 && (await cli('new', 'full', ['memory', 'status'])).sync.rejected === 0);
  say('in Kairos:\n' + await versions());
} catch (error) {
  failures++; say('STOPPED: ' + (error.stack ?? error));
} finally {
  proxy.close(); proxy.closeAllConnections();
  try { await docker(['down', '--volumes', '--remove-orphans']); } catch { say('the stack was not removed'); }
}
say(failures ? `\n${failures} failure(s)` : '\nAll the checks passed');
process.exit(failures ? 1 : 0);
