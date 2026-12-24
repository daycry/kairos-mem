// What may never leave this process: the credentials it has read and the codes of a login. Whatever a server or
// a gateway answers can bring them back, so every text and every field from outside goes through here first.
const known = new Set();
export function knownSecret(value) { if (typeof value === 'string' && value.length >= 8) known.add(value); return value; }

// The secret as it is, and the part of its Base64 that does not depend on what goes before or after it.
function forms(secret) {
  const out = [secret];
  for (let shift = 0; shift < 3; shift++) {
    const text = Buffer.from('\0'.repeat(shift) + secret).toString('base64').slice(Math.ceil(shift * 8 / 6), Math.floor((shift + Buffer.byteLength(secret)) * 8 / 6));
    if (text.length >= 16) out.push(text, text.replaceAll('+', '-').replaceAll('/', '_'));
  }
  return out;
}
const literal = text => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

export function scrubSecrets(text, extra = [], marker = '[redacted]') {
  let out = String(text);
  for (const secret of new Set([...extra, ...known])) if (secret) for (const form of forms(secret)) out = out.replace(new RegExp(literal(form), 'gi'), () => marker);
  return out;
}

// For the text of an error, which has no reason to hold a key: also one that is cut or that is not ours.
export const scrubMessage = (text, extra, marker = '[redacted]') => scrubSecrets(text, extra, marker).replace(/(?<![a-z0-9])mpo?_[\w-]{4,}/gi, () => marker);

// The same value, unless it holds a secret.
export function scrubValue(value, extra) {
  const text = JSON.stringify(value);
  if (text === undefined) return value;
  const clean = scrubSecrets(text, extra);
  return clean === text ? value : JSON.parse(clean);
}

// The code of an error of the server is a word, never a sentence nor anything that looks like a key.
export const serverCodeOf = value => typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/i.test(value) && !/^mpo?_|[a-z0-9]{25}/i.test(value) && scrubSecrets(value) === value ? value : undefined;
