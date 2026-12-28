// Validator for the JSON Schema subset the CLI contract schemas use (type, required, properties,
// additionalProperties, minProperties, items, enum, const, pattern, minLength, minimum, maximum, format
// date-time). No npm dependencies.
import { readFileSync } from 'node:fs';

const SUPPORTED = new Set(['$schema', '$id', 'title', 'description', 'type', 'required', 'properties',
  'additionalProperties', 'minProperties', 'items', 'enum', 'const', 'pattern', 'minLength', 'minimum', 'maximum', 'format']);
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
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) errors.push(`${at}: fewer than ${schema.minProperties} properties`);
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) errors.push(`${at}: missing ${name}`);
    for (const [name, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, name)) errors.push(...validate(schema.properties[name], item, `${at}.${name}`));
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected ${name}`);
    }
  }
  return errors;
}


const DIR = new URL('../../contracts/cli/v1/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, DIR), 'utf8'));
export const SCHEMAS = Object.fromEntries(['version', 'status', 'token', 'call-result', 'error']
  .map(name => [name, read(`${name}.schema.json`)]));
export const EXIT = read('exit-codes.json');
