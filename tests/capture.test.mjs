import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { normalizeHook, canonical, digest, effectiveMode, contextQuery } from '../lib/capture.mjs';
import { sanitizeText, sanitizeTree, validateSerializedCapture } from '../lib/privacy.mjs';
import { Outbox } from '../lib/outbox.mjs';
import { KairosError } from '../lib/errors.mjs';
import {
  current, costInput, cpuMicrosecondsPerCall, escapedNameStress, namedFormStress, phase8PatternStress, textStress, textErrors,
  withExpectedError,
} from './measure-redaction.mjs';

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir()), root = path.join(parent, 'kairos-capture-test-'+randomUUID()); fs.mkdirSync(root);
  const project = path.join(root, 'project'); fs.mkdirSync(project);
  t.after(() => { assert.equal(path.dirname(root), parent); assert.ok(path.basename(root).startsWith('kairos-capture-test-')); fs.rmSync(root, { recursive: true }); });
  const options = { root: project, project: 'alpha', mode: 'summary', deliveryID: 'native-delivery-1' };
  const input = { cwd: project, session_id: 'session-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command: 'echo SECRET_RAW_COMMAND' }, tool_response: { output: 'RAW_RESULT', exit_code: 0 } };
  return { root, project, options, input, state: path.join(root, 'private-state'), binding: digest({ project }) };
}

function budgetCase(row) {
  let value = row.fill.repeat(row.repeat);
  for (const layer of row.layers) {
    if (layer === 'capture') return { input: { command: 'ls' }, result: value, status: 'completed', tool: 'bash' };
    if (layer === 'padded-object') {
      const [fill, count] = row.padding;
      value = { body: value, pad: fill.repeat(count) };
    }
    if (layer === 'key') value = { [value]: null };
    if (layer === 'object' || layer === 'ascii-object') value = { body: value, status: 200 };
    value = JSON.stringify(value);
    if (layer === 'ascii-object') value = value.replaceAll('é', String.raw`\u00e9`);
  }
  return value;
}

test('shared privacy budget cases use exactly the capture wire text', t => {
  const f = fixture(t);
  const cases = JSON.parse(fs.readFileSync(new URL('./privacy-budget-cases.json', import.meta.url), 'utf8'));
  for (const row of cases) {
    const value = budgetCase(row);
    const capture = typeof value === 'object';
    const wire = capture ? canonical(value) : value;
    const scanners = [() => sanitizeText(wire).value, () => {
      validateSerializedCapture(wire);
      return wire;
    }];
    if (capture) scanners.push(() => normalizeHook('claude', { ...f.input, tool_input: value.input, tool_response: value.result },
      { ...f.options, mode: 'full' }).event.payload.content);
    else scanners.push(() => sanitizeTree({ result: wire, unrelated: 'x'.repeat(10000) }).value.result);
    for (const scan of scanners) {
      if (row.accept) assert.equal(scan(), wire, row.name);
      else assert.throws(scan, { code: 'invalid_capture_text' }, row.name);
    }
  }
});

test('bare JWT scanning preserves exact segment lengths, alphabet and prefix', () => {
  const token = 'eyJa_b-cdef.a_bc-def.a-bc_def';
  assert.equal(sanitizeText('(' + token + ')').value, '([REDACTED])');
  for (const value of ['x' + token, 'EYJ' + token.slice(3), token.replace('cdef.', 'cde.'),
    token.replace('a_bc-def.', 'a_bc-de.'), token.slice(0, -1), token.split('.').slice(0, 2).join('.')]) {
    assert.equal(sanitizeText(value).value, value);
  }
});

test('capture ceiling requires both opt-ins; summary never copies raw prompts/tool bodies or final answers', t => {
  const f = fixture(t);
  for (const client of ['off','summary','full']) for (const server of ['off','summary','full']) {
    const value = effectiveMode(client, server);
    assert.equal(value, client === 'off' || server === 'off' ? 'off' : client === 'full' && server === 'full' ? 'full' : 'summary');
  }
  const spec = normalizeHook('claude', f.input, f.options);
  assert.ok(!JSON.stringify(spec).includes('SECRET_RAW_COMMAND'));
  assert.ok(!JSON.stringify(spec).includes('RAW_RESULT'));
  const stop = normalizeHook('codex', { ...f.input, hook_event_name: 'Stop', last_assistant_message: 'PRIVATE_FINAL_ANSWER' }, f.options);
  assert.ok(!JSON.stringify(stop).includes('PRIVATE_FINAL_ANSWER'));
  assert.equal(stop.event.generate, false);
  assert.equal(normalizeHook('claude', f.input, { ...f.options, mode: 'off' }).ignored, 'capture_off');
});

test('nested private blocks, credential fields, DSNs, tokens and malformed privacy markers are handled before persistence', () => {
  assert.equal(sanitizeText('public <private>A<private>B</private>C</private> end').value, 'public [PRIVATE] end');
  const secret = 'sk-'+ 'a'.repeat(40);
  const value = sanitizeTree({ title: 'Índice: "Árbol" 🌳', tags: ['nota:uno,dos'], password: 'arbitrary-password', result: `Bearer ${'x'.repeat(40)} ${secret} postgresql://user:pass@host/db` });
  assert.equal(value.value.tags[0], 'nota:uno,dos'); assert.equal(value.value.password, '[REDACTED]');
  assert.ok(!JSON.stringify(value).includes(secret)); assert.ok(!JSON.stringify(value).includes('user:pass'));
  for (const input of ['<private>unclosed','</private>bad','<private attr=x>bad</private>','-----BEGIN PRIVATE KEY-----missing end']) assert.throws(() => sanitizeText(input));
  assert.throws(() => sanitizeTree(JSON.parse('{"__proto__":{"admin":true}}')), /invalid_capture_key/);
  assert.throws(() => sanitizeText('\ud800'), /invalid_capture_text/);
});

test('prefixed assignments, provider tokens, nested and serialized JSON are redacted before the queue', t => {
  const f=fixture(t), secret='V7m9R2t5N8q3C6b1K4w0Z9s2D5h8J6p3';
  const texts=['DB_PASSWORD='+secret,'export AWS_SECRET_ACCESS_KEY="'+secret+'"', 'https://host/?GITHUB_TOKEN='+secret,
    JSON.stringify({ DB_PASSWORD: secret }),JSON.stringify({ text: JSON.stringify({ dbPassword: secret }) }),
    'prefix '+JSON.stringify({ text: JSON.stringify({ GITHUB_TOKEN: secret }) })+' suffix',
    'ghp_'+secret,'xoxb-'+secret,'AIza'+secret,
    '{"APP_\\u0054OKEN":"'+secret+'"}', 'prefix {"APP_\\u0054OKEN":"'+secret+'"} suffix',
    'APP_PASSWORD=alpha,beta;gamma','PGPASSWORD='+secret,'MYSQL_PWD='+secret,
    ...['https','mongodb','mongodb+srv','amqp'].map(scheme=>scheme+'://user:'+secret+'@example.invalid/path'),
    JSON.stringify({PGPASSWORD:secret,result:[{MYSQL_PWD:secret}]}),'https://:'+secret+'@example.invalid/path'];
  for (const value of texts) {
    const clean=sanitizeText(value); assert.ok(clean.redacted); assert.ok(!clean.value.includes(secret));
    assert.equal(sanitizeText(clean.value).value,clean.value);
    const spec=normalizeHook('claude',{ ...f.input,tool_response:{ output: value } },{ ...f.options,mode:'full' });
    assert.ok(!JSON.stringify(spec).includes(secret));
    if (value.includes('alpha,beta')) assert.equal(clean.value, 'APP_PASSWORD=[REDACTED],beta;gamma');
  }
  assert.ok(!JSON.stringify(sanitizeTree({ result: [{ DB_PASSWORD:secret,dbPassword:secret }] })).includes(secret));
  assert.equal(sanitizeText('https://example.invalid/path user@example.invalid').redacted,false);
  for (const text of ['password="REDACTED"','secret="example-placeholder-value"','nonsecret="ordinary prose"','Título: "Árbol" 🌳','{"constructor":"plain","__proto__":"data only"}']) assert.equal(sanitizeText(text).value,text);
});

test('assignment scanning does not copy the unread suffix', t => {
  const value = 'FIXTURE_TOKEN="example-placeholder-value"\n'.repeat(64);
  const slice = String.prototype.slice;
  let copied = 0;
  t.mock.method(String.prototype, 'slice', function (...args) {
    const result = slice.apply(this, args);
    if (this.valueOf() === value) copied += result.length;
    return result;
  });
  assert.deepEqual(sanitizeText(value), { value, redacted: false });
  assert.ok(copied <= 4 * value.length, 'sliced ' + copied + ' characters');
});

test('redaction preserves match boundaries', () => {
  const cases = [
    ['mongodb+srv://:s@host/path?q=1', '[REDACTED]'],
    ['9a.b://u:p:x@host@domain/path', '9a.[REDACTED]'],
    ['éa://u:p@host', 'é[REDACTED]'],
    ['ordinary https://u@host/path https://u:p@', 'ordinary https://u@host/path https://u:p@'],
    ['https://host/path?next=https://u:p@host', 'https://host/path?next=[REDACTED]'],
    ['<  private >hidden< / private > ok', '[PRIVATE] ok'],
    ['-----BEGIN RSA PRIVATE KEY-----fixture-----END EC PRIVATE KEY----- tail', '[REDACTED] tail'],
    ['prefix {\\"APP_\\u0054OKEN\\":\\"fixture\\"}', 'prefix {\\"APP_\\u0054OKEN\\":\\"[REDACTED]\\"}'],
    ['FIXTURE_TOKEN="example-placeholder-value"', 'FIXTURE_TOKEN="example-placeholder-value"'],
    ['password=changeme123', 'password=[REDACTED]'],
  ];
  for (const [before, value] of cases) assert.deepEqual(sanitizeText(before), { value, redacted: before !== value }, before);
});

test('credential redaction preserves overlapping quote, CRLF, name width and DSN boundaries', () => {
  const name128 = String.raw`9\u0041` + 'a'.repeat(117) + '_TOKEN';
  const name129 = String.raw`9\u0041` + 'a'.repeat(118) + '_TOKEN';
  const cases = [
    [String.raw`password=x:\"token="fixture"`, 'password=[REDACTED]"token="[REDACTED]"'],
    ['password=fixture\r\nordinary', 'password=[REDACTED]\r\nordinary'],
    ['token=${FIXTURE}\r\nordinary', 'token=${FIXTURE}\r\nordinary'],
    ['prefix ' + name128 + '=fixture', 'prefix ' + name128 + '=[REDACTED]'],
    ['prefix ' + name129 + '=fixture', 'prefix ' + name129 + '=fixture'],
    ['mongodb://u:p@one.invalid,two.invalid:27017/db?next=amqp://v:q@three.invalid tail', '[REDACTED] tail'],
  ];
  for (const [before, value] of cases) {
    assert.deepEqual(sanitizeText(before), { value, redacted: before !== value }, before);
  }
});

test('embedded JSON has a shared scan budget', () => {
  let content = 'ordinary public text '.repeat(1000);
  for (let depth = 0; depth < 8; depth++) content = JSON.stringify(content);
  for (const scan of [() => sanitizeText(content), () => sanitizeTree({ content })]) {
    assert.throws(scan, error => error instanceof KairosError && error.code === 'invalid_capture_text');
  }
});

test('sanitizer scales with document size', () => {
  const sizes = [16384, 65536];
  const stressFamilies = [
    'jwt_dash', 'dsn_colons', 'dsn_pairs', 'pem_nested_openers', 'private_open_spacing',
    'backslashes_assignment', 'dsn_host_chain', 'private_candidate_near_miss',
    'dotted_names', 'bearer_spacing', 'provider_long', 'openai_long',
  ];
  const samples = { ...current, ...phase8PatternStress, ...namedFormStress,
    ...Object.fromEntries(stressFamilies.map(name => [name, textStress[name]])) };
  for (const [family, sample] of Object.entries(samples)) {
    const scan = withExpectedError(sanitizeText, textErrors[family]);
    const inputs = sizes.map(size => {
      const value = costInput(sample, size);
      assert.equal(Buffer.byteLength(value), size);
      for (let warmup = 0; warmup < 4 * sizes[1] / size; warmup++) scan(value);
      return value;
    });
    const rounds = Array.from({ length: 3 }, () => inputs.map(value => cpuMicrosecondsPerCall(scan, value)));
    const ratios = rounds.map(([small, large]) => large / small);
    // Sub-millisecond families make the ratio timer noise on a busy host. A
    // At 256 KB a quadratic pass can cost 16 times the 64 KB sample.
    // Reserve room for five passes within the 400 ms request budget.
    const fastest = Math.min(...rounds.map(([, large]) => large));
    assert.ok(Math.min(...ratios) <= 8 || fastest <= 400000 / 16 / 5,
      family + ': ' + ratios.join(', ') + ' CPU ratios; ' + fastest + ' us at 64 KB');
  }
});

// CPU time of this process: the 400 ms request budget must not depend on
// what else the host (or a parallel test file) is running.
const cpuMilliseconds = run => {
  const start = process.cpuUsage();
  run();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
};

test('the full capture request stays within the 400 ms CPU budget', t => {
  const f = fixture(t);
  const nested = value => JSON.stringify(JSON.stringify(JSON.stringify(value)));
  const text = nested(costInput(textStress.dsn_pairs, 49_500));
  const input = { ...f.input, tool_input: { command: text }, tool_response: { output: text } };
  const expected = canonical({ input: input.tool_input, result: input.tool_response, tool: 'bash', status: 'completed' });
  assert.ok(expected.length >= 99_000 && expected.length <= 100_000);
  let elapsed;
  for (let attempt = 0; attempt < 3; attempt++) {
    let capture;
    elapsed = cpuMilliseconds(() => { capture = normalizeHook('claude', input, { ...f.options, mode: 'full' }); });
    assert.equal(capture.event.payload.content, expected);
    if (elapsed <= 400) break;
  }
  assert.ok(elapsed <= 400, elapsed + ' ms');
});

test('escaped assignment names fit the full capture CPU budget', t => {
  const f = fixture(t);
  const nested = value => JSON.stringify(JSON.stringify(JSON.stringify(value)));
  const body = command => canonical({
    input: { command }, result: { output: 'ok' }, tool: 'bash', status: 'completed',
  });
  for (const [family, sample] of Object.entries(escapedNameStress)) {
    const make = size => nested(costInput(sample, size));
    let low = 0, high = 100000;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if (Buffer.byteLength(body(make(middle))) <= 100000) low = middle;
      else high = middle - 1;
    }
    const command = make(low);
    const input = { ...f.input, tool_input: { command }, tool_response: { output: 'ok' } };
    const expected = body(command);
    assert.ok(Buffer.byteLength(expected) >= 99_980, family);
    const capture = () => normalizeHook('claude', input, { ...f.options, mode: 'full' });
    assert.equal(capture().event.payload.content, expected, family);
    // A plain capture of the same size in bytes, measured between the samples, shows how busy the host is.
    const plainCommand = size => nested('ordinary public text '.repeat(5000).slice(0, size));
    let plainLow = 0, plainHigh = 100000;
    while (plainLow < plainHigh) {
      const middle = Math.floor((plainLow + plainHigh + 1) / 2);
      if (Buffer.byteLength(body(plainCommand(middle))) <= Buffer.byteLength(expected)) plainLow = middle;
      else plainHigh = middle - 1;
    }
    const plain = { ...input, tool_input: { command: plainCommand(plainLow) }, tool_response: { output: 'ok' } };
    const plainBody = body(plainCommand(plainLow));
    assert.equal(normalizeHook('claude', plain, { ...f.options, mode: 'full' }).event.payload.content, plainBody, family);
    assert.ok(Buffer.byteLength(expected) - Buffer.byteLength(plainBody) <= 2, family);
    const reference = () => normalizeHook('claude', plain, { ...f.options, mode: 'full' });
    // Windows counts process CPU in 15.6 ms ticks: each sample averages the
    // captures of at least 100 ms of CPU, and the median of five absorbs a busy host.
    const measure = run => {
      const start = process.cpuUsage();
      let calls = 0, used;
      do {
        run();
        calls++;
        const cpu = process.cpuUsage(start);
        used = (cpu.user + cpu.system) / 1000;
      } while (used < 100);
      return used / calls;
    };
    const measureSamples = count => Array.from({ length: count }, () => {
      const used = measure(capture);
      return { used, ratio: used / measure(reference) };
    });
    const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
    // The CA-27 bound of 400 ms of CPU, and at most 8 plain captures of the same size (measured 1.5 to 5.5).
    const withinBudget = samples => median(samples.map(x => x.used)) <= 400 && median(samples.map(x => x.ratio)) <= 8;
    const initial = measureSamples(5);
    if (withinBudget(initial)) continue;
    // A noisy median gets one independent measurement with more samples.
    const retry = measureSamples(11);
    const detail = samples => samples.map(({ used, ratio }) => `${used.toFixed(2)} ms / ${ratio.toFixed(2)}×`).join(', ');
    assert.ok(withinBudget(retry), family + ': ' + detail(initial) + ' | ' + detail(retry));
  }
});

test('quoted field names with distinct escaping stay within the 400 ms CPU budget', t => {
  // Each name opens a field with its own escaping; the search for the
  // field's closer must not walk the quotes that follow every name.
  const f = fixture(t);
  const body = command => canonical({ input: { command }, result: { output: 'ok' }, tool: 'bash', status: 'completed' });
  for (const quote of ['"', "'"]) {
    const command = size => {
      let text = 'x\n';
      for (let count = 1; count <= 200; count++) text += '\\'.repeat(count) + quote + 'token:\n- a\nx\n';
      return text + quote.repeat(Math.max(0, size - text.length));
    };
    let low = 0, high = 100000;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      // Each of the 200 markers adds 9 bytes to the redacted body.
      if (Buffer.byteLength(body(command(middle))) <= 100000 - 10 * 200) low = middle;
      else high = middle - 1;
    }
    const input = { ...f.input, tool_input: { command: command(low) }, tool_response: { output: 'ok' } };
    let elapsed;
    for (let attempt = 0; attempt < 3; attempt++) {
      let capture;
      elapsed = cpuMilliseconds(() => { capture = normalizeHook('claude', input, { ...f.options, mode: 'full' }); });
      assert.equal(capture.redacted, true, quote);
      if (elapsed <= 400) break;
    }
    assert.ok(elapsed <= 400, quote + ' ' + elapsed + ' ms');
  }
});

test('entropy in a maximum-length capture stays within 400 ms of CPU', t => {
  const f = fixture(t);
  const token = 'Ab3dE6gH9jK2mN5pQ8sT1vW4';
  const nested = value => JSON.stringify(JSON.stringify(JSON.stringify(value)));
  const output = 'key=[REDACTED]';
  const body = command => canonical({
    input: { command }, result: { output }, tool: 'bash', status: 'completed',
  });
  const text = nested(costInput(phase8PatternStress.entropy_repeated_context, 100000 - body(nested('')).length));
  const input = { ...f.input, tool_input: { command: text }, tool_response: { output: 'key=' + token } };
  const expected = body(text);
  assert.equal(Buffer.byteLength(expected), 100000);
  let elapsed;
  for (let attempt = 0; attempt < 3; attempt++) {
    let capture;
    elapsed = cpuMilliseconds(() => { capture = normalizeHook('claude', input, { ...f.options, mode: 'full' }); });
    assert.equal(capture.redacted, true);
    assert.equal(capture.event.payload.content, expected);
    if (elapsed <= 400) break;
  }
  assert.ok(elapsed <= 400, elapsed + ' ms');
});

test('entropy redacts key in structured and serialized captures', () => {
  const token = 'Ab3dE6gH9jK2mN5pQ8sT1vW4';
  const source = { key: token, token: 'synthetic fixture', reference: token };
  const expected = { key: '[REDACTED]', token: '[REDACTED]', reference: token };
  assert.deepEqual({ ...sanitizeTree(source).value }, expected);
  assert.deepEqual(JSON.parse(sanitizeText(JSON.stringify(source)).value), expected);
});

test('many short strings that only look like JSON stay within the 400 ms CPU budget', t => {
  const f = fixture(t);
  const shapes = {
    quotes: Array(6000).fill('"'),
    loglines: Array.from({ length: 4000 }, (_, i) => '[INFO] step ' + (i % 10) + ' ok'),
    checklist: Array.from({ length: 1000 }, (_, i) => ({ title: '[x] task ' + i, ref: '{owner}/{repo}' })),
  };
  for (const [shape, output] of Object.entries(shapes)) {
    const input = { ...f.input, tool_response: { output: JSON.stringify(output) } };
    let elapsed;
    for (let attempt = 0; attempt < 3; attempt++) {
      elapsed = cpuMilliseconds(() => normalizeHook('claude', input, { ...f.options, mode: 'full' }));
      if (elapsed <= 400) break;
    }
    assert.ok(elapsed <= 400, shape + ': ' + elapsed + ' ms');
  }
});

test('embedded JSON is still found with JSON whitespace around it, and look-alikes stay text', () => {
  assert.equal(sanitizeText(' \r\n{"password":"fixture-value"}\t ').value, '{"password":"[REDACTED]"}');
  assert.equal(sanitizeText('["password=fixture-value"] ').value, '["password=[REDACTED]"]');
  assert.equal(sanitizeText('"password=fixture-value"').value, '"password=[REDACTED]"');
  assert.deepEqual(sanitizeText('"'), { value: '"', redacted: false });
  for (const text of ['[INFO] password=fixture-value', '{owner} password=fixture-value', ' {"password":"fixture-value"}']) {
    assert.equal(sanitizeText(text).redacted, true, text);
  }
  assert.equal(Error.stackTraceLimit > 0, true);
});

test('foreign roots, unknown tools, every MCP tool and recursive stop cannot create captures', t => {
  const f = fixture(t);
  assert.equal(normalizeHook('claude', { ...f.input, cwd: f.root }, f.options).ignored, 'foreign_project');
  for (const tool_name of ['mcp__kairos__remember','mcp__other__Read','functions.exec','unknown']) assert.equal(normalizeHook('claude', { ...f.input, tool_name }, f.options).ignored, 'excluded_tool');
  assert.equal(normalizeHook('codex', { ...f.input, stop_hook_active: true }, f.options).ignored, 'recursive_stop');
  assert.throws(() => normalizeHook('claude', { ...f.input, session_id: '../other' }, f.options), /invalid_capture_session/);
});

test('durable admission preserves Unicode, original timestamp, identity and exact body after a restart', t => {
  const f = fixture(t); const spec = normalizeHook('claude', { ...f.input, tool_response: { output: 'Título: "Árbol" 🌳, nota:uno,dos' } }, { ...f.options, mode: 'full' });
  let queue = new Outbox(f.state, f.binding, { now: () => '2026-11-05T10:00:00Z' });
  const first = queue.admit(spec); const body = queue.pending()[0].event;
  queue.close(); queue = new Outbox(f.state, f.binding); t.after(() => queue.close());
  assert.equal(queue.admit(spec).event_id, first.event_id); assert.equal(queue.admit(spec).duplicate, true);
  assert.deepEqual(queue.pending()[0].event, body); assert.match(body.payload.content, /Árbol/);
  const changed = normalizeHook('claude', { ...f.input, tool_response: { output: 'changed' } }, { ...f.options, mode: 'full' });
  assert.throws(() => queue.admit(changed), /capture_identity_conflict/); assert.equal(queue.status().records, 1);
});

test('accepted source bodies are removed locally while original durable receipt identity survives replay', t => {
  const f = fixture(t); const queue = new Outbox(f.state, f.binding); t.after(() => queue.close());
  const spec = normalizeHook('claude', f.input, { ...f.options, mode: 'full' }); queue.admit(spec);
  queue.update(spec.key, { phase: 'accepted', receipt: { event_id: spec.event.event_id }, attempts: 1 });
  assert.equal(queue.pending()[0].event, undefined);
  for (const name of ['queue.json','queue.jsonl']) assert.ok(!fs.readFileSync(path.join(f.state,name),'utf8').includes('SECRET_RAW_COMMAND'));
  queue.update(spec.key, { phase: 'complete' }); queue.checkpoint();
  assert.deepEqual(queue.pending(), []); assert.equal(queue.admit(spec).status, 'complete');
});

test('journal commits survive a torn tail; corrupted committed records fail closed', t => {
  const f = fixture(t); let queue = new Outbox(f.state, f.binding); const spec = normalizeHook('codex', f.input, f.options);
  queue.admit(spec); queue.close(); fs.appendFileSync(path.join(f.state, 'queue.jsonl'), '{"partial":');
  queue = new Outbox(f.state, f.binding); assert.equal(queue.status().records, 1); queue.close();
  assert.ok(fs.readFileSync(path.join(f.state, 'queue.jsonl'),'utf8').endsWith('\n'));
  fs.appendFileSync(path.join(f.state, 'queue.jsonl'), '{"seq":2,"sha256":"bad"}\n');
  assert.throws(() => new Outbox(f.state, f.binding), /capture_journal_corrupt/);
});

test('active ownership, source budget, binding mismatch and linked state paths are rejected', t => {
  const f = fixture(t); let queue = new Outbox(f.state, f.binding, { maxRecords: 1 });
  assert.throws(() => new Outbox(f.state, f.binding), /capture_state_busy/);
  queue.admit(normalizeHook('claude', f.input, f.options));
  assert.throws(() => queue.admit(normalizeHook('claude', { ...f.input, tool_use_id: 'different' }, f.options)), /capture_queue_full/);
  queue.checkpoint(); queue.close();
  assert.throws(() => new Outbox(f.state, digest('another-binding')), /capture_state_corrupt/);
});

test('completed receipts are compacted, active sources are preserved and stale recovery is serialized', t => {
  const f=fixture(t); let queue=new Outbox(f.state,f.binding,{maxRecords:2});
  for(const tool_use_id of ['one','two','three','four']) {
    const spec=normalizeHook('codex',{...f.input,tool_use_id},f.options);
    queue.admit(spec); queue.update(spec.key,{phase:'complete'});
  }
  assert.equal(queue.status().records,2); queue.close();
  queue=new Outbox(f.state,f.binding,{maxRecords:2}); assert.equal(queue.status().records,2); queue.close();
  fs.writeFileSync(path.join(f.state,'queue.lock'),JSON.stringify({pid:123456789,nonce:'stale'}));
  let contested=false;
  queue=new Outbox(f.state,f.binding,{isAlive(){ contested=true; assert.throws(()=>new Outbox(f.state,f.binding),/capture_state_busy/); return false; }});
  assert.ok(contested); queue.close();
});

test('migration removes legacy journal bodies and retains the exact original pending event', t => {
  const f=fixture(t),spec=normalizeHook('codex',f.input,f.options),now='2026-11-05T10:00:00Z';
  fs.mkdirSync(f.state);
  const event={...spec.event,occurred_at:now};
  const body={schema:1,binding:f.binding,seq:1,rows:[{key:spec.key,semantic_hash:spec.semantic_hash,phase:'unknown',attempts:1,
    admitted_at:now,updated_at:now,event_id:event.event_id,item_id:event.item_id,event}]};
  fs.writeFileSync(path.join(f.state,'queue.json'),JSON.stringify({...body,sha256:digest(body)}));
  const queue=new Outbox(f.state,f.binding); t.after(()=>queue.close());
  assert.deepEqual(queue.pending()[0].event,event);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'queue.json'),'utf8')).schema,2);
  assert.ok(!fs.readFileSync(path.join(f.state,'queue.json'),'utf8').includes('tool_input'));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(f.state,'queue.json'),'utf8')).rows[0].event);
});

test('context keywords exclude private content and credentials without storing prompts', () => {
  const query = contextQuery({ prompt: 'Investigar locks <private>SecretPrivateProject</private> Bearer '+ 'z'.repeat(40) });
  assert.match(query, /Investigar locks/); assert.ok(!query.includes('SecretPrivateProject')); assert.ok(!query.includes('zzzz'));
});

test('OpenCode shell exit metadata and Codex negative termination codes are recorded as failures', t => {
  const f = fixture(t);
  for (const tool_response of [{ metadata: { exit: 2 } },{ exit_code: -1 }]) {
    const spec = normalizeHook('opencode-v2',{ ...f.input, tool_response },f.options);
    assert.equal(JSON.parse(spec.event.payload.content).status,'failed');
  }
});
