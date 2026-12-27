// The local memory store (L1): partitions, idempotent saves, curation fields, forgetting for
// good, crash tolerance, the index cache and the writer lock across processes.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractError } from '../lib/errors.mjs';
import { redact } from '../lib/redact.mjs';
import { marksOf, printOf, textOf } from '../lib/memory/sent.mjs';
import { openStore, partitionFor, Store } from '../lib/store.mjs';

let home, env, repo;
const STORE = fileURLToPath(new URL('../lib/store.mjs', import.meta.url));

const note = (id, extra = {}) => ({ kind: 'decision', title: `Decision ${id}`, body: `Body of ${id}`, area: 'auth',
  files: ['lib/tokens.mjs'], source: { plugin: 'custom-agents', id }, ...extra });

const usage = fn => assert.throws(fn, error => error instanceof ContractError && error.code === 'usage');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-store-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
});

describe('partitions', () => {
  test('without a binding, the git root decides, from any subdirectory', () => {
    const top = partitionFor(repo, env), deep = partitionFor(join(repo, 'src', 'deep'), env);
    assert.match(top.key, /^local-[0-9a-f]{16}$/);
    assert.equal(deep.key, top.key);
    assert.equal(top.project_id, null);
  });

  test('with a binding, project and instance decide', () => {
    mkdirSync(join(repo, '.kairos'));
    const bind = url => writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url, project_id: 'my-project' }));
    bind('https://a.example.com');
    const a = partitionFor(repo, env);
    bind('https://b.example.com');
    const b = partitionFor(repo, env);
    assert.match(a.key, /^my-project--[0-9a-f]{16}$/);
    assert.notEqual(a.key, b.key);
  });

  test('the store lives in the private state directory, never in the repository', () => {
    const store = openStore(repo, { env });
    store.put(note('n1'));
    assert.ok(store.dir.startsWith(process.platform === 'win32' ? env.LOCALAPPDATA : env.XDG_STATE_HOME));
    assert.equal(existsSync(join(repo, '.kairos')), false);
  });
});

describe('saving', () => {
  test('a new entry gets a stable id, version 1 and pending sync', () => {
    const { entry, created, replaced } = openStore(repo, { env }).put(note('n1'));
    assert.match(entry.id, /^km_[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.deepEqual([created, replaced, entry.version, entry.validation_status, entry.sync.state], [true, false, 1, 'observed', 'pending']);
  });

  test('the same source with the same content changes nothing', () => {
    const store = openStore(repo, { env });
    const first = store.put(note('n1'));
    const again = store.put(note('n1'));
    assert.deepEqual([again.created, again.replaced, again.entry.id, again.entry.version], [false, false, first.entry.id, 1]);
    assert.equal(store.list().length, 1);
  });

  test('the same source with other content is a new version of the same entry', () => {
    const store = openStore(repo, { env });
    const first = store.put(note('n1'));
    const second = store.put(note('n1', { body: 'Corrected body of n1' }));
    assert.deepEqual([second.created, second.replaced, second.entry.id, second.entry.version], [false, true, first.entry.id, 2]);
    assert.equal(second.entry.created_at, first.entry.created_at);
    assert.equal(store.get(first.entry.id).body, 'Corrected body of n1');
    assert.equal(store.list().length, 1);
  });

  test('an unknown kind is kept as a note', () => {
    assert.equal(openStore(repo, { env }).put(note('n1', { kind: 'gossip' })).entry.kind, 'note');
  });

  test('relations use the closed predicates and quote the body literally', () => {
    const store = openStore(repo, { env });
    const body = 'T-30 toca lib/cli.mjs';
    const ok = store.put(note('h1', { kind: 'milestone', category: 'hito', body,
      relations: [{ predicate: 'toca', subject: 'T-30', object: 'lib/cli.mjs', evidence_quote: 'T-30 toca lib/cli.mjs' }] }));
    assert.equal(ok.entry.relations.length, 1);
    usage(() => store.put(note('h2', { body, relations: [{ predicate: 'likes', subject: 'a', object: 'b', evidence_quote: 'T-30' }] })));
    usage(() => store.put(note('h3', { body, relations: [{ predicate: 'toca', subject: 'a', object: 'b', evidence_quote: 'not in the body' }] })));
    usage(() => store.put(note('h4', { body, relations: Array.from({ length: 31 }, () => ({ predicate: 'toca', subject: 'a', object: 'b', evidence_quote: 'T-30' })) })));
  });

  for (const [label, input] of [
    ['a missing title', note('x', { title: '' })],
    ['a missing source', { kind: 'note', title: 't', body: '' }],
    ['a body that is not text', note('x', { body: 42 })],
    ['a title that is too long', note('x', { title: 'x'.repeat(301) })],
    ['too many files', note('x', { files: Array.from({ length: 101 }, (_, i) => `f${i}`) })],
    ['an array instead of an object', []],
  ]) test(`${label} is a usage error`, () => usage(() => openStore(repo, { env }).put(input)));
});

describe('curation fields', () => {
  test('validation, promotion and canon id change through patch, in a new version', () => {
    const store = openStore(repo, { env });
    const { entry } = store.put(note('n1'));
    const patched = store.patch(entry.id, { validation_status: 'validated', promoted: 'rule', canon_id: 'LES-031' });
    assert.deepEqual([patched.version, patched.validation_status, patched.promoted, patched.canon_id], [2, 'validated', 'rule', 'LES-031']);
    assert.equal(store.get(entry.id).validation_status, 'validated');
    usage(() => store.patch(entry.id, { validation_status: 'true' }));
    usage(() => store.patch(entry.id, { body: 'sneaky' }));
    assert.equal(store.patch('km_missing', { promoted: 'rule' }), null);
  });

  test('a superseded entry leaves the default listing', () => {
    const store = openStore(repo, { env });
    const old = store.put(note('old')).entry, fresh = store.put(note('new')).entry;
    store.patch(old.id, { superseded_by: fresh.id });
    assert.deepEqual(store.list().map(item => item.id), [fresh.id]);
    assert.equal(store.list({ includeSuperseded: true }).length, 2);
    usage(() => store.patch(fresh.id, { superseded_by: fresh.id }));
    usage(() => store.patch(fresh.id, { superseded_by: 'km_missing' }));
  });
});

describe('forgetting', () => {
  test('removes every version of the text from disk', () => {
    const store = openStore(repo, { env });
    const secret = 'unique-forget-marker-' + Date.now();
    const { entry } = store.put(note('n1', { body: secret }));
    store.put(note('n1', { body: secret + ' v2' }));
    store.put(note('n2'));
    assert.equal(store.forget(entry.id), true);
    assert.equal(readFileSync(store.file, 'utf8').includes(secret), false);
    assert.equal(store.get(entry.id), null);
    assert.equal(store.list().length, 1);
    assert.equal(store.forget(entry.id), false);
  });
});

describe('durability and the index', () => {
  test('a line cut by a crash is ignored and dropped by the next write', () => {
    const store = openStore(repo, { env });
    store.put(note('n1'));
    appendFileSync(store.file, '{"id":"km_cut","title":"' + 'half'.repeat(500));  // longer than the next entry
    assert.equal(store.list().length, 1);
    store.put(note('n2'));
    assert.equal(store.list().length, 2);
    assert.equal(readFileSync(store.file, 'utf8').includes('half'), false);
  });

  test('a damaged complete line does not hide the others', () => {
    const store = openStore(repo, { env });
    store.put(note('n1'));
    appendFileSync(store.file, 'not json\n');
    store.put(note('n2'));
    assert.equal(store.list().length, 2);
  });

  test('the index is a cache: deleted, it is rebuilt with the same content', () => {
    const store = openStore(repo, { env });
    for (const id of ['a', 'b', 'c']) store.put(note(id));
    const before = store.list();
    rmSync(store.indexFile);
    assert.deepEqual(openStore(repo, { env }).list(), before);  // as a new process: this one keeps it in memory
    assert.ok(existsSync(store.indexFile));
  });

  test('another process appending is seen through the cached index', () => {
    const one = openStore(repo, { env }), two = openStore(repo, { env });
    one.put(note('a'));
    assert.equal(two.list().length, 1);
    one.put(note('b'));
    assert.equal(two.list().length, 2);
  });

  test('compaction keeps the latest versions and the same ids', () => {
    const store = openStore(repo, { env });
    const { entry } = store.put(note('a'));
    store.put(note('a', { body: 'v2' }));
    store.patch(entry.id, { validation_status: 'validated' });
    assert.equal(store.compact(), 1);
    assert.equal(readFileSync(store.file, 'utf8').trim().split('\n').length, 2);  // header and one entry
    assert.deepEqual([store.get(entry.id).body, store.get(entry.id).validation_status], ['v2', 'validated']);
  });

  test('stats count live entries and the newest date', () => {
    const store = openStore(repo, { env, now: () => Date.parse('2026-12-17T10:00:00Z') });
    assert.deepEqual(store.stats(), { entries: 0, last_entry_at: null });
    store.put(note('a'));
    assert.deepEqual(store.stats(), { entries: 1, last_entry_at: '2026-12-17T10:00:00Z' });
  });
});

describe('the writer lock', () => {
  test('a live holder makes a writer give up with transient after its deadline', () => {
    const store = openStore(repo, { env, lockTimeoutMs: 100 });
    store.ensure();
    writeFileSync(store.lockFile, JSON.stringify({ pid: process.ppid, host: hostname(), at: Date.now() }));
    assert.throws(() => store.put(note('a')), error => error instanceof ContractError && error.code === 'transient');
    rmSync(store.lockFile);
  });

  test('the lock of a process that died is taken over at once', async () => {
    const child = spawn(process.execPath, ['-e', '']);
    await once(child, 'close');
    const store = openStore(repo, { env, lockTimeoutMs: 100 });
    store.ensure();
    writeFileSync(store.lockFile, JSON.stringify({ pid: child.pid, host: hostname(), at: Date.now(), token: 'dead' }));
    assert.equal(store.put(note('a')).created, true);
    assert.equal(existsSync(store.lockFile), false);
  });

  test('an old lock of another host is taken over; an old lock of a live process here is not', () => {
    const store = openStore(repo, { env, lockTimeoutMs: 100 });
    store.ensure();
    writeFileSync(store.lockFile, JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now() - 60000 }));
    assert.equal(store.put(note('a')).created, true);
    writeFileSync(store.lockFile, JSON.stringify({ pid: process.ppid, host: hostname(), at: Date.now() - 60000 }));
    assert.throws(() => store.put(note('b')), error => error.code === 'transient');
    rmSync(store.lockFile);
  });

  test('an empty lock left by a writer that died is taken over after a few seconds; a directory is damaged', () => {
    const store = openStore(repo, { env, lockTimeoutMs: 100 });
    store.ensure();
    writeFileSync(store.lockFile, '');
    const old = new Date(Date.now() - 10000);
    utimesSync(store.lockFile, old, old);
    assert.equal(store.put(note('a')).created, true);
    mkdirSync(store.lockFile);
    assert.throws(() => store.put(note('b')), error => error.code === 'transient' && /cannot be locked/.test(error.message));
  });

  test('four processes writing at once lose nothing', async () => {
    const script = `const { openStore } = await import(${JSON.stringify('file:///' + STORE.replaceAll('\\', '/'))});
      const store = openStore(process.argv[1], { env: JSON.parse(process.argv[2]), lockTimeoutMs: 180000 });
      while (Date.now() < Number(process.argv[4])) {}  // start together
      for (let i = 0; i < 60; i++) store.put({ kind: 'note', title: 't' + i, body: 'b', source: { plugin: 'p', id: process.argv[3] + i } });`;
    const start = Date.now() + 1500;
    const run = async tag => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, repo, JSON.stringify(env), tag, String(start)],
        { stdio: ['inherit', 'inherit', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      const [code, signal] = await once(child, 'close');
      return { tag, code, signal, stderr };
    };
    const results = await Promise.all(['a', 'b', 'c', 'd'].map(run));
    const failures = results.filter(({ code }) => code !== 0);
    assert.equal(failures.length, 0, failures.map(({ tag, code, signal, stderr }) =>
      `Child ${tag} exited with ${signal ?? code}\n${stderr}`).join('\n'));
    assert.equal(openStore(repo, { env }).list().length, 240);
  });
});

test('a session started in a subfolder of a bound repository uses the project partition', () => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-sub-'));
  const repo = join(home, 'repo');
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
  spawnSync('git', ['-C', repo, 'init', '-q']);
  writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'https://kairos.example.test', project_id: 'demo' }));
  const env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  assert.equal(partitionFor(join(repo, 'src', 'deep'), env).key, partitionFor(repo, env).key);
  assert.match(partitionFor(repo, env).key, /^demo--/);
});

test('ids created in the same millisecond keep their order', async () => {
  const { ulid } = await import('../lib/ulid.mjs');
  const ids = Array.from({ length: 50 }, () => ulid(1766000000000));
  assert.deepEqual([...ids].sort(), ids);
  assert.equal(new Set(ids).size, 50);
});

test('T33 D8 a reused PID cannot hold a lock forever', () => {
  const store = openStore(repo, { env, lockTimeoutMs: 20 });
  store.ensure();
  writeFileSync(store.lockFile, JSON.stringify({ at: 1, host: hostname(), pid: process.pid, token: 'old' }));
  assert.ok(store.put(note('a')).created);
});
test('T33 D10 a displaced owner cannot rewrite entries', () => {
  const store = openStore(repo, { env });
  const { entry } = store.put(note('a'));
  assert.throws(() => store.withLock(() => {
    writeFileSync(store.lockFile, JSON.stringify({ token: 'replacement' }));
    store.forget(entry.id);
  }), { code: 'transient' });
  assert.ok(store.get(entry.id));
  assert.equal(JSON.parse(readFileSync(store.lockFile)).token, 'replacement');
});
test('T33 D11 remove abandoned rewrites', () => {
  const store = openStore(repo, { env });
  const { entry } = store.put(note('a'));
  const temp = store.file + '.abcd12345678.tmp';
  writeFileSync(temp, 'forgotten');
  store.forget(entry.id);
  assert.equal(existsSync(temp), false);
  writeFileSync(temp, 'forgotten');
  store.ensure();
  assert.equal(existsSync(temp), false);
});

test('T33 D10 an empty replacement survives stale reaping', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { acquire } = await import('../lib/lockfile.mjs');
  const file = join(home, 'race.lock');
  writeFileSync(file, '');
  utimesSync(file, 1, 1);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === file) { rmSync(file); writeFileSync(file, ''); }
    rename(from, to);
  });
  syncBuiltinESMExports();
  try { assert.equal(acquire(file, { timeoutMs: 0 }), null); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test('T33 C2 a quote entirely inside private markup is dropped', () => {
  const store = openStore(repo, { env });
  const quote = '<private>hidden</private>';
  const { entry } = store.put(note('quote', { body: quote, relations: [
    { predicate: 'toca', subject: 'a', object: 'b', evidence_quote: quote },
  ] }));
  assert.deepEqual(entry.relations, []);
  assert.equal(entry.body, '');
});

test('T33 D8 renews only the lease it acquired', async () => {
  const { acquire, readLock } = await import('../lib/lockfile.mjs');
  const path = join(home, 'lease.lock');
  const release = acquire(path);
  try {
    const owner = readLock(path);
    writeFileSync(path, JSON.stringify({ ...owner, at: owner.at - 60000 }));
    assert.equal(release.renew(), true);
    assert.ok(readLock(path).at >= owner.at);
    writeFileSync(path, JSON.stringify({ ...owner, token: 'another' }));
    assert.equal(release.renew(), false);
    assert.equal(readLock(path).token, 'another');
  } finally { release(); }
});

test('T33 R2 local live PID survives a blocked timer but expires after 24 hours', async () => {
  const { isStale } = await import('../lib/lockfile.mjs');
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
  await once(child, 'spawn');
  try {
    const owner = { host: hostname(), pid: child.pid, at: Date.now() };
    assert.equal(isStale(owner, owner.at + 10 * 60000), false);
    assert.equal(isStale(owner, owner.at + 25 * 3600000), true);
  } finally {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
});

test('a store kept open sees what another process saved, forgot or rewrote', () => {
  const home = mkdtempSync(join(tmpdir(), 'kairos-mem-memo-')), root = join(home, 'repo');
  mkdirSync(join(root, '.git'), { recursive: true });
  const env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  const note = id => ({ kind: 'note', title: `Nota ${id}`, body: 'b', source: { plugin: 'p', id } });
  const mine = openStore(root, { env }), other = openStore(root, { env });
  const first = mine.put(note('1')).entry;
  assert.equal(mine.list().length, 1);
  const second = other.put(note('2')).entry;
  assert.equal(mine.get(second.id).title, 'Nota 2');
  other.patch(first.id, { validation_status: 'validated' });
  assert.equal(mine.get(first.id).validation_status, 'validated');
  other.forget(first.id);
  assert.equal(mine.get(first.id), null);
  assert.deepEqual(mine.list().map(record => record.id), [second.id]);
});

describe('what an earlier version kept', () => {
  const SECRET = 'password=Fixture-9182x';
  // As if the filter of that day had not known the format.
  const plant = (store, ...ids) => {
    let text = readFileSync(store.file, 'utf8');
    for (const id of ids) text = text.replaceAll(`HERE-${id}`, SECRET);
    writeFileSync(store.file, text);
    rmSync(store.indexFile, { force: true });
    return openStore(repo, { env });
  };
  const disk = store => store.list() && readFileSync(store.file, 'utf8') + readFileSync(store.indexFile, 'utf8');

  test('goes through each filter once, and leaves the disk', () => {
    let store = openStore(repo, { env });
    const a = store.put(note('a', { title: 'Title HERE-a', body: 'before HERE-a after', data: { x: ['HERE-a'] } })).entry, b = store.put(note('b')).entry;
    store.patch(a.id, { promoted: 'rule' });
    store = plant(store, 'a');
    assert.equal(store.scrubPending(), true);
    assert.deepEqual(store.scrub({ budgetMs: Infinity }).cleaned, [a.id]);
    assert.equal(store.scrubPending(), false);
    const entry = store.get(a.id);
    assert.deepEqual([entry.title, entry.body, entry.data.x[0], entry.promoted, entry.version, entry.created_at], ['Title password=[REDACTED]', 'before password=[REDACTED] after', 'password=[REDACTED]', 'rule', 3, a.created_at]);
    assert.deepEqual(store.get(b.id), b);
    assert.doesNotMatch(disk(store), /Fixture-9182x/);
    store.scrub();  // the entry that it changed itself
    assert.equal(store.scrub(), null, 'nothing left to do');
    assert.equal(store.put(note('a', { title: `Title ${SECRET}`, body: `before ${SECRET} after`, data: { x: [SECRET] } })).replaced, false, 'saving it again changes nothing');
    assert.deepEqual(store.scrub({ budgetMs: Infinity, filter: 'next' }).cleaned, [], 'the next filter finds nothing');
    assert.equal(store.get(a.id).version, 3);
    assert.deepEqual(Object.keys(store.scrubState().cleaned), [a.id], 'and doctor still knows it');
  });

  test('an old version of an entry that is clean now goes too', () => {
    let store = openStore(repo, { env });
    const { entry } = store.put(note('a', { body: 'HERE-a' }));
    store.put(note('a', { body: 'clean' }));
    store = plant(store, 'a');
    assert.deepEqual(store.scrub({ budgetMs: Infinity }).cleaned, []);
    assert.doesNotMatch(disk(store), /Fixture-9182x/);
    assert.equal(store.get(entry.id).body, 'clean');
  });

  test('goes on where it was when its time ends', () => {
    let store = openStore(repo, { env });
    for (const id of ['a', 'b', 'c']) store.put(note(id, { body: `HERE-${id}` }));
    store = plant(store, 'a', 'b', 'c');
    // Two installed versions do not make each other start again.
    assert.equal(store.scrub({ budgetMs: -1, filter: 'one' }).done, false);
    for (let i = 0; i < 6; i++) store.scrub({ budgetMs: -1, filter: i % 2 ? 'one' : 'two' });
    assert.equal(Object.keys(store.scrubState().cleaned).length, 3);
    assert.doesNotMatch(disk(store), /Fixture-9182x/);
  });

  test('leaves the ids of the sync as they are, and a damaged line where it is', () => {
    let store = openStore(repo, { env });
    const { entry } = store.put(note('a', { body: 'HERE-a' }));
    const sync = { state: 'synced', key: 'ab'.repeat(32), item_id: '0b9f3c1e-1111-4222-8333-944455556666', version: 2, event_id: '1b9f3c1e-1111-4222-8333-944455556666', hash: entry.hash, validation: 'observed' };
    store.patch(entry.id, { sync });
    store = plant(store, 'a');
    const base = printOf(textOf(store.get(entry.id))), marks = marksOf(entry);  // of what went up
    appendFileSync(store.file, '{"id":"km_broken", \n');
    assert.equal(store.scrub({ budgetMs: Infinity }), null);
    assert.match(readFileSync(store.file, 'utf8'), /km_broken/);
    writeFileSync(store.file, readFileSync(store.file, 'utf8').replace('{"id":"km_broken", \n', ''));
    store = openStore(repo, { env });
    rmSync(store.indexFile, { force: true });
    store.scrub({ budgetMs: Infinity });
    assert.deepEqual(store.get(entry.id).sync, { ...sync, base, ...marks, scrubbed: store.get(entry.id).hash });
    assert.notEqual(store.get(entry.id).hash, entry.hash, 'it goes up again');
  });

  test('two entries whose source had a secret stay two', () => {
    let store = openStore(repo, { env });
    const ids = ['a', 'b'].map(id => store.put(note(id, { source: { plugin: 'p', id: `HERE-${id}` } })).entry.id);
    store = plant(store, 'a', 'b');
    store.scrub({ budgetMs: Infinity });
    const keys = ids.map(id => store.get(id).sync.key);
    assert.equal(new Set(keys).size, 2);
    assert.ok(keys.every(key => /^[0-9a-f]{64}$/.test(key)));
  });

  test('what an older version saves afterwards goes through it too, whatever its date and its id', () => {
    let store = openStore(repo, { env });
    new Store(store.partition, { now: () => Date.now() + 1e10 }).put(note('future'));
    store.scrub();
    const { entry } = store.put(note('b', { body: 'HERE-b' }));
    store = plant(store, 'b');
    assert.equal(store.scrub().cleaned.length, 1);
    // One that it imports, older than all, after the file was written again.
    const old = { ...entry, id: 'km_00000000000000000000000000', source: { plugin: 'p', id: 'old' }, body: SECRET, created_at: '2020-01-01T00:00:00Z', updated_at: '2020-01-01T00:00:00Z' };
    store.compact();
    appendFileSync(store.file, JSON.stringify(old) + '\n');
    assert.deepEqual(openStore(repo, { env }).scrub().cleaned, [old.id]);
    assert.doesNotMatch(disk(openStore(repo, { env })), /Fixture-9182x/);
  });

  test('a field that the filter cannot analyse is not destroyed, and it is said; the others are cleaned', () => {
    let store = openStore(repo, { env });
    const swap = (from, to) => { writeFileSync(store.file, readFileSync(store.file, 'utf8').replace(from, to)); rmSync(store.indexFile, { force: true }); store = openStore(repo, { env }); };
    const { entry } = store.put(note('a', { title: 'Title HERE-a', body: 'a long text STRAY' }));
    store = plant(store, 'a');
    swap('STRAY', 'with a stray </private>');
    assert.deepEqual(store.scrub().unreadable, [entry.id]);
    assert.deepEqual([store.get(entry.id).title, store.get(entry.id).body], ['Title password=[REDACTED]', 'a long text with a stray </private>']);
    store.put(note('a', { body: 'corrected' }));
    store.scrub();
    assert.deepEqual(store.scrubState().unreadable, []);
    // A private key without its end is the clearest secret: it goes, and the text before it stays.
    const key = store.put(note('key', { body: 'before KEY' })).entry;
    swap('KEY', '-----BEGIN RSA PRIVATE KEY----- FixtureKeyBody');
    assert.deepEqual(store.scrub().cleaned, [key.id]);
    assert.equal(store.get(key.id).body, 'before [REDACTED]');
  });

  test('in a session, one text that cannot be analysed does not keep the secrets of the others', () => {
    let store = openStore(repo, { env });
    const { entry } = store.put(note('a', { data: { journal: { decisiones: ['HERE-a', 'STRAY'] } } }));
    store = plant(store, 'a');
    writeFileSync(store.file, readFileSync(store.file, 'utf8').replace('STRAY', 'x </private> y'));
    rmSync(store.indexFile, { force: true });
    store = openStore(repo, { env });
    assert.deepEqual([store.scrub().unreadable, store.get(entry.id).data.journal.decisiones], [[entry.id], ['password=[REDACTED]', 'x </private> y']]);
  });

  test('a rewrite does not make it start again, and an old line with a secret goes', () => {
    let store = openStore(repo, { env });
    const ids = ['a', 'b', 'c'].map(id => store.put(note(id)).entry.id);
    store.scrub();
    store.forget(ids[1]);
    assert.equal(store.scrub(), null, 'nothing was added');
    store.put(note('c', { body: 'HERE-c' }));
    store.compact();
    store = plant(store, 'c');
    assert.deepEqual(store.scrub().cleaned, [ids[2]], 'but what was added before the rewrite is looked at');
    // An older version saves one with a secret and corrects it.
    store.put(note('a', { body: 'HERE-a' }));
    store.put(note('a', { body: 'corrected' }));
    store = plant(store, 'a');
    assert.deepEqual(store.scrub().cleaned, []);
    assert.doesNotMatch(disk(store), /Fixture-9182x/);
  });

  test('with a damaged line it waits a day before it tries again', () => {
    const store = openStore(repo, { env });
    store.put(note('a'));
    appendFileSync(store.file, '{"id":"km_broken", \n');
    assert.equal(store.scrubPending(), true);
    store.scrub();
    assert.equal(store.scrubPending(), false);
    assert.equal(new Store(store.partition, { now: () => Date.now() + 90000000 }).scrubPending(), true);
    writeFileSync(store.file, readFileSync(store.file, 'utf8').replace('{"id":"km_broken", \n', '{"id":"km_cut'));
    const repaired = openStore(repo, { env });
    repaired.scrub();
    assert.equal(repaired.scrubState().damaged, undefined, 'the end of a line that was cut is not a damaged one');
  });

  test('an import and a join say which entries had one', () => {
    const store = openStore(repo, { env }), other = join(home, 'other');
    mkdirSync(join(other, '.git'), { recursive: true });
    const a = store.put(note('a')).entry, b = store.put(note('b')).entry, target = openStore(other, { env });
    target.adopt([{ ...a, body: SECRET }, b], { cleaned: { [b.id]: '2026-12-01T00:00:00Z' } });
    assert.deepEqual([Object.keys(target.scrubState().cleaned).sort(), target.scrubState().cleaned[b.id]], [[a.id, b.id].sort(), '2026-12-01T00:00:00Z']);
  });

  test('a cut mark is not a secret, and a damaged state starts again', () => {
    const store = openStore(repo, { env });
    const { entry } = store.put(note('a', { title: `${'x'.repeat(285)} password=[REDACT`.slice(0, 300) }));
    for (const text of ['{"filters":{"f":1},"cleaned":[]}', '[]', 'null', '{bad', '{"version":"V"}']) {
      writeFileSync(join(store.dir, 'scrub.json'), text);
      assert.deepEqual(store.scrub({ filter: 'f' }).cleaned, [], text);
    }
    assert.equal(store.get(entry.id).version, 1);
  });

  test('what the filter leaves is not changed by the filter', () => {
    const { cases } = JSON.parse(readFileSync(new URL('../vendor/kairos/redaction-cases.json', import.meta.url), 'utf8'));
    const again = cases.filter(item => typeof item.input === 'string' && redact(redact(item.input)) !== redact(item.input)).map(item => item.id);
    assert.deepEqual(again, []);
  });
});
