// Turn capture (L2a), adapted from the parity rows of port-journal-spec.md section 3
// (custom-agents test_journal.py and friends at cc5fa24). The log lives in the private state
// directory, so the rows about .claude/.gitignore and the plugin trace do not apply (design §2, §7).
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURE_MAX_CHARS, ITEM_MAX_CHARS, LOG_MAX_BYTES, MAX_ITEMS, RECORD_KEYS, capturableText, capturePrompt, extract,
  readRecords, safeTranscript } from '../lib/journal/prompt.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import { REDACTED, redact } from '../lib/redact.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const saved = { ...process.env };
let home, env, repo;

const payload = (prompt, extra = {}) => ({ session_id: 's1', prompt, cwd: repo, hook_event_name: 'UserPromptSubmit', ...extra });
const capture = (prompt, extra = {}) => capturePrompt(payload(prompt, extra), { root: repo, env });
const logOf = (sid = 's1') => join(journalDirs(repo, env).prompts, `${sid}.log`);
const lines = (sid = 's1') => readFileSync(logOf(sid), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-journal-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state'), CLAUDE_CONFIG_DIR: join(home, 'claude') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
});
after(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE; });

describe('what reaches the disk', () => {
  test('one JSON line per turn and per session, with only the extracted state', () => {
    capture('Decidimos usar Postgres. El resto es charla con un dato privado: 42.');
    capture('Queda por revisar la CI.');
    capture('hola', { session_id: 's2' });
    const records = lines();
    assert.equal(records.length, 2);
    for (const record of records) {
      assert.ok(Object.keys(record).every(key => RECORD_KEYS.includes(key)), Object.keys(record).join());
      assert.match(record.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      assert.match(record.id, /^[0-9a-f]{16}$/);
    }
    assert.deepEqual(records[0].decisiones, ['Decidimos usar Postgres.']);
    assert.deepEqual(records[1].pendientes, ['Queda por revisar la CI.']);
    const raw = readFileSync(logOf(), 'utf8');
    assert.equal(raw.includes('charla'), false);
    assert.equal(raw.includes('"prompt"'), false);
    assert.notEqual(records[0].id, records[1].id);
    assert.equal(lines('s2').length, 1);
  });

  test('nothing is written in the repository', () => {
    capture('Decidimos algo.');
    assert.deepEqual(readdirSync(repo), ['.git']);
  });

  test('a turn with <private>, in any case or position, writes nothing and leaves the log as it was', () => {
    capture('primer turno');
    const before = statSync(logOf());
    for (const prompt of ['<private>secreto</private>', 'texto <PRIVATE>secreto', 'a\nb\n<Private>\nsecreto']) assert.equal(capture(prompt), null);
    const after = statSync(logOf());
    assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
    assert.equal(readFileSync(logOf(), 'utf8').includes('secreto'), false);
  });

  test('a private turn in a new session does not create its log', () => {
    capture('<private>x</private>', { session_id: 'fresh' });
    assert.equal(existsSync(logOf('fresh')), false);
  });

  for (const [label, value] of [['an array', []], ['null', null], ['no session_id', { prompt: 'x' }], ['an empty session_id', { session_id: '', prompt: 'x' }],
    ['an empty prompt', { session_id: 's1', prompt: '  ' }], ['a prompt that is not text', { session_id: 's1', prompt: 7 }]]) {
    test(`${label} writes nothing`, () => {
      assert.equal(capturePrompt(value, { root: repo, env }), null);
      assert.equal(existsSync(journalDirs(repo, env).prompts), false);
    });
  }

  test('a subagent (agent_id) writes nothing; agent_type alone is not a subagent mark', () => {
    assert.equal(capture('Decidimos x.', { agent_id: 'agent-1' }), null);
    assert.equal(capture('Decidimos x.', { agent_id: '  ' }) !== null, true);
    assert.equal(capture('Decidimos y.', { agent_type: 'Explore' }) !== null, true);
    assert.equal(lines().length, 2);
  });
});

describe('where it captures (U-5) and the opt-outs', () => {
  test('outside a git repository nothing is captured and nothing is created', () => {
    const plain = join(home, 'plain');
    mkdirSync(plain);
    assert.equal(capturePrompt(payload('Decidimos x.'), { root: plain, env }), null);
    assert.equal(existsSync(join(home, 'local')) || existsSync(join(home, 'state')), false);
  });

  test('from a subdirectory it captures into the repository partition', () => {
    mkdirSync(join(repo, 'src'));
    capturePrompt(payload('Decidimos x.'), { root: join(repo, 'src'), env });
    assert.equal(lines().length, 1);
  });

  test('capture "off" in the project removes every capture log: turning it off is not a pause', () => {
    capture('uno'); capture('dos', { session_id: 's2' });
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, capture: 'off' }));
    assert.equal(capture('tres'), null);
    assert.deepEqual(readdirSync(journalDirs(repo, env).prompts), []);
  });

  test('turning it off never purges through a link out of the private state', () => {
    capture('uno');
    const prompts = journalDirs(repo, env).prompts;
    const outside = join(home, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.log'), 'ajeno');
    rmSync(prompts, { recursive: true, force: true });
    symlinkSync(outside, prompts, 'junction');
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, capture: 'off' }));
    assert.equal(capture('dos'), null);
    assert.equal(existsSync(join(outside, 'x.log')), true);
  });

  test('capture "off" for the user applies to every project', () => {
    mkdirSync(join(home, '.kairos'));
    writeFileSync(join(home, '.kairos', 'config.json'), JSON.stringify({ capture: 'off' }));
    assert.equal(capture('Decidimos x.'), null);
  });

  test('journal.turns false records no turns and only purges logs older than 30 days', () => {
    capture('reciente');
    capture('viejo', { session_id: 'old' });
    const done = join(journalDirs(repo, env).queue, 'done');
    mkdirSync(done, { recursive: true });
    writeFileSync(join(done, 'old.json'), JSON.stringify({ session_id: 'old' }));
    const old = new Date(Date.now() - 31 * 86400000);
    utimesSync(logOf('old'), old, old);
    utimesSync(join(journalDirs(repo, env).base, 'last-purge'), old, old);
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, journal: { turns: false } }));
    assert.equal(capture('otro'), null);
    assert.equal(lines().length, 1);
    assert.equal(existsSync(logOf('old')), false);
  });

  test('a capture purges logs of other sessions older than 30 days', () => {
    capture('viejo', { session_id: 'old' });
    const done = join(journalDirs(repo, env).queue, 'done');
    mkdirSync(done, { recursive: true });
    writeFileSync(join(done, 'old.json'), JSON.stringify({ session_id: 'old' }));
    const old = new Date(Date.now() - 31 * 86400000);
    utimesSync(logOf('old'), old, old);
    utimesSync(join(journalDirs(repo, env).base, 'last-purge'), old, old);
    capture('nuevo');
    assert.equal(existsSync(logOf('old')), false);
  });

  test('a broken project.json captures nothing rather than guess the partition', () => {
    mkdirSync(join(repo, '.kairos'));
    writeFileSync(join(repo, '.kairos', 'project.json'), '{broken');
    assert.equal(capture('Decidimos x.'), null);
  });

  test('a broken user config captures nothing: it may have said off', () => {
    const file = capture('Decidimos usar SQLite.');
    mkdirSync(join(home, '.kairos'));
    writeFileSync(join(home, '.kairos', 'config.json'), '{broken');
    assert.equal(capture('Decidimos x.'), null);
    assert.ok(existsSync(file), 'what was already captured stays');
  });
});

describe('redaction and clipping', () => {
  const turns = ['Decidimos usar el token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 para el runner de CI.',
    'la api_key=AKIAIOSFODNN7EXAMPLE1 y password: Sup3rS3cr3t0!!x',
    'el JWT es eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dGVzdF9zaWduYXR1cmVfMTIzNDU2Nzg5MA',
    'Authorization: Bearer AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
    'queda pendiente el ratio de tokens por hora (479326) y el password reset flow; clave: FTS5'];

  test('obvious secrets never reach the log, without false positives', () => {
    for (const turn of turns) capture(turn);
    const raw = readFileSync(logOf(), 'utf8');
    for (const secret of ['ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123', 'AKIAIOSFODNN7EXAMPLE1', 'Sup3rS3cr3t0!!x', 'eyJhbGciOiJIUzI1NiJ9',
      'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'MIIEow']) assert.equal(raw.includes(secret), false, secret);
    const records = lines();
    assert.deepEqual(records[0].decisiones, [`Decidimos usar el token ${REDACTED} para el runner de CI.`]);
    assert.deepEqual(records[5].pendientes, ['queda pendiente el ratio de tokens por hora (479326) y el password reset flow; clave: FTS5']);
    assert.equal(redact('api_key=AKIAIOSFODNN7EXAMPLE1'), `api_key=${REDACTED}`);
    // The shared Kairos corpus is the authority (redaction-cases.json): it drops the Bearer prefix too
    // and treats even a short `token=` value as a secret, where custom-agents kept them.
    assert.equal(redact('Bearer AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'), REDACTED);
    assert.equal(redact('token=abc'), `token=${REDACTED}`);
    for (const clean of ['tokens: 479326', 'password reset flow', 'clave: FTS5', 'el secret manager de AWS', 'ratio 300000 tokens/hora']) {
      assert.equal(redact(clean), clean, clean);
    }
  });

  test('the turn is clipped to 4000 characters, after redaction', () => {
    const long = 'x'.repeat(CAPTURE_MAX_CHARS - 10) + ' ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 ' + 'y'.repeat(5000);
    const text = capturableText(long);
    assert.ok(text.endsWith(' …[recortado]'));
    assert.ok(text.length <= CAPTURE_MAX_CHARS + 20);
    assert.equal(text.includes('ghp_'), false);
    assert.equal(text.includes('ghp_ABCDEF'.slice(0, 4)), false);
  });

  test('a private key without its END is redacted to the end', () => {
    const text = capturableText('antes -----BEGIN OPENSSH PRIVATE KEY-----\nAAAAsecretbody sin final');
    // The corpus refuses an unclosed private key block (invalid_private_key_block): fail-closed, the
    // whole turn becomes the marker.
    assert.equal(text, REDACTED);
  });
});

describe('extraction', () => {
  test('Spanish and English markers at sentence level; other sentences do not count', () => {
    const { decisiones, pendientes } = extract('Acordamos usar Node. Optamos por JSONL. Let\'s use tabs. We\'ll go with npm. ' +
      'Esto es contexto. Falta por migrar los tests. Remind me to tag the release. Luego lo vemos.');
    assert.deepEqual(decisiones, ['Acordamos usar Node.', 'Optamos por JSONL.', "Let's use tabs.", "We'll go with npm."]);
    assert.deepEqual(pendientes, ['Falta por migrar los tests.', 'Remind me to tag the release.']);
  });

  test('items are deduplicated without case, clipped and capped', () => {
    const many = Array.from({ length: 13 }, (_, i) => `Decidimos la opción ${i}.`).join(' ') + ' DECIDIMOS LA OPCIÓN 0.';
    const { decisiones } = extract(many);
    assert.equal(decisiones.length, MAX_ITEMS);
    assert.equal(decisiones[0], 'Decidimos la opción 0.');
    const { pendientes } = extract('Queda por hacer ' + 'z'.repeat(400));
    assert.equal(pendientes[0].length, ITEM_MAX_CHARS);
    assert.ok(pendientes[0].endsWith('…'));
  });

  test('a bullet is stripped and a sentence starting with < is ignored', () => {
    assert.deepEqual(extract('- Decidimos A\n<tag> decidimos B').decisiones, ['Decidimos A']);
  });
});

describe('log size, records and transcript', () => {
  test('a log over the cap keeps its last half from a whole line, with the new turn', () => {
    capture('Decidimos el paso 0.');
    const filler = JSON.stringify({ ts: '2026-12-17T10:00:00Z', id: 'ab', decisiones: ['x'.repeat(180)], pendientes: [] }) + '\n';
    writeFileSync(logOf(), filler.repeat(Math.ceil((LOG_MAX_BYTES + 4096) / filler.length)));
    capture('Decidimos el paso final.');
    const size = statSync(logOf()).size;
    assert.ok(size <= LOG_MAX_BYTES / 2, String(size));
    const records = readRecords(logOf());
    assert.deepEqual(records.at(-1).decisiones, ['Decidimos el paso final.']);
    assert.ok(readFileSync(logOf(), 'utf8').split('\n').filter(Boolean).every(line => JSON.parse(line)));
    assert.deepEqual(readdirSync(journalDirs(repo, env).prompts).filter(name => name.includes('.tmp-')), []);
  });

  test('readRecords ignores broken lines and a missing log', () => {
    assert.deepEqual(readRecords(join(home, 'missing.log')), []);
    capture('Decidimos A.');
    writeFileSync(logOf(), readFileSync(logOf(), 'utf8') + 'no json\n[]\n{"id":"XYZ"}\n');
    assert.equal(readRecords(logOf()).length, 1);
  });

  test('the transcript path is kept only when it is the session\'s own file under the Claude projects folder', () => {
    const projects = join(env.CLAUDE_CONFIG_DIR, 'projects', 'p');
    mkdirSync(projects, { recursive: true });
    const own = join(projects, 's1.jsonl');
    writeFileSync(own, '');
    assert.equal(safeTranscript(own, 's1', env), own);
    assert.equal(safeTranscript(join(projects, 'other.jsonl'), 's1', env), null);
    assert.equal(safeTranscript('relative/s1.jsonl', 's1', env), null);
    const outside = join(home, 's1.jsonl');
    writeFileSync(outside, '');
    assert.equal(safeTranscript(outside, 's1', env), null);
    let linked = false;
    try { symlinkSync(outside, join(projects, 'link', 's1.jsonl')); linked = true; } catch { /* no symlinks here */ }
    if (linked) assert.equal(safeTranscript(join(projects, 'link', 's1.jsonl'), 's1', env), null);
    capture('Decidimos A.', { transcript_path: own });
    capture('Decidimos B.', { transcript_path: outside });
    const records = lines();
    assert.equal(records[0].transcript, own);
    assert.equal('transcript' in records[1], false);
  });
});

describe('as a hook process', () => {
  const runHook = (body, extraEnv = {}) => {
    const child = spawn(process.execPath, [BIN, 'hook', '--runtime', 'claude', '--event', 'UserPromptSubmit'],
      { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: repo, ...extraEnv } });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.stdin.end(body);
    return once(child, 'close').then(([code]) => ({ code, out, err }));
  };

  test('never writes stdout or stderr and always exits 0, even with garbage', async () => {
    for (const body of [JSON.stringify(payload('Decidimos x.')), 'not json', '', '[]']) {
      assert.deepEqual(await runHook(body), { code: 0, out: '', err: '' });
    }
    assert.equal(lines().length, 1);
  });

  test('3 rounds of 8 concurrent captures keep the 24 turns', async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.all(Array.from({ length: 8 }, (_, i) => runHook(JSON.stringify(payload(`Decidimos ronda ${round} turno ${i}.`)))));
    }
    assert.equal(readRecords(logOf()).length, 24);
  });
});
