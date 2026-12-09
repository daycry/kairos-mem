// Cost-only fixtures for the client redaction rules. No network or stored data.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { sanitizeText } from '../lib/privacy.mjs';
import { MAX_REQUEST } from '../lib/mcp.mjs';

const opaque = 'rG7k9Mo4Wq2Xh6Ts8Zb3Jf5Ln1Pv';
const filler = 'fixture content without credentials ';
const current = {
  private_blocks: '<private>synthetic fixture</private> ',
  pem: '-----BEGIN PRIVATE KEY-----\nZml4dHVyZQ==\n-----END PRIVATE KEY-----\n',
  token_formats: 'sk-proj-' + opaque + opaque + ' ghp_' + opaque + ' AKIA1234567890ABCDEF ',
  bearer_and_jwt: 'Bearer eyJ' + [opaque, opaque, opaque].join('.') + '\n',
  dsn: 'postgresql://fixture:synthetic@service.invalid/app\n',
  assignment: 'FIXTURE_TOKEN="example-placeholder-value"\n',
};
const candidateRules = {
  assignment_names: [/(?<![\w.-])[A-Za-z][A-Za-z0-9_]{0,63}[ \t]{0,16}[:=][ \t]{0,16}["']?[A-Za-z0-9_-]+/g,
    'FIXTURE_KEY=' + opaque + '\nFIXTURE_PASS=' + opaque + '\n'],
  provider_prefixes: [/\b(?:sk_live_|sk_test_|rk_live_|glpat-|hf_|npm_|mp_)[A-Za-z0-9_-]{16,}/g,
    ['sk_live_', 'sk_test_', 'rk_live_', 'glpat-', 'hf_', 'npm_', 'mp_'].map(prefix => prefix + opaque).join(' ') + ' '],
  curl_user: [/\bcurl(?=[ \t])[^\r\n]{0,256}?[ \t](?:-u|--user)(?:[ \t]{1,16}|=)["']?[^\s"'<>]+/g,
    'curl --silent --user fixture:synthetic https://service.invalid\n'],
  basic_auth: [/\bAuthorization[ \t]{0,16}:[ \t]{0,16}Basic[ \t]{1,16}[A-Za-z0-9+/]+={0,2}/gi,
    'Authorization: Basic Zml4dHVyZTpzeW50aGV0aWM=\n'],
};

function entropyCandidates(text) {
  const contexts = /(?<![\w.-])([A-Za-z][A-Za-z0-9_]{0,63})["']?[ \t]{0,16}[:=][ \t]{0,16}["']?([^ \t\r\n"'\x60,;<>]+)/g;
  let found = 0;
  for (const [, name, value] of text.matchAll(contexts)) {
    if (value.length < 24 || !/(?:^|_)(?:password|passwd|passphrase|secret|token|key|credential)$/i.test(name)
      || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)
      || /^(?:[0-9a-f]{64}|[0-9a-f]{7,40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)) continue;
    const counts = new Map();
    for (const character of value) counts.set(character, 1 + (counts.get(character) ?? 0));
    let score = Math.log2(value.length);
    for (const count of counts.values()) score -= count * Math.log2(count) / value.length;
    if (score >= 4.7) found++;
  }
  return found;
}

function countMatches(pattern, text) {
  let matches = 0;
  for (const match of text.matchAll(pattern)) if (match[0]) matches++;
  return matches;
}

const rows = [];
function timeRule(group, pattern, rule, sample) {
  for (const bytes of [MAX_REQUEST / 64, MAX_REQUEST / 8, MAX_REQUEST / 2, MAX_REQUEST]) {
    const rest = bytes % sample.length;
    const text = sample.repeat(Math.floor(bytes / sample.length)) + filler.repeat(Math.ceil(rest / filler.length)).slice(0, rest);
    const measurements = [];
    for (let rep = 0; rep < 3; rep++) {
      const start = performance.now();
      rule(text);
      measurements.push((performance.now() - start) / 1000);
    }
    measurements.sort((left, right) => left - right);
    rows.push({ group, pattern, bytes, seconds: +measurements[1].toFixed(6), worst_seconds: +measurements[2].toFixed(6) });
  }
}
for (const [pattern, sample] of Object.entries(current)) timeRule('current', pattern, sanitizeText, sample);
for (const [pattern, [rule, sample]] of Object.entries(candidateRules)) {
  assert.ok(countMatches(rule, sample));
  timeRule('candidate', pattern, text => countMatches(rule, text), sample);
}
assert.equal(entropyCandidates('API_TOKEN=' + opaque), 1);
timeRule('candidate', 'entropy', entropyCandidates, 'path=/srv/fixture/reference API_TOKEN=' + opaque + '\n');
process.stdout.write(JSON.stringify({ mode: 'cost', runtime: 'node', version: process.version, maximum_bytes: MAX_REQUEST, rows }, null, 2) + '\n');
