// Privacy runs before disk, IPC capture persistence and remote retrieval queries.
import { fail, KairosError } from './errors.mjs';

const knownSecretName = /(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credentials?|api_?key|access_?key(?:_id)?|secret_access_key|access_token|client_secret|private_key|connection_string|authorization|cookie|dsn)$|^pgpassword$/i;
const nonSecretKeys = new Set([
  'public', 'cache', 'partition', 'foreign', 'idempotency', 'primary',
  'sort', 'hash', 'range', 'row', 'cluster',
].map(name => name + '_key'));
const passSuffix = /_pass$/i;
const keyWhitespace = /[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
function trimKey(key) {
  let start = 0, end = key.length;
  while (start < end && keyWhitespace.test(key[start])) start++;
  while (end > start && keyWhitespace.test(key[end - 1])) end--;
  return key.slice(start, end);
}
const booleanValue = /^(?:true|false)$/i;
const nameEscapes = /(?<!\\)\\+u([0-9a-fA-F]{4})/g;
const camelCase = /([a-z0-9])([A-Z])/g;
const namePunctuation = /[.-]/g;
function normalizeName(key) {
  if (key.includes('\\')) key = key.replace(nameEscapes, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return trimKey(key).replace(camelCase, '$1_$2').replace(namePunctuation, '_');
}
function isSecretName(name) {
  return knownSecretName.test(name) || (/_(?:key|pass)$/i.test(name) && !nonSecretKeys.has(name.toLowerCase()));
}
export function secretName(key) {
  return isSecretName(normalizeName(key));
}
function secretMember(key, value) {
  if (value === null || value === '') return false;
  const name = normalizeName(key);
  if (!isSecretName(name)) return false;
  if (typeof value === 'string' && placeholder(value)) return false;
  return !(passSuffix.test(name) && (typeof value === 'boolean' || (typeof value === 'string' && booleanValue.test(value))));
}
const placeholderOpen = /^\$\{[A-Za-z_][A-Za-z0-9_]*$/;
const placeholder = value => /^(?:\[(?:REDACTED|REDACTADO)\]|REDACTED|REDACTADO|changeme|replace[_ -]?me|example-placeholder-value|<(?:REDACTED|SECRET|PASSWORD|TOKEN|API_KEY|YOUR_[A-Z_]+)>|\$\{[A-Za-z_][A-Za-z0-9_]*\})$/i.test(value);

const nameInitial = /[A-Za-z_]/;
const nameCharacter = /[A-Za-z0-9_.-]/;
const hex = /^[A-Fa-f0-9]{4}$/;
const isQuote = character => character === '"' || character === "'";

function backslashStart(value, end) {
  while (end && value[end - 1] === '\\') end--;
  return end;
}

const csiPrefixes = ['\x1b', '\\u001b', '\\u001B', '\\x1b', '\\x1B', '\\e', '\\033'];

function nameBoundaries(value) {
  const ends = new Set();
  if (!/[\\%\x1b\x9b]/.test(value)) return ends;
  const encoded = /%(?:[0-9a-fA-F]{2}|[uU][0-9a-fA-F]{4})|\\(?:[abfnrtv"]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g;
  for (const match of value.matchAll(encoded)) {
    const end = match.index + match[0].length;
    ends.add(end);
    if (match[0] === '%25' && hexPair.test(value.slice(end, end + 2))) ends.add(end + 2);
  }
  const csi = /(?:(?:\x1b|\\(?:u001[bB]|x1[bB]|e|033))\[|\x9b)[ -?]*[@-~]/g;
  for (const match of value.matchAll(csi)) ends.add(match.index + match[0].length);
  return ends;
}

function escapedName(value, starts, end) {
  let tail = '', following = end;
  // Decode each chunk once, stopping after the longest possible secret suffix.
  for (const start of starts) {
    const part = value.slice(start, following).replace(nameEscapes, (_, code) => String.fromCharCode(parseInt(code, 16)));
    following = start;
    const camel = /^[A-Z]/.test(tail) && /[a-z0-9]$/.test(part);
    tail = trimKey(part.replace(camelCase, '$1_$2').replace(namePunctuation, '_') + (camel ? '_' : '') + tail);
    if (!/[delgnsty]$/i.test(tail)) break;
    if (isSecretName(tail)) return [start, tail];
    if (tail.length >= 32) break;
  }
  return null;
}

function* flagNames(value) {
  const flags = /(?:(?<![^ \t\r\n\f\v"';({])(?<dash>--?)|\$\{[A-Za-z_][A-Za-z0-9_]*:-)(?<name>[A-Za-z_][A-Za-z0-9_.-]{2,127})(?:(?<equals>=)|[ \t]+(?=[^= \t\r\n\f\v]))/dg;
  for (const flag of value.matchAll(flags)) {
    const { dash, name, equals } = flag.groups;
    if (!equals && dash !== '--') continue;
    const [start, end] = flag.indices.groups.name;
    // A Java property name can be a secret name with or without dotted segments.
    const property = dash === '-' && name.startsWith('D') && (name.includes('.') || secretName(name.slice(1)));
    yield [flag.index, start + Number(property), end, flag.index + flag[0].length, '='];
  }
}

// Named forms without a separator after the name. Each one yields the same
// tuple as an assignment, so the value rules (quotes, placeholders) still apply.
const formName = '(?<name>[A-Za-z_][A-Za-z0-9_.-]{2,127})';
// os.environ['NAME'] = v, process.env["NAME"] = v, ENV['NAME'] = v, and += v.
const indexedAssignment = new RegExp(String.raw`\[[ \t]*(?<quote>["'])` + formName + String.raw`\k<quote>[ \t]*\][ \t\u00a0\u202f\u3000]*\+?[=\uff1d\ufe66](?![=~])[ \t\u00a0\u202f\u3000]*`, 'dg');
// setenv('NAME', 'v'), os.Setenv, putenv, env::set_var, SetEnvironmentVariable,
// setdefault and System.setProperty.
const setterCall = new RegExp(String.raw`(?<![A-Za-z0-9_])(?:setenv|putenv|set_var|SetEnvironmentVariable|setdefault|setProperty)[ \t]*\([ \t]*(?<quote>["'])`
  + formName + String.raw`\k<quote>[ \t]*,[ \t]*(?=["'])`, 'dgi');
// set NAME v (cmd, fish with short or long flags) and setenv NAME v (csh) at
// the start of a command. Only upper-case environment names, so prose keeps its words.
const shellSet = /(?:^|(?<=[\r\n;&|(]))[ \t]*(?:set|setenv)(?<flags>(?:[ \t]+--?[A-Za-z][A-Za-z-]*)*)[ \t]+(?<name>[A-Za-z_][A-Za-z0-9_]{2,127})[ \t]+(?=[^ \t\r\n=])/dg;
// Set-Item -Path Env:NAME -Value v and New-Item Env:NAME v (PowerShell).
const envItem = new RegExp(String.raw`(?<![A-Za-z0-9_-])(?:Set|New)-Item[ \t]+(?:-(?:Path|LiteralPath)[ \t]+)?(?<quote>["']?)Env:\\?`
  + formName + String.raw`\k<quote>[ \t]+(?:-Value[ \t]+)?(?=[^ \t\r\n])`, 'dgi');
// <add key="NAME" value="v"/> and <param name="NAME" value="v"/>.
const xmlSetting = new RegExp(String.raw`(?<![A-Za-z0-9_:.-])(?:key|name)[ \t\r\n]*=[ \t\r\n]*(?<quote>["'])` + formName
  + String.raw`\k<quote>(?:[ \t\r\n]+[A-Za-z_][A-Za-z0-9_:.-]*[ \t\r\n]*=[ \t\r\n]*(?:"[^"<>]*"|'[^'<>]*')){0,16}`
  + String.raw`[ \t\r\n]+value[ \t\r\n]*=[ \t\r\n]*(?=["'])`, 'dgi');
// <NAME>v</NAME> and <ns:NAME>v</ns:NAME>: an element whose text runs straight
// to its own closing tag.
const xmlElement = new RegExp(String.raw`<(?<prefix>(?:[A-Za-z_][A-Za-z0-9_.-]{0,63}:)?)` + formName
  + String.raw`(?:[ \t\r\n][^<>]*)?(?<!/)>(?=<!\[CDATA\[|[^<]*</\k<prefix>\k<name>[ \t\r\n]*>)`, 'dg');
// <property name="NAME">v</property>, <entry key="NAME">v</entry> and
// <add value="v" key="NAME"/>: a start tag with attributes, read one tag at a time.
const xmlStartTag = /<(?<tag>[A-Za-z_][A-Za-z0-9_.:-]{0,127})[ \t\r\n](?<attributes>[^<>]*)>/dg;
const xmlKeyAttribute = new RegExp(String.raw`(?<![A-Za-z0-9_:.-])(?:key|name)[ \t\r\n]*=[ \t\r\n]*(?<quote>["'])` + formName
  + String.raw`\k<quote>`, 'dgi');
const xmlValueAttribute = /(?<![A-Za-z0-9_:.-])value[ \t\r\n]*=[ \t\r\n]*(?=["'])/i;
const xmlCloseEnd = /[ \t\r\n]*>/y;
const xmlInnerStart = /[ \t\r\n]*<[A-Za-z_][A-Za-z0-9_.:-]{0,127}(?:[ \t\r\n][^<>]*)?(?<!\/)>/y;

// The text of an element named by its key or name attribute, and a value attribute before that key.
function* xmlAttributeForms(value) {
  for (const tag of value.matchAll(xmlStartTag)) {
    const offset = tag.indices.groups.attributes[0];
    // Tags do not overlap, so each attribute list is read once.
    const attributes = tag.groups.attributes;
    const tagEnd = tag.index + tag[0].length;
    let valueAttribute, closed;
    for (const attribute of attributes.matchAll(xmlKeyAttribute)) {
      const [nameStart, nameEnd] = attribute.indices.groups.name;
      if (closed === undefined) {
        const found = xmlValueAttribute.exec(attributes.slice(0, attribute.index));
        valueAttribute = found && [found.index, found.index + found[0].length];
        const following = value.indexOf('<', tagEnd);
        const name = tag.groups.tag;
        xmlCloseEnd.lastIndex = following + 2 + name.length;
        // A self-closing tag has no text of its own: only what touches it, up to a closing tag of its name.
        closed = following >= 0 && (!attributes.endsWith('/') || (following > tagEnd && !/[ \t\n\r\f\v]/.test(value[tagEnd])))
          && value[following + 1] === '/' && value.startsWith(name, following + 2) && xmlCloseEnd.test(value);
      }
      if (valueAttribute) {
        // The value comes first, so it is read as the value of the key after it.
        yield [valueAttribute[0] + offset, nameStart + offset, nameEnd + offset, valueAttribute[1] + offset, '='];
      }
      // After the tag, so a value attribute before the key is read first.
      if (closed) yield [tagEnd - 1, nameStart + offset, nameEnd + offset, tagEnd, '>'];
      else if (!attributes.endsWith('/')) {
        // <property name="NAME"><value>v</value></property>: the text of the element inside.
        xmlInnerStart.lastIndex = tagEnd;
        if (xmlInnerStart.test(value)) yield [tagEnd - 1, nameStart + offset, nameEnd + offset, xmlInnerStart.lastIndex, '>'];
      }
    }
  }
}

// Names whose value follows a call, an index, a shell command or XML.
function namedForms(value) {
  const forms = [];
  const patterns = [];
  if (value.includes('[')) patterns.push(indexedAssignment);
  if (value.includes('(')) patterns.push(setterCall);
  if (value.includes('=')) patterns.push(xmlSetting);
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) {
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([match.indices.groups.quote[0], nameStart, nameEnd, match.index + match[0].length, '=']);
    }
  }
  if (value.includes('set')) {
    for (const match of value.matchAll(shellSet)) {
      // Without a flag only an upper-case name, so that prose keeps its words.
      const name = match.groups.name;
      if (!match.groups.flags && !(/[A-Z]/.test(name) && name === name.toUpperCase())) continue;
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([nameStart, nameStart, nameEnd, match.index + match[0].length, '=']);
    }
  }
  if (value.includes(':')) {
    for (const match of value.matchAll(envItem)) {
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([nameStart, nameStart, nameEnd, match.index + match[0].length, '=']);
    }
  }
  if (value.includes('</')) {
    for (const match of value.matchAll(xmlElement)) {
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([match.index, nameStart, nameEnd, match.index + match[0].length, '>']);
    }
  }
  if (value.includes('<') && value.includes('=')) forms.push(...xmlAttributeForms(value));
  return forms.sort((a, b) => a[0] - b[0]);
}

function* allAssignmentNames(value) {
  const forms = namedForms(value);
  if (!forms.length) { yield* separatorAndFlagNames(value); return; }
  let next = 0;
  for (const name of separatorAndFlagNames(value)) {
    while (next < forms.length && forms[next][0] < name[0]) yield forms[next++];
    yield name;
  }
  while (next < forms.length) yield forms[next++];
}

function* separatorAndFlagNames(value) {
  const names = assignmentNames(value);
  if (!value.includes('-')) { yield* names; return; }
  const flags = flagNames(value);
  let flag = flags.next();
  for (const name of names) {
    while (!flag.done && flag.value[0] <= name[0]) {
      yield flag.value;
      flag = flags.next();
    }
    yield name;
  }
  while (!flag.done) {
    yield flag.value;
    flag = flags.next();
  }
}

function* assignmentNames(value) {
  const boundaries = nameBoundaries(value);
  // A name cannot cross a separator. Walk back from each separator once,
  // counting a Unicode escape as one name character without decoding it.
  // A no-break space (U+00A0, U+202F) or an ideographic space (U+3000) can
  // surround the separator. The full-width equals sign and colon (U+FF1D,
  // U+FF1A) and the small equals sign (U+FE66) act as a plain equals sign, and
  // += appends a value as = assigns it.
  for (const separator of value.matchAll(/[A-Za-z0-9_.'"-][ \t\r\n\f\v\u00a0\u202f\u3000]*(?:\+(?==))?(=>|[=:\uff1d\uff1a\ufe66])[ \t\r\n\f\v\u00a0\u202f\u3000]*/g)) {
    let end = separator.index + 1;
    if (isQuote(value[end - 1])) end = backslashStart(value, end - 1);

    if (end < 3 || !nameCharacter.test(value[end - 2]) || !nameCharacter.test(value[end - 3])) continue;
    let start = end, nameStart = -1;
    const escapedStarts = [];
    for (let length = 1; length <= 128; length++) {
      if (start >= 6 && value[start - 6] === '\\' && value[start - 5] === 'u'
          && hex.test(value.slice(start - 4, start))) {
        // The 'u' can start a literal five-character name suffix.
        // After a name character, only the second slash can start
        // a match. The rest of the run would repeat the same escape.
        if (length + 4 <= 128) nameStart = start - 5;
        start = backslashStart(value, start - 5);
        let firstAllowed = start;
        if (start && nameCharacter.test(value[start - 1])) firstAllowed++;
        if (value[firstAllowed] === '\\') nameStart = firstAllowed;
      } else {
        if (!start || !nameCharacter.test(value[start - 1])) break;
        start--;
        if (!nameInitial.test(value[start])) continue;
        if (!start || !nameCharacter.test(value[start - 1])) {
          nameStart = start;
        } else if (boundaries.has(start) && !(
          value[start - 6] === '\\' && value[start - 5] === 'u'
          && hex.test(value.slice(start - 4, start))
          && nameCharacter.test(String.fromCharCode(parseInt(value.slice(start - 4, start), 16)))
        )) {
          escapedStarts.push(start);
        }
      }
    }

    let normalized;
    const escaped = escapedStarts.length && escapedName(value, escapedStarts, end);
    if (escaped) [nameStart, normalized] = escaped;
    if (nameStart < 0) continue;
    let matchStart = nameStart;
    if (isQuote(value[nameStart - 1])) {
      matchStart = backslashStart(value, nameStart - 1);
      if (matchStart && nameCharacter.test(value[matchStart - 1])) matchStart++;
    }
    const operator = wideSeparators.has(separator[1]) ? '=' : separator[1];
    yield [matchStart, nameStart, end, separator.index + separator[0].length, operator, normalized];
  }
}

const wideSeparators = new Set(['\uff1d', '\uff1a', '\ufe66']);

function isJsonMember(value, matchStart, nameStart, nameEnd, separator) {
  if (separator !== ':' || nameStart !== matchStart + 1
      || value[matchStart] !== '"' || value[nameEnd] !== '"') return false;
  let index = matchStart - 1;
  while (index >= 0 && /[ \t\r\n\f\v]/.test(value[index])) index--;
  return value[index] === '{' || value[index] === ',' ||
    value.endsWith('[REDACTED]', index + 1) || value.endsWith('[REDACTADO]', index + 1);
}

const containerOpener = { ']': '[', '}': '{' };

// Whether index begins a list or object element: after the opener, a comma, a colon or an equals sign.
// Spaces before it may be raw or escaped (\n, \r, \t) as inside a JSON string.
function elementStart(value, index, start) {
  index--;
  while (index > start) {
    if (/[ \t\r\n\f\v]/.test(value[index])) index--;
    else if ('nrt'.includes(value[index]) && value[index - 1] === '\\') index = backslashStart(value, index) - 1;
    else break;
  }
  return index >= start && '[{,:='.includes(value[index]);
}

const stringPrefixes = new Set(['br', 'rb', 'fr', 'rf']);
const wordBefore = (value, index) => unicodeTokenWord.test(value.slice(Math.max(0, index - 2), index));

// Whether a quote at index, or at the end of the backslash run at index, opens a string.
// A double quote opens one where an element begins. A single quote or a
// backtick also opens one after a character that is not a word character,
// or after a string prefix (b, f, r, u, br, rb, fr, rf) that does not follow
// one, so an apostrophe between two words or after a word is text.
function stringOpens(value, index, start, character) {
  if (character !== '"') {
    // Before the start of the text there is no word character.
    if (index < 1 || !wordBefore(value, index)) return true;
    if ('bfruBFRU'.includes(value[index - 1]) && !wordBefore(value, index - 1)) return true;
    if (index >= 2 && stringPrefixes.has(value.slice(index - 2, index).toLowerCase()) && !wordBefore(value, index - 2)) {
      return true;
    }
  }
  return elementStart(value, index, start);
}

// End of the list or object that opens at start, or of the text if it never closes.
// A double quote opens a string anywhere; a single quote or a backtick where
// stringOpens says so, so an apostrophe inside or after a word is text. A
// quote after an odd run of backslashes (JSON inside a string) also opens a
// string there, and only a quote with the same escaping closes it.
// That escaping, or the one of the name (level), is the escaping of the
// enclosing string: other quotes count their backslashes at that level, and
// an unescaped double quote that does not begin an element ends the
// enclosing string, so the container does not close. Inside a string only
// its own quote closes it, and a closer of the other type closes nothing.
function containerEnd(value, start, level = 0) {
  const token = /[\[\]{}"'`\\]/g;
  const backslashes = /\\+/y;
  const stack = [];
  let quote = null;
  token.lastIndex = start;
  for (let match = token.exec(value); match; match = token.exec(value)) {
    const at = match.index;
    let character = match[0], count = 0;
    if (character === '\\') {
      backslashes.lastIndex = at;
      backslashes.exec(value);
      const run = backslashes.lastIndex;
      if (run === value.length) break;
      count = run - at;
      character = value[run];
      token.lastIndex = run + 1;
      // An odd run escapes the next character, inside or outside a string.
      if (!'"\'`'.includes(character) && (count % 2 || !'[]{}'.includes(character))) continue;
    }
    if ('"\'`'.includes(character)) {
      if (quote) {
        const [closing, width, period] = quote;
        if (character === closing && count >= width && !((count - width) % period)) quote = null;
      } else if (count % 2) {
        if (stringOpens(value, at, start, character)) {
          quote = [character, count, 2 * count + 2];
          level ||= count;
        }
      } else if (count % (2 * level + 2)) continue;
      else if (stringOpens(value, at, start, character)) quote = [character, 0, 2 * level + 2];
      else if (character === '"') {
        if (level) break;
        quote = [character, 0, 2];
      }
    } else if (quote) continue;
    else if (character === '[' || character === '{') stack.push(character);
    else if (stack[stack.length - 1] === containerOpener[character]) {
      stack.pop();
      if (!stack.length) return token.lastIndex;
    }
  }
  return value.length;
}

const yamlBreak = /[\r\n]/;
const yamlItem = /-(?=[ \t\r\n]|$)/y;
const yamlLineIndent = /[ \t]*/y;
const yamlTailProperty = /[&!][^ \t\r\n\f\v,\[\]{}]+[ \t]*/y;
const yamlEmphasis = /\*+[ \t]*/y;
const yamlValueOpeners = /(?:-[ \t]+)*[\[{ \t]*/y;
const wordAfter = /^[\p{L}\p{N}_]/u;

function yamlIndentEnd(value, position) {
  yamlLineIndent.lastIndex = position;
  yamlLineIndent.exec(value);
  return yamlLineIndent.lastIndex;
}

function yamlLineEnd(value, position) {
  const found = /[\r\n]/g;
  found.lastIndex = position;
  return found.exec(value)?.index ?? value.length;
}

function yamlNextLine(value, stop) {
  return stop + (value.startsWith('\r\n', stop) ? 2 : 1);
}

// Line bounds that several names can ask about, each region read once.
class YamlLines {
  constructor(value) {
    this.value = value;
    this.end = [-1, -1];
    this.start = [0, 0];
    this.content = [-1, -1, null];
    this.column = [-1, 0];
    this.quotes = null;
  }

  // Indentation of the content of the line at start, past its leading dashes.
  nameColumn(start) {
    let [line, column] = this.column;
    if (line !== start) {
      const value = this.value;
      let position = yamlIndentEnd(value, start);
      while (value[position] === '-' && (value[position + 1] === ' ' || value[position + 1] === '\t')) {
        position = yamlIndentEnd(value, position + 1);
      }
      column = position - start;
      this.column = [start, column];
    }
    return column;
  }

  // Quotes of character after exactly count backslashes in [start, end), from an index built once.
  *fieldQuotes(character, count, start, end) {
    if (!this.quotes) {
      this.quotes = new Map();
      for (const found of this.value.matchAll(/(?<!\\)\\*["']/g)) {
        const key = found[0].at(-1) + (found[0].length - 1);
        if (!this.quotes.has(key)) this.quotes.set(key, []);
        this.quotes.get(key).push(found.index + found[0].length - 1);
      }
    }
    const positions = this.quotes.get(character + count) ?? [];
    let low = 0, high = positions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (positions[middle] < start) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < positions.length && positions[index] < end; index++) yield positions[index];
  }

  lineEnd(position) {
    let [start, end] = this.end;
    if (!(start <= position && position <= end)) {
      end = yamlLineEnd(this.value, position);
      this.end = [position, end];
    }
    return end;
  }

  lineStart(position) {
    let [start, checked] = this.start;
    if (position < start) [start, checked] = [0, 0];
    if (position > checked) {
      const span = this.value.slice(checked, position);
      // Without a break in the span, the line still starts where it did.
      const last = Math.max(span.lastIndexOf('\n'), span.lastIndexOf('\r'));
      if (last >= 0) start = checked + last + 1;
      checked = position;
    }
    this.start = [start, checked];
    return start;
  }

  // First line after the break at position that is not blank or a comment:
  // its start, its content and the least indentation of the comment lines
  // before it (-1 without comments). A later position in the same region
  // reuses the result: its comments are a subset, so the indentation can
  // only be lower, which widens the block.
  firstContent(position) {
    const [start, cached, known] = this.content;
    if (start <= position && position < cached) return known;
    const value = this.value;
    const origin = position;
    let line, result, lowest = -1;
    for (;;) {
      position = yamlNextLine(value, position);
      line = position;
      const content = yamlIndentEnd(value, position);
      if (content === value.length) { result = null; break; }
      if (value[content] === '\r' || value[content] === '\n') position = content;
      else if (value[content] === '#') {
        if (lowest < 0 || content - line < lowest) lowest = content - line;
        position = this.lineEnd(content);
        if (position === value.length) { result = null; break; }
      } else { result = [line, content, lowest]; break; }
    }
    this.content = [origin, result ? line : value.length + 1, result];
    return result;
  }
}

// Where the quoted field closes in [start, stop), at its backslashes, or -1.
// Its closer has the escaping of its opener and no word character after it
// (an apostrophe in a word is text). Two unescaped quotes in a row are an
// escaped quote, as in CSV, and close nothing.
function yamlFieldStop(value, lines, [character, count], start, stop) {
  let doubled = -1;
  for (const index of lines.fieldQuotes(character, count, start, stop)) {
    if (index === doubled) continue;
    const following = value[index + 1];
    if (!count && following === character) doubled = index + 1;
    else if (following === undefined || !wordAfter.test(value.slice(index + 1, index + 3))) return index - count;
  }
  return -1;
}

// Where the field closer may start on a line whose content begins at start.
// Content that opens with the quote of the field, after any dashes of nested
// items and any brackets, pairs that quote on its line: the closer comes
// after its pair, or not on this line if it has none.
function yamlValueQuote(value, lines, [character], start, stop) {
  yamlValueOpeners.lastIndex = start;
  yamlValueOpeners.exec(value);
  const position = Math.min(yamlValueOpeners.lastIndex, stop);
  let quote = position;
  while (quote < stop && value[quote] === '\\') quote++;
  if (quote >= stop || value[quote] !== character) return start;
  // A doubled quote pairs with itself, as an escaped quote of the field.
  for (const index of lines.fieldQuotes(character, quote - position, quote + 1, stop)) return index + 1;
  return stop;
}

function isYamlItem(value, position) {
  yamlItem.lastIndex = position;
  return yamlItem.test(value);
}

// A block sequence after a secret name with no value on its line.
// Returns the first item line, the item spans and the end of the last
// content line. The block ends at the first content line that is less
// indented than the name, or as indented without a dash. The column of the
// name is the indentation of its line past leading dashes. A name that opens
// a quoted field starts at column 0 and its block ends at the closing quote,
// which the walk looks for only on the lines of the block.
function yamlSequence(value, lines, matchStart, nameStart, nameEnd, begin) {
  let first;
  const separator = value.slice(nameEnd, begin);
  if (yamlBreak.test(separator)) {
    // The separator crossed the line break, so begin starts a later line.
    const line = nameEnd + Math.max(separator.lastIndexOf('\n'), separator.lastIndexOf('\r')) + 1;
    if (yamlIndentEnd(value, line) !== begin) return null;
    first = [line, begin, -1];
    if (value[begin] === '#') {
      first = lines.firstContent(lines.lineEnd(begin));
      if (first && (first[2] < 0 || begin - line < first[2])) first = [first[0], first[1], begin - line];
    }
  } else {
    // Only a property, a Markdown emphasis closer or a comment may follow the name on its line.
    let position = begin;
    if (value[position] === '&' || value[position] === '!') {
      yamlTailProperty.lastIndex = position;
      if (!yamlTailProperty.test(value)) return null;
      position = yamlTailProperty.lastIndex;
    } else if (value[position] === '*') {
      yamlEmphasis.lastIndex = position;
      yamlEmphasis.test(value);
      position = yamlEmphasis.lastIndex;
    }
    if (value[position] === '#' && (value[position - 1] === ' ' || value[position - 1] === '\t')) {
      position = lines.lineEnd(position);
    }
    if (position === value.length || (value[position] !== '\r' && value[position] !== '\n')) return null;
    first = lines.firstContent(position);
  }
  if (!first || !isYamlItem(value, first[1])) return null;
  const [line, content, commentIndent] = first;
  let column, field = null;
  const opener = value[nameStart - 1];
  if (nameStart && (opener === '"' || opener === "'") && !['"', "'", '\\'].includes(value[nameEnd])) {
    field = [opener, nameStart - 1 - backslashStart(value, nameStart - 1)];
    column = 0;
    // The field closes before the first item.
    if (!lines.fieldQuotes(field[0], field[1], nameEnd, line).next().done) return null;
  } else {
    const lineStart = lines.lineStart(matchStart);
    column = lines.nameColumn(lineStart);
    // A comment less indented than the name before the first item
    // widens the block, as one between items does.
    if (commentIndent >= 0 && commentIndent < column) column = commentIndent;
  }
  const sequenceIndent = content - line;
  if (sequenceIndent < column) return null;
  const items = [];
  let body = -1, itemEnd = -1, blockEnd = -1;
  let position = line;
  for (;;) {
    const indentEnd = yamlIndentEnd(value, position);
    let stop = yamlLineEnd(value, indentEnd);
    let closed = false;
    if (indentEnd < stop) {
      const indent = indentEnd - position;
      const comment = value[indentEnd] === '#';
      const item = !comment && isYamlItem(value, indentEnd);
      if (!comment && (indent < column || (indent === column && !item))) break;
      // A comment less indented than the name widens the block, so
      // a name in it cannot leave the items after it outside.
      if (comment && indent < column) column = indent;
      const newItem = item && indent <= sequenceIndent;
      let start = -1;
      if (newItem) start = yamlIndentEnd(value, indentEnd + 1);
      else if (body < 0 && !comment) start = indentEnd;
      if (field) {
        const content = start < 0 || start >= stop ? indentEnd : start;
        const scan = comment ? indentEnd : yamlValueQuote(value, lines, field, content, stop);
        const closer = yamlFieldStop(value, lines, field, scan, stop);
        if (closer >= 0) {
          stop = closer;
          closed = true;
        }
      }
      if (indentEnd < stop) {
        let last = stop;
        while (value[last - 1] === ' ' || value[last - 1] === '\t') last--;
        if (newItem) {
          if (body >= 0) items.push([body, itemEnd]);
          body = start < stop ? start : -1;
        } else if (body < 0) {
          body = indentEnd;
        }
        if (body >= 0) itemEnd = last;
        if (!comment) blockEnd = last;
      }
    }
    if (closed || stop === value.length) break;
    position = yamlNextLine(value, stop);
  }
  if (body >= 0) items.push([body, Math.min(itemEnd, blockEnd)]);
  return [line, items, blockEnd];
}

function assignments(value) {
  const safePrefix = /\[(?:REDACTED|REDACTADO)\]|\$\{[A-Za-z_][A-Za-z0-9_]*\}(?=$|[ \t\r\n\f\v,;)&}\]"']|\\+["'])/iy;
  const quoteAt = /(\\*)(["'])/y;
  const unquotedEnd = /[ \t\r\n\f\v;,)&}\]"']/g;
  const basicScheme = /Basic[ \t]+/iy;
  const basicValue = /[A-Za-z0-9+/]+={0,2}(?=$|[ \t\r\n\f\v,;&}\]"'])/y;
  const basicContinuation = /(?:\r\n|[\r\n])([ \t]*)([A-Za-z0-9+/]{8,}={0,2})(?=[ \t]*(?:[\r\n]|$))/y;
  const passBoolean = /(?:true|false)(?=$|[ \t\r\n\f\v;,)}\]&])/iy;
  const yamlProperty = /(?:[&!][^ \t\r\n\f\v,\[\]{}]+[ \t]+)+/y;
  const quotedNameAhead = /["'](?:[A-Za-z0-9_.-]|\\+u[0-9a-fA-F]{4}){3,128}\\*["'][ \t\r\n\f\v]*(?:=>|[=:])/y;
  const jsonScalar = /(?:-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null)(?=[ \t\r\n]*[,}])/y;
  const escapedSpace = /(?:\\+[nrt][ \t]*)+/y;
  const sameLineItem = /-[ \t]+(?=[^ \t\r\n])/y;
  let position = 0, output = '', changed = false;
  const publicNames = new Set();
  const unclosed = new Set();
  const lines = new YamlLines(value);
  let cdataMissing = false;
  let plain = [0, 0];  // the span of the last unquoted value this scan redacted
  for (let [matchStart, nameStart, nameEnd, start, separator, normalized] of allAssignmentNames(value)) {
    // Even the shortest secret names (pwd and dsn) need three raw characters.
    if (nameEnd - nameStart < 3) continue;
    // An unquoted value that ran over the header of another assignment does not hide it: that one is read too.
    if (matchStart < position && !(plain[0] <= nameStart && nameStart < plain[1] && start >= position)) continue;
    const name = value.slice(nameStart, nameEnd);
    if (publicNames.has(name)) continue;
    normalized ??= normalizeName(name);
    if (!isSecretName(normalized)) {
      if (publicNames.size < 128) publicNames.add(name);
      continue;
    }
    const passName = passSuffix.test(normalized);
    if (separator === '>') {
      // The text of an XML element with a secret name, up to its closing
      // tag. Only a placeholder for the whole text keeps it.
      let end;
      if (value.startsWith('<![CDATA[', start)) {
        start += 9;
        end = cdataMissing ? -1 : value.indexOf(']]>', start);
        cdataMissing = end < 0;
      } else end = value.indexOf('<', start);
      if (end < 0) end = value.indexOf('<', start);
      if (end < 0) end = value.length;
      const text = value.slice(start, end);
      if (/[^ \t\r\n\f\v]/.test(text) && !placeholder(text) && !(passName && booleanValue.test(text))) {
        output += value.slice(position, start) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    safePrefix.lastIndex = start;
    if (safePrefix.test(value)) continue;
    let basicPassword;
    if ((separator === ':' || separator === '=') && name.toLowerCase() === 'authorization') {
      basicScheme.lastIndex = start;
      if (basicScheme.test(value)) {
        const credentials = basicScheme.lastIndex;
        safePrefix.lastIndex = credentials;
        if (safePrefix.test(value)) continue;
        basicValue.lastIndex = credentials;
        if (separator === ':' && basicValue.test(value)) {
          output += value.slice(position, credentials) + '[REDACTED]';
          position = basicValue.lastIndex;
          // A full base64 quantum needs an indentation or padding signal.
          basicContinuation.lastIndex = position;
          while (value[position - 1] !== '=') {
            const line = basicContinuation.exec(value);
            if (!line || line[2].length % 4 || (!line[1] && !line[2].endsWith('='))) break;
            position = basicContinuation.lastIndex;
          }
          changed = true;
          continue;
        }
        basicPassword = credentials;
      }
    }
    const yaml = separator === ':';
    if (yaml) {
      yamlProperty.lastIndex = start;
      if (yamlProperty.test(value)) {
        start = yamlProperty.lastIndex;
        safePrefix.lastIndex = start;
        if (safePrefix.test(value)) continue;
      }
    }
    const block = yaml && yamlSecretBlock(value, matchStart, start);
    if (block) {
      const [begin, end] = block;
      if (!placeholder(value.slice(begin, end))) {
        output += value.slice(position, begin) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    const sequence = yaml && start < value.length && '-#&!*\r\n'.includes(value[start])
      && yamlSequence(value, lines, matchStart, nameStart, nameEnd, start);
    if (sequence) {
      // Each item of a block sequence after a secret name is a value with
      // its continuation lines. Comments before the first item are text.
      const [line, items, blockEnd] = sequence;
      if (start < line) {
        let head;
        try {
          head = assignments(value.slice(start, line));
        } catch (error) {
          if (error?.code !== 'invalid_secret_assignment') throw error;
          // An unbalanced quote in the comments before the items
          // leaves no reliable bound: the rest of the text is the value.
          output += value.slice(position, start) + '[REDACTED]';
          position = value.length;
          changed = true;
          break;
        }
        output += value.slice(position, start) + head.value;
        position = line;
        changed ||= head.redacted;
      }
      for (const [begin, end] of items) {
        if (begin < end && !placeholder(value.slice(begin, end))) {
          output += value.slice(position, begin) + '[REDACTED]';
          position = end;
          changed = true;
        }
      }
      output += value.slice(position, blockEnd);
      position = blockEnd;
      continue;
    }
    if (yaml) {
      sameLineItem.lastIndex = start;
      if (sameLineItem.test(value) && !yamlBreak.test(value.slice(nameEnd, start))) {
        // A dash and a space after the name start an item value on the same line.
        start = sameLineItem.lastIndex;
        safePrefix.lastIndex = start;
        if (safePrefix.test(value)) continue;
      }
    }
    quoteAt.lastIndex = start;
    let quote = quoteAt.exec(value);
    let begin = start, end = start, scalar, container = false;
    let replacement = '[REDACTED]';
    if (quote) {
      const afterQuote = quoteAt.lastIndex;
      const triple = !quote[1] && value.startsWith(quote[2].repeat(2), afterQuote);
      end = assignmentQuoteEnd(value, quote, afterQuote, triple, unclosed);
      if (end < 0) {
        if (separator !== '=>') fail('invalid_secret_assignment');
        begin = afterQuote;
        quote = null;
        safePrefix.lastIndex = begin;
        if (safePrefix.test(value)) continue;
      } else {
        begin = afterQuote + (triple ? 2 : 0);
      }
    }
    if (!quote) {
      passBoolean.lastIndex = begin;
      if (passName && passBoolean.test(value)) continue;
      jsonScalar.lastIndex = begin;
      scalar = isJsonMember(value, matchStart, nameStart, nameEnd, separator) && jsonScalar.exec(value);
      escapedSpace.lastIndex = begin;
      if (escapedSpace.test(value) && (value[escapedSpace.lastIndex] === '[' || value[escapedSpace.lastIndex] === '{')) {
        // Inside a string, escaped line breaks can separate a name from its list or object.
        begin = escapedSpace.lastIndex;
      }
      if (value[begin] === '[' || value[begin] === '{') {
        // A list or object value is redacted whole, up to its balanced closer.
        container = true;
        const level = value[nameStart - 1] === '"' ? nameStart - 1 - backslashStart(value, nameStart - 1) : 0;
        end = containerEnd(value, begin, level % 2 ? level : 0);
      } else if (scalar) {
        if (scalar[0] === 'null' || (passName && booleanValue.test(scalar[0]))) continue;
        end = jsonScalar.lastIndex;
        replacement = '"[REDACTED]"';
      } else {
        let search = basicPassword ?? begin, stop;
        for (;;) {
          unquotedEnd.lastIndex = search;
          stop = unquotedEnd.exec(value);
          end = stop?.index ?? value.length;
          // The closing brace of a ${NAME} placeholder inside the value does not end it.
          if (stop?.[0] !== '}') break;
          const segment = value.slice(search, end);
          const opener = segment.lastIndexOf('${');
          if (opener < 0 || !placeholderOpen.test(segment.slice(opener))) break;
          search = end + 1;
        }
        if (stop && isQuote(stop[0])) {
          quotedNameAhead.lastIndex = end;
          if (quotedNameAhead.test(value)) {
            let keyStart = backslashStart(value, end);
            if (keyStart > begin && (value[keyStart - 1] === '{' || value[keyStart - 1] === '[')) keyStart--;
            end = Math.max(begin, keyStart);
          } else if (end + 1 === value.length || /[ \t\r\n\f\v,;&}\]]/.test(value[end + 1])) {
            end = Math.max(begin, backslashStart(value, end));
          }
        }
        plain = [begin, end];
      }
    }
    if (end <= begin || placeholder(value.slice(begin,end))) continue;
    if (quote && passName && booleanValue.test(value.slice(begin, end))) continue;
    output += value.slice(position,begin) + replacement; position = end; changed = true;
    if (yaml && !quote && !scalar && !container) {
      const continuation = yamlPlainContinuation(value, matchStart, end);
      if (continuation) {
        const [body, last] = continuation;
        if (!placeholder(value.slice(body, last))) {
          output += value.slice(end, body) + '[REDACTED]';
          position = last;
        }
      }
    }
  }
  return { value: output + value.slice(position), redacted: changed };
}

function assignmentQuoteEnd(value, quote, start, triple, unclosed) {
  const width = quote[1].length;
  const delimiter = quote[2].repeat(triple ? 3 : 1);
  const key = width + delimiter;
  if (unclosed.has(key)) return -1;
  for (let closing = value.indexOf(delimiter, start + (triple ? 2 : 0)); closing >= 0;
       closing = value.indexOf(delimiter, closing + 1)) {
    if (triple) return closing;
    const count = closing - Math.max(start, backslashStart(value, closing));
    if (count >= width && (count - width) % (2 * (width + 1)) === 0) return closing - width;
  }
  unclosed.add(key);
  return -1;
}

const asciiWord = /[A-Za-z0-9_]/;
const awsWord = /[A-Z0-9]/;
const skWord = /[A-Za-z0-9_-]/;
const unicodeWord = /[\p{L}\p{N}_-]$/u;
const unicodeTokenWord = /[\p{L}\p{N}_]$/u;
const hexDigit = /[0-9A-Fa-f]/;
const hexPair = /^[0-9A-Fa-f]{2}$/;

function leftBoundary(value, start, extra = '', word = unicodeWord) {
  if (!start) return true;
  const previous = value[start - 1];
  const preceding = word === unicodeWord || word === unicodeTokenWord ? value.slice(Math.max(0, start - 2), start) : previous;
  if (!extra.includes(previous) && !word.test(preceding)) return true;
  if (value[start - 2] === '\\' && /[abfnrtv"\\]/.test(previous)) return true;
  if (previous === '-' && value[start - 2] === ':') return true;
  if (hexDigit.test(previous)) {
    if (value[start - 3] === '%' && hexDigit.test(value[start - 2] ?? '')) return true;
    if (value.slice(start - 5, start - 2) === '%25' && hexPair.test(value.slice(start - 2, start))) return true;
    if (value[start - 4] === '\\' && value[start - 3] === 'x' && hexPair.test(value.slice(start - 2, start))) return true;
    if (['\\u', '%u', '%U'].includes(value.slice(start - 6, start - 4)) && hex.test(value.slice(start - 4, start))) return true;
    if (value.slice(start - 10, start - 8) === '\\U' && /^[0-9A-Fa-f]{8}$/.test(value.slice(start - 8, start))) return true;
  }
  if (previous >= '@' && previous <= '~') {
    // The final byte of a CSI follows parameters/intermediates, never letters.
    let at = start - 2;
    while (at >= 0 && value[at] >= ' ' && value[at] <= '?') at--;
    return value[at] === '\x9b' || (value[at] === '[' && csiPrefixes.some(prefix => value.endsWith(prefix, at)));
  }
  return false;
}

function* patternSpans(value, pattern, word) {
  for (const match of value.matchAll(pattern)) {
    if (leftBoundary(value, match.index, '', word)) yield [match.index, match.index + match[0].length];
  }
}

function yamlSecretBlock(value, name, start) {
  const blockAt = /[|>](?:([1-9])[+-]?|[+-]([1-9])?)?[ \t]*(?:#[^\r\n]*)?\r?\n/y;
  blockAt.lastIndex = start;
  const block = blockAt.exec(value);
  if (!block) return null;
  const indentAt = / */y;
  indentAt.lastIndex = value.lastIndexOf('\n', name - 1) + 1;
  const parentIndent = indentAt.exec(value)[0].length;
  const explicit = block[1] ?? block[2];
  const required = explicit ? parentIndent + Number(explicit) : null;
  return yamlIndentedLines(value, blockAt.lastIndex, parentIndent, required);
}

function yamlIndentedLines(value, position, parentIndent, required) {
  const indentAt = / */y;
  const lineEnd = /\r?\n/g;
  let body = -1, end = -1;
  while (position < value.length) {
    indentAt.lastIndex = position;
    const indent = indentAt.exec(value)[0].length;
    const content = position + indent;
    lineEnd.lastIndex = content;
    const newline = lineEnd.exec(value);
    const stop = newline ? newline.index : value.length;
    if (content < stop) {
      if (indent <= parentIndent || (required !== null && indent < required)) break;
      if (body < 0) {
        body = content;
        required ??= indent;
      }
      end = stop;
    }
    position = newline ? lineEnd.lastIndex : value.length;
  }
  return body < 0 ? null : [body, end];
}

function yamlPlainContinuation(value, name, end) {
  let line = name;
  while (line && value[line - 1] === ' ') line--;
  if (line && value[line - 1] !== '\n') return null;
  const newlineAt = /\r?\n/g;
  newlineAt.lastIndex = end;
  if (!newlineAt.test(value) || value[newlineAt.lastIndex] !== ' ') return null;
  return yamlIndentedLines(value, newlineAt.lastIndex, name - line, null);
}

function* prefixSpans(value) {
  const prefix = /(?:sk_live_[A-Za-z0-9]{24,}|sk_test_[A-Za-z0-9]{24,}|rk_live_[A-Za-z0-9]{24,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{36,}|mp_[A-Za-z0-9_-]{43,})/g;
  const right = /^[\p{L}\p{N}_-]/u;
  for (const match of value.matchAll(prefix)) {
    const start = match.index, end = start + match[0].length;
    if (leftBoundary(value, start) && !right.test(value.slice(end, end + 2))) yield [start, end];
  }
}

const curlCommand = /(?:^|[/\\])curl(?:\.exe)?$/i;

function curlArgumentStart(args) {
  let wrapped = false;
  for (const [index, command] of args.entries()) {
    if (typeof command !== 'string') break;
    if (curlCommand.test(command)) return index + 1;
    if (/(?:^|[/\\])(?:sudo|env)$/i.test(command)) wrapped = true;
    // Wrapper options, assignments and values can follow sudo or env.
    else if (!wrapped) break;
  }
  return -1;
}

function* curlArgPasswords(argumentsWithIndex) {
  const optionAt = /(?:--(?:proxy-)?user(?==|$)=?|-[A-Za-z0-9#]*?[uU])/y;
  let consumesNext = false;
  for (const [index, arg] of argumentsWithIndex) {
    let begin = 0;
    if (typeof arg !== 'string') { consumesNext = false; continue; }
    if (consumesNext) {
      consumesNext = false;
    } else {
      optionAt.lastIndex = 0;
      if (!optionAt.test(arg)) continue;
      begin = optionAt.lastIndex;
      if (begin === arg.length) {
        consumesNext = !arg.endsWith('=');
        continue;
      }
    }
    const colon = arg.indexOf(':', begin);
    if (colon >= 0 && colon + 1 < arg.length && !placeholder(arg.slice(colon + 1))) {
      yield [index, colon + 1, arg.length];
    }
  }
}

function* curlArgvSpans(value) {
  // After sudo or env, wrapper options, assignments and values can precede curl.
  // A list that starts inside a quoted item fails at its first item, so scans do not overlap.
  const command = /\[[ \t\r\n]*(?:(?<wrapper>["'])(?:[^"'\r\n]*[/\\])?(?:[Ss][Uu][Dd][Oo]|[Ee][Nn][Vv])\k<wrapper>[ \t\r\n]*,[ \t\r\n]*(?:(?<item>["'])[^"'\r\n]*\k<item>[ \t\r\n]*,[ \t\r\n]*)*?)?(?<quote>["'])(?:[^"'\r\n]*[/\\])?[Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?\k<quote>(?=[ \t\r\n]*,)/g;
  const argumentAt = /[ \t\r\n]*,[ \t\r\n]*(?<quote>["'])(?<arg>(?:\\[\s\S]|(?!\k<quote>)[^\\])*)\k<quote>/y;
  while (command.exec(value)) {
    argumentAt.lastIndex = command.lastIndex;
    function* argumentsWithIndex() {
      for (let argument; (argument = argumentAt.exec(value));) {
        command.lastIndex = argumentAt.lastIndex;
        yield [command.lastIndex - argument.groups.arg.length - 1, argument.groups.arg];
      }
    }
    for (const [index, begin, end] of curlArgPasswords(argumentsWithIndex())) yield [index + begin, index + end];
  }
}

function* curlPasswordSpans(value) {
  if (!value.includes('-')) return;
  const marker = /([Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?)(?=[ \t\f\v\\\x60^])|(?:^|(?<=[ \t\r\n\f\v]))(--(?:proxy-)?user(?:[ \t]+|=)|-[A-Za-z0-9#]*?[uU][ \t]*)|(?:^|(?<=[ \t\r\n\f\v]))(?:-d[ \t]*|--data(?:-[a-z]+)?(?:[ \t]+|=))(["'])|([\\\x60^]\r?\n)|[\r\n;&|]/g;
  const splitUserAt = /(["'])(?:[^ \t\r\n\f\v'";&|<>]*)\1:/y;
  const userAt = /(["']?)[^ \t\r\n\f\v:'";&|<>]*:/y;
  const cleanPasswordAt = /\[(?:REDACTED|REDACTADO)\](?=\\|$|[ \t\r\n\f\v"';&|<>])/iy;
  const quotedArg = { '"': /(?:[^"\\]|\\[\s\S])*"/y, "'": /[^']*'/y };
  const passwordAt = {
    '': /(?:[^ \t\r\n\f\v"'\\;&|<>]|\\[^\r\n])*/y,
    '"': /(?:[^"\\\r\n]|\\[^\r\n])*/y,
    "'": /[^'\r\n]*/y,
  };
  let curl = false;
  for (let match; (match = marker.exec(value));) {
    if (match[1]) {
      if (leftBoundary(value, match.index, '.')) curl = true;
      continue;
    }
    if (!match[2]) {
      if (match[3]) {
        if (curl) {
          const quoted = quotedArg[match[3]];
          quoted.lastIndex = marker.lastIndex;
          if (quoted.test(value)) marker.lastIndex = quoted.lastIndex;
        }
      } else if (!match[4]) {
        curl = false;
      }
      continue;
    }
    if (!curl && !match[2].startsWith('--')) continue;
    userAt.lastIndex = marker.lastIndex;
    const user = userAt.exec(value);
    splitUserAt.lastIndex = marker.lastIndex;
    const splitUser = curl && !user && splitUserAt.exec(value);
    if (!user && !splitUser) continue;
    let begin = splitUser ? splitUserAt.lastIndex : userAt.lastIndex;
    let quote = splitUser ? '' : user[1];
    if (!quote && isQuote(value[begin])) quote = value[begin++];
    cleanPasswordAt.lastIndex = begin;
    if (cleanPasswordAt.test(value)) { marker.lastIndex = cleanPasswordAt.lastIndex; continue; }
    const password = passwordAt[quote];
    password.lastIndex = begin;
    const secret = password.exec(value)[0];
    marker.lastIndex = password.lastIndex;
    if (!curl) {
      const username = user[0].slice(user[1].length);
      if (username === ':' || username.includes('\\') || (/^[0-9]+:$/.test(username) && /^[0-9]+$/.test(secret))) continue;
    }
    if (secret && !placeholder(secret)) yield [begin, password.lastIndex];
  }
}

const entropyFraction = 0.84;
const entropyMinLength = 24;
const entropyName = /^(?:key|auth|sig|signature|hmac|pat|credential)$/i;
export function entropySecret(value, fraction = entropyFraction) {
  if (value.includes('%')) value = value.replace(/%([0-9A-Fa-f]{2})/g, (_, pair) => String.fromCharCode(parseInt(pair, 16)));
  const length = value.length;
  if (length < entropyMinLength || !/^[A-Za-z0-9+/_=-]+$/.test(value)
      || /^(?:\/|(?:[a-z][a-z0-9_-]{2,}\/){2})|\/\//.test(value)
      || /^(?:[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)
      || /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value)) return false;
  const classes = Number(/[A-Z]/.test(value)) + Number(/[a-z]/.test(value)) + Number(/[0-9]/.test(value));
  if (classes < 2) return false;
  let wordLetters = 0;
  for (const [segment] of value.matchAll(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|[^A-Za-z]|$)/g)) {
    if (segment.length >= 3 && /[AEIOUaeiou]/.test(segment) && !/[^AEIOUYaeiouy]{4}/.test(segment)) wordLetters += segment.length;
  }
  if (5 * wordLetters >= 3 * length) return false;
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let repeated = 0;
  for (const count of counts.values()) repeated += count * Math.log2(count);
  const score = (Math.log2(length) - repeated / length) / Math.log2(Math.min(length, 64));
  return score >= fraction;
}

function* entropySpans(value) {
  // Check the context boundary before scanning its value. Consume rejected values
  // as well, so key=key=... is scanned once.
  const assignments = /(?<namequote>\\["']|["'\x60]|)(?:key|auth|sig|signature|hmac|pat|credential)\k<namequote>[ \t\f\v]*(?:(?:=>?|%3d)[ \t\f\v]*|(?<colon>:)[ \t\f\v]*(?<fold>\r?\n[ \t]+)?)/gi;
  const valueAt = /(?<quote>\\["']|["'\x60]|)(?<value>[^ \t\r\n\f\v"'\x60,;<>}\]&]+)/y;
  for (let match; (match = assignments.exec(value));) {
    if (!leftBoundary(value, match.index, './\\', skWord)) {
      continue;
    }
    if (match.groups.colon && !match.groups.fold) {
      const block = yamlSecretBlock(value, match.index, assignments.lastIndex);
      if (block) {
        const [begin, end] = block;
        const qualifies = value.slice(begin, end).split(/\r?\n/).some(line =>
          entropySecret(line.replace(/^[ \t]+|[ \t]+$/g, '')));
        if (qualifies) yield [begin, end];
        assignments.lastIndex = end;
        continue;
      }
    }
    valueAt.lastIndex = assignments.lastIndex;
    const candidateMatch = valueAt.exec(value);
    if (!candidateMatch) continue;
    const stop = valueAt.lastIndex;
    assignments.lastIndex = stop;
    const start = stop - candidateMatch.groups.value.length;
    let end = stop;
    const { quote } = candidateMatch.groups;
    if (quote) {
      if (quote.startsWith('\\')) end--;
      if (end <= start || !value.startsWith(quote, end)) continue;
    } else {
      while (end > start && (value[end - 1] === ')' ||
        (value[end - 1] === '.' && (end < start + 2 || value[end - 2] !== '/')))) end--;
    }
    const candidate = value.slice(start, end);
    const padding = match.groups.fold ? candidate.indexOf('=') : -1;
    if (padding >= 0 && !/^=+$/.test(candidate.slice(padding))) continue;
    if (entropySecret(candidate)) yield [start, end];
  }
}

function* pemSpans(value) {
  const opening = /-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g;
  const closing = /-----END (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g;
  for (let begin; (begin = opening.exec(value));) {
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(value)) break;
    opening.lastIndex = closing.lastIndex;
    yield [begin.index, closing.lastIndex];
  }
}

function* dsnSpans(value) {
  const scheme = /[A-Za-z0-9+.-]/;
  const letter = /[A-Za-z]/;
  const word = /[A-Za-z0-9_]/;
  const userinfo = /[^ \t\r\n\f\v/@"'<>]*/y;
  const host = /[^ \t\r\n\f\v"'<>]+/y;
  let position = 0;
  for (let separator; (separator = value.indexOf('://', position)) >= 0;) {
    // The scheme cannot cross a separator, and userinfo stops at the first slash.
    let start = -1;
    for (let index = separator - 1; index >= position && scheme.test(value[index]); index--) {
      if (letter.test(value[index]) && (index === 0 || !word.test(value[index - 1]))) start = index;
    }
    position = separator + 3;
    if (start < 0) continue;
    userinfo.lastIndex = position;
    const credentials = userinfo.exec(value)[0];
    if (value[userinfo.lastIndex] !== '@' || !credentials.includes(':')) continue;
    host.lastIndex = userinfo.lastIndex + 1;
    if (host.test(value)) {
      position = host.lastIndex;
      yield [start, position];
    }
  }
}

function* jwtSpans(value) {
  const prefix = /eyJ/g;
  const run = /[A-Za-z0-9_-]*/y;
  const tail = /\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
  for (let begin; (begin = prefix.exec(value));) {
    if (!leftBoundary(value, begin.index, '', unicodeTokenWord)) continue;
    // All later candidates in this run have the same tail and a shorter first segment.
    run.lastIndex = prefix.lastIndex;
    run.test(value);
    tail.lastIndex = run.lastIndex;
    prefix.lastIndex = run.lastIndex;
    if (run.lastIndex - (begin.index + 3) >= 8 && tail.test(value)) {
      prefix.lastIndex = tail.lastIndex;
      yield [begin.index, tail.lastIndex];
    }
  }
}

const tokenPatterns = [
  [/sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g, skWord],
  [/AKIA[A-Z0-9]{16}(?![A-Z0-9])/g, awsWord],
  [/Bearer[ \t]+(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|[A-Za-z0-9._~+/=-]{16,})/gi, asciiWord],
  [/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{30,})/g, unicodeTokenWord],
];

function redactTokens(value) {
  value = replaceSpans(value, prefixSpans(value));
  for (const [pattern, word] of tokenPatterns) {
    value = replaceSpans(value, patternSpans(value, pattern, word));
  }
  return replaceSpans(value, jwtSpans(value));
}

function replaceSpans(value, spans) {
  const parts = [];
  let position = 0;
  for (const [start, end] of spans) {
    parts.push(value.slice(position, start), '[REDACTED]');
    position = end;
  }
  return parts.length ? parts.join('') + value.slice(position) : value;
}

// Match Python's Unicode character count without allocating a code-point array.
function characterCount(value) {
  let count = value.length;
  for (const _ of value.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) count--;
  return count;
}

function scanBudget(original) {
  let remaining = 4 * characterCount(original);
  return value => {
    remaining -= characterCount(value);
    if (remaining < 0) fail('invalid_capture_text');
  };
}

export function sanitizeText(value, maximum = 262144) {
  if (privateScope?.hidden && value) return { value: '[PRIVATE]', redacted: true };
  const before = unclosedPrivate;
  const result = scanText(value, maximum, 0);
  if (privateScope && unclosedPrivate !== before) privateScope.hidden = privateScope.stripped = true;
  return result;
}

// One whole capture payload (Kairos sanitize_payload, CA-77): its text fields are scanned in one order, title,
// content, problem, correction, evidence, tags and facts (subject, predicate, object, evidence_quote), and inside a
// string that holds JSON in document order. A private block left open hides everything after it in that order, up to
// the strings of `structured` (its keys and numbers stay); a fact with anything redacted is dropped, since its quote
// no longer matches; `category` and the other metadata are never rewritten, though a malformed private tag in them
// still refuses the capture. `private` says whether any private text went.
export function sanitizePayload(payload) {
  const result = structuredClone(payload);
  const scope = { hidden: false, stripped: false };
  const previous = privateScope;
  privateScope = scope;
  let changed = false;
  const clean = value => {
    if (typeof value !== 'string') return value;
    const out = sanitizeText(value);
    changed ||= out.redacted;
    return out.value;
  };
  try {
    for (const key of ['title', 'content', 'problem', 'correction']) if (key in result) result[key] = clean(result[key]);
    for (const key of ['evidence', 'tags']) if (Array.isArray(result[key])) result[key] = result[key].map(clean);
    if ('facts' in result) {
      const facts = [];
      for (const fact of result.facts ?? []) {
        let drop = false;
        if (fact && typeof fact === 'object') {
          for (const key of ['subject', 'predicate', 'object', 'evidence_quote']) {
            if (typeof fact[key] !== 'string') continue;
            const out = sanitizeText(fact[key]);
            drop ||= out.redacted;
            fact[key] = out.value;
          }
        }
        if (drop) { changed = true; continue; }
        facts.push(fact);
      }
      result.facts = facts;
    }
  } finally {
    privateScope = previous;
  }
  if (scope.hidden && result.structured != null) { result.structured = hideStrings(result.structured); changed = true; }
  else {
    // Metadata keeps its values, but a malformed or stray private tag in its keys or strings refuses the capture.
    for (const [key, value] of Object.entries(result)) {
      if (['title', 'content', 'problem', 'correction', 'evidence', 'tags', 'facts', 'source'].includes(key)) continue;
      checkPrivateTags(value);
    }
  }
  return { value: result, redacted: changed, private: scope.stripped };
}

function hideStrings(value, depth = 0) {
  if (depth > 16) fail('capture_tree_too_large');
  if (typeof value === 'string') return value ? '[PRIVATE]' : value;
  if (Array.isArray(value)) return value.map(item => hideStrings(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideStrings(item, depth + 1)]));
  return value;
}

function checkPrivateTags(value, depth = 0) {
  if (depth > 16) fail('capture_tree_too_large');
  if (typeof value === 'string') { if (/<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private/i.test(value)) stripPrivateTags(value); return; }
  if (Array.isArray(value)) { for (const item of value) checkPrivateTags(item, depth + 1); return; }
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { checkPrivateTags(key, depth + 1); checkPrivateTags(item, depth + 1); }
}

const NOT_JSON = Symbol('not JSON');
const JSON_CLOSER = { '{': '}', '[': ']', '"': '"' };
const jsonSpace = character => character === ' ' || character === '\t' || character === '\n' || character === '\r';

// Decode every object member before assigning its last value to the object.
// Native parsing of isolated string tokens also avoids feedback from earlier
// objects with escaped property names.
function parseObjectText(value) {
  const tokens = /[ \t\n\r]*("[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})[^"\\\x00-\x1f]*)*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}\[\],:])/y;
  const shadowed = new WeakMap();
  let token, end = 0;

  function advance() {
    token = tokens.exec(value)?.[1];
    if (token !== undefined) end = tokens.lastIndex;
  }

  function string() {
    return token.includes('\\') ? JSON.parse(token) : token.slice(1, -1);
  }

  function take(expected) {
    if (token !== expected) throw NOT_JSON;
    advance();
  }

  function read(depth) {
    if (depth > 32) throw JSON_TOO_DEEP;
    if (token === '{') {
      const result = Object.create(null);
      advance();
      if (token !== '}') {
        while (true) {
          if (token?.[0] !== '"') throw NOT_JSON;
          const key = string();
          advance();
          take(':');
          const child = read(depth + 1);
          if (!shadowed.has(result)) shadowed.set(result, []);
          shadowed.get(result).push([key, child]);  // every member, in document order
          result[key] = child;
          if (token !== ',') break;
          advance();
        }
      }
      take('}');
      return result;
    }
    if (token === '[') {
      const result = [];
      advance();
      if (token !== ']') {
        while (true) {
          result.push(read(depth + 1));
          if (token !== ',') break;
          advance();
        }
      }
      take(']');
      return result;
    }
    if (!token || ',:]}'.includes(token)) throw NOT_JSON;
    const result = token[0] === '"' ? string() :
      token === 'null' ? null : token === 'true' ? true : token === 'false' ? false : Number(token);
    advance();
    return result;
  }

  advance();
  const result = read(0);
  if (token || !/^[ \t\n\r]*$/.test(value.slice(end))) throw NOT_JSON;
  return { value: result, shadowed };
}

const JSON_TOO_DEEP = Symbol('JSON too deep to scan');

// Same answer as JSON.parse, cheaper for text that merely starts like JSON
// ("[INFO] step 1 ok"): a JSON text must end with the closer of its opener,
// and a failed parse skips the stack trace a SyntaxError would capture.
function parseEmbedded(value) {
  let start = 0, end = value.length;
  while (start < end && jsonSpace(value[start])) start++;
  while (end > start && jsonSpace(value[end - 1])) end--;
  if (end - start < 2 || value[end - 1] !== JSON_CLOSER[value[start]]) return NOT_JSON;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    if (value[start] !== '"' && value.includes('{') && /[,\\]/.test(value)) {
      try {
        return parseObjectText(value);
      } catch (error) {
        if (error === JSON_TOO_DEEP) {
          // Check validity before rejecting text beyond the lexical walk's bound.
          JSON.parse(value);
          return JSON_TOO_DEEP;
        }
        if (error === NOT_JSON) return NOT_JSON;
        throw error;
      }
    }
    return { value: JSON.parse(value) };
  } catch (error) {
    if (error instanceof SyntaxError) return NOT_JSON;
    throw error;
  } finally {
    Error.stackTraceLimit = limit;
  }
}

export function validateSerializedCapture(value) {
  scanText(value, 262144, 0, undefined, true);
}

const jsonMarkers = /\[(?:REDACTED|REDACTADO|PRIVATE|PRIVADO)\]/;

function stableJsonText(value, originalBytes, spend) {
  // A shadowed member can be the only redaction. Escape quotes inside JSON
  // strings if raw assignment rules would reinterpret the serialization.
  if (jsonMarkers.test(value)) return value;
  const escaped = value.replace(/\\(?:\\|")/g, match => match === '\\"' ? '\\u0022' : match);
  for (const candidate of new Set([value, escaped])) {
    if (Buffer.byteLength(candidate) > originalBytes) continue;
    // Each rescan is decoded work: it spends the allowance of the original text.
    spend(candidate);
    try {
      if (!scanPlainText(candidate).redacted) return candidate;
    } catch (error) {
      if (!(error instanceof KairosError)) throw error;
    }
  }
  return JSON.stringify('[REDACTED]');
}

const joinedQuote = /\[(?:REDACTED|REDACTADO|PRIVATE)\]["'`]+(?=[^ \t\r\n\f\v,;&|}\]])/;

function scanText(value, maximum, nesting, spend, budgetOnly = false) {
  return scanTextOnce(value, maximum, nesting, spend, budgetOnly, true);
}

function scanTextOnce(value, maximum, nesting, spend, budgetOnly, stabilize) {
  if(nesting>8) fail('invalid_capture_text');
  if (typeof value !== 'string') fail('invalid_capture_text');
  if (nesting && spend) spend(value);
  const bytes = Buffer.byteLength(value);
  if (bytes > maximum || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail('invalid_capture_text');
  if(/^[ \t\r\n\f\v]*[{[\"]/.test(value)) {
    const decoded = parseEmbedded(value);
    if (decoded === JSON_TOO_DEEP) fail('capture_tree_too_large');
    if (decoded !== NOT_JSON) {
      const allowance = spend ?? scanBudget(value);
      const clean = scanTree(decoded.value, nesting + 1, true, allowance, budgetOnly, decoded.shadowed);
      if (clean.redacted && !budgetOnly) {
        const encoded = JSON.stringify(clean.value);
        return { value: stableJsonText(encoded, bytes, allowance), redacted: true };
      }
      // The decoded walk includes shadowed members before preserving markers.
      if (budgetOnly || jsonMarkers.test(value)) return { value, redacted: false };
    }
  }
  if (budgetOnly) return { value, redacted: false };
  const result = scanPlainText(value);
  if (stabilize && result.redacted && (joinedQuote.test(result.value) || /[\r\n]/.test(result.value))) {
    result.value = stabilizeText(result.value, maximum, nesting, spend);
  }
  return result;
}

// Counts the unclosed <private> blocks found so far: a JSON walk hides every later string after
// one (Kairos fix1 of phase 3), so it checks whether the count moved while scanning a string.
let unclosedPrivate = 0;
// The scope of one whole capture (sanitizePayload): once a block stays open, every later text of it is [PRIVATE].
let privateScope = null;
const cutTag = /^<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private(?:[ \t\r\n\f\v][^<>]*)?$/i;

// The <private> tags of one string: the text without its blocks, whether any went, and whether one stays open.
function stripPrivateTags(value) {
  let depth = 0, position = 0, output = '', changed = false;
  const tagAt = /<[ \t\r\n\f\v]*(?:(\/)[ \t\r\n\f\v]*)?private[ \t\r\n\f\v]*>/iy;
  for (const candidate of value.matchAll(/<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private\b/gi)) {
    tagAt.lastIndex = candidate.index;
    const tag = tagAt.exec(value);
    // A tag cut by the end of the text (nothing after `private` but the end, or white space and the start of its
    // attributes): an opener opens a block; a closer outside any block is as stray as a whole one. A malformed tag
    // with more text after it is rejected below.
    if (!tag && cutTag.test(value.slice(candidate.index))) {
      if (/^<[ \t\r\n\f\v]*\//.test(value.slice(candidate.index))) { if (!depth) fail('invalid_private_block'); continue; }
      if (depth++ === 0) output += value.slice(position, candidate.index);
      continue;
    }
    if (!tag) fail('invalid_private_block');
    if (!tag[1]) { if (depth++ === 0) output += value.slice(position, candidate.index); }
    else {
      if (!depth) fail('invalid_private_block');
      if (--depth === 0) { output += '[PRIVATE]'; position = candidate.index + tag[0].length; changed = true; }
    }
  }
  // T-107 (CA-77): an unclosed block takes the rest of the text with it, as on the server. A
  // stray closing tag or a malformed tag still refuses the text above.
  if (depth) return { output: output + '[PRIVATE]', changed: true, opened: true };
  return { output: output + value.slice(position), changed, opened: false };
}

function scanPlainText(value) {
  const tags = stripPrivateTags(value);
  if (tags.opened) unclosedPrivate++;
  if (tags.changed && privateScope) privateScope.stripped = true;
  let output = tags.output, changed = tags.changed;
  let updated = replaceSpans(output, pemSpans(output));
  changed ||= updated !== output;
  output = updated;
  if (output.includes('-')) {
    updated = replaceSpans(output, curlArgvSpans(output));
    changed ||= updated !== output;
    output = updated;
  }
  updated = replaceSpans(output, curlPasswordSpans(output));
  changed ||= updated !== output;
  output = updated;
  updated = redactTokens(output);
  changed ||= updated !== output;
  output = updated;
  updated = replaceSpans(output, dsnSpans(output));
  changed ||= updated !== output;
  output = updated;
  const assigned = assignments(output); output = assigned.value; changed ||= assigned.redacted;
  updated = replaceSpans(output, entropySpans(output));
  changed ||= updated !== output;
  output = updated;
  if (/-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/.test(output)) fail('invalid_private_key_block');
  return { value: output, redacted: changed };
}

function stabilizeText(value, maximum, nesting, spend) {
  // A redacted quoted or multiline fragment can expose an adjacent assignment.
  // Each pass of decoded text spends the allowance of its original string.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const next = scanTextOnce(value, maximum, nesting, spend, false, false);
      value = next.value;
      if (!next.redacted) return value;
    } catch (error) {
      if (error.code !== 'invalid_secret_assignment') throw error;
      return '[REDACTED]';
    }
  }
  return '[REDACTED]';
}

export function sanitizeTree(value) {
  return scanTree(value, 0, false);
}

function scanTree(value, nesting, structuredText, spend, budgetOnly = false, shadowed) {
  let nodes = 0, redacted = false, hidden = false;
  // After an unclosed <private> every later key and value, in document order, is [PRIVATE].
  const scanned = (text, maximum, budget) => {
    if (hidden && !budget) { redacted = true; return { value: '[PRIVATE]', redacted: true }; }
    const before = unclosedPrivate;
    const result = scanText(text, maximum, nesting, spend, budget);
    if (!budget && unclosedPrivate !== before) hidden = true;
    return result;
  };

  // A value replaced whole by a marker is still read: a <private> left open inside it opens the block.
  function openInRedacted(item) {
    const pending = [[item, 0]];
    while (pending.length && !hidden && !budgetOnly) {
      const [current, depth] = pending.pop();
      if (depth > 16) fail('capture_tree_too_large');
      if (typeof current === 'string') {
        if (current.includes('<') && stripPrivateTags(current).opened) {
          hidden = true; unclosedPrivate++;
          if (privateScope) privateScope.stripped = true;
        }
      }
      else if (Array.isArray(current)) for (let index = current.length - 1; index >= 0; index--) pending.push([current[index], depth + 1]);
      else if (current && typeof current === 'object') { const values = Object.values(current); for (let index = values.length - 1; index >= 0; index--) pending.push([values[index], depth + 1]); }
    }
  }

  function visitMember(key, child, depth) {
    const entropyMember = !budgetOnly && entropyName.test(trimKey(key))
      && typeof child === 'string' && entropySecret(child);
    if (entropyMember || secretMember(key, child)) {
      redacted = true;
      openInRedacted(child);
      return '[REDACTED]';
    }
    return visit(child, depth + 1);
  }

  function visit(item, depth, secretAfter) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') {
      if (secretAfter !== undefined) {
        scanText(item, 262144, nesting, spend, true);
        redacted = true;
        const clean = scanText(item.slice(0, secretAfter) + '[REDACTED]', 262144, 0).value;
        openInRedacted(item.slice(secretAfter));
        return clean;
      }
      const result = scanned(item, 262144, budgetOnly);
      redacted ||= result.redacted;
      return result.value;
    }
    if (item === null) return item;
    if (hidden && !budgetOnly && (typeof item === 'boolean' || typeof item === 'number')) { redacted = true; return '[PRIVATE]'; }
    if (typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) {
      const start = budgetOnly ? -1 : curlArgumentStart(item);
      if (start >= 0) {
        const secrets = new Map(curlArgPasswords([...item.entries()].slice(start)));
        return item.map((child, index) => visit(child, depth + 1, secrets.get(index)));
      }
      return item.map(child => visit(child, depth + 1));
    }
    if (item && typeof item === 'object') {
      const result = Object.create(null);
      let suffix = 1, reserved;
      // Members are read in document order: a shadowed one (a duplicate name) where the document has it, so a block
      // it opens hides what follows; the emitted object keeps the last value of each name.
      const pairs = shadowed?.get(item) ?? Object.entries(item);
      const last = new Map(pairs.map(([key], index) => [key, index]));
      const members = new Map();
      for (const [position, [key, child]] of pairs.entries()) {
        if (last.get(key) !== position) {
          scanText(key, 500, nesting, spend, true);
          visitMember(key, child, depth);
          continue;
        }
        if (!structuredText && ['__proto__','constructor','prototype'].includes(key)) fail('invalid_capture_key');
        const safe = scanned(key, 500, budgetOnly);
        let publicKey = safe.value;
        if (structuredText && !budgetOnly && key.length >= 20 && redactTokens(key) !== key) {
          publicKey = '[REDACTED]';
        }
        if (safe.redacted || publicKey !== key) {
          reserved ??= new Set(Object.keys(item).map(name => name.replaceAll('[REDACTADO]', '[REDACTED]')));
          let identity = publicKey.replaceAll('[REDACTADO]', '[REDACTED]');
          while (reserved.has(identity)) {
            publicKey = '[REDACTED]#' + ++suffix;
            identity = publicKey;
          }
          reserved.add(identity);
        }
        redacted ||= safe.redacted || publicKey !== key;
        members.set(key, [publicKey, visitMember(key, child, depth)]);
      }
      for (const key of Object.keys(item)) { const [publicKey, member] = members.get(key); result[publicKey] = member; }
      return result;
    }
    fail('invalid_capture_value');
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > 120000) fail('capture_body_too_large');
  return { value: result, redacted };
}
