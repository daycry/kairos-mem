// Secret redaction for everything kairos-mem keeps or shows (journal, store, context).
//
// The engine is the client's privacy.mjs, the redaction both Kairos and kairos-mem verify against
// the shared corpus docs/contracts/redaction-cases.json (vendored in vendor/kairos/). On top of
// it, one rule the custom-agents journal guaranteed and the corpus does
// not cover: Spanish names of a credential («clave», «contraseña») with a mixed value.
// Fail-closed: text the engine refuses (too large, over its scan budget, a broken <private> tag)
// is replaced whole by the marker.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sanitizeText } from './privacy.mjs';

export const REDACTED = '[REDACTED]';
const MAXIMUM_BYTES = 2 * 1024 * 1024;
const SPANISH = /(?<![\p{L}\p{N}_])((?:clave|contrase(?:ñ|n)a)\s*[:=]\s*)([^\s"',;[\]]{8,})/giu;

// Null if the engine cannot analyse the text.
function analysed(text) {
  let out;
  try { out = sanitizeText(text, MAXIMUM_BYTES).value; }
  catch { return null; }
  return out.replace(SPANISH, (whole, prefix, value) => value !== REDACTED && /\p{L}/u.test(value) && /[^\p{L}]/u.test(value) ? prefix + REDACTED : whole);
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
