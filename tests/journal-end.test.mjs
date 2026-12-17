// SessionEnd capture and the journal queue (L2b), adapted from port-journal-spec.md sections 4
// and 5. The queue and the pending files live in the private state directory.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureEnd, eventId, normalizeReason, savePending } from '../lib/journal/end.mjs';
import { capturePrompt } from '../lib/journal/prompt.mjs';
import { journalDirs } from '../lib/journal/paths.mjs';
import * as outbox from '../lib/journal/outbox.mjs';

const BIN = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const saved = { ...process.env };
let home, env, repo, dirs;

// The test process is long past its own start: the budget clock is pinned to 0 unless a test moves it.
const end = (extra = {}, options = {}) => captureEnd({ session_id: 's1', reason: 'exit', cwd: repo, ...extra }, { root: repo, env, elapsed: () => 0, ...options });
const turn = (prompt, sid = 's1') => capturePrompt({ session_id: sid, prompt }, { root: repo, env });
const envelopes = folder => (existsSync(join(dirs.queue, folder)) ? readdirSync(join(dirs.queue, folder)) : []).filter(name => /^[0-9a-f]{16}\.json$/.test(name));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-end-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  dirs = journalDirs(repo, env);
});
after(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE; });

describe('the envelope', () => {
  test('has exactly the fields of the contract and no conversation text', () => {
    turn('Decidimos usar JSONL.');
    const result = end({ transcript_path: '/x/s1.jsonl' }, { runtime: 'claude' });
    assert.equal(result.published, true);
    const envelope = JSON.parse(readFileSync(join(dirs.queue, 'outbox', `${result.event_id}.json`), 'utf8'));
    assert.deepEqual(Object.keys(envelope).sort(), ['captured_at', 'cwd', 'event_id', 'hook_event_name', 'plugin_version', 'reason', 'runtime',
      'schema_version', 'sequence', 'session_id', 'transcript_path'].sort());
    assert.deepEqual([envelope.schema_version, envelope.session_id, envelope.hook_event_name, envelope.reason, envelope.sequence], [1, 's1', 'SessionEnd', 'exit', 1]);
    assert.match(envelope.captured_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(JSON.stringify(envelope).includes('JSONL'), false);
  });

  test('event_id hashes the log content, not the sequence', () => {
    turn('uno');
    const log = readFileSync(join(dirs.prompts, 's1.log'));
    const expected = createHash('sha256').update(`s1|exit|1|${createHash('sha256').update(log).digest('hex')}`).digest('hex').slice(0, 16);
    assert.equal(end().event_id, expected);
    assert.equal(eventId('s1', 'exit', 'h'), createHash('sha256').update('s1|exit|1|h').digest('hex').slice(0, 16));
  });

  test('closing twice without new turns gives one envelope; a new turn gives another', () => {
    turn('uno');
    const first = end(), again = end();
    assert.equal(first.event_id, again.event_id);
    assert.equal(envelopes('outbox').length, 1);
    turn('dos');
    assert.notEqual(end().event_id, first.event_id);
    assert.equal(envelopes('outbox').length, 2);
  });

  test('without any turn there is still an envelope (the session may have changed files)', () => {
    const result = end();
    assert.equal(result.published, true);
    assert.equal(JSON.parse(readFileSync(join(dirs.queue, 'outbox', `${result.event_id}.json`), 'utf8')).sequence, 0);
  });

  test('the reason is normalized', () => {
    assert.equal(normalizeReason('Prompt Input Exit'), 'prompt_input_exit');
    assert.equal(normalizeReason(undefined), 'manual');
    assert.equal(normalizeReason('x'.repeat(60)).length, 40);
    assert.equal(normalizeReason('!!!'), '_');
  });

  for (const [label, extra, setup] of [
    ['a subagent', { agent_id: 'a1' }],
    ['no session_id', { session_id: '' }],
    ['capture off', {}, () => { mkdirSync(join(repo, '.kairos')); writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, capture: 'off' })); }],
  ]) {
    test(`${label} writes nothing`, () => {
      setup?.();
      assert.equal(end(extra), null);
      assert.equal(envelopes('outbox').length, 0);
    });
  }

  test('outside a git repository nothing is written', () => {
    const plain = join(home, 'plain');
    mkdirSync(plain);
    assert.equal(captureEnd({ session_id: 's1' }, { root: plain, env }), null);
  });
});

describe('the write-ahead pending file', () => {
  test('out of the process budget, the envelope stays pending for the next start', () => {
    const result = end({}, { elapsed: () => 10_000 });
    assert.deepEqual([result.published, result.pending], [false, true]);
    assert.ok(existsSync(join(dirs.pending, `${result.event_id}.json`)));
    assert.equal(envelopes('outbox').length, 0);
  });

  test('published, the pending file is removed', () => {
    const result = end();
    assert.equal(existsSync(join(dirs.pending, `${result.event_id}.json`)), false);
  });

  test('a queue that cannot be written keeps the pending file and says so on stderr', () => {
    mkdirSync(dirs.base, { recursive: true });
    writeFileSync(dirs.queue, 'not a folder');
    let err = '';
    const result = end({}, { stderr: { write: text => { err += text; } } });
    assert.deepEqual([result.published, result.pending], [false, true]);
    assert.match(err, /queda pendiente para el próximo arranque/);
  });

  test('an existing pending file counts only if it is the same event and session', () => {
    const envelope = { event_id: 'abcdef0123456789', session_id: 's1' };
    assert.ok(savePending(dirs.pending, envelope));
    assert.ok(savePending(dirs.pending, envelope));
    assert.equal(savePending(dirs.pending, { ...envelope, session_id: 'other' }), null);
    writeFileSync(join(dirs.pending, 'abcdef0123456789.json'), '{trunc');
    assert.equal(savePending(dirs.pending, envelope), null);
  });
});

describe('the queue', () => {
  const put = (key, payload = { session_id: key }) => outbox.write(dirs.queue, key, payload);

  test('write is idempotent across the four folders', () => {
    const path = put('a');
    assert.equal(put('a', { other: true }), path);
    const item = outbox.claim(dirs.queue);
    assert.equal(put('a'), item.path);
    outbox.complete(item, { cierre: 'materializado' });
    assert.equal(put('a'), join(dirs.queue, 'done', 'a.json'));
    assert.throws(() => put('../bad'), TypeError);
  });

  test('claim takes the oldest first and complete writes the manifest', () => {
    put('newer'); put('older');
    const old = new Date(Date.now() - 60000);
    utimesSync(join(dirs.queue, 'outbox', 'older.json'), old, old);
    const item = outbox.claim(dirs.queue);
    assert.equal(item.key, 'older');
    assert.deepEqual(item.payload, { session_id: 'older' });
    outbox.complete(item, { cierre: 'materializado', session_id: 'older' });
    const manifest = JSON.parse(readFileSync(join(dirs.queue, 'done', 'older.json.manifest.json'), 'utf8'));
    assert.equal(manifest.cierre, 'materializado');
    assert.match(manifest.hash, /^[0-9a-f]{64}$/);
    assert.ok(manifest.completado_en);
    assert.deepEqual(outbox.state(dirs.queue), { outbox: 1, processing: 0, done: 1, 'dead-letter': 0, durabilidad: 'ok', permisos: 'ok',
      reclamacion: 'ok', en_backoff: 0, recuperados_claiming: 0 });
  });

  test('a requeued item waits its backoff, and goes to dead-letter after three attempts', () => {
    put('a');
    let item = outbox.claim(dirs.queue);
    assert.equal(outbox.requeueOrDeadLetter(item, 'disco lleno'), 'reencolado');
    assert.equal(outbox.claim(dirs.queue), null);
    assert.equal(outbox.inBackoff(dirs.queue).count, 1);
    assert.equal(outbox.retryNow(dirs.queue), 1);
    item = outbox.claim(dirs.queue);
    assert.equal(outbox.requeueOrDeadLetter(item, 'disco lleno'), 'reencolado');
    outbox.retryNow(dirs.queue);
    item = outbox.claim(dirs.queue);
    assert.equal(outbox.requeueOrDeadLetter(item, 'disco lleno'), 'dead_letter');
    const cause = JSON.parse(readFileSync(join(dirs.queue, 'dead-letter', 'a.json.causa.json'), 'utf8'));
    assert.deepEqual([cause.causa, cause.intentos], ['disco lleno (reintentos agotados)', 3]);
    assert.equal(outbox.retryDeadLetter(dirs.queue), 1);
    assert.equal(outbox.claim(dirs.queue).key, 'a');
  });

  test('an item left in processing longer than its TTL goes back to the outbox', () => {
    put('a');
    outbox.claim(dirs.queue);
    const errors = [];
    assert.equal(outbox.claim(dirs.queue, errors, { now: Date.now() + (outbox.PROCESSING_TTL_S + 5) * 1000 }).key, 'a');
    assert.deepEqual(errors, []);
  });

  test('another process holding the claim lock gets nothing', () => {
    put('a');
    // a lock of a live process on another host name is never reaped
    writeFileSync(join(dirs.queue, '.claim.lock'), JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 't' }));
    assert.equal(outbox.claim(dirs.queue), null);
  });

  test('done/ older than 30 days and orphan temporaries are purged; dead-letter is kept', () => {
    put('a');
    const item = outbox.claim(dirs.queue);
    outbox.complete(item, {}, { now: Date.now() - 31 * 86400000 });
    writeFileSync(join(dirs.queue, 'outbox', '.tmp-old'), '');
    writeFileSync(join(dirs.queue, 'outbox', 'export.tmp-2026.json'), '{}');
    const old = new Date(Date.now() - 3600000);
    utimesSync(join(dirs.queue, 'outbox', '.tmp-old'), old, old);
    outbox.purgeDone(dirs.queue);
    outbox.cleanOrphanTemps(dirs.queue);
    assert.equal(existsSync(join(dirs.queue, 'done', 'a.json')), false);
    assert.equal(existsSync(join(dirs.queue, 'outbox', '.tmp-old')), false);
    assert.ok(existsSync(join(dirs.queue, 'outbox', 'export.tmp-2026.json')));
  });

  test('capturedSessionIds lists the sessions of outbox, processing and done', () => {
    put('a', { session_id: 's-a' }); put('b', { session_id: 's-b' });
    outbox.claim(dirs.queue);
    assert.deepEqual([...outbox.capturedSessionIds(dirs.queue)].sort(), ['s-a', 's-b']);
  });
});

describe('as a hook process', () => {
  const runHook = (event, body) => {
    const child = spawn(process.execPath, [BIN, 'hook', '--runtime', 'claude', '--event', event],
      { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: repo } });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.stdin.end(body);
    return once(child, 'close').then(([code]) => ({ code, out, err }));
  };

  test('SessionEnd publishes an envelope, prints nothing and exits 0', async () => {
    assert.deepEqual(await runHook('SessionEnd', JSON.stringify({ session_id: 's1', reason: 'exit' })), { code: 0, out: '', err: '' });
    // Published, or, when the process ran out of its 350 ms under load, kept as a pending close.
    const pending = existsSync(dirs.pending) ? readdirSync(dirs.pending).filter(name => name.endsWith('.json')).length : 0;
    assert.equal(envelopes('outbox').length + pending, 1);
  });

  test('the session kairos-mem starts for its own AI summary is never captured (CA-79)', async () => {
    const child = spawn(process.execPath, [BIN, 'hook', '--runtime', 'claude', '--event', 'SessionEnd'],
      { cwd: repo, env: { ...process.env, ...env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: repo, KAIROS_MEM_JOURNAL_IA: '0' } });
    child.stdin.end(JSON.stringify({ session_id: 'internal', reason: 'exit' }));
    assert.equal((await once(child, 'close'))[0], 0);
    assert.equal(envelopes('outbox').length, 0);
  });

  test('a payload over the limit is refused with a hint, without an envelope', async () => {
    const result = await runHook('SessionEnd', JSON.stringify({ session_id: 's1', pad: 'x'.repeat(70000) }));
    assert.equal(result.code, 0);
    assert.match(result.err, /payload exceeds capture limit/);
    assert.equal(envelopes('outbox').length, 0);
  });

  test('the capture modules never reach the network, git or other processes', () => {
    for (const file of ['../lib/hook.mjs', '../lib/journal/end.mjs', '../lib/journal/prompt.mjs', '../lib/journal/outbox.mjs', '../lib/journal/paths.mjs']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const forbidden of ['node:child_process', 'node:net', 'node:http', 'node:https', 'fetch(']) assert.equal(source.includes(forbidden), false, `${file}: ${forbidden}`);
    }
  });

  test('the only process a hook starts is kairos-mem sync --background, and it opens no network', () => {
    const source = readFileSync(new URL('../lib/background.mjs', import.meta.url), 'utf8');
    for (const forbidden of ['node:net', 'node:http', 'node:https', 'fetch(']) assert.equal(source.includes(forbidden), false, forbidden);
    assert.equal((source.match(/spawn\(/g) ?? []).length, 1);
    assert.match(source, /\[bin, 'sync', '--background', '--root', settings\.project_root\]/);
  });

  test('no journal module opens the network, not even at SessionStart', () => {
    for (const file of ['context', 'materialize', 'entry', 'enrich', 'select', 'status', 'ai']) {
      const source = readFileSync(new URL(`../lib/journal/${file}.mjs`, import.meta.url), 'utf8');
      for (const forbidden of ['node:net', 'node:http', 'node:https', 'node:dgram', 'fetch(']) assert.equal(source.includes(forbidden), false, `${file}: ${forbidden}`);
    }
  });

  test('B13: UserPromptSubmit runs async in Claude Code', () => {
    const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8')).hooks;
    assert.equal(hooks.UserPromptSubmit[0].hooks[0].async, true);
  });
});
