// L4 (CA-79): the one-time import of the custom-agents journal (docs/knowledge/journal/*.md) and
// `depurar`, the whitelist purge (port-journal-spec.md §8.7, §10.3, §10.4; design §6, CA-2).
//
// - import: everything is imported, redacted, without the filter mark. A session kairos-mem
//   already captured wins and is never overwritten. The «conservada: …» mark survives.
// - depurar: only entries with a positive garbage signature AND the filter mark are candidates.
//   `--legacy` lists imported entries with the signature except the mark; deleting them needs the
//   confirmation token of that very listing, so every run is confirmed by the user, never a
//   standing flag.
import { LIMITS } from '../store.mjs';
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { redact } from '../redact.mjs';
import { boundItems } from './prompt.mjs';
import { FILTER_MARK, GIT_UNKNOWN, clip, fitted, isPluginState, sessionSource } from './entry.mjs';
import { forget as forgetEntry } from '../memory/curation.mjs';
import { t } from '../lang.mjs';

export const LEGACY_DIR = join('docs', 'knowledge', 'journal');
const MAX_BYTES = 2 * 1024 * 1024;
const LISTS = new Set(['decisiones', 'pendientes', 'ficheros_tocados', 'tareas_cambiadas', 'marcadores_cerrados', 'siguientes_pasos', 'bloqueos', 'descartados']);
const CONTINUITY = ['objetivo', 'punto_actual', 'siguientes_pasos', 'bloqueos', 'descartados'];
const KEPT = /^[ \t]*[-*][ \t]+(conservada|kept):/im;

function readBounded(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BYTES) return null;  // links and huge files are not adopted
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(size);
    readSync(fd, buffer, 0, size, 0);
    return buffer.toString('utf8').replace(/^﻿/, '');
  } finally { closeSync(fd); }
}

const unquote = value => {
  if (value.startsWith('"') && value.endsWith('"')) { try { return JSON.parse(value); } catch { return value.slice(1, -1); } }
  return value;
};

// §8.7: a flat front matter; `  - v` adds to the open list, `k:` or `k: []` opens one, `k: v` is a scalar.
export function parseLegacyEntry(text) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) return null;
  const end = normalized.indexOf('\n---', 3);
  if (end < 0) return null;
  const data = {};
  let open = null;
  for (const line of normalized.slice(4, end).split('\n')) {
    const item = /^  - (.*)$/.exec(line);
    if (item) { if (open) data[open].push(unquote(item[1].trim())); continue; }
    const pair = /^([a-z_]+):(?: (.*))?$/.exec(line);
    if (!pair) continue;
    const [, key, raw = ''] = pair;
    if (raw === '' || raw === '[]') { data[key] = []; open = key; continue; }
    open = null;
    data[key] = unquote(raw.trim());
  }
  if (!data.fecha || !data.session_id) return null;
  const body = normalized.slice(normalized.indexOf('\n', end + 1) + 1).replace(/^\n+/, '');
  const warnings = (/^## Avisos\n([\s\S]*?)(?=\n## |\s*$)/m.exec(body)?.[1] ?? '').split('\n')
    .map(line => /^[-*]\s+(.*)$/.exec(line.trim())?.[1]).filter(Boolean);
  return { data, body, warnings };
}

const fileItem = text => { const match = /^(.*) \(([^()]*)\)$/.exec(text); return match ? { path: match[1], change: match[2] } : { path: text, change: 'M' }; };
const integer = value => /^\d+$/.test(String(value)) ? Number(value) : null;

// The store input of an imported entry. It keeps the custom-agents fields, adds `fuente_original`
// and never the filter mark (CA-2): only the materializer writes it.
export function importInput(parsed) {
  const { data, body, warnings } = parsed;
  const list = key => Array.isArray(data[key]) ? data[key].map(item => redact(String(item))) : [];
  const journal = {
    fecha: String(data.fecha), reason: String(data.reason ?? 'manual'), iniciativa: String(data.iniciativa ?? 'n/a'),
    fuente: 'import', fuente_original: String(data.fuente ?? ''), cierre: String(data.cierre ?? 'materializado'),
    resumen_por: data.resumen_por === undefined ? null : String(data.resumen_por), turnos: integer(data.turnos),
    decisiones: boundItems(list('decisiones')), pendientes: boundItems(list('pendientes')),
    ficheros_tocados: list('ficheros_tocados').slice(0, 10).map(fileItem),
    tareas_cambiadas: list('tareas_cambiadas').slice(0, 50).map(texto => ({ texto: clip(texto, 200) })),
    marcadores_cerrados: list('marcadores_cerrados').slice(0, 50),
    avisos: warnings.map(item => clip(redact(item), 300)),
  };
  for (const key of ['regla_iniciativa', 'materializado_en', 'derivados_en', 'captura_hasta', 'log_hasta']) if (typeof data[key] === 'string') journal[key] = data[key];
  const continuity = {};
  for (const key of CONTINUITY) if (key in data) continuity[key] = LISTS.has(key) ? list(key) : redact(String(data[key]));
  if (Object.keys(continuity).length) journal.continuidad = continuity;
  return {
    kind: 'session',
    title: clip(redact(String(data.resumen || `Sesión sobre ${journal.iniciativa}`)), 300),
    body: redact(body).slice(0, 60000),
    files: journal.ficheros_tocados.map(item => item.path).filter(path => path.length <= LIMITS.file).slice(0, LIMITS.files),
    session_id: String(data.session_id).slice(0, 200),
    source: sessionSource(String(data.session_id)),
    data: { journal: fitted(journal) },
  };
}

export function importJournal(store, root) {
  const report = { importadas: 0, ya_importadas: 0, ya_capturadas: 0, ilegibles: [], carpeta: LEGACY_DIR.replaceAll('\\', '/') };
  const dir = join(root, LEGACY_DIR);
  let names;
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) return { ...report, estado: t('folder not usable', 'carpeta no utilizable') };
    names = readdirSync(dir).filter(name => name.endsWith('.md') && name !== 'README.md').sort();
  } catch { return { ...report, estado: t('no custom-agents journal', 'sin journal de custom-agents') }; }
  for (const name of names) {
    let parsed = null;
    try { const text = readBounded(join(dir, name)); parsed = text === null ? null : parseLegacyEntry(text); } catch { parsed = null; }
    if (!parsed) { report.ilegibles.push(name); continue; }
    const input = importInput(parsed);
    const existing = store.findBySource(input.source.plugin, input.source.id);
    if (existing && existing.data?.journal?.fuente !== 'import') { report.ya_capturadas++; continue; }  // kairos-mem's own capture wins
    let saved;
    try { saved = store.put(input); }
    catch (error) { if (error.code !== 'usage') throw error; report.ilegibles.push(name); continue; }  // one that the store does not take
    const { created, replaced } = saved;
    if (created) report.importadas++; else if (!replaced) report.ya_importadas++; else report.importadas++;
  }
  report.estado = 'ok';
  return report;
}

// §10.4: positive garbage signature. `requireMark` false is the --legacy listing.
export function garbageSignature(entry, { requireMark = true } = {}) {
  const journal = entry.data?.journal;
  if (!journal || entry.kind !== 'session') return false;
  if (!Number.isInteger(journal.turnos) || journal.resumen_por !== 'determinista' || journal.turnos > 1) return false;
  if ((journal.ficheros_tocados ?? []).some(item => !isPluginState(item.path))) return false;
  for (const key of ['tareas_cambiadas', 'marcadores_cerrados', 'decisiones', 'pendientes']) if ((journal[key] ?? []).length) return false;
  if (journal.continuidad && Object.keys(journal.continuidad).length) return false;
  if ((journal.avisos ?? []).some(text => /^\s*(conservada|kept):/i.test(text) || GIT_UNKNOWN.test(text))) return false;
  if (KEPT.test(entry.body ?? '') || GIT_UNKNOWN.test(entry.body ?? '')) return false;
  if (requireMark) return journal.filtro === FILTER_MARK;
  return journal.fuente === 'import' && journal.filtro !== FILTER_MARK;
}

const tokenOf = ids => createHash('sha256').update(ids.slice().sort().join('\n')).digest('hex').slice(0, 12);

export function depurar(store, { legacy = false, apply = false, confirm = null } = {}) {
  const sessions = store.list({ kind: 'session', includeSuperseded: true }).map(record => store.get(record.id)).filter(Boolean);
  const candidates = sessions.filter(entry => garbageSignature(entry, { requireMark: !legacy }))
    .map(entry => ({ id: entry.id, fecha: entry.data.journal.fecha, session_id: entry.session_id, motivo: 'sin_cambios_y_a_lo_sumo_un_turno' }));
  const result = { apply, legacy, candidatas: candidates, borradas: [], conservadas: sessions.length - candidates.length };
  if (legacy) result.confirmacion = candidates.length ? tokenOf(candidates.map(item => item.id)) : null;
  if (!apply) return result;
  if (legacy && (!confirm || confirm !== result.confirmacion)) {
    result.apply = false;
    result.motivo = t('deleting inherited entries requires --confirm with the code of this same list', 'borrar entradas heredadas exige --confirm con el código de este mismo listado');
    return result;
  }
  for (const candidate of candidates) {
    // Through curation.forget, so an entry already in Kairos leaves the tombstone of its delete.
    try { if (forgetEntry(store, candidate.id)) result.borradas.push(candidate); else result.conservadas++; } catch { result.conservadas++; }
  }
  return result;
}
