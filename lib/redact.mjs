// Secret redaction for the journal (port-journal-spec.md, section 3.3).
//
// INTERIM: this covers what the journal of custom-agents guarantees (known key prefixes, JWT,
// PEM, Bearer, Basic, sensitive JSON pairs and `key = value` pairs, high precision). In F1 it is
// replaced by the redaction of the imported client (privacy.mjs), checked against Kairos's
// docs/contracts/redaction-cases.json, and this module becomes a thin wrapper around it.
export const REDACTED = '[secreto redactado]';

const SENSITIVE = 'api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|secret|token|' +
  'access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|pwd|passphrase|clave|contrase(?:ñ|n)a|credentials?';

const RULES = [
  // A whole PEM private key block.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, () => REDACTED],
  // Authorization: Basic <base64>
  [/(Authorization:\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi, (_, prefix) => prefix + REDACTED],
  // Bearer <token of at least 20 characters>
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/g, (_, prefix) => prefix + REDACTED],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => REDACTED],
  // Keys with a known prefix.
  [/(?<![A-Za-z0-9_-])(?:sk-ant-|sk-|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[baprs]-|glpat-)[A-Za-z0-9_-]{16,}/g, () => REDACTED],
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16,}/g, () => REDACTED],
  // "password": "value" in JSON, any value.
  [new RegExp(`("(?:${SENSITIVE})"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, 'gi'), (_, open, _value, close) => open + REDACTED + close],
  // key = value / key: value, when the value has at least 8 characters and mixes letters with digits or symbols.
  [new RegExp(`(?<![A-Za-z0-9_])((?:${SENSITIVE})\\s*[:=]\\s*)([^\\s"',;\\[\\]]{8,})`, 'gi'), (whole, prefix, value) =>
    /[A-Za-z]/.test(value) && /[^A-Za-z]/.test(value) ? prefix + REDACTED : whole],
];

export function redact(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const [pattern, replace] of RULES) out = out.replace(pattern, replace);
  return out;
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

export const isSensitiveKey = key => new RegExp(`^(?:${SENSITIVE})$`, 'i').test(String(key));
