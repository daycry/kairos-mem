// The plugin in a real client, against a fake model on 127.0.0.1: `node scripts/clients-live.mjs claude|codex|opencode`.
// It installs kairos-mem as a user would, in an empty profile, and checks what no unit test can: that the client
// loads it, runs its hooks in time and hands the context to the model. The client has to be installed (npm -g);
// .github/workflows/clients-live.yml does it. No account, no key and no network beyond the client's own install.
import { execSync, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const client = process.argv[2];
const WINDOWS = process.platform === 'win32';
const SESSION_LIMIT_MS = 180000;
// No real model answers at once. In Claude Code the prompt hook is async, so as not to delay the user, and a
// session that ends before it has run (0.3 s here with an instant answer) loses that turn.
const THINKING_MS = 1500;
const READING_MS = 5000;
const base = mkdtempSync(join(tmpdir(), 'kairos-live-'));
const dir = name => { const path = join(base, name); mkdirSync(path, { recursive: true }); return path; };
const repo = dir('repo'), home = dir('home'), profile = dir('profile'), config = dir('config');
const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(base, 'local'), XDG_STATE_HOME: join(base, 'state'),
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(base, 'data'), XDG_CACHE_HOME: join(base, 'cache'), FAKE_KEY: 'fake', PWD: repo, INIT_CWD: repo };
delete env.OLDPWD;

const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
git('init', '-q'); writeFileSync(join(repo, 'README.md'), '# live\n'); git('add', '-A'); git('commit', '-qm', 'init');

// ---- the fake model: one short answer in the protocol of each client
let asked = '', latest = '', summary = '';
const SUMMARY = 'La cola del proyecto pasa a Redis.';
const ANSWER = 'La cache del proyecto usa ahora SQLite y sus pruebas pasan.';
const events = (res, list) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [name, data] of list) res.write(`${name ? `event: ${name}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`); res.end(); };
const json = (res, data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
const typed = list => list.map(data => [data.type, data]);
const server = createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', async () => {
    if (/\/(responses|completions|messages)(\?|$)/.test(req.url)) { asked += body; latest = body; }  // on arrival: after the wait it could count for the next session
    await new Promise(resolve => setTimeout(resolve, THINKING_MS));
    const path = req.url.split('?')[0];
    const stream = /"stream":\s*true/.test(body);
    const ofSummary = path.endsWith('/messages') && body.includes('<data-');
    if (ofSummary) summary = body;
    const text = ofSummary ? JSON.stringify({ resumen: SUMMARY, decisiones: ['Usar Redis para las colas'], pendientes: [] }) : ANSWER;
    if (path.endsWith('/responses')) {
      return events(res, typed([{ type: 'response.created', response: { id: 'r1' } },
        { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: ANSWER }] } },
        { type: 'response.completed', response: { id: 'r1', usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }]));
    }
    if (path.endsWith('/chat/completions')) {
      const head = { id: 'x', created: 1, model: 'm' };
      if (!stream) return json(res, { ...head, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: ANSWER }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      return events(res, [{ delta: { role: 'assistant', content: ANSWER }, index: 0 }, { delta: {}, index: 0, finish_reason: 'stop' }]
        .map(choice => [null, { ...head, object: 'chat.completion.chunk', choices: [choice] }]).concat([[null, '[DONE]']]));
    }
    if (path.endsWith('/count_tokens')) return json(res, { input_tokens: 1 });
    if (path.endsWith('/messages')) {
      const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!stream) return json(res, { ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' });
      return events(res, typed([{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }]));
    }
    return json(res, { data: [], models: [] });
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- running things
const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
const files = path => existsSync(path) ? readdirSync(path, { recursive: true }).map(name => join(path, name)) : [];
const state = () => [...files(join(base, 'local')), ...files(join(base, 'state'))];
function install(command, args) {
  const result = spawnSync(command, args, { cwd: repo, env, encoding: 'utf8', shell: WINDOWS && command !== process.execPath });
  console.log(`$ ${basename(command)} ${args.slice(-4).join(' ')} -> ${result.status} ${(result.stderr || result.error?.message || '').trim().slice(-300)}`);
  if (result.status !== 0) { console.log(result.stdout); process.exit(1); }
  return result.stdout;
}
// `message`: the session stays open some seconds after its answer, as when somebody types. With a plain `claude -p` the
// process ends at once and cuts its async hooks: docs/how-it-works.md says that such a session can lose its result.
// `messages`: each one is sent after the answer to the one before.
function run(command, args, messages = null) {
  asked = '';
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd: repo, env, shell: WINDOWS && command !== process.execPath, stdio: [messages ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = '', sent = 0;
    const send = () => child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: messages[sent++] } }) + '\n');
    if (messages) send();
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      out += chunk;
      if (!messages || out.split('"type":"result"').length <= sent) return;
      if (sent < messages.length) send();
      else if (sent++ === messages.length) setTimeout(() => child.stdin.end(), READING_MS);
    });
    const limit = setTimeout(() => child.kill('SIGKILL'), SESSION_LIMIT_MS);
    child.on('close', code => { clearTimeout(limit); resolve({ code, out, asked, latest, ms: Date.now() - started }); });
  });
}
const quoted = text => WINDOWS ? `"${text}"` : text;
// A copy without .git: a local marketplace is read as it is.
const source = () => { const to = join(base, 'source'); cpSync(process.cwd(), to, { recursive: true, filter: path => !/[\\/](\.git|node_modules|\.claude)$/.test(path) }); return to; };

const CLIENTS = {
  claude() {
    Object.assign(env, { CLAUDE_CONFIG_DIR: profile, ANTHROPIC_BASE_URL: origin, ANTHROPIC_API_KEY: 'fake', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
    install('claude', ['plugin', 'marketplace', 'add', source()]);
    install('claude', ['plugin', 'install', 'kairos-mem@kairos-mem']);
    return (...texts) => run('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], texts);
  },
  codex() {
    env.CODEX_HOME = profile;
    const bin = join(globalRoot, '@openai', 'codex', 'bin', 'codex.js');
    install(process.execPath, [bin, 'plugin', 'marketplace', 'add', source()]);
    install(process.execPath, [bin, 'plugin', 'add', 'kairos-mem@kairos-mem']);
    const settings = { model: 'fake', model_provider: 'fake', 'model_providers.fake.name': 'fake', 'model_providers.fake.base_url': `${origin}/v1`,
      'model_providers.fake.env_key': 'FAKE_KEY', 'model_providers.fake.wire_api': 'responses' };
    const flags = Object.entries(settings).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]);
    // A user approves the hooks once with /hooks; here there is nobody to do it.
    return (text, ...more) => run(process.execPath, [bin, 'exec', '--skip-git-repo-check', '-C', repo, ...flags, '--dangerously-bypass-hook-trust', ...more, text]);
  },
  opencode() {
    const folder = dir('packed'), prefix = dir('prefix');
    const packed = execSync(`npm pack --silent --pack-destination "${folder}"`, { encoding: 'utf8' }).trim().split('\n').pop();
    execSync(`npm i -g --silent --prefix "${prefix}" "${join(folder, packed)}"`);
    const root = [join(prefix, 'node_modules'), join(prefix, 'lib', 'node_modules')].find(existsSync);
    install(process.execPath, [join(root, '@daycry', 'kairos-mem', 'bin', 'kairos-mem.mjs'), 'setup', '--client', 'opencode', '--yes']);
    const file = join(config, 'opencode', 'opencode.json');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...settings, model: 'fake/m', providers: { fake: { name: 'Fake', env: ['FAKE_KEY'], package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: `${origin}/v1` }, models: { m: { name: 'M' } } } } }));
    return text => run('opencode', ['run', '--standalone', quoted(text)]);
  },
};
if (!Object.hasOwn(CLIENTS, client)) { console.error('usage: node scripts/clients-live.mjs claude|codex|opencode'); process.exit(2); }

let failed = 0;
const journal = () => state().filter(path => /[\\/]journal[\\/].*\.(json|log)$/.test(path)).map(path => `${path.slice(base.length)}\n${readFileSync(path, 'utf8').slice(0, 900)}`).join('\n');
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) { failed = 1; console.log(`${detail.slice(-3000)}\n${journal()}`); } };
const session = CLIENTS[client]();
async function turn(text, ...more) {
  const result = await session(text, ...more);
  console.log(`\n> ${[text, ...more].join(' | ')} (${result.ms} ms)`);
  check('the client ends well and reached the model', result.code === 0 && result.asked.length > 0, `exit ${result.code}\n${result.out}`);
  return result;
}
const closed = () => state().filter(path => /[\\/](outbox|pending|processing|done)[\\/][0-9a-f]+\.json$/.test(path)).length;

let last = await turn('Decidimos usar SQLite para la cache.');
check('the session is captured and its close is queued', closed() === 1, `${last.out}\n${state().join('\n')}`);
// On a slow machine the close stays in pending/, and for 5 s a start leaves it to the hook that wrote it.
if (state().some(path => /[\\/]pending[\\/][0-9a-f]+\.json$/.test(path))) {
  console.log('     (slow close: waiting until it can be adopted)');
  await new Promise(resolve => setTimeout(resolve, 6000));
}
last = await turn('que historial tienes');
check('the next session receives the decision', last.asked.includes('Decidimos usar SQLite'), last.out);
check('and what the agent answered at the end', last.asked.includes(ANSWER), last.out);
last = await turn('sigue');
check('a session with nothing to say does not hide it', last.asked.includes('Decidimos usar SQLite'), last.out);

// The model has the context once: neither lost with the old conversation nor added to a copy of it.
const contexts = body => body.split(/Session journal \(|Journal de sesi(?:ó|\\u00f3)n \(/).length - 1;
const once = (name, { latest: body, out }) => check(name, contexts(body) === 1 && body.includes('Decidimos usar SQLite'), `${contexts(body)} contexts\n${body}\n${out}`);
once('and it has the context once', last);

if (client === 'claude') {
  once('after /compact it has the context once', await turn('hola', '/compact', 'sigue'));
  once('and after /clear', await turn('hola', '/clear', 'sigue'));
  // The AI summary, which a background process asks the same claude for, once the session has closed.
  mkdirSync(join(home, '.kairos'), { recursive: true });
  writeFileSync(join(home, '.kairos', 'config.json'), JSON.stringify({ journal: { ai_summary: 'haiku' } }));
  const before = closed();
  await turn('Decidimos usar Redis para las colas.');
  check('the close of the session to summarise is queued', closed() > before);  // without it there is nothing to summarise yet
  await turn('sigue');
  const done = () => state().some(path => path.endsWith('entries.jsonl') && readFileSync(path, 'utf8').includes(SUMMARY));
  for (let second = 0; second < 90 && !done(); second++) await new Promise(resolve => setTimeout(resolve, 1000));
  check('the AI summary replaces the one of the rules', done(), state().filter(path => path.endsWith('resumen-ia.json')).map(path => readFileSync(path, 'utf8')).join('\n'));
  const request = JSON.parse(summary || '{}');
  check('its request has the session, the cheap model and no tools', /haiku/.test(request.model) && !request.tools?.length && summary.includes('Decidimos usar Redis'), summary);
  check('and nothing of what waited for it is left', !state().some(path => /[\\/]texts[\\/].*\.jsonl$/.test(path) && readFileSync(path, 'utf8').includes('Redis')));
}

if (client === 'codex') {
  // With this limit it compacts before the second message of the same session.
  once('after a compaction it has the context once', await turn('sigue', '-c', 'model_auto_compact_token_limit=1', 'resume', '--last'));
  // Codex gives SessionEnd 3 s. A close that was cut is recovered from the prompt log after 30 idle minutes.
  const hooks = files(profile).find(path => path.endsWith('codex-hooks.json'));
  const data = JSON.parse(readFileSync(hooks, 'utf8'));
  delete data.hooks.SessionEnd;
  writeFileSync(hooks, JSON.stringify(data));
  await turn('Decidimos usar Redis para las colas.');
  last = await turn('sigues ahi');
  check('a session cut a moment ago is not taken as closed', !last.asked.includes('Decidimos usar Redis'), last.out);
  const then = new Date(Date.now() - 40 * 60000);
  for (const path of [...state().filter(name => /prompts[\\/].*\.log$/.test(name)), ...files(join(profile, 'sessions')).filter(name => name.endsWith('.jsonl'))]) utimesSync(path, then, then);
  last = await turn('que mas decidimos');
  check('after 40 idle minutes it is recovered', last.asked.includes('Decidimos usar Redis'), last.out);
}
server.close();
process.exit(failed);
