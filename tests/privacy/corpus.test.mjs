import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { entropySecret, sanitizePayload, sanitizeText, validateSerializedCapture } from '../../lib/privacy.mjs';

const contract = JSON.parse(readFileSync(new URL('../../vendor/kairos/redaction-cases.json', import.meta.url), 'utf8'));

function validateContractMetadata(data) {
  assert.deepEqual(Object.keys(data).filter(key => key !== 'payload_cases').sort(), ['cases', 'notes', 'schema', 'token_boundaries']);
  if ('payload_cases' in data) assert.ok(Array.isArray(data.payload_cases));
  assert.equal(data.schema, 'kairos/redaction-cases/v2');
  const nonempty = item => typeof item === 'string' && item.length > 0;
  assert.ok(nonempty(data.notes));
  const boundaries = data.token_boundaries;
  assert.deepEqual(Object.keys(boundaries).sort(), ['separators', 'tokens']);
  assert.ok(Array.isArray(boundaries.separators) && boundaries.separators.length && boundaries.separators.every(nonempty));
  assert.ok(Array.isArray(boundaries.tokens) && boundaries.tokens.length);
  for (const family of boundaries.tokens) {
    assert.ok(Array.isArray(family) && family.length === 2);
    const [prefix, parts] = family;
    assert.equal(typeof prefix, 'string');
    assert.ok(Array.isArray(parts) && parts.length && parts.every(nonempty));
  }
  return boundaries;
}

test('provider prefix preserves the right dash and Unicode boundaries and stops at newline', () => {
  const token = 'hf_' + 'F'.repeat(30);
  for (const suffix of ['-', '𐐀']) {
    const value = token + suffix;
    assert.deepEqual(sanitizeText(value), { value, redacted: false });
  }
  const value = 'sk_' + 'live_' + 'F'.repeat(24) + '\npublic';
  assert.deepEqual(sanitizeText(value), { value: '[REDACTED]\npublic', redacted: true });
});

test('entropy includes equality and excludes hex, UUID and ULID before scoring', () => {
  assert.equal(entropySecret('Ab3dE6gH9jK2mN5pQ8sT1vW4', 1), true);
  assert.equal(entropySecret('0123456789ABCDEFabcdef01', 0), false);
  assert.equal(entropySecret('6b2a1c87-5da9-4e15-ab18-e3d704987cc5', 0), false);
  assert.equal(entropySecret('01K742SG00P7V9NBQX4FWE9J2F', 0), false);
});

test('entropy word segments and ULID exclusions', () => {
  // At f=0 the assertion isolates exclusions from the entropy threshold.
  const cases = [
    ['AbcDefGhiJakMno1X2Z3Q4V5B6W7D8', true],
    ['AbcDefGhiJakMnoPaq1X2Z3Q4V5B6W', false],
    ['AbcDefGhiJakMnoPaqRtu1X2Z3Q4V', false],
    ['AbEcIdOfUgAyEzIxOvUy1X2Z3Q4V5B', true],
    ['BydFyhJylMypQysTyv1X2Z3Q4V5B6W', true],
    ['AQRSTuHmacGenDefBCDE1X2Z3Q', false],
    ['AeioBCDEJklBYdXMLBCDEBCDE1X2Z3Q', true],
    ['RADARAeioOpqrsEdghjDefEdghjBASeBCDEDef123456789', true],
    ['TvyUtuvwAyxyzBYdAbcBCDE1234', false],
    ['01k742sg00p7v9nbqx4fwe9j2f', true],
    ['91K742SG00P7V9NBQX4FWE9J2F', true],
  ];
  for (const [value, scored] of cases) assert.equal(entropySecret(value, 0), scored, value);
});

test('JSON keys retain redaction for embedded credential assignments', () => {
  const value = JSON.stringify({ 'password=synthetic-value': 1, token: 'fixture' });
  assert.deepEqual(sanitizeText(value), {
    value: '{"password=[REDACTED]":1,"token":"[REDACTED]"}', redacted: true,
  });
});

test('JSON key collision checks scale linearly with the number of keys', () => {
  function probes(count) {
    const source = { '[REDACTED]': -1 };
    for (let index = 0; index < count; index++) source['mp_' + String(index).padStart(43, '0')] = index;
    const input = JSON.stringify(source);
    const has = Set.prototype.has;
    const iterate = Set.prototype[Symbol.iterator];
    const keys = Object.keys;
    let checks = 0;
    Set.prototype.has = function (key) {
      if (key.startsWith('[REDACT')) checks++;
      return has.call(this, key);
    };
    Set.prototype[Symbol.iterator] = function* () {
      for (const key of { [Symbol.iterator]: () => iterate.call(this) }) {
        if (typeof key === 'string' && key.startsWith('[REDACT')) checks++;
        yield key;
      }
    };
    Object.keys = function (object) {
      const names = keys(object);
      if (names[0]?.startsWith('[REDACT')) checks += names.length;
      return names;
    };
    let result;
    try {
      result = sanitizeText(input);
    } finally {
      Set.prototype.has = has;
      Set.prototype[Symbol.iterator] = iterate;
      Object.keys = keys;
    }
    assert.equal(result.redacted, true);
    const output = JSON.parse(result.value);
    assert.equal(Object.keys(output).length, count + 1);
    assert.equal(output['[REDACTED]#' + (count + 1)], count - 1);
    return checks;
  }
  const small = probes(128), large = probes(512);
  assert.ok(small > 0 && large <= 5 * small && large <= 5 * 512, JSON.stringify({ small, large }));
});

test('JSON duplicate detection scales with object members', () => {
  function probes(count) {
    const input = '{' + Array.from({ length: count }, (_, index) => '"item' + index + '":0').join(',')
      + ',"item0":1,"token":"fixture"}';
    const own = Object.hasOwn;
    const keys = Object.keys;
    let checks = 0;
    Object.hasOwn = function (object, key) {
      if (key.startsWith('item')) checks++;
      return own(object, key);
    };
    Object.keys = function (object) {
      const names = keys(object);
      if (names[0] === 'item0') checks += names.length;
      return names;
    };
    let result;
    try {
      result = sanitizeText(input);
    } finally {
      Object.hasOwn = own;
      Object.keys = keys;
    }
    const clean = JSON.parse(result.value);
    assert.equal(clean.item0, 1);
    assert.equal(clean.token, '[REDACTED]');
    assert.equal(Object.keys(clean).length, count + 1);
    return checks;
  }
  const small = probes(128), large = probes(512);
  assert.ok(small > 0 && large <= 5 * small && large <= 4 * 512, JSON.stringify({ small, large }));
});

test('trailing garbage after a JSON object is checked as text', () => {
  const token = 'mp_' + 'F'.repeat(43);
  const prefix = '{"x":0,"keep":"[REDACTED]"}';
  const input = prefix + ' ' + token + ' }';
  assert.deepEqual(sanitizeText(input), { value: prefix + ' [REDACTED] }', redacted: true });
});

test('lexically deep JSON rejects before an escaped credential can pass as text', () => {
  const escaped = '\\u006d' + 'p_' + 'F'.repeat(43);
  const input = '{"x":0,"y":'.repeat(34) + '"' + escaped + '"' + '}'.repeat(34);
  assert.throws(() => sanitizeText(input), { code: 'capture_tree_too_large' });
});

test('lexically deep text that is not JSON is checked as text', () => {
  const token = 'mp_' + 'F'.repeat(43);
  // One closer short: the lexer passes its depth bound before the syntax error.
  const input = '{"x":0,"y":'.repeat(34) + '"' + token + '"' + '}'.repeat(33);
  assert.deepEqual(sanitizeText(input), { value: input.replace(token, '[REDACTED]'), redacted: true });
});

const stableLevel = (inner, trigger = true) => '{"c":' + JSON.stringify(inner) + ','
  + (trigger ? '"t":"{\\"token\\":null}",' : '') + '"p":"mp_' + 'F'.repeat(43) + '","p":0}';

test('stable text rescans spend the decoded budget', () => {
  const token = 'mp_' + 'F'.repeat(43);
  let input = stableLevel('public fixture '.repeat(400));
  const once = sanitizeText(input);
  assert.equal(once.redacted, true);
  assert.ok(!once.value.includes(token));
  assert.deepEqual(sanitizeText(once.value), { value: once.value, redacted: false });
  for (let level = 0; level < 3; level++) input = stableLevel(input);
  assert.throws(() => sanitizeText(input), { code: 'invalid_capture_text' });
});

test('stable text spends each rescanned candidate', () => {
  // Two levels: the raw and the escaped candidate of each level spend their
  // full length, so this shape needs a padding of 959 characters to fit.
  const level = (inner, pad) => stableLevel(inner).slice(0, -1) + ',"pad":"' + 'q'.repeat(pad) + '"}';
  const text = pad => level(level('public fixture '.repeat(40), 0), pad);
  assert.throws(() => sanitizeText(text(950)), { code: 'invalid_capture_text' });
  const { value, redacted } = sanitizeText(text(970));
  assert.equal(redacted, true);
  assert.ok(!value.includes('mp_' + 'F'.repeat(43)));
});

test('stabilizing passes spend the decoded budget', () => {
  const token = '\\u006dp_' + 'F'.repeat(43);
  // Invalid JSON with a newline: the redacted text gets stabilizing passes.
  const stabilized = inner => '{"password":"a\\x","c":' + JSON.stringify(inner) + '}\n';
  const shadowed = (inner, pad = 0) => '{"c":' + JSON.stringify(inner) + ',"p":"' + token + '","p":0,"pad":"' + 'q'.repeat(pad) + '"}';
  const text = pad => shadowed(stabilized(shadowed(stabilized('public fixture '.repeat(40)))), pad);
  assert.throws(() => sanitizeText(text(850)), { code: 'invalid_capture_text' });
  const { value, redacted } = sanitizeText(text(900));
  assert.equal(redacted, true);
  assert.ok(!value.includes('p_' + 'F'.repeat(43)));
});

test('the container scan stops at its closer', () => {
  // Count the reads of the container scanner, not CPU time.
  const source = /[\[\]{}"'`\\]/g.source;
  const exec = RegExp.prototype.exec;
  const reads = text => {
    let calls = 0;
    RegExp.prototype.exec = function count(value) {
      if (this.source === source) calls++;
      return exec.call(this, value);
    };
    try {
      sanitizeText(text);
    } finally {
      RegExp.prototype.exec = exec;
    }
    return calls;
  };
  for (const shape of ['token:[] ', 'token:{} ', "token:['a'] ", 'token:[[x]] ', 'token:[ ', 'token:["] ']) {
    const small = reads(shape.repeat(500)), large = reads(shape.repeat(2000));
    assert.ok(small > 0, shape);
    assert.ok(large <= 5 * small && large <= 8 * 2000, shape + ': ' + small + ', ' + large);
  }
});

// The median of `samples` ratios from `measure` must stay within `limit`. A
// loaded host can push one measure above it; a real growth repeats. So a
// median above the limit is measured once more, with more samples, and only
// that second median decides. The limit itself never moves.
const medianOf = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) / 2];
};
function assertRatioWithin(measure, limit, label, samples = 7, retrySamples = 11) {
  const ratios = Array.from({ length: samples }, () => measure());
  if (medianOf(ratios) <= limit) return;
  const again = Array.from({ length: retrySamples }, () => measure());
  assert.ok(medianOf(again) <= limit, label + ': ' + ratios.join(', ') + ' | ' + again.join(', '));
}

test('the CPU ratio oracle measures a spike again and still fails a quadratic growth', () => {
  const measured = values => {
    const queue = [...values];
    const measure = () => {
      measure.calls++;
      return queue.shift();
    };
    measure.calls = 0;
    return measure;
  };
  const quiet = measured(Array(7).fill(4));
  assertRatioWithin(quiet, 6, 'quiet');
  assert.equal(quiet.calls, 7);
  // A loaded host once, then a quiet one.
  const spike = measured([3.2, 7.8, 6.01, 2.5, 6.3, 6.4, 6.2].concat(Array(11).fill(4.1)));
  assertRatioWithin(spike, 6, 'spike');
  assert.equal(spike.calls, 18);
  const quadratic = measured(Array(18).fill(16));
  assert.throws(() => assertRatioWithin(quadratic, 6, 'quadratic'), assert.AssertionError);
  assert.equal(quadratic.calls, 18);
  const second = measured(Array(7).fill(7).concat(Array(6).fill(6.5), Array(5).fill(4)));
  assert.throws(() => assertRatioWithin(second, 6, 'second'), assert.AssertionError);
});

test('the container and YAML scans scale with process CPU', () => {
  // The read counter above cannot see a scan that rereads the text with
  // another pattern or a backward search. Process CPU can: from n to 4n
  // characters a linear scan grows about 4 times and a quadratic one 16.
  const shape = (unit, head = '', tail = '') => size =>
    head + unit.repeat(Math.floor((size - head.length - tail.length) / unit.length)) + tail;
  // Names that open quoted fields with distinct escaping, then escaped quotes.
  const fieldCounts = size => {
    let text = 'x\n';
    for (let count = 1; text.length < size / 2; count++) text += '\\'.repeat(count) + '"token:\n- a\nx\n';
    return text + '\\"'.repeat(Math.floor((size - text.length) / 2));
  };
  const shapes = {
    field_counts: [fieldCounts, 16384],
    field_quoted_items: [shape('  - "a" b\n', 'msg="token:\n', '" next=x'), 16384],
    comment_names_one_line: [shape('# token: ', 'token: ', '\n- a\n'), 16384],
    // Many names on one deeply indented line ask for the column of that line.
    indented_comment_names: [size => ' '.repeat(size / 2) + 'token: ' + '# token: '.repeat(Math.floor((size / 2 - 12) / 9)) + '\n- a\n', 16384],
    // One line of comment names asks for the end of that line once. At
    // 64 KB and 256 KB the collector adds to a linear scan (2.7 to 5 alone,
    // up to 6.2 beside the other test files); the uncached mutants give 11.8
    // and 12.9, so these two allow 8.
    long_comment_names_one_line: [shape('# token: ', 'token: ', '\n- a\n'), 65536, 8],
    long_yaml_sequences: [shape('token:\n  - a\n'), 65536, 8],
    quoted_elements: [shape("'a',", 'token:[', ']'), 16384],
    double_quoted_elements: [shape('"a",', 'token:[', ']'), 16384],
    quoted_containers: [shape("token:['a','b'] "), 16384],
    escaped_elements: [shape('\\"a\\",', '"\\"token\\":[', ']"'), 16384],
    prefixed_elements: [shape("b'a', f(x),", 'token:[', ']'), 16384],
    // A quadratic search per name needs a larger text to stand out.
    dash_values: [shape('token: -a '), 65536],
    yaml_items: [shape('  - a\n', 'token:\n'), 8192],
    yaml_sequences: [shape('token:\n  - a\n'), 8192],
    yaml_comment_names: [shape('# token: # token:\n', '', '- a\n'), 8192],
    yaml_field_items: [shape('  - a\n', 'msg="token:\n', '" next=x'), 8192],
  };
  // Windows counts process CPU in 15.6 ms ticks: each sample averages the
  // scans of at least 100 ms, so a few ticks and a collection cannot decide it.
  const cpu = text => {
    const start = process.cpuUsage();
    let calls = 0, used;
    do {
      sanitizeText(text, 1048576);
      calls++;
      const spent = process.cpuUsage(start);
      used = (spent.user + spent.system) / 1000;
    } while (used < 100);
    return used / calls;
  };
  for (const [name, [make, size, limit = 6]] of Object.entries(shapes)) {
    const small = make(size), large = make(4 * size);
    assert.equal(sanitizeText(small, 1048576).redacted, true, name);
    // Each ratio pairs two samples taken one after the other, so a host that
    // slows down for a while moves both; the median of seven absorbs the rest.
    assertRatioWithin(() => cpu(large) / cpu(small), limit, name);
  }
});

test('wrapped curl argv lists and Java properties scale with process CPU', () => {
  // One long wrapper list, with and without curl, raw and decoded; items whose
  // brackets could start other lists; and many Java properties. From n to 4n
  // characters a linear scan grows about 4 times and a quadratic one 16.
  const filled = (head, unit, tail = '') => size =>
    head + unit.repeat(Math.ceil((size - head.length - tail.length) / unit.length)).slice(0, size - head.length - tail.length) + tail;
  const shapes = {
    argv_wrapper_chain: [filled("['sudo',", "'-E',", "'curl','-u','fixture:example-value']"), true],
    argv_wrapper_chain_without_curl: [filled("['sudo',", "'-E',", "'x']"), false],
    argv_wrapper_bracket_items: [filled("['sudo',", "'[ [ [',", "'x']"), false],
    argv_wrapper_starts: [filled('', "['sudo','-E',"), false],
    argv_wrapper_paths: [filled("['", '/', "sudo','curl','-u','fixture:example-value']"), true],
    argv_json_wrapper_chain: [filled('["sudo",', '"-E",', '"curl","-u","fixture:example-value"]'), true],
    java_properties: [filled('java ', '-Dpassword=fixture '), true],
    java_property_near_misses: [filled('java ', '-Dfixture=x '), false],
  };
  const cpu = text => {
    const start = process.cpuUsage();
    let calls = 0, used;
    do {
      sanitizeText(text, 1048576);
      calls++;
      const spent = process.cpuUsage(start);
      used = (spent.user + spent.system) / 1000;
    } while (used < 100);
    return used / calls;
  };
  for (const [name, [make, redacted]] of Object.entries(shapes)) {
    const small = make(16384), large = make(65536);
    assert.equal(sanitizeText(small, 1048576).redacted, redacted, name);
    const ratios = [];
    for (let round = 0; round < 7; round++) ratios.push(cpu(large) / cpu(small));
    const median = ratios.sort((a, b) => a - b)[3];
    assert.ok(median <= 6, name + ': ' + ratios.join(', '));
  }
});

test('yaml sequences redact the same in decoded JSON', () => {
  const cases = contract.cases.filter(sample => sample.id.startsWith('yaml-sequence-') && sample.must_remove.length);
  assert.ok(cases.length >= 20);
  for (const sample of cases) {
    const direct = sanitizeText(sample.input).value;
    const result = sanitizeText(JSON.stringify({ config: sample.input, n: 'keep-json' }));
    assert.equal(result.redacted, true, sample.id);
    assert.deepEqual(JSON.parse(result.value), { config: direct, n: 'keep-json' }, sample.id);
  }
});

test('redacted JSON levels at the capture size stay within 400 ms of CPU', () => {
  const pipe = size => {
    let text = '-';
    for (let index = 0; text.length < size; index++) text += 'n' + index + '=|';
    return text.slice(0, size);
  };
  const names = size => {
    let text = '';
    for (let index = 0; ; index++) {
      const name = 'n' + index + '=';
      if (text.length + name.length > size) return text + ' '.repeat(size - text.length);
      text += name;
    }
  };
  // The heaviest accepted shapes and the deepest ones, which the budget rejects.
  const shapes = [[1, true, true], [2, false, true], [4, true, 'invalid_capture_text'], [4, false, 'invalid_capture_text']];
  for (const [family, sample] of Object.entries({ distinct_pipe: pipe, distinct_names: names })) {
    for (const [depth, trigger, expected] of shapes) {
      const nested = size => {
        let value = sample(size);
        for (let level = 0; level < depth; level++) value = stableLevel(value, trigger);
        return value;
      };
      let low = 0, high = 100000;
      while (low < high) {
        const middle = Math.floor((low + high + 1) / 2);
        if (Buffer.byteLength(nested(middle)) <= 100000) low = middle;
        else high = middle - 1;
      }
      const input = nested(low);
      let elapsed;
      for (let attempt = 0; attempt < 3; attempt++) {
        const start = process.cpuUsage();
        let outcome;
        try {
          const result = sanitizeText(input);
          assert.ok(!result.value.includes('mp_' + 'F'.repeat(43)), family);
          outcome = result.redacted;
        } catch (error) {
          outcome = error.code;
        }
        const used = process.cpuUsage(start);
        assert.equal(outcome, expected, family + ' ' + depth + ' ' + trigger);
        elapsed = (used.user + used.system) / 1000;
        if (elapsed <= 400) break;
      }
      assert.ok(elapsed <= 400, family + ' ' + depth + ' ' + trigger + ' ' + elapsed + ' ms of CPU');
    }
  }
});

test('duplicate keys spend the decoded budget', () => {
  // Without the three shadowed keys this text would fit its 4x allowance.
  const key = 'k'.repeat(400);
  let input = '{' + [0, 1, 2, 3].map(index => '"' + key + '":' + index).join(',') + ',"f":""}';
  for (let level = 0; level < 4; level++) input = JSON.stringify(input);
  assert.throws(() => sanitizeText(input), { code: 'invalid_capture_text' });
});

test('stable text keeps a valid inner JSON with an escaped backslash', () => {
  const input = JSON.stringify({ msg: '{"token":"mp_' + 'F'.repeat(43) + '","token":null}', b: 'C:\\' });
  const { value } = sanitizeText(input);
  assert.deepEqual(JSON.parse(value), { msg: '{"token":null}', b: 'C:\\' });
});

test('scanning many token-like JSON keys bounds the total text copied', () => {
  function copied(count) {
    const keys = new Set(Array.from({ length: count }, (_, index) =>
      String(index).padStart(5, '0') + 'xeyJ'.repeat(120)));
    const input = JSON.stringify(Object.fromEntries(Array.from(keys, key => [key, 'plain'])));
    const original = String.prototype.slice;
    let length = 0;
    String.prototype.slice = function (...args) {
      const result = original.apply(this, args);
      if (keys.has(this)) length += result.length;
      return result;
    };
    try {
      assert.deepEqual(sanitizeText(input), { value: input, redacted: false });
    } finally {
      String.prototype.slice = original;
    }
    return length;
  }
  for (const count of [48, 192]) {
    const length = copied(count);
    assert.ok(length <= 12 * count * 485, JSON.stringify({ count, length }));
  }
});

test('budget validation still visits members redacted by entropy', () => {
  const token = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.repeat(8);
  let wire = { key: token };
  for (let layer = 0; layer < 5; layer++) wire = JSON.stringify(wire);
  assert.throws(() => validateSerializedCapture(wire), { code: 'invalid_capture_text' });
});

test('budget validation visits curl argv without redacting its password', () => {
  const wire = JSON.stringify(['curl', '-u', 'password=":fixture']);
  assert.doesNotThrow(() => validateSerializedCapture(wire));
});

test('shared token boundaries', () => {
  const boundaries = validateContractMetadata(contract);
  for (const [prefix, parts] of boundaries.tokens) {
    const token = parts.join('');
    for (const separator of boundaries.separators) {
      const value = 'line' + separator + prefix + token;
      assert.deepEqual(sanitizeText(value), { value: 'line' + separator + prefix + '[REDACTED]', redacted: true },
        JSON.stringify([separator, prefix, parts[0].slice(0, 6)]));
    }
    const value = 'insideWordX' + prefix + token;
    assert.deepEqual(sanitizeText(value), { value, redacted: false });
    if (parts[0] === 'ghp_') {
      const insideUnicodeWord = '\u00e9' + token;
      assert.deepEqual(sanitizeText(insideUnicodeWord), { value: insideUnicodeWord, redacted: false });
    }
    if (parts[0] === 'AKIA') {
      assert.deepEqual(sanitizeText('x' + token), { value: 'x[REDACTED]', redacted: true });
    }
  }
});

test('rejects unclosed triple and escaped assignments and non-ASCII tag whitespace', () => {
  for (const value of ['password="""example-value', 'password=\\"""']) {
    assert.throws(() => sanitizeText(value), { code: 'invalid_secret_assignment' });
  }
  assert.throws(() => sanitizeText('<private\u00a0>hidden</private>'), { code: 'invalid_private_block' });
});

test('shared redaction cases', async t => {
  validateContractMetadata(contract);
  assert.throws(() => validateContractMetadata({ ...contract, schema: 'kairos/redaction-cases/v1' }));
  assert.ok(Array.isArray(contract.cases) && contract.cases.length >= 40);
  const seen = new Set();
  let unchanged = 0;
  for (const sample of contract.cases) {
    const fields = ['id', 'input', 'must_keep', 'must_remove'];
    if (Object.hasOwn(sample, 'error')) fields.push('error');
    if (Object.hasOwn(sample, 'expect')) fields.push('expect');
    if (Object.hasOwn(sample, 'expect_server')) fields.push('expect_server');
    // client_pending (T-107) marks cases an older client may skip; kairos-mem 1.0 runs them all.
    if ('client_pending' in sample) assert.equal(sample.client_pending, 'kairos-mem');
    assert.deepEqual(Object.keys(sample).filter(key => key !== 'client_pending').sort(), fields.sort());
    assert.ok(typeof sample.id === 'string' && sample.id && !seen.has(sample.id));
    seen.add(sample.id);
    assert.ok(typeof sample.input === 'string' && sample.input);
    for (const parts of [sample.must_remove, sample.must_keep]) {
      assert.ok(Array.isArray(parts));
      for (const part of parts) assert.ok(typeof part === 'string' && part && sample.input.includes(part));
    }
    if (Object.hasOwn(sample, 'expect')) assert.equal(typeof sample.expect, 'string');
    if (Object.hasOwn(sample, 'expect_server')) {
      assert.equal(sample.expect_server.replaceAll('[REDACTADO]', '[REDACTED]'),
        sample.expect.replaceAll('[REDACTADO]', '[REDACTED]'), sample.id);
    }
    if (Object.hasOwn(sample, 'error')) {
      assert.equal(typeof sample.error, 'string');
      await t.test(sample.id, () => assert.throws(() => sanitizeText(sample.input), { code: sample.error }));
      continue;
    }
    if (!sample.must_remove.length) {
      assert.equal(sample.expect, sample.input);
      unchanged++;
    }
    // The client refuses the whole of a text with half of a surrogate pair, also inside a JSON string: stricter than the server.
    if (sample.id === 'markdown-half-of-a-surrogate-pair') {
      await t.test(sample.id, () => assert.throws(() => sanitizeText(sample.input), { code: 'invalid_capture_text' }));
      continue;
    }
    await t.test(sample.id, () => {
      const { value, redacted } = sanitizeText(sample.input);
      assert.equal(redacted, sample.must_remove.length > 0);
      for (const part of sample.must_remove) assert.ok(!value.includes(part), 'forbidden substring survived');
      for (const part of sample.must_keep) assert.ok(value.includes(part), 'required substring was removed');
      if (Object.hasOwn(sample, 'expect')) assert.equal(value, sample.expect);
      assert.deepEqual(sanitizeText(value), { value, redacted: false });
    });
  }
  assert.ok(unchanged >= 15);
});

test('shared payload cases: a whole capture is scanned in one order and an open block hides what follows', async t => {
  const contract = JSON.parse(readFileSync(new URL('../../vendor/kairos/redaction-cases.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(contract.payload_cases) && contract.payload_cases.length >= 10);
  for (const sample of contract.payload_cases) {
    await t.test(sample.id, () => {
      if (sample.error) { assert.throws(() => sanitizePayload(sample.payload), { code: sample.error }); return; }
      const result = sanitizePayload(sample.payload);
      assert.deepEqual(result.value, sample.expect);
      assert.equal(result.private, sample.private);
      for (const secret of sample.must_remove) assert.equal(JSON.stringify(result.value).includes(secret), false, secret);
    });
  }
});

test('a comment that ends the text does not send the search for a list back to its start', () => {
  assert.equal(sanitizeText('# Plan\n\n- one\n- two\n\nPassword:\n## Pending').value, '# Plan\n\n- one\n- two\n\nPassword:\n[REDACTED] Pending');
  assert.equal(sanitizeText('# Plan\n\n- one\n\ntoken: Qx7a\n\nText.\n\nPassword:\n## Pending').value, '# Plan\n\n- one\n\ntoken: [REDACTED]\n\nText.\n\nPassword:\n[REDACTED] Pending');
});
