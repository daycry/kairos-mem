// Privacy runs before disk, IPC capture persistence and remote retrieval queries.
import { fail } from './errors.mjs';

export const secretName = key => /(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credentials?|api_?key|access_?key(?:_id)?|secret_access_key|access_token|client_secret|private_key|connection_string|authorization|cookie|dsn)$|^pgpassword$/i.test(key.replace(/(?<!\\)\\+u([0-9a-f]{4})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16))).replace(/([a-z0-9])([A-Z])/g,'$1_$2').replace(/[.-]/g,'_'));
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
  for (const separator of value.matchAll(/[A-Za-z0-9_.'"-]\s*[:=]\s*/g)) {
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
    yield [matchStart, nameStart, end, separator.index + separator[0].length];
  }
}

function assignments(value) {
  const safePrefix = /(?:\[(?:REDACTED|REDACTADO)\]|\$\{[A-Za-z_][A-Za-z0-9_]*\})(?=$|[\s,;&}\]"'])/iy;
  const quoteAt = /(\\*)(["'])/y;
  const unquotedEnd = /[\r\n&}\]"']/g;
  let position = 0, output = '', changed = false;
  for (const [matchStart, nameStart, nameEnd, start] of assignmentNames(value)) {
    // Even the shortest secret names (pwd and dsn) need three raw characters.
    if (matchStart < position || nameEnd - nameStart < 3 || !secretName(value.slice(nameStart, nameEnd))) continue;
    safePrefix.lastIndex = start;
    if (safePrefix.test(value)) continue;
    quoteAt.lastIndex = start;
    const quote = quoteAt.exec(value);
    let begin = start, end = start;
    if (quote) {
      begin += quote[0].length; end = begin;
      for (; end < value.length; end++) {
        if (value[end] !== quote[2]) continue;
        let slashes = 0; for (let at = end-1; at >= begin && value[at] === '\\'; at--) slashes++;
        if (slashes >= quote[1].length && (slashes-quote[1].length) % (2*(quote[1].length+1)) === 0) break;
      }
      if (end === value.length) fail('invalid_secret_assignment');
      end -= quote[1].length;
    } else {
      unquotedEnd.lastIndex = start;
      end = unquotedEnd.exec(value)?.index ?? value.length;
    }
    if (end <= begin || placeholder(value.slice(begin,end))) continue;
    output += value.slice(position,begin)+'[REDACTED]'; position = end; changed = true;
  }
  return { value: output + value.slice(position), redacted: changed };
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
  const userinfo = /[^\s/@"'<>]*/y;
  const host = /[^\s"'<>]+/y;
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

function treeLength(value) {
  let nodes = 0;
  function length(item, depth) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') return item.length;
    if (Array.isArray(item)) return item.reduce((sum, child) => sum + length(child, depth + 1), 0);
    if (item && typeof item === 'object') {
      return Object.entries(item).reduce((sum, [key, child]) => sum + key.length + length(child, depth + 1), 0);
    }
    return 0;
  }
  return length(value, 0);
}

function scanBudget(originalLength) {
  let remaining;
  return length => {
    remaining ??= 4 * originalLength();
    remaining -= length;
    if (remaining < 0) fail('invalid_capture_text');
  };
}

export function sanitizeText(value, maximum = 262144) {
  return scanText(value, maximum, 0, scanBudget(() => value.length));
}

function scanText(value, maximum, nesting, spend) {
  if(nesting>8) fail('capture_tree_too_large');
  if (typeof value !== 'string') fail('invalid_capture_text');
  if (nesting) spend(value.length);
  if (Buffer.byteLength(value) > maximum || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail('invalid_capture_text');
  if(/^\s*[{[\"]/.test(value)) {
    let decoded,parsed=false; try { decoded=JSON.parse(value); parsed=true; } catch { /* plain text uses bounded scanning below */ }
    if(parsed) { const clean=scanTree(decoded,nesting+1,true,spend); if(clean.redacted) return {value:JSON.stringify(clean.value),redacted:true}; }
  }
  let depth = 0, position = 0, output = '', changed = false;
  const tagAt = /<\s*(?:(\/)\s*)?private\s*>/iy;
  for (const candidate of value.matchAll(/<\s*(?:\/\s*)?private\b/gi)) {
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
  const patterns = [
    /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}/g,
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
  if (/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(output)) fail('invalid_private_key_block');
  return { value: output, redacted: changed };
}

export function sanitizeTree(value) {
  return scanTree(value, 0, false, scanBudget(() => treeLength(value)));
}

function scanTree(value, nesting, structuredText, spend) {
  let nodes = 0, redacted = false;
  function visit(item, depth) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') { const result = scanText(item,262144,nesting,spend); redacted ||= result.redacted; return result.value; }
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(child => visit(child, depth + 1));
    if (item && typeof item === 'object') {
      const result = Object.create(null);
      for (const [key, child] of Object.entries(item)) {
        if (!structuredText && ['__proto__','constructor','prototype'].includes(key)) fail('invalid_capture_key');
        const safe = scanText(key, 500, nesting, spend); redacted ||= safe.redacted;
        if (secretName(key) && child !== null && child !== '' && !(typeof child === 'string' && placeholder(child))) { result[safe.value] = '[REDACTED]'; redacted = true; }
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
