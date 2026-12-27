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

// What Kairos takes in the content of a session is a closed list: with any other field it refuses the whole session.
// The rest (how far the capture was read, the language, the result, the commits) is for this computer; `structured`
// and the title already say what matters of it.
const TEXTS = ['fecha', 'reason', 'iniciativa', 'fuente', 'cierre', 'resumen_por', 'runtime', 'filtro', 'regla_iniciativa', 'materializado_en', 'derivados_en', 'log_hasta'];
const LISTS = ['decisiones', 'pendientes', 'marcadores_cerrados', 'avisos'];
const RECORDS = { ficheros_tocados: ['path', 'change'], tareas_cambiadas: ['texto', 'iniciativa', 'id', 'antes', 'ahora'] };
export function sessionContent(entry) {
  const journal = entry.data?.journal ?? {}, turns = journal.turnos;
  const kept = { fecha: entry.created_at?.slice(0, 10) ?? null, runtime: 'unknown', decisiones: [], turnos: Number.isInteger(turns) && turns >= 0 ? turns : 0 };
  for (const key of TEXTS) if (typeof journal[key] === 'string' || journal[key] === null) kept[key] = journal[key];
  for (const key of LISTS) if (Array.isArray(journal[key])) kept[key] = journal[key].filter(item => typeof item === 'string');
  for (const [key, fields] of Object.entries(RECORDS)) if (Array.isArray(journal[key])) {
    kept[key] = journal[key].filter(item => item && typeof item === 'object').map(({ titulo, ...item }) => ({ ...(titulo ? { texto: titulo } : {}), ...item }))
      .map(item => Object.fromEntries(fields.filter(field => typeof item[field] === 'string').map(field => [field, item[field]])))
      .filter(item => Object.keys(item).length);
  }
  return kept;
}

export function textOf(entry, clean = text => text) {
  if (entry.kind !== 'session') return { title: clip(clean(entry.title), 500), content: clip(clean(entry.body ?? ''), 100000) };
  const journal = entry.data?.journal ?? {};
  return { title: clip(`${t('Session', 'Sesión', journal.idioma ?? 'es')} ${journal.fecha ?? entry.created_at.slice(0, 10)} · ${journal.runtime ?? 'unknown'}`, 500), content: clean(canonical(sessionContent(entry))) };
}
// The tags and the category of an entry as they go up, and a mark of each one: with the marks of the last ones that went
// up, the sync knows which ones changed here and which ones changed in Kairos, without keeping them.
export const tagsOf = entry => entry.kind === 'session' ? [`runtime:${entry.data?.journal?.runtime ?? 'unknown'}`, 'capture:summary']
  : [...new Set([...(entry.tags ?? []), ...(entry.refs ?? []).map(ref => `${ref.type === 'initiative' ? 'iniciativa' : ref.type === 'artifact' ? 'artefacto' : ref.type}:${ref.id}`)])].slice(0, 50);
const mark = tag => createHash('sha256').update(tag).digest('hex').slice(0, 12);
export const categoryOf = entry => entry.kind === 'session' ? 'agent-session' : entry.category ?? entry.kind;
export const tagMarks = entry => tagsOf(entry).map(mark);
export const marksOf = entry => ({ tags: tagMarks(entry), category: mark(categoryOf(entry)) });
// The marks of the last ones that went up, each one undefined if nobody wrote it down. No marks (`[]`) take no tag away.
export function sentMarks({ sync, ...entry }) {
  const own = sync?.hash && sync.hash === entry.hash ? marksOf(entry) : {};
  return { tags: Array.isArray(sync?.tags) ? sync.tags : own.tags, category: typeof sync?.category === 'string' ? sync.category : own.category };
}
const MAX_TAGS = 64;  // in Kairos
// The ones of Kairos (`there`) without those taken away here, and the new ones of here. The marks of a capture say how
// this version went up, so they are never taken from there.
export function mergedTags(own, last = [], there) {
  if (!Array.isArray(there)) return own;
  const mine = new Set(own.map(mark)), before = new Set(last), theirs = there.filter(tag => typeof tag === 'string' && !/^capture:(?:full|summary)$/.test(tag));
  return [...new Set([...theirs.filter(tag => mine.has(mark(tag)) || !before.has(mark(tag))), ...own.filter(tag => !before.has(mark(tag)))])].slice(0, MAX_TAGS);
}
// The one of Kairos, unless it changed here. If it changed in both, only the user knows which one is good.
const changedHere = (own, last) => last !== undefined && last !== mark(own);
export const mergedCategory = (own, last, there) => typeof there !== 'string' || changedHere(own, last) ? own : there;
export const twoCategories = (own, last, there) => typeof there === 'string' && there !== own && changedHere(own, last) && last !== mark(there);
export const printOf = ({ title, content }) => createHash('sha256').update(JSON.stringify([title, content])).digest('hex').slice(0, 32);
