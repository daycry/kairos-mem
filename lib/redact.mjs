// Secret redaction for everything kairos-mem keeps or shows (journal, store, context).
//
// The engine is the client's privacy.mjs, the redaction both Kairos and kairos-mem verify against
// the shared corpus docs/contracts/redaction-cases.json (vendored in vendor/kairos/). It lives in
// legacy/0.4/lib/ until T-29 retires the 0.4 runtime copy that still loads it from there; then it
// moves to lib/. On top of it, one rule the custom-agents journal guaranteed and the corpus does
// not cover: Spanish names of a credential («clave», «contraseña») with a mixed value.
// Fail-closed: text the engine refuses (too large, over its scan budget, a broken <private> tag)
// is replaced whole by the marker.
import { sanitizeText } from '../legacy/0.4/lib/privacy.mjs';

export const REDACTED = '[REDACTED]';
const MAXIMUM_BYTES = 2 * 1024 * 1024;
const SPANISH = /(?<![\p{L}\p{N}_])((?:clave|contrase(?:ñ|n)a)\s*[:=]\s*)([^\s"',;[\]]{8,})/giu;

export function redact(text) {
  if (typeof text !== 'string' || !text) return text;
  let out;
  try { out = sanitizeText(text, MAXIMUM_BYTES).value; }
  catch { return REDACTED; }
  return out.replace(SPANISH, (whole, prefix, value) => value !== REDACTED && /\p{L}/u.test(value) && /[^\p{L}]/u.test(value) ? prefix + REDACTED : whole);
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
// server): the block goes, and an unclosed one takes the rest of the text with it.
export function stripPrivate(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(/<private>[\s\S]*?<\/private>/gi, '').replace(/<private>[\s\S]*$/i, '');
}
