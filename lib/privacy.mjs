// Privacy runs before disk, IPC capture persistence and remote retrieval queries.
import { fail } from './errors.mjs';

const knownSecretName = /(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credentials?|api_?key|access_?key(?:_id)?|secret_access_key|access_token|client_secret|private_key|connection_string|authorization|cookie|dsn)$|^pgpassword$/i;
const nonSecretKeys = new Set([
  'public', 'cache', 'partition', 'foreign', 'idempotency', 'primary',
  'sort', 'hash', 'range', 'row', 'cluster',
].map(name => name + '_key'));
const passSuffix = /_pass$/i;
const booleanValue = /^(?:true|false)$/i;
function normalizeName(key) {
  return key.replace(/(?<!\\)\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_');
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
  // A name cannot cross a separator. Walk back from each separator once,
  // counting a Unicode escape as one name character without decoding it.
  for (const separator of value.matchAll(/[A-Za-z0-9_.'"-][ \t\r\n\f\v]*([:=])[ \t\r\n\f\v]*/g)) {
    let end = separator.index + 1;
    if (isQuote(value[end - 1])) end = backslashStart(value, end - 1);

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
        if (nameInitial.test(value[start]) && (!start || !nameCharacter.test(value[start - 1]))) nameStart = start;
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
  const passBoolean = /(?:true|false)(?=[ \t\f\v]*(?:$|[\r\n,;&}\]]))/iy;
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
    if (separator === '=' && normalized.toLowerCase() === 'credential' && value[start] === '>') {
      start++;
      while (start < value.length && /[ \t\f\v]/.test(value[start])) start++;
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
        if (scalar[0] === 'null') continue;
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
    if (passName && booleanValue.test(value.slice(begin, end))) continue;
    output += value.slice(position,begin) + replacement; position = end; changed = true;
  }
  return { value: output + value.slice(position), redacted: changed };
}

function leftBoundary(value, start, command = false) {
  const previous = value[start - 1];
  if (!/[\p{L}\p{N}_-]$/u.test(value.slice(Math.max(0, start - 2), start))
      && !(command && previous === '.')) return true;
  return (value[start - 2] === '\\' && /[ntr"\\]/.test(previous))
    || ['%22', '%27'].includes(value.slice(Math.max(0, start - 3), start))
    || (previous === '-' && value[start - 2] === ':');
}

function* prefixSpans(value) {
  const prefix = /(?:sk_live_[A-Za-z0-9]{24,}|sk_test_[A-Za-z0-9]{24,}|rk_live_[A-Za-z0-9]{24,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{36,}|mp_[A-Za-z0-9_-]{43,})/g;
  const right = /^[\p{L}\p{N}_-]/u;
  for (const match of value.matchAll(prefix)) {
    const start = match.index, end = start + match[0].length;
    if (leftBoundary(value, start) && !right.test(value.slice(end, end + 2))) yield [start, end];
  }
}

function* curlPasswordSpans(value) {
  if (!value.includes('-')) return;
  const marker = /([Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?)(?=[ \t\f\v\\])|(?:^|(?<=[ \t\r\n\f\v]))(--user(?:[ \t]+|=)|-[sSvqfkiILgGNnROWZ#]*u[ \t]*)|\\\r?\n|[\r\n;&|]/g;
  const userAt = /(["']?)[^ \t\r\n\f\v:'"\\;&|<>]+:/y;
  const passwordAt = {
    '': /(?:[^ \t\r\n\f\v"'\\;&|<>]|\\[^\r\n])*/y,
    '"': /(?:[^"\\\r\n]|\\[^\r\n])*/y,
    "'": /[^'\r\n]*/y,
  };
  let curl = false;
  for (let match; (match = marker.exec(value));) {
    if (match[1]) {
      if (leftBoundary(value, match.index, true)) curl = true;
      continue;
    }
    if (!match[2]) {
      if (!match[0].startsWith('\\')) curl = false;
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
    if (!curl && /^[0-9]+:$/.test(user[0].slice(user[1].length)) && /^[0-9]+$/.test(secret)) continue;
    if (secret && !placeholder(secret)) yield [begin, password.lastIndex];
  }
}

const entropyFraction = 0.84;
const entropyMinLength = 24;
const entropyName = /^(?:key|auth|sig|signature|hmac|pat|credential)$/i;
export function entropySecret(value, fraction = entropyFraction) {
  const length = value.length;
  if (length < entropyMinLength || !/^[A-Za-z0-9+/_=-]+$/.test(value)
      || /^(?:\/|\.\/|~\/|(?:[a-z][a-z0-9_-]{2,}\/){2})|\/\/|\/\.|(?:^|\/)[^/]+\.[A-Za-z0-9]+(?:\/|$)/.test(value)
      || /^(?:[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9A-HJKMNP-TV-Z]{26})$/i.test(value)) return false;
  const classes = Number(/[A-Z]/.test(value)) + Number(/[a-z]/.test(value)) + Number(/[0-9]/.test(value));
  if (classes < 2) return false;
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let repeated = 0;
  for (const count of counts.values()) repeated += count * Math.log2(count);
  const score = (Math.log2(length) - repeated / length) / Math.log2(Math.min(length, 64));
  return score >= fraction;
}

function* entropySpans(value) {
  // Consume rejected candidates as well, so key=key=... is scanned once.
  const assignments = /(?<![A-Za-z0-9_./\\-])(?<namequote>\\["']|["'\x60]|)(?:key|auth|sig|signature|hmac|pat|credential)\k<namequote>[ \t\f\v]*(?:=>?[ \t\f\v]*|:[ \t\f\v]*(?<fold>\r?\n[ \t]+)?)(?<quote>\\["']|["'\x60]|)(?<value>[^ \t\r\n\f\v"'\x60,;<>}\]&]+)/gi;
  for (const match of value.matchAll(assignments)) {
    const stop = match.index + match[0].length;
    const start = stop - match.groups.value.length;
    let end = stop;
    const { quote, fold } = match.groups;
    if (quote) {
      if (quote.startsWith('\\')) end--;
      if (end <= start || !value.startsWith(quote, end)) continue;
    } else {
      while (end > start && (value[end - 1] === ')' ||
        (value[end - 1] === '.' && (end < start + 2 || value[end - 2] !== '/')))) end--;
    }
    const candidate = value.slice(start, end);
    const padding = fold ? candidate.indexOf('=') : -1;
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
  const prefix = /\beyJ/g;
  const run = /[A-Za-z0-9_-]*/y;
  const tail = /\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
  for (let begin; (begin = prefix.exec(value));) {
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
  updated = replaceSpans(output, curlPasswordSpans(output));
  changed ||= updated !== output;
  output = updated;
  updated = replaceSpans(output, prefixSpans(output));
  changed ||= updated !== output;
  output = updated;
  const patterns = [
    /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g,
    /\bAKIA[A-Z0-9]{16}\b/g,
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{30,})/g,
    /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{16,}/gi,
  ];
  for (const pattern of patterns) output = output.replace(pattern, () => { changed = true; return '[REDACTED]'; });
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
  function visit(item, depth) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') { const result = scanText(item,262144,nesting,spend,budgetOnly); redacted ||= result.redacted; return result.value; }
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(child => visit(child, depth + 1));
    if (item && typeof item === 'object') {
      const result = Object.create(null);
      for (const [key, child] of Object.entries(item)) {
        if (!structuredText && ['__proto__','constructor','prototype'].includes(key)) fail('invalid_capture_key');
        const safe = scanText(key, 500, nesting, spend, budgetOnly); redacted ||= safe.redacted;
        const entropyMember = !budgetOnly && entropyName.test(key)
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
