// Conformance of the memory provider contract v1 (contracts/memory/v1): every example matches
// its schemas, and the real commands answer what the schemas say.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, SCHEMAS as CLI_SCHEMAS, validate } from './helpers/json-schema.mjs';
import { openStore } from '../lib/store.mjs';
import { sessionSource } from '../lib/journal/entry.mjs';

const DIR = new URL('../contracts/memory/v1/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, DIR), 'utf8'));
const OUT = Object.fromEntries(['status', 'save', 'search', 'context', 'candidates', 'candidates-ack'].map(name => [name, read(`${name}.schema.json`)]));
OUT.error = CLI_SCHEMAS.error;
const IN = Object.fromEntries(['save', 'search', 'context', 'candidates', 'candidates-ack'].map(name => [name, read(`${name}.input.schema.json`)]));
const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const examples = readdirSync(new URL('examples/', DIR)).filter(name => name.endsWith('.json')).sort();
const inputOf = command => command[1] === 'candidates' && command[2] === 'ack' ? 'candidates-ack' : command[1];

describe('the published contract', () => {
  test('sync rejection details are optional and typed', () => {
    const schema = OUT.status.properties.sync;
    const base = { enabled: true, logged_in: true, pending: 0, last_sync_at: null };
    assert.deepEqual(validate(schema, base), []);
    assert.deepEqual(validate(schema, { ...base, rejected: 0, last_rejection: null }), []);
    const last_rejection = { reason: 'invalid event', server_code: 'tool_error', at: '2026-12-21T11:00:00.123Z' };
    assert.deepEqual(validate(schema, { ...base, rejected: 1, last_rejection }), []);
    assert.ok(validate(schema, { ...base, rejected: -1 }).length);
    assert.ok(validate(schema, { ...base, last_rejection: { ...last_rejection, reason: 1 } }).length);
  });

  test('there is an example per output schema, and the errors use the CLI v1 error shape', () => {
    const covered = new Set(examples.map(name => read(`examples/${name}`).schema));
    for (const schema of Object.keys(OUT)) assert.ok(covered.has(schema), `no example for ${schema}`);
  });

  for (const name of examples) {
    test(`example ${name} matches its schemas and its exit code`, () => {
      const example = read(`examples/${name}`);
      assert.deepEqual(validate(OUT[example.schema], example.stdout), [], name);
      // An error example shows a wrong input on purpose: only successful inputs must match.
      if (example.schema !== 'error' && example.stdin !== undefined && IN[inputOf(example.command)]) assert.deepEqual(validate(IN[inputOf(example.command)], example.stdin), [], `${name} stdin`);
      assert.equal(example.exit, example.schema === 'error' ? EXIT.errors[example.stdout.error.code] : 0);
    });
  }

  test('the version announces the memory and enricher contracts', async () => {
    const { stdout } = spawnSync(process.execPath, [BIN, 'version', '--json'], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(stdout).contracts, { cli: '1', memory: '1', enricher: '1' });
  });
});

describe('the real commands', () => {
  let home, env, repo;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'kairos-mem-contract-'));
    env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
    repo = join(home, 'repo');
    mkdirSync(repo);
    spawnSync('git', ['-C', repo, 'init', '-q']);
  });
  const cli = async (args, stdin) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home } });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stdin.end(stdin === undefined ? '' : JSON.stringify(stdin));
    const [code] = await once(child, 'close');
    return { code, json: out ? JSON.parse(out) : undefined };
  };
  const expect = ({ code, json }, schema, exit = 0) => {
    assert.deepEqual(validate(OUT[schema], json), [], JSON.stringify(json));
    assert.equal(code, exit);
    return json;
  };

  const invoke = async (args, input) => {
    const { run } = await import('../lib/cli.mjs');
    const { Readable } = await import('node:stream');
    const result = await run(args, { cwd: repo, env, stdin: Readable.from([Buffer.from(JSON.stringify(input ?? {}))]) });
    return { code: result.exit, json: result.stdout };
  };
  const relation = { predicate: 'toca', subject: 'a', object: 'b', evidence_quote: 'quote' };
  const sample = { title: 'note', source: { plugin: 'test', id: '1' }, relations: [relation] };
  for (const [id, input] of [['C1', { body: 42 }], ['C1', { relations: null }], ['C2', { body: 'absent' }]]) {
    test('T33 ' + id + ' rejects ' + JSON.stringify(input), async () => {
      expect(await invoke(['memory', 'save', '--json'], { ...sample, ...input }), 'error', 64);
    });
  }
  test('T33 C3 invalid roots and bindings', async () => {
    mkdirSync(join(repo, '.kairos'));
    const file = join(repo, '.kairos', 'project.json');
    writeFileSync(file, JSON.stringify({ schema: 1, project_id: 'p', url: 'ftp://x' }));
    for (const root of [join(home, 'missing'), file, repo]) {
      assert.equal(expect(await invoke(['memory', 'status', '--json', '--root', root]), 'error', 4).error.code, 'resource_mismatch');
    }
  });
  for (const args of [['--json=no'], ['--json', '--json']]) test('T33 C10 ' + args, async () => {
    expect(await invoke(['memory', 'status', ...args]), 'error', 64);
  });
  for (const [id, input] of [['C8', { scope: 'server', id: 'abc' }], ['C11', { query: 'x', since: '2026-02-29' }]]) {
    test('T33 ' + id + ' invalid search', async () => {
      expect(await invoke(['memory', 'search', '--json'], input), 'error', 64);
    });
  }

  test('status, save (idempotent by source), search, context, candidates and ack, end to end', async () => {
    const status = expect(await cli(['memory', 'status', '--json']), 'status');
    assert.deepEqual([status.capture, status.store.entries, status.sync], [true, 0, null]);
    const input = { kind: 'decision', title: 'Usar JSONL con índice', body: 'Por Node 20.12. <private>nota personal</private>', source: { plugin: 'custom-agents', id: 'retro/1' } };
    const first = expect(await cli(['memory', 'save', '--json'], input), 'save');
    const again = expect(await cli(['memory', 'save', '--json'], input), 'save');
    assert.deepEqual([first.created, again.created, again.replaced, again.id], [true, false, false, first.id]);
    const found = expect(await cli(['memory', 'search', '--json'], { query: 'jsonl' }), 'search');
    assert.equal(found.items[0].id, first.id);
    const detail = expect(await cli(['memory', 'search', '--json'], { id: first.id }), 'search');
    assert.equal(detail.items[0].body.includes('nota personal'), false);  // <private> never stored
    expect(await cli(['memory', 'context', '--json'], { purpose: 'task' }), 'context');
    expect(await cli(['memory', 'context', '--json']), 'context');  // empty stdin is allowed
    const store = openStore(repo, { env });
    for (const sid of ['s1', 's2']) store.put({ kind: 'session', title: 'Sesión', body: 'b', session_id: sid, source: sessionSource(sid),
      data: { journal: { fecha: '2026-12-1' + sid.slice(1), decisiones: ['Firmar los commits con noreply siempre.'], pendientes: [] } } });
    const listed = expect(await cli(['memory', 'candidates', '--json'], {}), 'candidates');
    assert.equal(listed.items.length, 1);
    const ack = expect(await cli(['memory', 'candidates', 'ack', '--json'], { fingerprint: listed.items[0].fingerprint, decision: 'accepted', canon_id: 'LES-031' }), 'candidates-ack');
    assert.equal(ack.linked, 2);
    assert.deepEqual(expect(await cli(['memory', 'candidates', '--json']), 'candidates').items, []);
  });

  test('errors keep the CLI v1 shape and exit codes', async () => {
    expect(await cli(['memory', 'save', '--json'], { kind: 'note', title: 'sin origen' }), 'error', 64);
    expect(await cli(['memory', 'save', '--json']), 'error', 64);
    expect(await cli(['memory', 'search', '--json'], { query: 'x', scope: 'server' }), 'error', 2);
    expect(await cli(['memory', 'context', '--json'], { purpose: 'lunch' }), 'error', 64);
    expect(await cli(['memory', 'status']), 'error', 64);
  });

  test('scope all without a session answers locally with partial', async () => {
    const result = expect(await cli(['memory', 'search', '--json'], { query: 'x', scope: 'all' }), 'search');
    assert.deepEqual([result.partial, result.server], [true, 'not_logged_in']);
  });

  test('status warns when custom-agents 4.x is still capturing in the project', async () => {
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'session-prompts-abc.log'), '{}\n');
    const status = expect(await cli(['memory', 'status', '--json']), 'status');
    assert.match(status.warnings[0], /custom-agents 4\.x también está capturando/);
    const old = new Date(Date.now() - 2 * 86400000);
    utimesSync(join(repo, '.claude', 'session-prompts-abc.log'), old, old);
    assert.deepEqual(expect(await cli(['memory', 'status', '--json']), 'status').warnings, []);
  });

  test('a relation whose quote <private> or redaction removed is dropped, the entry kept', async () => {
    const saved = expect(await cli(['memory', 'save', '--json'], { kind: 'milestone', title: 'Hito', body: 'T-1 toca a.js <private>T-2 toca b.js</private>',
      relations: [{ predicate: 'toca', subject: 'T-1', object: 'a.js', evidence_quote: 'T-1 toca a.js' }, { predicate: 'toca', subject: 'T-2', object: 'b.js', evidence_quote: 'T-2 toca b.js' }],
      source: { plugin: 'custom-agents', id: 'h1' } }), 'save');
    assert.equal(openStore(repo, { env }).get(saved.id).relations.length, 1);
  });
});

test('save drops <private> blocks before storing, not only their text', async () => {
  const { save } = await import('../lib/memory/provider.mjs');
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-private-'));
  mkdirSync(join(home, 'repo', '.git'), { recursive: true });
  const store = openStore(join(home, 'repo'), { env: { LOCALAPPDATA: join(home, 'l'), XDG_STATE_HOME: join(home, 's') } });
  assert.throws(() => save(store, { kind: 'note', title: '<private>x</private>', source: { plugin: 'p', id: '1' } }), /title is empty/);
  const { id } = save(store, { kind: 'note', title: 'Nota', body: 'a <private>x</private> b', source: { plugin: 'p', id: '2' } });
  assert.equal(store.get(id).body, 'a  b');
  const cut = save(store, { kind: 'note', title: 'Nota', body: 'visible <private', source: { plugin: 'p', id: '3' } });
  assert.equal(store.get(cut.id).body, 'visible ');
  const open = save(store, { kind: 'note', title: 'Nota <private> secreta', body: 'cuerpo secreto', tags: ['t'], source: { plugin: 'p', id: '4' } });
  assert.deepEqual([store.get(open.id).title, store.get(open.id).body, store.get(open.id).tags], ['Nota', '', []]);
});
