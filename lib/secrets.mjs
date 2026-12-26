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

function pattern(extra) {
  const all = [...new Set([...extra, ...known])].filter(Boolean).flatMap(forms).sort((a, b) => b.length - a.length);
  return all.length ? new RegExp(all.map(literal).join('|'), 'gi') : null;
}

export function scrubSecrets(text, extra = [], marker = '[redacted]') {
  const secrets = pattern(extra);
  return secrets ? String(text).replace(secrets, () => marker) : String(text);
}

// For the text of an error, which has no reason to hold a key: also one that is cut or that is not ours. The
// length leaves alone a project or a folder called mp_something.
export const scrubMessage = (text, extra, marker = '[redacted]') => scrubSecrets(text, extra, marker).replace(/(?<![a-z0-9])mpo?_[\w-]{16,}/gi, () => marker);

// The same value, unless a text or a key in it holds a secret.
export function scrubValue(value, extra = [], marker = '[redacted]') {
  const secrets = pattern(extra);
  if (!secrets) return value;
  const clean = item => {
    if (typeof item === 'string') return item.replace(secrets, () => marker);
    if (Array.isArray(item)) { const list = item.map(clean); return list.some((one, i) => one !== item[i]) ? list : item; }
    if (!item || typeof item !== 'object') return item;
    const before = Object.entries(item), entries = before.map(([key, one]) => [clean(key), clean(one)]);
    return entries.some(([key, one], i) => key !== before[i][0] || one !== before[i][1]) ? Object.fromEntries(entries) : item;
  };
  return clean(value);
}

// The code of an error of the server is a word, never a sentence nor anything that looks like a key.
export const serverCodeOf = value => typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/i.test(value) && !/^mpo?_|[a-z0-9]{25}/i.test(value) && scrubSecrets(value) === value ? value : undefined;
