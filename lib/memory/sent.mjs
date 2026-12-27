// The title and the text of an entry as they go up, and their print. With the print of the last text that went up from
// here the sync knows whether the one in Kairos is still that one, whatever its version, without keeping it.
import { createHash } from 'node:crypto';
import { head } from '../cut.mjs';
import { t } from '../lang.mjs';

export function uuid(value) {
  const buffer = createHash('sha256').update(value).digest().subarray(0, 16);
  buffer[6] = (buffer[6] & 0x0f) | 0x50; buffer[8] = (buffer[8] & 0x3f) | 0x80;
  const hex = buffer.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const eventIdOf = (key, version) => uuid(`kairos:event:${key}${version > 1 ? `:${version}` : ''}`);
// Its upload was cut, by a version that first looked at the text that it replaces.
export const checkedCut = ({ checked, event, unsure }) => Boolean(checked && (event || unsure));
// The version in Kairos is one that went up from this computer.
export const written = ({ key, version, event_id: event }) => version >= 1 && event === eventIdOf(key, version);

export const canonical = value => {
  const ordered = item => Array.isArray(item) ? item.map(ordered)
    : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, ordered(item[key])])) : item;
  return JSON.stringify(ordered(value));
};
export const clip = (text, max) => { const value = String(text ?? '').trim(); return value.length > max ? head(value, max - 1) + '…' : value; };

export function textOf(entry, clean = text => text) {
  if (entry.kind !== 'session') return { title: clip(clean(entry.title), 500), content: clip(clean(entry.body ?? ''), 100000) };
  const journal = entry.data?.journal ?? {};
  return { title: clip(`${t('Session', 'Sesión', journal.idioma ?? 'es')} ${journal.fecha ?? entry.created_at.slice(0, 10)} · ${journal.runtime ?? 'unknown'}`, 500), content: clean(canonical(journal)) };
}
export const printOf = ({ title, content }) => createHash('sha256').update(JSON.stringify([title, content])).digest('hex').slice(0, 32);
