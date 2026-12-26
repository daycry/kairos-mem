// Conformance of the CLI contract v1 (contracts/cli/v1): every example matches its schema
// and its exit code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { EXIT, SCHEMAS, validate } from './helpers/json-schema.mjs';

const DIR = new URL('../contracts/cli/v1/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, DIR), 'utf8'));
const examples = readdirSync(new URL('examples/', DIR)).filter(name => name.endsWith('.json')).sort();

test('the exit codes are distinct and none is 0 or 1', () => {
  const codes = Object.values(EXIT.errors);
  assert.equal(EXIT.contract, '1');
  assert.equal(EXIT.success, 0);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) assert.ok(code > 1 && code < 126, `exit ${code}`);
});

test('the error schema lists exactly the codes of exit-codes.json', () => {
  assert.deepEqual([...SCHEMAS.error.properties.error.properties.code.enum].sort(), Object.keys(EXIT.errors).sort());
});

test('there is at least one example per schema and per error code', () => {
  const loaded = examples.map(name => read(`examples/${name}`));
  for (const schema of Object.keys(SCHEMAS)) assert.ok(loaded.some(example => example.schema === schema), schema);
  for (const code of Object.keys(EXIT.errors)) assert.ok(loaded.some(example => example.stdout?.error?.code === code), code);
});

for (const name of examples) {
  test(`example ${name} matches its schema and exit code`, () => {
    const example = read(`examples/${name}`);
    assert.ok(Object.hasOwn(SCHEMAS, example.schema), `unknown schema ${example.schema}`);
    assert.ok(Array.isArray(example.command) && example.command.length > 0);
    assert.deepEqual(validate(SCHEMAS[example.schema], example.stdout), []);
    const expected = example.schema === 'error' ? EXIT.errors[example.stdout.error.code] : EXIT.success;
    assert.equal(example.exit, expected);
    if (example.schema !== 'token') assert.doesNotMatch(JSON.stringify(example), /"token"\s*:/, 'only `token` prints a token');
  });
}

test('the validator rejects what the contract forbids', () => {
  assert.notDeepEqual(validate(SCHEMAS.version, { version: '1.0.0', contract: 1 }), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { logged_in: true, resource: null, project_id: null, scopes: ['admin'], expires_at: null, capture: false }), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { logged_in: true }), []);
  const status = read('examples/status.logged-in-capturing.json').stdout;
  assert.deepEqual(validate(SCHEMAS.status, status), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { ...status, permissions: ['delete'] }), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { ...status, kind: 'session' }), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { ...status, features: { server_extraction: false } }), []);
  assert.notDeepEqual(validate(SCHEMAS.status, { ...status, checked_at: 'yesterday' }), []);
  assert.notDeepEqual(validate(SCHEMAS.token, { token: '', expires_at: '2027-03-16T10:00:00Z' }), []);
  assert.notDeepEqual(validate(SCHEMAS.token, { token: 'x', expires_at: 'next year' }), []);
  assert.notDeepEqual(validate(SCHEMAS['call-result'], { content: 'text', isError: false }), []);
  assert.notDeepEqual(validate(SCHEMAS.error, { error: { code: 'teapot', message: 'x' } }), []);
  assert.notDeepEqual(validate(SCHEMAS.error, { error: { code: 'usage', message: 'x' }, token: 'leak' }), []);
  assert.notDeepEqual(validate(SCHEMAS.error, { error: { code: 'transient', message: 'x', http_status: 99 } }), []);
});

test('T33 C5 version negotiation is documented', () => {
  assert.deepEqual(SCHEMAS.version.properties.contracts, { type: 'object', additionalProperties: { type: 'string' } });
  assert.deepEqual(read('examples/version.ok.json').stdout.contracts, { cli: '1', memory: '1', enricher: '1' });
});
test('T33 C13 status describes actual refreshes', () => {
  assert.doesNotMatch(SCHEMAS.status.description, /after a successful/);
});
