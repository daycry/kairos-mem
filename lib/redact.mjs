// Secret redaction for everything kairos-mem keeps or shows (journal, store, context).
//
// The engine is the client's privacy.mjs, the redaction both Kairos and kairos-mem verify against
// the shared corpus docs/contracts/redaction-cases.json (vendored in vendor/kairos/). On top of
// it, one rule the custom-agents journal guaranteed and the corpus does
// not cover: Spanish names of a credential («clave», «contraseña») with a mixed value, with or without
// Markdown marks, quotes or the bullets of a list.
// Fail-closed: text the engine refuses (too large, over its scan budget, a broken <private> tag)
// is replaced whole by the marker.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sanitizeText, secretName } from './privacy.mjs';

export const REDACTED = '[REDACTED]';
const MAXIMUM_BYTES = 2 * 1024 * 1024;
const NAME = '(?:clave|contrase(?:ñ|n\u0303?)a)';
// The plain form: the name, its separator and a word that is not another of these names or the start of a block of code.
const LANGUAGE = '(?:[\\w+#.-]{0,4}|apache|console|csharp|docker|dockerfile|dotenv|graphql|javascript|json5|jsonc|kotlin|makefile|markdown|mysql|nginx|pgsql|plain|plaintext|plsql|powershell|properties|python|python3|scala|shell|shellsession|sqlite|swift|terraform|typescript)';
const PLAIN = new RegExp(String.raw`(?<![\p{L}\p{N}_])(${NAME}\s*[:=\uff1a\uff1d]\s*)(?![*_\x60"']{0,8}${NAME}[*_\x60"']{0,8}\s*[:=\uff1a\uff1d][*_\x60\\]{0,8}(?:[\s"',;[\]]|$)|(?:\x60{3,}|~{3,})${LANGUAGE}[ \t]*\r?\n)([^\s"',;[\]]{8,})`, 'giu');
// `**Token:**`, or `**Token:[REDACTED]` when the engine has hidden the last marks: with a name that the engine knows,
// it is not a value of the name before it.
const MARKED = /(?:[*_`]{0,8}(?:\\{1,8}[nrt]){1,8})?[*_`]{1,8}([^\s*_`:="\\,;[\]][^\r\n*`:="\\,;[\]]{0,60})(?:[*_`]{1,8}[ \t]*[:=\uff1a\uff1d]|[ \t]*[:=\uff1a\uff1d](?:[*_`]{1,8}|\[REDACTED\]))/y;
function isName(text, position) {
  const words = at(MARKED, text, position)?.[1].split(/[ \t]+/);
  return Boolean(words) && secretName(without(words.pop(), '_')) && words.every(word => /^\p{L}*$/u.test(word));
}
// The other forms: the name can have Markdown marks or quotes, and the value be in marks, in quotes or under the name.
const HEAD = new RegExp(String.raw`(?<![\p{L}\p{N}]_{0,8})(${NAME})[*_\x60"'\\]{0,8}[ \t]*[:=\uff1a\uff1d](?:[ \t]*[*_\x60]{1,8}(?=[ \t\r\n]|$))?[ \t]*`, 'giu');
// In quotes, in quotes of a JSON text inside another one (there `\\\"` is a quote of the value, and `\"` its end), or a word.
const VALUE = /(?:;[ \t]+)?(?:\[[ \t]*)?(?:(?<open>"(?=((?:\\.|[^"'\\\r\n]){8,200}?)")|'(?=((?:\\[^"\r\n]|[^"'\\\r\n]){8,200}?)')|\\(["'])(?=((?:\\{3}["']|\\{4}|\\\\[^"'\\\r\n]|\\[^"'\\\r\n]|[^"'\\\r\n]){8,200}?)\\\4))|([*_`]{0,8})[ \t]?([^\s"'`,;[\]]{8,512}))/uy;
// «Puntos clave:», «Decisión clave:».
const IDEAS = 'aprendizaje archivo aspecto cambio característica caso comando commit componente concepto conclusión dato decisión dependencia detalle diferencia documento elemento endpoint factor fase fecha fichero función hallazgo hecho hito idea indicador lección lectura mejora mensaje métrica módulo momento novedad objetivo observación palabra parámetro paso pieza pregunta proceso punto recurso regla requisito restricción resultado riesgo tarea tecnología tema término ventaja';
const KEY_IDEA = new RegExp(String.raw`(?<!\p{L})(?:(?:${IDEAS.replaceAll('ón', '[oó]n').replaceAll(' ', '|')})(?:e?s)?|servicios|usuarios)[ \t]+[*_\x60]*$`, 'iu');
const NAME_AHEAD = new RegExp(String.raw`[*_\x60"'\\]{0,8}${NAME}[*_\x60"'\\]{0,8}[ \t]*[:=\uff1a\uff1d]`, 'iuy');
const BLOCK = /(?:[|>][-+]?[ \t]*)?\r?\n/y;
const LINE = /[ \t]*(?:>[ \t]*)*/y;
const FENCE = /(?:`{3,}|~{3,})[^\r\n]*/y;
const BULLET = /(?:[-*+\u2022]|[0-9]{1,3}[.)])[ \t]+/y;
// `producción: value` in an item.
const LABEL = /[*_`]{0,8}\p{L}[\p{L}\p{N} _.-]{0,40}[*_`]{0,8}[:=][*_`]{0,8}[ \t]+/uy;
const LINE_END = /[^\r\n]*(?:\r?\n|\r|$)/y;
const PIECE = /[^\s"'`,;[\]\\]*(\\*)/y;  // of a long value
const LINES = 20;  // of a block
const PATH = /:\/\/|^[\w.@~-]*(?:[\/\\][\w.@-]+)+[\/\\]?$/;
const at = (pattern, text, position) => { pattern.lastIndex = position; return pattern.exec(text); };
const without = (word, characters) => {
  let end = word.length;
  while (end && characters.includes(word[end - 1])) end--;
  return word.slice(0, end);
};
// The backslashes at the end stay: they are of the quote that follows. So do the marks around the value.
const trimmed = word => without(without(word, '\\'), '*_');
// The quotes that close a string, at any depth of JSON: what follows `"Contraseña:"` is not in quotes.
function closingQuotes(text) {
  const closing = new Set();
  let open = [];
  for (const { index, 0: token, 1: slashes, 2: quote } of text.matchAll(/(?<!\\)(\\*)(["'])|\n/g)) {
    if (token === '\n') { open = []; continue; }
    let depth = 0;  // each depth doubles the backslashes and adds one
    while ((slashes.length >> depth) & 1) depth++;
    if (quote === '"') open = open.filter(item => item.depth <= depth);
    const last = open.findLastIndex(item => item.depth === depth && item.quote === quote);
    if (last < 0) { open.push({ depth, quote }); continue; }
    closing.add(index + slashes.length - (depth ? 1 : 0));
    open.length = last;  // with what was open in it
  }
  return closing;
}
const LITERAL = /(?:true|false|null|-?[0-9][0-9.eE+-]*)(?=[\s,}\]"'\\]|$)/y;
// Only the line breaks and brackets of a JSON text.
const blank = word => !word.replace(/\\[nrt]|[\\{}()]/g, '');
const mixed = word => /\p{L}/u.test(word) && /[^\p{L}]/u.test(word);

// A value in a JSON text ends at a line break with one of those names after it.
function upToName(text, start, word) {
  for (const { index } of word.matchAll(/(?<!\\)\\+[nrt](?=[*_`])/g)) if (isName(text, start + index)) return word.slice(0, index);
  return word;
}

// The end of a long value. It reads only the value, so that the work grows with the text.
function longEnd(text, position) {
  for (;;) {
    const [piece, slashes] = at(PIECE, text, position), end = position + piece.length;
    if (!piece || (slashes && /[nrt]/.test(text[end] ?? '') && isName(text, end - slashes.length))) return end - slashes.length;
    position = end;
  }
}

// Where a value starts and ends at position, or null. «clave» is also the word for a key idea and for the key of a table,
// so out of the plain form its value needs a letter and a digit, and is not a path; so does any value under its name.
function valueAt(text, position, password, under, { closing, quoted }) {
  if (at(NAME_AHEAD, text, position) || isName(text, position) || (quoted && at(LITERAL, text, position))) return null;
  const found = at(VALUE, text, position);
  if (!found) return null;
  const { open } = found.groups, quotedWord = found[2] ?? found[3] ?? found[5], marks = found[6];
  let word = quotedWord ?? found[7];
  const start = VALUE.lastIndex - (open ? 0 : word.length);
  if (open && !/^[\p{L}\p{N}]/u.test(word) && closing().has(start - open.length)) return null;
  if (blank(word)) return null;
  const clean = value => { const bare = trimmed(value); return (marks || value.endsWith('\\')) && bare.length >= 8 ? bare : without(value, '\\'); };
  const whole = !open && word.length === 512 && upToName(text, start, word) === word;
  if (!open) word = clean(upToName(text, start, word));
  const read = word.replace(ESCAPED, ' ').trim();  // the letter of a line break is not one of the value
  if (quoted && at(LITERAL, read, 0) && LITERAL.lastIndex === read.length) return null;
  const strong = /\p{L}/u.test(read) && /[0-9]/.test(read);
  if (!(password && !under && !quotedWord?.includes(' ') ? mixed(read) && !/^[\p{L}_-]+[*_]*:$/u.test(word) : strong)) return null;
  if (!password && PATH.test(word)) return null;
  if (whole) word = clean(text.slice(start, longEnd(text, start)));
  return [start, start + word.length];
}

// The values in the lines under a name: the first line, the items of a list or a block of code.
function* valuesUnder(text, position, password, context) {
  let fenced = false, items = false;
  for (let line = 0; line < LINES && position < text.length; line++) {
    at(LINE, text, position);
    let start = LINE.lastIndex;
    const next = (at(LINE_END, text, start), LINE_END.lastIndex);
    const fence = at(FENCE, text, start);
    if (fence) {
      if (fenced || items) return;
      fenced = true;
    } else if (!/[\r\n]/.test(text[start] ?? '\n')) {
      const bullet = at(BULLET, text, start);
      if (!bullet && items && !fenced) return;
      if (bullet) start = BULLET.lastIndex;
      if ((bullet || fenced) && !at(NAME_AHEAD, text, start) && at(LABEL, text, start)) start = LABEL.lastIndex;
      const value = valueAt(text, start, password, true, context);
      if (value) yield value;
      if (!bullet && !fenced) return;
      items = true;
    }
    position = next;
  }
}

function hideSpanish(text, found) {
  if (!/clave|contrase/i.test(text)) return text;
  const plain = text.replace(PLAIN, (whole, prefix, value, offset) => {
    if (!mixed(value) || blank(value) || isName(text, offset + prefix.length)) return whole;
    const word = without(upToName(text, offset + prefix.length, value), '\\');
    found?.add(word);
    return prefix + REDACTED + value.slice(word.length);
  });
  const out = hideForms(plain, plain, found);
  // The line breaks and tabs of a JSON string, as such: with the same length, so that the places are the same.
  return /\\[nrt]/.test(out) ? hideForms(out, out.replace(ESCAPED, run => ' '.repeat(run.length - 1) + CONTROL[run.at(-1)]), found) : out;
}
const ESCAPED = /(?<!\\)\\+[nrt]/g;
const CONTROL = { n: '\n', r: '\r', t: '\t' };
// The values of the other forms in view, hidden in text.
function hideForms(text, view, found) {
  let quotes = null;
  const context = { closing: () => quotes ??= closingQuotes(text) };
  const spans = [];
  let ahead = [];  // the values found at or after this name
  const add = value => { if (value && !ahead.some(([start]) => start === value[0])) { ahead.push(value); spans.push(value); } };
  for (const match of view.matchAll(HEAD)) {
    ahead = ahead.filter(([, end]) => end > match.index);
    if (ahead.some(([start]) => start <= match.index)) continue;  // inside the value of another name
    const password = /^contra/i.test(match[1]), position = match.index + match[0].length;
    if (!password && KEY_IDEA.test(view.slice(Math.max(0, match.index - 32), match.index).normalize('NFC'))) continue;
    const own = { ...context, quoted: /^[*_`\\]*["']/.test(match[0].slice(match[1].length)) };
    if (at(BLOCK, view, position)) for (const value of valuesUnder(view, BLOCK.lastIndex, password, own)) add(value);
    else add(valueAt(view, position, password, false, own));
  }
  let out = '', done = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start < done) continue;
    found?.add(text.slice(start, end));
    out += text.slice(done, start) + REDACTED;
    done = end;
  }
  return out + text.slice(done);
}

// The engine can take «clave:» as the value of the name before it (`Credentials:\nclave: x`): then the value is right
// after its marker, without a name.
const AFTER_MARKER = /(\[REDACTED\](?:[\s*_`"':=]|\\[nrt"\\]){1,12})([^\s"'`,;[\]\\]{8,})/g;
// Without the line breaks of a JSON string around it, and the marks after it.
const bareValue = value => trimmed(without(value.replace(/^(?:\\+[nrt])+/, '').split(ESCAPED)[0].replace(/^[`]+/, ''), '`\\'));
function hideOrphans(text, found) {
  if (!found.size) return text;
  const values = new Set([...found].map(bareValue));
  return text.replace(AFTER_MARKER, (whole, head, word) => {
    const bare = trimmed(word);
    return values.has(bare) ? head + REDACTED + word.slice(bare.length) : whole;
  });
}

// Null if the engine cannot analyse the text.
function analysed(text) {
  let out;
  try { out = sanitizeText(text, MAXIMUM_BYTES, value => hideSpanish(value)).value; }
  catch { return null; }
  const found = new Set();
  hideSpanish(text, found);
  return hideOrphans(hideSpanish(out), found);
}

export function redact(text) {
  if (typeof text !== 'string' || !text) return text;
  return analysed(text) ?? REDACTED;
}

// Which filter this is: another one may know more formats. The same in every copy of the same files.
let id = null;
export const filterId = () => id ??= ['./redact.mjs', './privacy.mjs'].reduce((hash, file) =>
  hash.update(readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r', '')), createHash('sha256')).digest('hex').slice(0, 16);

function redactAll(value, clean) {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(item => redactAll(item, clean));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), redactAll(item, clean)])) : value;
}

// An entry as it may leave the store. Every entry is redacted when it is saved, but by the version
// of that day: it may keep a secret whose format was not known then. So may an upload that was cut,
// which is only of use to the sync.
export const cleanEntry = entry => entryWith(entry, redact);
function entryWith(entry, clean) {
  const out = { ...entry };
  for (const field of ['title', 'body', 'area', 'files', 'tags', 'refs', 'source', 'category', 'relations', 'session_id', 'data']) if (out[field]) out[field] = redactAll(out[field], clean);
  if (out.sync) out.sync = redactAll({ ...out.sync, event: undefined }, clean);
  if (Array.isArray(out.relations)) out.relations = out.relations.filter(item => typeof out.body === 'string' && out.body.includes(item?.evidence_quote));
  return out;
}

// The same, to write it over the only copy: a text that the filter cannot analyse stays as it is instead of being
// hidden whole, and `unreadable` says it. Of a private key without its end, only the key goes.
export function cleanKept(entry) {
  let unreadable = false;
  const clean = entryWith(entry, text => {
    const out = text && (analysed(text) ?? analysed(withoutOpenPem(text)));
    if (out === null) unreadable = true;
    return out ?? text;
  });
  return { clean, unreadable };
}

// A private key block whose END is missing: everything from BEGIN to the end goes.
export function withoutOpenPem(text) {
  const begin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
  let match, last = null;
  while ((match = begin.exec(text))) last = match;
  if (!last) return text;
  const rest = text.slice(last.index);
  return /-----END [A-Z ]*PRIVATE KEY-----/.test(rest) ? text : text.slice(0, last.index) + REDACTED;
}

// <private>…</private> never leaves the user's hands (Kairos T-107/CA-77 does the same on the
// server): the block goes, and an unclosed one, or an opening tag cut at the end (`<private`),
// takes the rest of the text with it.
const CLOSED_PRIVATE = /<\s*private\s*>[\s\S]*?<\s*\/\s*private\s*>/gi;
const OPEN_PRIVATE = /<\s*private\s*(?:>[\s\S]*|$)/i;
export function stripPrivate(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(CLOSED_PRIVATE, '').replace(OPEN_PRIVATE, '');
}

// True when the text leaves a <private> block open: then everything after it is private too,
// in the next fields of the same entry (Kairos fix1 of phase 3).
export const opensPrivate = text => typeof text === 'string' && OPEN_PRIVATE.test(text.replace(CLOSED_PRIVATE, ''));
