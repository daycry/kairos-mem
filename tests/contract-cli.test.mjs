// Conformance of the CLI contract v1 (contracts/cli/v1): every example matches its schema
// and its exit code. No npm dependencies: a validator for the JSON Schema subset these
// schemas use (type, required, properties, additionalProperties, items, enum, const,
// pattern, minLength, minimum, maximum, format date-time).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../contracts/cli/v1/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, DIR), 'utf8'));
const SCHEMAS = Object.fromEntries(['version', 'status', 'token', 'call-result', 'error']
  .map(name => [name, read(`${name}.schema.json`)]));
const EXIT = read('exit-codes.json');
const SUPPORTED = new Set(['$schema', '$id', 'title', 'description', 'type', 'required', 'properties',
  'additionalProperties', 'items', 'enum', 'const', 'pattern', 'minLength', 'minimum', 'maximum', 'format']);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const typeOf = value => value === null ? 'null' : Array.isArray(value) ? 'array'
  : Number.isInteger(value) ? 'integer' : typeof value;

export function validate(schema, value, at = '$') {
  const errors = [];
  for (const key of Object.keys(schema)) if (!SUPPORTED.has(key)) errors.push(`${at}: unsupported keyword ${key}`);
  if (schema.type) {
    const allowed = [].concat(schema.type), actual = typeOf(value);
    if (!allowed.includes(actual) && !(actual === 'integer' && allowed.includes('number'))) {
      return [...errors, `${at}: expected ${allowed.join('|')}, got ${actual}`];
    }
  }
  if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${at}: expected const ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) errors.push(`${at}: not in enum`);
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.format === 'date-time' && !(DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)))) errors.push(`${at}: not a date-time`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value) && schema.items) value.forEach((item, index) => errors.push(...validate(schema.items, item, `${at}[${index}]`)));
  if (typeOf(value) === 'object') {
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) errors.push(`${at}: missing ${name}`);
    for (const [name, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, name)) errors.push(...validate(schema.properties[name], item, `${at}.${name}`));
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected ${name}`);
    }
  }
  return errors;
}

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
