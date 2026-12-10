// Privacy runs before disk, IPC capture persistence and remote retrieval queries.
import { fail } from './errors.mjs';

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
const placeholder = value => /^(?:\[(?:REDACTED|REDACTADO)\]|REDACTED|REDACTADO|changeme|replace[_ -]?me|example-placeholder-value|<(?:REDACTED|SECRET|PASSWORD|TOKEN|API_KEY|YOUR_[A-Z_]+)>|\$\{[A-Za-z_][A-Za-z0-9_]*\})$/i.test(value);

const nameInitial = /[A-Za-z_]/;
const nameCharacter = /[A-Za-z0-9_.-]/;
const hex = /^[A-Fa-f0-9]{4}$/;
const isQuote = character => character === '"' || character === "'";

function backslashStart(value, end) {
  while (end && value[end - 1] === '\\') end--;
  return end;
}

function* assignmentNames(value) {
  const escapedBoundaries = /[\\%\x1b\x9b]/.test(value);
  // A name cannot cross a separator. Walk back from each separator once,
  // counting a Unicode escape as one name character without decoding it.
  for (const separator of value.matchAll(/[A-Za-z0-9_.'"-][ \t\r\n\f\v]*(=>|[=:])[ \t\r\n\f\v]*/g)) {
    let end = separator.index + 1;
    if (isQuote(value[end - 1])) end = backslashStart(value, end - 1);

    if (end < 3 || !nameCharacter.test(value[end - 2]) || !nameCharacter.test(value[end - 3])) continue;
    let start = end, nameStart = -1;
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
        } else if (escapedBoundaries && value[start - 1] !== '-' && leftBoundary(value, start, '.') && !(
          value[start - 6] === '\\' && value[start - 5] === 'u'
          && hex.test(value.slice(start - 4, start))
          && nameCharacter.test(String.fromCharCode(parseInt(value.slice(start - 4, start), 16)))
        ) && isSecretName(normalizeName(value.slice(start, end)))) {
          nameStart = start;
          break;
        }
      }
    }

    if (nameStart < 0) continue;
    let matchStart = nameStart;
    if (isQuote(value[nameStart - 1])) {
      matchStart = backslashStart(value, nameStart - 1);
      if (matchStart && nameCharacter.test(value[matchStart - 1])) matchStart++;
    }
    yield [matchStart, nameStart, end, separator.index + separator[0].length, separator[1]];
  }
}

function isJsonMember(value, matchStart, nameStart, nameEnd, separator) {
  if (separator !== ':' || nameStart !== matchStart + 1
      || value[matchStart] !== '"' || value[nameEnd] !== '"') return false;
  let index = matchStart - 1;
  while (index >= 0 && /[ \t\r\n\f\v]/.test(value[index])) index--;
  return value[index] === '{' || value[index] === ',';
}

function assignments(value) {
  const safePrefix = /(?:\[(?:REDACTED|REDACTADO)\]|\$\{[A-Za-z_][A-Za-z0-9_]*\})(?=$|[ \t\r\n\f\v,;&}\]"']|\\+["'](?=$|[ \t\r\n\f\v,;&}\]]))/iy;
  const quoteAt = /(\\*)(["'])/y;
  const unquotedEnd = /[\r\n&}\]"']/g;
  const basicScheme = /Basic[ \t]+/iy;
  const basicValue = /[A-Za-z0-9+/]+={0,2}(?=$|[ \t\r\n\f\v,;&}\]"'])/y;
  const basicContinuation = /(?:\r\n|[\r\n])([ \t]*)([A-Za-z0-9+/]{8,}={0,2})(?=[ \t]*(?:[\r\n]|$))/y;
  const passBoolean = /(?:true|false)(?=$|[ \t\r\n\f\v])/iy;
  const jsonScalar = /(?:-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null)(?=[ \t\r\n]*[,}])/y;
  let position = 0, output = '', changed = false;
  const publicNames = new Set();
  for (let [matchStart, nameStart, nameEnd, start, separator] of assignmentNames(value)) {
    // Even the shortest secret names (pwd and dsn) need three raw characters.
    if (matchStart < position || nameEnd - nameStart < 3) continue;
    const name = value.slice(nameStart, nameEnd);
    if (publicNames.has(name)) continue;
    const normalized = normalizeName(name);
    if (!isSecretName(normalized)) {
      if (publicNames.size < 128) publicNames.add(name);
      continue;
    }
    const passName = passSuffix.test(normalized);
    safePrefix.lastIndex = start;
    if (safePrefix.test(value)) continue;
    if (matchStart === nameStart && separator === ':' && name.toLowerCase() === 'authorization') {
      basicScheme.lastIndex = start;
      if (basicScheme.test(value)) {
        const credentials = basicScheme.lastIndex;
        safePrefix.lastIndex = credentials;
        if (safePrefix.test(value)) continue;
        basicValue.lastIndex = credentials;
        if (basicValue.test(value)) {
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
      }
    }
    const block = separator === ':' && yamlSecretBlock(value, matchStart, start);
    if (block) {
      const [begin, end] = block;
      if (!placeholder(value.slice(begin, end))) {
        output += value.slice(position, begin) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    quoteAt.lastIndex = start;
    const quote = quoteAt.exec(value);
    let begin = start, end = start;
    let replacement = '[REDACTED]';
    if (quote && !quote[1] && value.startsWith(quote[2].repeat(3), begin)) {
      const delimiter = quote[2].repeat(3);
      begin += 3;
      end = value.indexOf(delimiter, begin);
      if (end < 0) fail('invalid_secret_assignment');
    } else if (quote) {
      begin += quote[0].length; end = begin;
      for (; end < value.length; end++) {
        if (value[end] !== quote[2]) continue;
        let slashes = 0; for (let at = end-1; at >= begin && value[at] === '\\'; at--) slashes++;
        if (slashes >= quote[1].length && (slashes-quote[1].length) % (2*(quote[1].length+1)) === 0) break;
      }
      if (end === value.length) fail('invalid_secret_assignment');
      end -= quote[1].length;
    } else {
      passBoolean.lastIndex = start;
      if (passName && passBoolean.test(value)) continue;
      jsonScalar.lastIndex = start;
      const scalar = isJsonMember(value, matchStart, nameStart, nameEnd, separator) && jsonScalar.exec(value);
      if (scalar) {
        if (scalar[0] === 'null' || (passName && booleanValue.test(scalar[0]))) continue;
        end = jsonScalar.lastIndex;
        replacement = '"[REDACTED]"';
      } else {
        unquotedEnd.lastIndex = start;
        const stop = unquotedEnd.exec(value);
        end = stop?.index ?? value.length;
        if (stop && isQuote(stop[0]) && (end + 1 === value.length || /[ \t\r\n\f\v,;&}\]]/.test(value[end + 1]))) {
          end = Math.max(begin, backslashStart(value, end));
        }
      }
    }
    if (end <= begin || placeholder(value.slice(begin,end))) continue;
    if (quote && passName && booleanValue.test(value.slice(begin, end))) continue;
    output += value.slice(position,begin) + replacement; position = end; changed = true;
  }
  return { value: output + value.slice(position), redacted: changed };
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
    if (value[start - 4] === '\\' && value[start - 3] === 'x' && hexPair.test(value.slice(start - 2, start))) return true;
    if (value[start - 6] === '\\' && value[start - 5] === 'u' && hex.test(value.slice(start - 4, start))) return true;
  }
  if (previous >= '@' && previous <= '~') {
    // The final byte of a CSI follows parameters/intermediates, never letters.
    let at = start - 2;
    while (at >= 0 && value[at] >= ' ' && value[at] <= '?') at--;
    return value[at] === '\x9b' || (value[at] === '[' && value[at - 1] === '\x1b');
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
  let required = explicit ? parentIndent + Number(explicit) : null;
  const lineEnd = /\r?\n/g;
  let position = blockAt.lastIndex, body = -1, end = -1;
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

function* prefixSpans(value) {
  const prefix = /(?:sk_live_[A-Za-z0-9]{24,}|sk_test_[A-Za-z0-9]{24,}|rk_live_[A-Za-z0-9]{24,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{36,}|mp_[A-Za-z0-9_-]{43,})/g;
  const right = /^[\p{L}\p{N}_-]/u;
  for (const match of value.matchAll(prefix)) {
    const start = match.index, end = start + match[0].length;
    if (leftBoundary(value, start) && !right.test(value.slice(end, end + 2))) yield [start, end];
  }
}

const curlCommand = /^curl(?:\.exe)?$/i;

function* curlArgPasswords(argumentsWithIndex) {
  const optionAt = /(?:--(?:proxy-)?user(?==|$)=?|-[A-Za-z0-9#]*?[uU])/y;
  let consumesNext = false;
  for (const [index, arg] of argumentsWithIndex) {
    let begin = 0;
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
  const command = /\[[ \t\r\n]*(["'])[Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?\1(?=[ \t\r\n]*,)/g;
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
  const userAt = /(["']?)[^ \t\r\n\f\v:'";&|<>]*:/y;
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
    if (!user) continue;
    let begin = userAt.lastIndex, quote = user[1];
    if (!quote && isQuote(value[begin])) quote = value[begin++];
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
  const assignments = /(?<namequote>\\["']|["'\x60]|)(?:key|auth|sig|signature|hmac|pat|credential)\k<namequote>[ \t\f\v]*(?:=>?[ \t\f\v]*|:[ \t\f\v]*(?<fold>\r?\n[ \t]+)?)/gi;
  const valueAt = /(?<quote>\\["']|["'\x60]|)(?<value>[^ \t\r\n\f\v"'\x60,;<>}\]&]+)/y;
  for (let match; (match = assignments.exec(value));) {
    if (!leftBoundary(value, match.index, './\\', skWord)) {
      assignments.lastIndex = match.index + 1;
      continue;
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
  const opening = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g;
  const closing = /-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g;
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
  return scanText(value, maximum, 0);
}

const NOT_JSON = Symbol('not JSON');
const JSON_CLOSER = { '{': '}', '[': ']', '"': '"' };
const jsonSpace = character => character === ' ' || character === '\t' || character === '\n' || character === '\r';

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
  try { return JSON.parse(value); } catch { return NOT_JSON; } finally { Error.stackTraceLimit = limit; }
}

export function validateSerializedCapture(value) {
  scanText(value, 262144, 0, undefined, true);
}

function scanText(value, maximum, nesting, spend, budgetOnly = false) {
  if(nesting>8) fail('invalid_capture_text');
  if (typeof value !== 'string') fail('invalid_capture_text');
  if (nesting) spend(value);
  if (Buffer.byteLength(value) > maximum || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail('invalid_capture_text');
  if(/^[ \t\r\n\f\v]*[{[\"]/.test(value)) {
    const decoded=parseEmbedded(value), parsed=decoded!==NOT_JSON;
    if(parsed) { const clean=scanTree(decoded,nesting+1,true,spend ?? scanBudget(value),budgetOnly); if(clean.redacted) return {value:JSON.stringify(clean.value),redacted:true}; }
  }
  if (budgetOnly) return { value, redacted: false };
  let depth = 0, position = 0, output = '', changed = false;
  const tagAt = /<[ \t\r\n\f\v]*(?:(\/)[ \t\r\n\f\v]*)?private[ \t\r\n\f\v]*>/iy;
  for (const candidate of value.matchAll(/<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private\b/gi)) {
    tagAt.lastIndex = candidate.index;
    const tag = tagAt.exec(value);
    if (!tag) fail('invalid_private_block');
    if (!tag[1]) { if (depth++ === 0) output += value.slice(position, candidate.index); }
    else {
      if (!depth) fail('invalid_private_block');
      if (--depth === 0) { output += '[PRIVATE]'; position = candidate.index + tag[0].length; changed = true; }
    }
  }
  if (depth) fail('invalid_private_block');
  output += value.slice(position);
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
  updated = replaceSpans(output, prefixSpans(output));
  changed ||= updated !== output;
  output = updated;
  const patterns = [
    [/sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g, skWord],
    [/AKIA[A-Z0-9]{16}(?![A-Z0-9])/g, awsWord],
    [/Bearer[ \t]+(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|[A-Za-z0-9._~+/=-]{16,})/gi, asciiWord],
    [/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{30,})/g, unicodeTokenWord],
  ];
  for (const [pattern, word] of patterns) {
    updated = replaceSpans(output, patternSpans(output, pattern, word));
    changed ||= updated !== output;
    output = updated;
  }
  updated = replaceSpans(output, jwtSpans(output));
  changed ||= updated !== output;
  output = updated;
  updated = replaceSpans(output, dsnSpans(output));
  changed ||= updated !== output;
  output = updated;
  const assigned = assignments(output); output = assigned.value; changed ||= assigned.redacted;
  updated = replaceSpans(output, entropySpans(output));
  changed ||= updated !== output;
  output = updated;
  if (/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(output)) fail('invalid_private_key_block');
  return { value: output, redacted: changed };
}

export function sanitizeTree(value) {
  return scanTree(value, 0, false);
}

function scanTree(value, nesting, structuredText, spend, budgetOnly = false) {
  let nodes = 0, redacted = false;
  function visit(item, depth, secretAfter) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') {
      if (secretAfter !== undefined) {
        scanText(item, 262144, nesting, spend, true);
        redacted = true;
        return scanText(item.slice(0, secretAfter) + '[REDACTED]', 262144, 0).value;
      }
      const result = scanText(item, 262144, nesting, spend, budgetOnly);
      redacted ||= result.redacted;
      return result.value;
    }
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) {
      if (!budgetOnly && typeof item[0] === 'string' && curlCommand.test(item[0]) && item.every(arg => typeof arg === 'string')) {
        const secrets = new Map(curlArgPasswords([...item.entries()].slice(1)));
        return item.map((child, index) => visit(child, depth + 1, secrets.get(index)));
      }
      return item.map(child => visit(child, depth + 1));
    }
    if (item && typeof item === 'object') {
      const result = Object.create(null);
      for (const [key, child] of Object.entries(item)) {
        if (!structuredText && ['__proto__','constructor','prototype'].includes(key)) fail('invalid_capture_key');
        const safe = scanText(key, 500, nesting, spend, budgetOnly); redacted ||= safe.redacted;
        const entropyMember = !budgetOnly && entropyName.test(trimKey(key))
          && typeof child === 'string' && entropySecret(child);
        if (entropyMember || secretMember(key, child)) { result[safe.value] = '[REDACTED]'; redacted = true; }
        else result[safe.value] = visit(child, depth + 1);
      }
      return result;
    }
    fail('invalid_capture_value');
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > 120000) fail('capture_body_too_large');
  return { value: result, redacted };
}
