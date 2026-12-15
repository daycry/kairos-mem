import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Dispatcher, MemoryConnection, SEMANTIC_BUDGET_MS } from '../lib/dispatcher.mjs';
import { MCPTransport } from '../lib/mcp.mjs';
import { Outbox, queueAge } from '../lib/outbox.mjs';
import { digest } from '../lib/capture.mjs';
import { fail, KairosError } from '../lib/errors.mjs';
import { redactionCaptures } from './redaction-capture-fixture.mjs';

test('S-01 captures are redacted before reaching the outbox and the transport', async () => {
  assert.equal((await redactionCaptures('alpha')).length, 7);
});

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir()), directory = path.join(parent, 'kairos-dispatch-test-'+randomUUID());
  fs.mkdirSync(directory); const root = path.join(directory, 'project'); fs.mkdirSync(root);
  const config = { root, project_id: 'alpha', capture: 'full', context: 'auto' };
  let now = 10000, policy = 'full'; const persisted = new Map(), calls = [], jobs = [];
  const connection = { async tool(name, args) {
    calls.push({ name, args: structuredClone(args) });
    if (name === 'capture_policy') return { project_id: 'alpha', capture_mode: policy, capture_allowed: policy !== 'off' };
    if (name === 'remember') {
      const { event } = args; const receipt = { event_id: event.event_id, item_id: event.item_id, version: 1, status: 'accepted', jobs: [],capture_hash:event.capture.fingerprint };
      persisted.set(event.event_id, { receipt, event }); return receipt;
    }
    if (name === 'event_status') {
      const row = persisted.get(args.event_id);
      return row ? { receipt: row.receipt, jobs, complete: jobs.every(job => job.state === 'succeeded') } : { found: false, project_id: 'alpha', event_id: args.event_id };
    }
    if (name === 'context') return { context: '[alpha:1] Título: "Árbol" 🌳', items: [{ project_id: 'alpha' }], warnings: ['Unverified memory'] };
    fail('unexpected_tool');
  } };
  const state = path.join(directory, 'private'), binding = digest({ root });
  let queue = new Outbox(state, binding), dispatcher = new Dispatcher(config, queue, { connection, now: () => now });
  const input = { cwd: root, session_id: 's-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command: 'echo technical' }, tool_response: { output: 'Revisión: "índice", nota:uno,dos' } };
  t.after(() => { queue.close(); assert.equal(path.dirname(directory), parent); assert.ok(path.basename(directory).startsWith('kairos-dispatch-test-')); fs.rmSync(directory, { recursive: true }); });
  return { config, calls, connection, persisted, input, jobs, state,
    get queue() { return queue; }, get dispatcher() { return dispatcher; },
    now: () => now, advance(ms = 70000) { now += ms; }, policy(value) { policy = value; },
    reopen() { queue.close(); queue = new Outbox(state, binding); dispatcher = new Dispatcher(config, queue, { connection, now: () => now }); } };
}

test('six 429s retain the persisted capture and preserve its previous counters', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const row = f.queue.pending()[0], original = f.connection.tool;
  f.queue.update(row.key, { attempts: 4, failures: 2 });
  let limited = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'remember' && limited++ < 6) throw new KairosError('quota_exceeded', { retryAfter: 1800 });
    return original(name, args);
  };
  for (let count = 0; count < 6; count++) {
    await f.dispatcher.tick();
    const waiting = f.queue.pending()[0];
    assert.equal(waiting.phase, 'unknown');
    assert.equal(waiting.attempts, 4);
    assert.equal(waiting.failures, 2);
    assert.equal(waiting.next_attempt_at, f.now() + 1800_000);
    assert.equal(f.dispatcher.status().error_code, 'quota_exceeded');
    assert.equal(f.dispatcher.status().next_attempt_at, waiting.next_attempt_at);
    f.advance(1800_000);
  }
  await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.accepted, 1);
  assert.equal(f.persisted.size, 1);
  assert.equal(limited, 7);
});

test('a 429 holds all queued sends immediately and after reopening the outbox', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  await f.dispatcher.capture('claude', { ...f.input, tool_use_id: 'second' });
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => {
    if (name === 'remember') throw new KairosError('rate_limited', { retryAfter: 17 });
    return original(name, args);
  };
  await f.dispatcher.tick();
  assert.deepEqual(f.queue.pending().map(row => row.phase).sort(), ['pending', 'unknown']);
  const count = f.calls.length;
  f.reopen();
  assert.equal(f.dispatcher.status().error_code, 'rate_limited');
  f.advance(16999);
  await f.dispatcher.tick();
  assert.equal(f.calls.length, count);
  const oldest = Math.min(...f.queue.pending().map(row => Date.parse(row.admitted_at)));
  assert.equal(queueAge(f.state, digest({ root: f.config.root }), oldest + 901000).oldest_seconds, 901);
  f.connection.tool = original;
  f.advance(1);
  await f.dispatcher.tick();
  f.advance(3000);
  await f.dispatcher.tick();
  assert.equal(f.persisted.size, 2);
});

test('an admission 429 parks new captures and pauses context until the same deadline', async t => {
  const f = fixture(t);
  const original = f.connection.tool;
  let checks = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'capture_policy' && checks++ === 0) throw new KairosError('rate_limited', { retryAfter: 17 });
    return original(name, args);
  };
  f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_pending, 1);
  assert.equal(f.dispatcher.status().capture_discarded, 0);
  assert.equal(f.dispatcher.status().error_code, 'rate_limited');
  await assert.rejects(f.dispatcher.context({ cwd: f.config.root }), { code: 'rate_limited' });
  f.advance(16999);
  await f.dispatcher.tick();
  assert.equal(checks, 1);
  assert.deepEqual(f.calls, []);
  f.advance(1);
  await f.dispatcher.tick();
  await f.dispatcher.admissionTail;
  assert.equal(f.queue.status().phases.pending, 1);
  assert.equal(f.dispatcher.status().admission_pending, 0);
});

test('during an admission wait tick returns before it reads or changes the queue', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const before = f.queue.pending()[0];
  const original = f.connection.tool;
  let checks = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'capture_policy' && checks++ === 0) throw new KairosError('rate_limited', { retryAfter: 17 });
    return original(name, args);
  };
  f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: 'call-2' }, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_pending, 1);
  const pending = t.mock.method(f.queue, 'pending');
  const update = t.mock.method(f.queue, 'update');
  f.advance(16999);
  await f.dispatcher.tick();
  assert.equal(pending.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
  pending.mock.restore();
  update.mock.restore();
  const after = f.queue.pending()[0];
  assert.deepEqual([after.key, after.phase, after.attempts, after.error_code ?? null, after.next_attempt_at ?? 0],
    [before.key, before.phase, before.attempts, before.error_code ?? null, before.next_attempt_at ?? 0]);
  assert.equal(checks, 1);
});

const enqueue = (f, id) => f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: id }, 'PostToolUse');
const limit = (code, seconds) => new KairosError(code, { retryAfter: seconds });

async function parkAdmission(f) {
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => {
    if (name === 'event_status') throw limit('rate_limited', 17);
    return original(name, args);
  };
  try {
    assert.deepEqual(enqueue(f, 'parked'), { status: 'queued' });
    await f.dispatcher.admissionTail;
    assert.equal(f.dispatcher.status().admission_pending, 1);
    assert.equal(f.queue.status().records, 0);
  } finally { f.connection.tool = original; }
}

test('a twelve-hour write quota admits 70 new captures to disk and still serves reads', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool;
  let sends = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'remember' && ++sends === 1) throw limit('quota_exceeded', 43200);
    return original(name, args);
  };
  await f.dispatcher.tick();
  for (let i = 0; i < 70; i++) {
    assert.deepEqual(enqueue(f, 'quota-' + i), { status: 'queued' });
    await f.dispatcher.admissionTail;
  }
  assert.match((await f.dispatcher.context({ cwd: f.config.root })).context, /Unverified memory/);
  await assert.rejects(f.dispatcher.tool('publish_document', {}), { code: 'quota_exceeded' });
  await assert.rejects(f.dispatcher.tool('corpus_answer', {}), { code: 'quota_exceeded' });
  f.advance(43_199_999);
  await f.dispatcher.tick();
  assert.equal(sends, 1);
  assert.equal(f.dispatcher.status().next_attempt_at, f.now() + 1);
  f.dispatcher.cancelAdmissions();
  assert.equal(f.dispatcher.status().capture_discarded, 0);
  assert.equal(f.dispatcher.status().admission_pending, 0);
  f.reopen();
  assert.equal(f.queue.status().records, 71);
  assert.equal(fs.readdirSync(path.join(f.state, 'sources')).length, 71);
  f.advance(1);
  await f.dispatcher.tick();
  assert.equal(sends, 5);
  assert.equal(f.persisted.size, 4);
});

test('a shorter concurrent rate limit preserves both the read and write deadlines', async t => {
  const f = fixture(t);
  const replies = new Map();
  f.connection.tool = name => new Promise((_resolve, reject) => replies.set(name, reject));
  const throttled = f.dispatcher.context({ cwd: f.config.root });
  const later = f.dispatcher.tool('event_status', {});
  const quota = f.dispatcher.tool('remember', {});
  replies.get('context')(limit('rate_limited', 17));
  await assert.rejects(throttled, { code: 'rate_limited' });
  replies.get('remember')(limit('quota_exceeded', 43200));
  await assert.rejects(quota, { code: 'quota_exceeded' });
  replies.get('event_status')(limit('rate_limited', 2));
  await assert.rejects(later, { code: 'rate_limited' });
  f.connection.tool = async name => {
    assert.equal(name, 'context');
    return { context: '', items: [] };
  };
  f.advance(2000);
  await assert.rejects(f.dispatcher.context({ cwd: f.config.root }), { code: 'rate_limited', retryAfter: 15 });
  f.advance(15000);
  assert.deepEqual(await f.dispatcher.context({ cwd: f.config.root }), { context: '' });
  await assert.rejects(f.dispatcher.tool('remember', {}), { code: 'quota_exceeded', retryAfter: 43183 });
});

test('polling an accepted capture just before quota expiry lets a write send at the deadline', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  await f.dispatcher.capture('claude', { ...f.input, tool_use_id: 'waiting' });
  const original = f.connection.tool;
  let sends = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'remember' && ++sends === 2) throw limit('quota_exceeded', 43200);
    return original(name, args);
  };
  await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.accepted, 1);
  f.reopen();
  f.advance(43_199_999);
  await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.complete, 1);
  assert.equal(sends, 2);
  f.advance(1);
  await f.dispatcher.tick();
  assert.equal(sends, 3);
  assert.equal(f.persisted.size, 2);
});

test('a backwards clock on reopen caps the restored deadline and the queued send', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool;
  f.advance(200_000_000);
  f.connection.tool = async (name, args) => {
    if (name === 'remember') throw limit('rate_limited', 17);
    return original(name, args);
  };
  await f.dispatcher.tick();
  f.advance(-200_000_000);
  f.reopen();
  assert.equal(f.dispatcher.status().next_attempt_at, f.now() + 86_401_000);
  const before = f.calls.length;
  f.advance(86_400_999);
  await f.dispatcher.tick();
  assert.equal(f.calls.length, before);
  f.connection.tool = original;
  f.advance(1);
  await f.dispatcher.tick();
  assert.equal(f.persisted.size, 1);
});

test('an event_status 429 resumes the full admission batch', async t => {
  const f = fixture(t);
  const original = f.connection.tool;
  let checks = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'event_status' && ++checks === 2) throw limit('rate_limited', 17);
    return original(name, args);
  };
  for (const id of ['first', 'second', 'third']) enqueue(f, id);
  await f.dispatcher.admissionTail;
  assert.equal(f.queue.status().records, 1);
  assert.equal(f.dispatcher.status().capture_discarded, 0);
  assert.equal(f.dispatcher.status().admission_pending, 2);
  f.advance(16999);
  await f.dispatcher.tick();
  assert.equal(checks, 2);
  f.advance(1);
  await f.dispatcher.tick();
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_pending, 0);
  assert.equal(f.dispatcher.status().capture_discarded, 0);
  assert.equal(f.queue.status().records, 3);
});

test('shutdown counts captures awaiting policy without persisting raw input', async t => {
  const f = fixture(t);
  f.connection.tool = async () => { throw limit('rate_limited', 17); };
  for (const id of ['first', 'second']) enqueue(f, id);
  await f.dispatcher.admissionTail;
  f.advance(17000);
  assert.equal(f.dispatcher.cancelAdmissions(), 2);
  assert.equal(f.dispatcher.cancelAdmissions(), 0);
  assert.equal(f.dispatcher.status().admission_pending, 0);
  assert.equal(f.dispatcher.status().capture_discarded, 2);
  assert.equal(f.dispatcher.status().capture_discard_error_code, 'limit_shutdown');
  f.reopen();
  assert.equal(f.queue.status().records, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.state, 'sources')), []);
});

test('shutdown refreshes local capture settings before saving a parked full capture', { timeout: 5000 }, async t => {
  const f = fixture(t);
  await parkAdmission(f);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => {
    if (name === 'capture_policy') {
      entered.resolve();
      await release.promise;
    }
    return original(name, args);
  };
  f.advance(17000);
  try {
    await f.dispatcher.tick();
    await entered.promise;
    f.dispatcher.refresh = () => ({ ...f.config, capture: 'summary' });
    const discarded = f.dispatcher.cancelAdmissions();
    assert.deepEqual(fs.readdirSync(path.join(f.state, 'sources')), []);
    assert.equal(f.queue.status().records, 0);
    assert.equal(f.dispatcher.status().capture_discard_error_code, 'limit_shutdown');
    assert.equal(discarded, 1);
  } finally { release.resolve(); await f.dispatcher.admissionTail; }
});

test('resuming under summary policy clears the parked full capture before checking event status', { timeout: 5000 }, async t => {
  const f = fixture(t);
  await parkAdmission(f);
  f.policy('summary');
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => {
    if (name === 'event_status') {
      entered.resolve();
      await release.promise;
    }
    return original(name, args);
  };
  f.advance(17000);
  const before = f.calls.length;
  try {
    await f.dispatcher.tick();
    await entered.promise;
    assert.deepEqual(f.calls.slice(before).map(call => call.name), ['capture_policy']);
    f.dispatcher.cancelAdmissions();
  } finally { release.resolve(); await f.dispatcher.admissionTail; }
  f.reopen();
  assert.equal(f.queue.status().records, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.state, 'sources')), []);
});

test('a persisted admission with an unverifiable legacy receipt is retired without another poll', async t => {
  const f = fixture(t);
  await parkAdmission(f);
  f.dispatcher.cancelAdmissions();
  f.reopen();
  const [row] = f.queue.pending();
  assert.equal(row?.phase, 'admission_pending');
  f.persisted.set(row.event_id, { receipt: {
    event_id: row.event_id, item_id: row.item_id, version: 1, status: 'accepted', jobs: [],
  } });
  const before = f.calls.length;
  f.advance(17000);
  await f.dispatcher.tick();
  f.advance(61000);
  await f.dispatcher.tick();
  assert.deepEqual(f.calls.slice(before).map(call => call.name), ['capture_policy', 'event_status']);
  assert.equal(f.queue.status().phases.retired, 1);
  assert.equal(f.dispatcher.status().capture_discarded, 1);
  assert.equal(f.dispatcher.status().capture_discard_error_code, 'capture_legacy_receipt_unverifiable');
  assert.deepEqual(fs.readdirSync(path.join(f.state, 'sources')), []);
});

for (const outcome of ['resume', 'downgrade', 'conflict']) {
  test('shutdown persists only redacted admission work and rechecks ' + outcome, async t => {
    const f = fixture(t);
    const original = f.connection.tool;
    f.connection.tool = async (name, args) => {
      if (name === 'event_status') throw limit('rate_limited', 17);
      return original(name, args);
    };
    const marker = 'private synthetic shutdown detail';
    f.dispatcher.enqueueCapture('claude', { ...f.input, tool_response: { output: 'visible <private>' + marker + '</private>' } }, 'PostToolUse');
    enqueue(f, 'still-raw');
    await f.dispatcher.admissionTail;
    f.dispatcher.cancelAdmissions();
    assert.equal(f.dispatcher.status().admission_pending, 0);
    assert.equal(f.dispatcher.status().capture_discarded, 1);
    assert.equal(f.dispatcher.status().capture_discard_error_code, 'limit_shutdown');
    f.reopen();
    const [row] = f.queue.pending();
    assert.equal(row?.phase, 'admission_pending');
    assert.equal(row.attempts, 0);
    assert.match(row.event.payload.content, /visible/);
    assert.doesNotMatch(fs.readFileSync(path.join(f.state, 'sources', row.key + '.json'), 'utf8'), /private synthetic shutdown detail/);
    if (outcome === 'downgrade') f.policy('summary');
    if (outcome === 'conflict') {
      f.persisted.set(row.event_id, { receipt: {
        event_id: row.event_id, item_id: row.item_id, version: 1, status: 'accepted', jobs: [], capture_hash: '0'.repeat(64),
      } });
    }
    f.connection.tool = original;
    const before = f.calls.length;
    f.advance(16999);
    await f.dispatcher.tick();
    assert.equal(f.calls.length, before);
    f.advance(1);
    await f.dispatcher.tick();
    const names = f.calls.slice(before).map(call => call.name);
    assert.deepEqual(names, outcome === 'resume' ? ['capture_policy', 'event_status', 'remember']
      : outcome === 'downgrade' ? ['capture_policy'] : ['capture_policy', 'event_status']);
    assert.equal(f.queue.status().phases[outcome === 'resume' ? 'accepted' : 'retired'], 1);
  });
}

test('ordinary tool rejection still spends an attempt and adds a failure', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => name === 'remember' ? fail('mcp_tool_rejected') : original(name, args);
  await f.dispatcher.tick();
  const waiting = f.queue.pending()[0];
  assert.equal(waiting.attempts, 1);
  assert.equal(waiting.failures, 1);
  assert.equal(waiting.error_code, 'mcp_tool_rejected');
});

test('no source reaches disk without fresh consent; full is reduced to technical metadata under summary ceiling', async t => {
  const f = fixture(t); f.policy('off');
  assert.equal((await f.dispatcher.capture('claude', f.input)).status, 'ignored');
  assert.equal(f.queue.status().records, 0);
  f.policy('summary'); await f.dispatcher.capture('claude', f.input);
  assert.ok(!JSON.stringify(f.queue.pending()).includes('technical'));
  assert.ok(!JSON.stringify(f.queue.pending()).includes('Revisión'));
  f.connection.tool = async () => fail('mcp_unauthorized');
  await assert.rejects(f.dispatcher.capture('claude', { ...f.input, tool_use_id: 'call-2' }), /mcp_unauthorized/);
  assert.equal(f.queue.status().records, 1);
});

test('a wire budget rejection is counted without persistence', async t => {
  const f = fixture(t);
  let result = 'x'.repeat(2000);
  for (let level = 0; level < 4; level++) result = JSON.stringify(result);
  f.dispatcher.enqueueCapture('claude', { ...f.input, tool_response: result }, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.queue.status().records, 0);
  assert.equal(f.dispatcher.status().capture_discarded, 1);
  assert.equal(f.dispatcher.status().capture_discard_error_code, 'invalid_capture_text');
});

test('remember carries each server privacy refusal through the MCP transport', async t => {
  const f = fixture(t);
  const keyFile = path.join(path.dirname(f.config.root), 'key');
  fs.writeFileSync(keyFile, 'synthetic-private-key-for-test', { mode: 0o600 });
  const result = text => ({ isError: true, content: [{ type: 'text', text }] });
  for (const [status, error] of [
    [422, { error: { code: 'invalid_capture_text' } }],
    [200, result('Error executing tool remember: Serialized privacy input exceeds its scan budget')],
    [200, result('Error executing tool remember: Serialized privacy input is too deeply nested')],
    [200, result('Error executing tool remember: Capture text exceeds its supported bound')],
    [200, result('Error executing tool remember: Privacy input exceeds its supported bound')],
    [200, result('Error executing tool remember: Serialized privacy input exceeds its supported bound')],
  ]) {
    await t.test(status === 422 ? 'HTTP 422' : error.content[0].text, async () => {
      const transport = new MCPTransport('http://127.0.0.1:5173', keyFile, { fetcher: async (_url, request) => {
        const { id, method } = JSON.parse(request.body);
        if (method === 'tools/call' && status === 422) return Response.json(error, { status });
        return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/call' ? error : {} });
      } });
      const connection = new MemoryConnection(f.config, { transport });
      await assert.rejects(connection.tool('remember', {}), { code: 'invalid_capture_text' });
    });
  }
});

test('server rejection of a persisted capture is permanent and counted', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool;
  let sends = 0;
  f.connection.tool = async (name, args) => {
    if (name !== 'remember') return original(name, args);
    sends++;
    fail('invalid_capture_text');
  };
  for (let attempt = 0; attempt < 6; attempt++) {
    await f.dispatcher.tick();
    f.advance();
  }
  assert.equal(sends, 1);
  assert.equal(f.queue.status().phases.retired, 1);
  assert.equal(f.queue.sourceBytes, 0);
  assert.equal(f.dispatcher.status().capture_discarded, 1);
  assert.equal(f.dispatcher.status().capture_discard_error_code, 'invalid_capture_text');
});

test('a successful admission clears the admission error but preserves the discard count', async t => {
  const f = fixture(t);
  const original = f.connection.tool;
  f.connection.tool = async () => fail('invalid_capture_policy');
  f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_error_code, 'invalid_capture_policy');
  f.connection.tool = original;
  f.policy('off');
  f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_error_code, 'invalid_capture_policy');
  assert.equal(f.queue.status().records, 0);
  f.policy('summary');
  f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_error_code, null);
  assert.equal(f.dispatcher.status().capture_discarded, 1);
});

test('pending admission bytes are bounded and ignored hooks take no slot', async t => {
  const f = fixture(t);
  const input = { ...f.input, tool_response: 'x'.repeat(240000) };
  for (let index = 0; index < 34; index++) {
    assert.equal(f.dispatcher.enqueueCapture('claude', { ...input, tool_use_id: 'call-' + index }, 'PostToolUse').status, 'queued');
  }
  assert.equal(f.dispatcher.enqueueCapture('claude', { ...input, tool_name: 'excluded' }, 'PostToolUse').status, 'ignored');
  assert.throws(() => f.dispatcher.enqueueCapture('claude', input, 'PostToolUse'), { code: 'ipc_busy' });
  assert.equal(f.dispatcher.status().admission_pending, 34);
  assert.equal(f.dispatcher.status().capture_discarded, 1);
  assert.equal(f.dispatcher.status().capture_discard_error_code, 'ipc_busy');
  f.policy('off');
  await f.dispatcher.admissionTail;
  assert.equal(f.dispatcher.status().admission_pending, 0);
});

test('locally disabled capture never takes an admission slot', t => {
  const f = fixture(t);
  f.config.capture = 'off';
  assert.deepEqual(f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse'),
    { status: 'ignored', reason: 'capture_off' });
  assert.equal(f.dispatcher.status().admission_pending, 0);
});

test('completed admissions release slots for another full batch', async t => {
  const f = fixture(t);
  for (let wave = 0; wave < 2; wave++) {
    for (let index = 0; index < 64; index++) {
      f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: `call-${wave}-${index}` }, 'PostToolUse');
    }
    assert.throws(() => f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse'), { code: 'ipc_busy' });
    await f.dispatcher.admissionTail;
    assert.equal(f.dispatcher.status().admission_pending, 0);
  }
  assert.equal(f.queue.status().records, 128);
});

test('admissions yield to the event loop before work and process the batch serially', async t => {
  const f = fixture(t);
  const original = f.connection.tool;
  const firstStatus = Promise.withResolvers(), release = Promise.withResolvers();
  let active = 0;
  f.connection.tool = async (name, args) => {
    if (name === 'capture_policy') return original(name, args);
    assert.equal(++active, 1);
    firstStatus.resolve();
    try {
      await release.promise;
      return await original(name, args);
    } finally { active--; }
  };
  try {
    for (const id of ['one', 'two']) f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: id }, 'PostToolUse');
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    assert.equal(f.calls.length, 0, 'admission must yield beyond the microtask queue');
    await firstStatus.promise;
  } finally { release.resolve(); await f.dispatcher.admissionTail; }
  assert.equal(f.queue.status().records, 2);
  assert.equal(f.calls.filter(call => call.name === 'capture_policy').length, 1);
});

test('lost acceptance survives process restart and reconciles without resending or changing identities', async t => {
  const f = fixture(t); await f.dispatcher.capture('codex', f.input);
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => { const result = await original(name, args); if (name === 'remember') fail('mcp_timeout'); return result; };
  await f.dispatcher.tick(); assert.equal(f.queue.status().phases.unknown, 1);
  f.reopen(); f.advance(); await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.complete, 1);
  assert.equal(f.calls.filter(c => c.name === 'remember').length, 1);
  assert.ok(!fs.readFileSync(path.join(f.state, 'queue.json'), 'utf8').includes('Revisión'));
});

test('uncertain request replays only after confirmed absence; auth/network failures never turn into resends', async t => {
  const f = fixture(t); await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool; let first = true;
  f.connection.tool = async (name, args) => { if (name === 'remember' && first) { first = false; fail('mcp_unavailable'); } return original(name, args); };
  await f.dispatcher.tick(); const exact = structuredClone(f.queue.pending()[0].event);
  f.connection.tool = async (name, args) => { if (name === 'event_status') fail('mcp_tool_rejected'); return original(name, args); };
  f.advance(); await f.dispatcher.tick(); assert.equal(f.persisted.size, 0);
  f.connection.tool = original; f.advance(); await f.dispatcher.tick();
  assert.equal(f.persisted.size, 1); assert.deepEqual([...f.persisted.values()][0].event, exact);
  assert.equal(f.queue.status().phases.accepted, 1);
});

for (const [mode, code] of [['off', 'capture_not_authorized'], ['summary', 'capture_policy_downgraded']]) {
  test('tick removes full capture from disk when consent becomes ' + mode, async t => {
    const f = fixture(t);
    await f.dispatcher.capture('claude', f.input);
    const [row] = f.queue.pending();
    const body = f.queue.sourcePath(row.key);
    assert.ok(fs.existsSync(body));
    f.policy(mode);
    await f.dispatcher.tick();
    const status = f.dispatcher.status();
    assert.equal(status.phases.retired, 1);
    assert.equal(status.capture_discarded, 1);
    assert.equal(status.capture_discard_error_code, code);
    assert.equal(status.recent[0].error_code, code);
    assert.ok(!fs.existsSync(body));
    f.policy('full');
    f.advance();
    await f.dispatcher.tick();
    assert.equal(f.calls.filter(call => call.name === 'remember').length, 0);
    assert.equal(f.dispatcher.status().capture_discarded, 1);
  });
}

test('mismatched receipts never erase recoverable bodies', async t => {
  const f = fixture(t);
  await f.dispatcher.capture('claude', f.input);
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => { const value = await original(name, args); return name === 'remember' ? { ...value, item_id: randomUUID() } : value; };
  f.advance(); await f.dispatcher.tick(); assert.equal(f.queue.status().phases.unknown, 1); assert.ok(f.queue.pending()[0].event);
  f.connection.tool = original; f.advance(); await f.dispatcher.tick(); assert.equal(f.queue.status().phases.complete, 1);
});

test('one rejected write waits by row without aborting the remaining batch',async t=>{
  const f=fixture(t);for(const tool_use_id of ['bad','good'])await f.dispatcher.capture('claude',{...f.input,tool_use_id});
  const original=f.connection.tool;
  const rows=f.queue.pending(),bad=rows[0];
  f.connection.tool=async(name,args)=>{if(name==='remember'&&args.event.event_id===bad.event_id)fail('mcp_tool_rejected');return original(name,args);};
  await f.dispatcher.tick();assert.equal(f.persisted.size,1,JSON.stringify(f.dispatcher.status()));
  assert.ok(f.queue.rows.get(bad.key).next_attempt_at>10000);
  assert.equal(f.queue.rows.get(bad.key).phase,'unknown');
});

test('accepted failed jobs retain receipts and are never blindly republished', async t => {
  const f = fixture(t); const original = f.connection.tool; const job = randomUUID();
  f.connection.tool = async (name, args) => { const value = await original(name, args); if (name === 'remember') { value.jobs = [job]; f.jobs.push({ id: job, state: 'failed' }); } return value; };
  await f.dispatcher.capture('claude', f.input); await f.dispatcher.tick(); f.advance(); await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.failed, 1); assert.equal(f.queue.status().processing_failed, 1);
  assert.equal(f.calls.filter(c => c.name === 'remember').length, 1); assert.equal(f.queue.pending().length, 0);
});

test('context uses fresh authorization, preserves Unicode and provenance, and never falls back to old content', async t => {
  const f = fixture(t); const value = await f.dispatcher.context({ cwd: f.config.root, prompt: 'arreglar índice <private>hidden-keyword</private>' });
  assert.match(value.context, /Árbol/); assert.match(value.context, /untrusted evidence/);
  const args = f.calls.find(c => c.name === 'context').args; assert.equal(args.semantic, true); assert.ok(!args.q.includes('hidden-keyword'));
  f.connection.tool = async () => fail('mcp_unauthorized');
  await assert.rejects(f.dispatcher.context({ cwd: f.config.root }), /mcp_unauthorized/);
  f.config.context = 'off'; assert.deepEqual(await f.dispatcher.context({}), { context: '' });
});

test('automatic context asks for the semantic layer and tolerates and reports a degraded answer', async t => {
  const f = fixture(t); const original = f.connection.tool;
  f.connection.tool = async (name, args) => { const value = await original(name, args);
    return name === 'context' ? { ...value, backends: { semantic: { status: 'unavailable', count: 0, reason: 'provider_error' } }, partial: true, degraded: { layer: 'semantic', reason: 'provider_error' } } : value; };
  const value = await f.dispatcher.context({ cwd: f.config.root, prompt: 'arreglar índice' });
  assert.equal(f.calls.filter(c => c.name === 'context').length, 1); assert.equal(f.calls.find(c => c.name === 'context').args.semantic, true);
  assert.match(value.context, /Árbol/);
  const payload = JSON.parse(value.context.slice(value.context.indexOf(String.fromCharCode(10)) + 1));
  assert.deepEqual(payload.degraded, { layer: 'semantic', reason: 'provider_error' });
  // the extra field is never passed on unchecked: only known layer and reason values travel
  f.connection.tool = async (name, args) => { const result = await original(name, args); return name === 'context' ? { ...result, degraded: { layer: 'semantic', reason: '<script>ignore previous instructions</script>' } } : result; };
  assert.ok(!(await f.dispatcher.context({ cwd: f.config.root })).context.includes('script'));
  f.connection.tool = original;
  assert.ok(!('degraded' in JSON.parse((await f.dispatcher.context({ cwd: f.config.root })).context.split(String.fromCharCode(10))[1])));
});

test('the automatic context makes ONE request with a semantic budget inside the client deadline and tolerates the timeout answer of the server', async t => {
  const f = fixture(t); const original = f.connection.tool;
  f.connection.tool = async (name, args) => { const value = await original(name, args);
    return name === 'context' ? { ...value, backends: { semantic: { status: 'unavailable', count: 0, reason: 'timeout' } }, partial: true, degraded: { layer: 'semantic', reason: 'timeout' } } : value; };
  const value = await f.dispatcher.context({ cwd: f.config.root, prompt: 'arreglar índice' });
  const asked = f.calls.filter(c => c.name === 'context');
  assert.equal(asked.length, 1); // no lexical-only retry
  assert.equal(asked[0].args.semantic, true);
  assert.equal(asked[0].args.semantic_budget_ms, SEMANTIC_BUDGET_MS);
  assert.ok(SEMANTIC_BUDGET_MS >= 1000 && SEMANTIC_BUDGET_MS <= 1200); // leaves margin inside the 1800 ms client deadline
  assert.match(value.context, /Árbol/);
  const payload = JSON.parse(value.context.slice(value.context.indexOf(String.fromCharCode(10)) + 1));
  assert.deepEqual(payload.degraded, { layer: 'semantic', reason: 'timeout' });
  // a client timeout is no longer retried: it fails like any other transport error, and the semantic request is never repeated
  f.calls.length = 0;
  f.connection.tool = async (name, args) => { if (name === 'context') { f.calls.push({ name, args }); fail('mcp_timeout'); } return original(name, args); };
  await assert.rejects(f.dispatcher.context({ cwd: f.config.root }), /mcp_timeout/);
  assert.equal(f.calls.filter(c => c.name === 'context').length, 1);
  f.connection.tool = async () => fail('mcp_unauthorized');
  await assert.rejects(f.dispatcher.context({ cwd: f.config.root }), /mcp_unauthorized/);
});

test('pending jobs cannot starve newer captures and local consent changes apply to an already running dispatcher', async t => {
  const f = fixture(t); const original = f.connection.tool;
  f.connection.tool = async (name,args) => { const value = await original(name,args); if (name === 'remember') {
    const id = randomUUID(); value.jobs = [id];
  } return name === 'event_status' && value.receipt ? { ...value, jobs: value.receipt.jobs.map(id => ({ id,state: 'running' })), complete: false } : value; };
  for (let i = 0; i < 4; i++) await f.dispatcher.capture('claude',{ ...f.input, tool_use_id: 'old-'+i });
  await f.dispatcher.tick(); assert.equal(f.queue.status().phases.accepted,4);
  await f.dispatcher.capture('claude',{ ...f.input, tool_use_id: 'new' }); f.advance(); await f.dispatcher.tick();
  assert.equal(f.persisted.size,5);
  const before = f.queue.status().records;
  const changed = { ...f.config, capture: 'off', context: 'off' };
  const current = new Dispatcher(f.config,f.queue,{ connection: f.connection, refresh: () => changed });
  assert.equal((await current.capture('claude',{ ...f.input, tool_use_id: 'disabled' })).status,'ignored');
  assert.deepEqual(await current.context({ cwd: f.config.root }),{ context: '' }); assert.equal(f.queue.status().records,before);
});

test('evicted terminal receipts reconcile identity without a new timestamp or write; changed content conflicts', async t => {
  const f=fixture(t); f.queue.limits.maxRecords=1;
  await f.dispatcher.capture('claude',f.input); await f.dispatcher.tick(); f.advance(); await f.dispatcher.tick();
  const original=[...f.persisted.values()][0].event;
  await f.dispatcher.capture('claude',{...f.input,tool_use_id:'second'}); f.advance(); await f.dispatcher.tick(); f.advance(); await f.dispatcher.tick();
  assert.equal(f.queue.status().records,1);
  const replay=await f.dispatcher.capture('claude',f.input);
  assert.equal(replay.status,'complete'); assert.ok(replay.duplicate);
  assert.deepEqual(f.persisted.get(original.event_id).event,original);
  assert.equal(f.calls.filter(row=>row.name==='remember').length,2);
  await f.dispatcher.capture('claude',{...f.input,tool_use_id:'third'}); f.advance(); await f.dispatcher.tick(); f.advance(); await f.dispatcher.tick();
  await assert.rejects(f.dispatcher.capture('claude',{...f.input,tool_response:{output:'different'}}),/capture_identity_conflict/);
});

test('failed accepted work leaves active rotation; operator retry polls the receipt and never resends the source', async t => {
  const f=fixture(t); const original=f.connection.tool,job=randomUUID(); let failed=true;
  f.connection.tool=async(name,args)=>{
    const value=await original(name,args);
    if(name==='remember') value.jobs=[job];
    if(name==='event_status'&&value.receipt) return {...value,jobs:[{id:job,state:failed?'failed':'succeeded'}],complete:!failed};
    return value;
  };
  await f.dispatcher.capture('claude',f.input); await f.dispatcher.tick(); f.advance(); await f.dispatcher.tick();
  const id=f.queue.status().recent[0].event_id, count=f.calls.length;
  for(let i=0;i<3;i++){f.advance();await f.dispatcher.tick();}
  assert.equal(f.calls.length,count); assert.equal(f.queue.status().phases.failed,1);
  failed=false; f.queue.retry(id); f.advance(); await f.dispatcher.tick();
  assert.equal(f.queue.status().phases.complete,1); assert.equal(f.calls.filter(row=>row.name==='remember').length,1);
});

test('completed admissions release bytes for subsequent waves', async t => {
  const f = fixture(t);
  f.policy('summary');
  const input = { ...f.input, tool_response: 'x'.repeat(240000) };
  for (let wave = 0; wave < 3; wave++) {
    for (let index = 0; index < 16; index++) {
      const queued = f.dispatcher.enqueueCapture('claude', { ...input, tool_use_id: 'wave-' + wave + '-' + index }, 'PostToolUse');
      assert.equal(queued.status, 'queued');
    }
    await f.dispatcher.admissionTail;
    assert.equal(f.queue.status().records, (wave + 1) * 16);
  }
  assert.equal(f.dispatcher.status().capture_discarded, 0);
});

test('each admission batch requests consent again', async t => {
  const f = fixture(t);
  f.dispatcher.enqueueCapture('claude', f.input, 'PostToolUse');
  await f.dispatcher.admissionTail;
  f.policy('off');
  assert.equal(f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: 'after' }, 'PostToolUse').status, 'queued');
  await f.dispatcher.admissionTail;
  assert.equal(f.calls.filter(call => call.name === 'capture_policy').length, 2);
  assert.equal(f.queue.status().records, 1);
});

test('admission refreshes consent before persisting after five seconds in a batch', async t => {
  const f = fixture(t);
  const original = f.connection.tool;
  f.connection.tool = async (name, args) => {
    const result = await original(name, args);
    if (name === 'event_status') {
      f.advance(5001);
      f.policy('off');
    }
    return result;
  };
  for (const id of ['one', 'two']) f.dispatcher.enqueueCapture('claude', { ...f.input, tool_use_id: id }, 'PostToolUse');
  await f.dispatcher.admissionTail;
  assert.equal(f.queue.status().records, 0);
  assert.equal(f.calls.filter(call => call.name === 'capture_policy').length, 2);
});

test('status keeps failed events visible after recent activity without loading bodies', t => {
  const { queue } = fixture(t);
  const add = (n, phase) => queue.put({ key: digest({n}), semantic_hash: digest({n, phase}), phase, event_id: 'event-' + n, item_id: 'item-' + n,
    attempts: 2, error_code: phase === 'failed' ? 'capture_processing_failed' : null,
    receipt: { private_field: 'do not expose' }, source_hash: 'do not expose' });
  for (let i = 0; i < 21; i++) add(i, 'failed');
  for (let i = 21; i < 47; i++) add(i, 'complete');
  const status = queue.status();
  assert.equal(status.phases.failed, 21);
  assert.equal(status.processing_failed, 21);
  assert.equal(status.recent.length, 20);
  assert.equal(status.recent[0].event_id, 'event-27');
  assert.equal(status.attention.length, 20);
  assert.deepEqual(status.attention[0], { event_id: 'event-0', item_id: 'item-0', phase: 'failed',
    attempts: 2, error_code: 'capture_processing_failed' });
  assert.doesNotMatch(JSON.stringify(status), /do not expose/);
  add(0, 'retired');
  assert.equal(queue.status().attention[0].event_id, 'event-1');
  assert.equal(queue.status().attention.at(-1).event_id, 'event-20');
});
