import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { patternsForTests, sanitizeText } from '../../lib/privacy.mjs';

// The pattern guard, as Kairos guards its server: V8 backtracks too, and three quadratic costs of the server came from
// single patterns (the last one a [ \t]+ before a lookahead). Every pattern of lib/privacy.mjs is read on texts that
// repeat its own words with separators, and on runs of 32-character units, at 2 KiB and at 32 KiB (sixteen times more):
// a linear read costs about 16 times more, a quadratic one about 256.
const source = readFileSync(new URL('../../lib/privacy.mjs', import.meta.url), 'utf8');

// The patterns of the module, and the ones that a function defines as a literal.
function allPatterns() {
  const patterns = new Map();
  const moduleLevel = patternsForTests();
  for (const [name, value] of Object.entries(moduleLevel)) {
    if (value instanceof RegExp) patterns.set(name, value);
    else for (const [key, pattern] of Object.entries(value)) patterns.set(`${name}.${key}`, pattern);
  }
  for (const found of source.matchAll(/^ +const ([A-Za-z_]+) = (\/.*\/[dgimsuy]*);\s*(?:\/\/.*)?$/gm)) {
    patterns.set(`local ${found[1]}`, new Function(`return ${found[2]};`)());
  }
  return patterns;
}

// The words that a pattern is made of (timeout, sudo, mysql, Set-Item, export...): what its source holds outside
// escapes, groups, classes and counts.
function patternLiterals(pattern) {
  const words = new Set();
  for (const found of pattern.source.matchAll(/\(\?:([A-Za-z|]+)\)-\(\?:([A-Za-z|]+)\)/g)) {
    for (const first of found[1].split('|')) for (const second of found[2].split('|')) words.add(`${first}-${second}`);
  }
  const plain = pattern.source
    .replace(/\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\\./g, ' ')
    .replace(/\(\?<[A-Za-z_][A-Za-z0-9_]*>|\\k<[^>]*>|\(\?<?[=!]|\(\?:/g, ' ')
    .replace(/\[\^?(?:\\.|[^\]\\])*\]|\{[0-9,]*\}/g, ' ');
  for (const found of plain.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}/g)) words.add(found[0]);
  return [...words];
}

// The words of the sets of strings of the module (the wrappers of a command, the parameters of PowerShell...): a word that
// a rule reads from a set is as much a keyword as one that a pattern holds.
function collectionWords() {
  const words = new Set();
  for (const found of source.matchAll(/new Set\(\[([^\]]*)\]\)/g)) {
    for (const word of found[1].matchAll(/'([^'\\]{3,})'/g)) words.add(word[1]);
  }
  return [...words];
}

const SEPARATORS = [' ', '=', '"', ':', '\\', '\n', '\t', '<'];
const UNIT_CHARACTERS = [' ', '\t', 'a', '"', "'", '\\', '`', '<', '>', ':', '=', '-', '\n', '\r\n', '\u00a0', '$(', '/', '.', '0', ';', '*', '_', '&'];
function units() {
  const found = [];
  for (const character of UNIT_CHARACTERS) {
    found.push(character.repeat(32).slice(0, 32), ('a' + character).repeat(16).slice(0, 32), ('x' + character.repeat(31)).slice(0, 32));
  }
  return found;
}
const repeat = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

// Apply a pattern as the code applies it: a sticky one at a position, a global one over the whole text, any other once.
function apply(pattern, text) {
  pattern.lastIndex = 0;
  if (pattern.sticky) return pattern.exec(text);
  if (pattern.global) {
    let count = 0;
    for (const found of text.matchAll(pattern)) count += found.index >= 0;
    return count;
  }
  return pattern.exec(text);
}
// The least time of one call, in milliseconds, after a few calls that let V8 compile the pattern.
function least(run, calls = 5) {
  for (let warm = 0; warm < 2; warm++) run();
  let best = Infinity;
  for (let call = 0; call < calls; call++) {
    const start = process.hrtime.bigint();
    run();
    best = Math.min(best, Number(process.hrtime.bigint() - start) / 1e6);
  }
  return best;
}
// Quadratic: each step of four times the text costs more than ten times as much (a linear read costs four times, a
// quadratic one sixteen), and the largest text takes more than half a millisecond.
function quadratic(make, run, floor) {
  const large = make(32768);
  const t32 = least(() => run(large));
  if (t32 < floor) return null;
  const t8 = least(() => run(make(8192)), 9), t2 = least(() => run(make(2048)), 15);
  const ratios = [t32 / Math.max(t8, 0.001), t8 / Math.max(t2, 0.001)];
  return ratios.every(ratio => ratio > 10) ? ratios.map(ratio => Math.round(ratio)) : null;
}

test('the guard sees every pattern of the module', () => {
  const declared = [...source.matchAll(/^const ([A-Za-z_]+) = (?:\/|new RegExp)/gm)].map(found => found[1]);
  const exported = Object.keys(patternsForTests());
  assert.deepEqual(declared.filter(name => !exported.includes(name)), []);
  assert.ok(allPatterns().size > 120);
});

test('every pattern reads repeated words and units in linear time', { timeout: 600000 }, () => {
  const slow = [];
  const generic = units();
  for (const [name, pattern] of allPatterns()) {
    const pieces = [...generic];
    for (const word of patternLiterals(pattern).slice(0, 12)) {
      pieces.push(word, '-' + word);
      for (const separator of SEPARATORS) pieces.push(word + separator);
    }
    for (const piece of pieces) {
      const ratios = quadratic(size => repeat(piece, size), text => apply(pattern, text), 0.5);
      if (ratios) slow.push([name, JSON.stringify(piece), ...ratios]);
    }
  }
  assert.deepEqual(slow, []);
});

test('the whole redaction reads every keyword repeated in linear time', { timeout: 600000 }, () => {
  const words = new Set(collectionWords());
  for (const pattern of allPatterns().values()) for (const word of patternLiterals(pattern)) words.add(word);
  const slow = [];
  const run = text => { try { sanitizeText(text, 1048576); } catch { /* the cost is what matters */ } };
  for (const word of words) {
    for (const separator of [' ', '=', '"']) {
      const ratios = quadratic(size => repeat(word + separator, size), run, 20);
      if (ratios) slow.push([word, JSON.stringify(separator), ...ratios]);
    }
  }
  assert.deepEqual(slow, []);
});
