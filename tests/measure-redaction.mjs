// Cost-only fixtures for the client redaction rules. No network or stored data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { sanitizeText, sanitizeTree, secretName } from '../lib/privacy.mjs';
import { MAX_REQUEST } from '../lib/mcp.mjs';

const opaque = 'rG7k9Mo4Wq2Xh6Ts8Zb3Jf5Ln1Pv';
const filler = 'fixture content without credentials ';
export const current = {
  unicode_escapes: filled('', '\\u0041'),
  unicode_escapes_assignment: escapeChainAssignment,
  private_blocks: 'public < private><private>fixture</private>< / private> visible\n',
  pem: ['', 'RSA ', 'EC ', 'DSA ', 'OPENSSH ', 'ENCRYPTED ']
    .map(kind => '-----BEGIN ' + kind + 'PRIVATE KEY-----\nfixture\n-----END ' + kind + 'PRIVATE KEY-----\n').join(''),
  openai: ['', 'proj-', 'svcacct-'].map(kind => 'sk-' + kind + opaque + opaque + '\n').join(''),
  aws: 'AKIA1234567890ABCDEF\n',
  provider: 'ghp_' + opaque + ' github_pat_' + opaque + ' AIza' + opaque + opaque + ' xoxb-' + opaque + '\n',
  bearer: 'Authorization: Bearer ' + opaque + opaque + '\n',
  bearer_jwt: 'Authorization: Bearer eyJ' + [opaque, opaque, opaque].join('.') + '\n',
  jwt: 'id eyJ' + [opaque, opaque, opaque].join('.') + '\n',
  dsn: 'postgresql://fixture:synthetic@service.invalid/app\n',
  public_url: 'https://service.invalid/guide-v1/reference.html email@example.invalid\n',
  nested_url: 'https://service.invalid/?next=amqp://fixture:demo@broker.invalid/app\n',
  assignment: 'FIXTURE_TOKEN="example-placeholder-value"\nfixture_token=local-value\n',
  placeholder: 'FIXTURE_TOKEN="example-placeholder-value"\n',
  escaped_assignment: String.raw`entry {\"APP_\u0054OKEN\":\"fixture\"}` + '\n',
  structured_text: jsonArray('{"fixture_token":"' + opaque.repeat(6) + '","note":"public fixture"}'),
  plain_text: 'Public docs for version 2.1: // alpha-beta; group=users, path=C:\\fixture\\docs\n',
};

function filled(prefix, unit, suffix = '') {
  return bytes => {
    const length = bytes - Buffer.byteLength(prefix + suffix);
    return prefix + unit.repeat(Math.ceil(length / unit.length)).slice(0, length) + suffix;
  };
}

function escapeChainAssignment(bytes) {
  const count = Math.floor((bytes - 2) / 6);
  return ' '.repeat((bytes - 2) % 6) + '\\u0041'.repeat(count) + '=x';
}

function jsonArray(sample) {
  return bytes => {
    const entry = sample + ',';
    const count = Math.floor((bytes - 1) / entry.length);
    return '[' + entry.repeat(count - 1) + sample + ']' + ' '.repeat((bytes - 1) % entry.length);
  };
}

// Dense near-misses and long single fields complement the successful current
// cases above.
export const textStress = {
  dotted_names: filled('', 'a.'),
  dsn_colons: filled('x://', ':'),
  dsn_repeated: filled('', 'a://u:p'),
  dsn_pairs: filled('x://', 'a:'),
  userinfo_without_scheme: filled('', 'a:b@'),
  assignment_chain: filled('', 'token='),
  pem_missing_end: filled('-----BEGIN PRIVATE KEY-----\n', 'a'),
  private_unclosed: filled('', '<private>'),
  backslashes: filled('', '\\'),
  backslashes_assignment: filled('', '\\', 'password=x'),
  quote_unclosed: filled('password="', '\\'),
  private_open_spacing: filled('<', ' ', 'private'),
  private_candidate_near_miss: filled('<', ' ', 'public'),
  private_close_spacing: filled('<private>< /', '\t', 'private>'),
  private_tail_spacing: filled('<private', ' ', 'x'),
  pem_nested_openers: filled('', '-----BEGIN ENCRYPTED PRIVATE KEY-----\n'),
  dsn_long_scheme: filled('', 'a.+-1', '://user:fixture@host'),
  dsn_long_host: filled('x://u:p@', 'h'),
  dsn_host_chain: filled('', 'h://u:p@', 'h'),
  jwt_dash: filled('', 'eyJ-'),
  openai_long: filled('sk-svcacct-', 'A'),
  aws_near_misses: 'AKIA' + 'A'.repeat(15) + ' AKIA' + 'B'.repeat(17) + ' ',
  provider_long: filled('github_pat_', 'A_'),
  bearer_spacing: filled('Bearer ', ' \t', opaque),
  bearer_jwt_fallback: filled('Bearer eyJ', 'A', '.abcdefgh.i'),
  jwt_long: filled('eyJabcdefgh.', 'A', '.abcdefgh'),
  name_width: 'a'.repeat(122) + '_TOKEN=x\n' + 'a'.repeat(123) + '_TOKEN=x\n'
    + String.raw`entry {\\"APP_\u0054OKEN\\"=x}` + '\n',
  name_spacing: filled('FIXTURE_TOKEN', ' ', '=value'),
  name_quote_run: filled('prefix ', '\\', '"FIXTURE_TOKEN"=value'),
  name_close_quote_run: filled('prefix "FIXTURE_TOKEN', '\\', '"=value'),
  escape_assignments_dense: '\\u0041'.repeat(128) + '=x\n',
  assignment_spacing: filled('token:', ' ', 'value'),
  assignment_quote_run: filled('token=', '\\', "'value'"),
  assignment_quote_parity: filled('token="', '\\"', 'finish"'),
  assignment_close_slashes: filled('token="', '\\', '"'),
  assignment_unquoted_long: filled('token=', 'a', '&}\r\n]"\''),
  placeholder_forms: 'token="[REDACTED]"\ntoken="[REDACTADO]"\ntoken=REDACTED\n'
    + 'token=REDACTADO\ntoken=changeme\ntoken=replace-me\ntoken=replace_me\ntoken=replace me\n'
    + 'token=example-placeholder-value\ntoken=<REDACTED>\ntoken=<SECRET>\ntoken=<PASSWORD>\n'
    + 'token=<TOKEN>\ntoken=<API_KEY>\ntoken=<YOUR_TOKEN>\ntoken=${VALUE},\ntoken=${VALUE};\n'
    + 'token=${VALUE}&\ntoken=${VALUE}}\ntoken=${VALUE}]\ntoken=${VALUE}"\n'
    + "token=${VALUE}'\ntoken=${VALUE}x\n",
  placeholder_prefix_long: filled('token=${', 'A', '}x'),
  placeholder_variable_long: filled('token="${', 'A', '}"'),
  placeholder_angle_long: filled('token="<YOUR_', 'A_', '>"'),
  json_prefix_spacing: filled('', ' ', '{'),
  json_depth: filled('['.repeat(17) + '{"token":"fixture"}' + ']'.repeat(17), ' '),
  json_nodes: bytes => '[' + '0,'.repeat(Math.floor((bytes - 3) / 2)) + '0]' + ' '.repeat((bytes - 3) % 2),
  surrogate_high: filled('', 'a', '\ud800'),
  surrogate_low: filled('', 'a', '\udc00'),
};

export const textErrors = {
  pem_missing_end: 'invalid_private_key_block',
  private_unclosed: 'invalid_private_block',
  quote_unclosed: 'invalid_secret_assignment',
  private_open_spacing: 'invalid_private_block',
  private_tail_spacing: 'invalid_private_block',
  pem_nested_openers: 'invalid_private_key_block',
  assignment_quote_run: 'invalid_secret_assignment',
  json_depth: 'capture_tree_too_large',
  surrogate_high: 'invalid_capture_text',
  surrogate_low: 'invalid_capture_text',
};

export const phase8PatternStress = {
  ...Object.fromEntries(['sk_live_', 'sk_test_', 'rk_live_', 'glpat-', 'hf_', 'npm_', 'mp_']
    .map(prefix => ['prefix_' + prefix.replace(/[_-]$/, ''), filled(prefix, 'F', '_fixture')])),
  ...Object.fromEntries(['KEY', 'PASS', 'PASSWD', 'PWD', 'SECRET', 'TOKEN']
    .map(suffix => ['name_' + suffix.toLowerCase(), 'FIXTURE_' + suffix + '="example-placeholder-value"\n'])),
  curl_short: filled('curl -u fixture:', 'F'),
  curl_long: filled('curl --user fixture:', 'F'),
  curl_equals: filled('curl --user=fixture:', 'F'),
  curl_combined: 'curl -JLOu fixture:example-value --verbose\n',
  curl_attached: 'curl -4juuser:example-value --verbose\n',
  encoded_token_boundaries: 'entry\\n' + 'mp_' + 'F'.repeat(43) + '\n',
  basic_multiline: 'Authorization: Basic Wm9yNG9u\n  YnByM2Q=\n',
  triple_quoted_secret: 'password="""fixture\nexample-value"""\n',
  yaml_block_secret: 'password: |-\n  fixture\n  example-value\nnext: public\n',
  arrow_assignment: "'password' => 'example-value'\n",
  entropy_contexts: ['key', 'auth', 'sig', 'hmac', 'pat'].map(name => name + '="' + opaque + '"\n').join(''),
  curl_many_flags: filled('curl ', '--user=fixture '),
  basic_header: filled('Authorization: Basic ', 'F', '%%%'),
  embedded_json_scalar: filled('prefix {"token":', '7', ',"x":1}'),
  trailing_escaped_assignment: filled('token=', 'F', '\\"'),
  entropy_long_candidate: filled('key=', 'aB2_'),
  entropy_dense_candidates: 'key=' + opaque + '\n',
  entropy_repeated_context: filled('', 'key='),
};

export const escapedNameStress = {
  u20_names: filled('', '\\u0020a'.repeat(64) + '='),
  pct_names_long: filled('', '%20' + 'a'.repeat(120) + '='),
  esc_names_long: filled('%', 'a'.repeat(126) + 'b='),
};

// Named secret forms without a separator after the name: environment
// setters, indexed assignments, shell set commands and XML settings.
export const namedFormStress = {
  named_index_chain: filled('', "['DB_PASS']=x\n"),
  named_index_near_misses: filled('', "[ 'DB_PASS' ] "),
  named_setter_chain: filled('', "setenv('DB_PASS','x')\n"),
  named_setter_open: filled('', 'setenv( '),
  named_shell_set_flags: filled('set', ' -x'),
  named_shell_set_lines: filled('', '\nset DB_PASS x;set '),
  named_xml_element_chain: filled('', '<password>x</password>'),
  named_xml_element_open: filled('', '<password>'),
  named_xml_element_text: filled('<password>', 'a', '</passwor>'),
  named_xml_element_attributes: filled('<password ', 'a=1 '),
  named_xml_setting_chain: filled('', 'key="DB_PASS" value='),
  named_shell_set_long_flags: filled('set', ' --export'),
  named_env_item_chain: filled('', 'Set-Item Env:DB_PASS x\n'),
  named_env_item_open: filled('', 'Set-Item -Path '),
  named_xml_namespaced_chain: filled('', '<db:password>x</db:password>'),
  named_xml_namespaced_open: filled('', '<db:password>'),
  named_xml_prefix_near_misses: filled('', '<aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  named_xml_attribute_chain: filled('', '<property name="password">x</property>'),
  named_xml_attribute_open: filled('', '<entry key="db.password">'),
  named_xml_attribute_keys: filled('<a ', 'key="password" ', '>x</a>'),
  named_xml_attribute_unclosed: filled('<a ', 'name="password" '),
  named_xml_value_before_key_chain: filled('', '<add value="x" key="DB_PASS"/>'),
  named_xml_value_attributes: filled('<a ', 'value="x" ', 'key="password">'),
  named_append_chain: filled('', 'DB_PASS+=x '),
  named_placeholder_chain: filled('DB_PASS=', '${A}'),
  named_placeholder_values: filled('', 'DB_PASS=a${A}} '),
  named_brace_values: filled('', 'DB_PASS=a} '),
};

const secretNames = 'password passwd pwd passphrase secret token credential credentials apiKey api_key '
  + 'accessKey accessKeyId access_key_id secret-access-key access.token clientSecret private_key '
  + 'connection_string authorization cookie dsn pgpassword';

export function withExpectedError(rule, errorCode) {
  return text => {
    const expected = typeof errorCode === 'function' ? errorCode(text) : errorCode;
    if (!expected) return rule(text);
    try {
      rule(text);
    } catch (error) {
      if (error.code === expected) return;
      throw error;
    }
    assert.fail('Expected ' + expected);
  };
}

const sizes = [16384, 32768, 65536, MAX_REQUEST];
const timeout = 30000;

export function costInput(sample, bytes) {
  if (typeof sample === 'function') return sample(bytes);
  const rest = bytes % sample.length;
  return sample.repeat(Math.floor(bytes / sample.length)) + filler.repeat(Math.ceil(rest / filler.length)).slice(0, rest);
}

function costCases() {
  const cases = Object.entries({ ...current, ...phase8PatternStress, ...escapedNameStress })
    .map(([pattern, sample]) => ['current', pattern, sanitizeText, sample]);
  for (const [pattern, sample] of Object.entries(textStress)) {
    const expected = pattern === 'json_nodes'
      ? text => text.length >= 20001 ? 'capture_tree_too_large' : undefined
      : textErrors[pattern];
    cases.push(['current', pattern, expected ? withExpectedError(sanitizeText, expected) : sanitizeText, sample]);
  }
  cases.push(
    ['current', 'secret_name_normalization', text => text.split(' ').map(secretName),
      filled('', secretNames + String.raw` aB.c-D a\\u0054OKEN \u0054OKEN \U0054OKEN `)],
    ['current', 'secret_name_long_escape', secretName, filled('', '\\', 'u0054OKEN')],
    ['current', 'secret_name_suffix', secretName, filled('', 'a_bC.', '_token')],
    ['current', 'sensitivity_walk', withExpectedError(text => sanitizeTree(JSON.parse(text)),
      text => text.length > 120000 ? 'capture_body_too_large' : undefined),
    jsonArray('{"nested":[{"apiKey":"REDACTED","label":"' + 'ordinary content '.repeat(6) + '"}]}')],
  );
  return cases;
}

// Windows reports CPU time in roughly 15 ms ticks. Accumulate at least
// three ticks before computing a per-call time.
export function cpuMicrosecondsPerCall(rule, input) {
  const minimumCpu = process.platform === 'win32' ? 45000 : 4000;
  const batchSize = Math.ceil(MAX_REQUEST / Buffer.byteLength(input));
  const start = process.cpuUsage();
  let calls = 0, cpu;
  do {
    for (let rep = 0; rep < batchSize; rep++) rule(input);
    calls += batchSize;
    cpu = process.cpuUsage(start);
  } while (cpu.user + cpu.system < minimumCpu);
  return (cpu.user + cpu.system) / calls;
}

function measureSample(group, pattern, bytes) {
  const [, , rule, sample] = costCases().find(([g, p]) => g === group && p === pattern);
  const input = costInput(sample, bytes);
  assert.equal(Buffer.byteLength(input), bytes);
  const repeats = MAX_REQUEST / bytes;
  // Warm each isolated process with the same byte volume at every size.
  for (let rep = 0; rep < 4 * repeats; rep++) rule(input);
  const measurements = [];
  let worst = 0;
  for (let batch = 0; batch < 3; batch++) {
    let elapsed = 0;
    for (let rep = 0; rep < repeats; rep++) {
      const start = performance.now();
      rule(input);
      const duration = (performance.now() - start) / 1000;
      elapsed += duration;
      worst = Math.max(worst, duration);
    }
    measurements.push(elapsed / repeats);
  }
  measurements.sort((left, right) => left - right);
  const cpu = Array.from({ length: 3 }, () => cpuMicrosecondsPerCall(rule, input));
  cpu.sort((left, right) => left - right);
  return { seconds: measurements[1], worst_seconds: worst, cpu_seconds: cpu[1] / 1e6 };
}

function slopeOf(points) {
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const x = points.map(row => Math.log(row.bytes));
  const y = points.map(row => Math.log(row.cpu_seconds));
  const centerX = mean(x), centerY = mean(y);
  const variance = x.reduce((sum, value) => sum + (value - centerX) ** 2, 0);
  return x.reduce((sum, value, i) => sum + (value - centerX) * (y[i] - centerY), 0) / variance;
}

function measureCost() {
  const rows = [], families = [];
  for (const [group, pattern] of costCases()) {
    const points = [];
    for (const bytes of sizes) {
      const row = { group, pattern, bytes };
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--cost-sample', group, pattern, String(bytes)],
        { encoding: 'utf8', timeout, killSignal: 'SIGKILL', windowsHide: true });
      if (child.error?.code === 'ETIMEDOUT') row.timeout = true;
      else {
        if (child.error) throw child.error;
        assert.equal(child.status, 0, child.stderr);
        Object.assign(row, JSON.parse(child.stdout));
        points.push(row);
      }
      rows.push(row);
    }
    const slope = points.length === sizes.length ? slopeOf(points) : null;
    families.push({ group, pattern, slope,
      classification: slope === null ? 'timeout' : slope > 1.3 ? 'superlinear' : 'at_most_linear' });
  }
  return { mode: 'cost', runtime: 'node', version: process.version, maximum_bytes: MAX_REQUEST,
    timeout_seconds: timeout / 1000, slope_basis: 'cpu_seconds', families, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, group, pattern, bytes] = process.argv;
  const result = mode === '--cost-sample' ? measureSample(group, pattern, Number(bytes)) : measureCost();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
