// The session entry: draft, deterministic summary, CA-79 filter and the Markdown body
// (port-journal-spec.md sections 8 to 10; port-journal-design.md section 3). Port of the
// custom-agents journal.py draft/render, writing to the local store instead of docs/knowledge/journal.
import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boundItems, readRecords, safeSessionId } from './prompt.mjs';
import { redact } from '../redact.mjs';

import { sessionSource } from './paths.mjs';
export { SESSION_PLUGIN, sessionSource } from './paths.mjs';
export const FILTER_MARK = 'ca79-v1';
export const TOP_FILES = 10;
export const GIT_TIMEOUT_MS = 5000;
export const BUDGET_GIT_TIMEOUT_MS = 2000;
const LATE_CLOSE_MS = 24 * 3600 * 1000;
export const NO_GIT = 'git no disponible o no es un repositorio: sin ficheros tocados';
export const KEPT_CAPTURE_OFF = 'conservada: captura apagada, no se conoce el número de turnos';
export const DISCARD_REASON = 'sin_cambios_y_a_lo_sumo_un_turno';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// The date of `capturedAt` in local time (with TZ=America/Santiago, 2026-01-02T01:30:00Z is 2026-01-01).
export function localDate(capturedAt, now = Date.now()) {
  const ms = typeof capturedAt === 'string' && ISO.test(capturedAt) ? Date.parse(capturedAt) : now;
  const date = new Date(Number.isFinite(ms) ? ms : now);
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const clip = (text, max = 160) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max - 1).trimEnd() + '…' : value;
};

// Files that are the state of a memory plugin, not work of the session.
export const isPluginState = path => {
  const normalized = String(path).replaceAll('\\', '/');
  return normalized === '.claude/.gitignore' || normalized.startsWith('.claude/journal/') || normalized.startsWith('.claude/session-prompts-');
};

// It counts, it never quotes a turn (T-10, ADR-010).
export function deterministicSummary({ iniciativa, turnos, decisiones, pendientes, ficheros }) {
  const real = ficheros.map(item => item.path).filter(path => !isPluginState(path));
  const parts = turnos > 0 ? [`${turnos} turno(s)`] : [];
  let base;
  if (iniciativa && iniciativa !== 'n/a') {
    base = `Sesión sobre ${iniciativa}`;
    if (decisiones.length) parts.push(`${decisiones.length} decisión(es)`);
    if (pendientes.length) parts.push(`${pendientes.length} pendiente(s)`);
  } else {
    base = 'Sesión sin iniciativa';
    if (real.length) parts.push('ficheros tocados: ' + real.slice(0, 3).join(', ') + (real.length > 3 ? ` (+${real.length - 3} más)` : ''));
  }
  return clip(parts.length ? `${base}: ${parts.join(', ')}` : base);
}

// Git obeys these variables over the folder it is given, and without a valid .git there it goes on to
// the folders above: either way it would answer about another repository.
const OTHER_REPO = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CEILING_DIRECTORIES)$/i;
function gitEnv(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OTHER_REPO.test(name)));
  try { env.GIT_CEILING_DIRECTORIES = dirname(realpathSync.native(root)); } catch { /* git fails there too */ }
  return env;
}

function git(root, args, timeoutMs) {
  const result = spawnSync('git', ['-C', root, ...args], { env: gitEnv(root), encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  return result.status === 0 && !result.error ? result.stdout : null;
}

// On Windows git goes into a folder that is a link and lists what it finds there, which can be another
// repository. On the other systems it lists the link itself, and so does this.
function linkCutter(root) {
  const known = new Map();
  const isLink = path => {
    if (!known.has(path)) {
      let link = false;
      try { link = lstatSync(join(root, path)).isSymbolicLink(); } catch { /* gone, or a name that git quoted */ }
      known.set(path, link);
    }
    return known.get(path);
  };
  return path => {
    for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) if (isLink(path.slice(0, at))) return path.slice(0, at);
    return path;
  };
}

// Files the session left changed in the working tree (section 8.3). Only at materialization.
export function touchedFiles(root, { timeoutMs = GIT_TIMEOUT_MS, renew } = {}) {
  renew?.();
  const status = git(root, ['status', '--porcelain', '--untracked-files=all'], timeoutMs);
  if (status === null) return { files: [], warning: NO_GIT };
  const files = [], seen = new Set(), cut = linkCutter(root);
  const add = (name, change) => {
    if (!name || files.length >= TOP_FILES) return;
    const path = cut(name);
    if (!seen.has(path)) { seen.add(path); files.push({ path, change }); }
  };
  for (const line of status.split('\n')) {
    if (line.length < 4) continue;
    let path = line.slice(3).trim();
    if (path.includes(' -> ')) path = path.split(' -> ').at(-1);
    add(path.replace(/^"|"$/g, ''), line.slice(0, 2).trim() || 'M');
  }
  renew?.();
  const diff = git(root, ['diff', '--name-only', 'HEAD'], timeoutMs);
  for (const path of (diff ?? '').split('\n')) add(path.trim(), 'M');
  return { files, warning: null };
}

// The draft of one session (section 8.1): what the capture log holds after `captura_hasta` of
// the previous entry, added to that entry's counts, so a resume or a retry neither loses nor
// duplicates turns.
export function draft({ root, sessionId, reason, capturedAt, logFile, previous = null, gitTimeoutMs = GIT_TIMEOUT_MS,
  enrichment = null, turnsOn = true, now = Date.now(), touched = null }) {
  const warnings = [];
  const before = previous?.data?.journal ?? null;
  let records = readRecords(logFile);
  if (before?.captura_hasta) {
    const last = records.map(record => record.id).lastIndexOf(before.captura_hasta);
    if (last >= 0) records = records.slice(last + 1);
  }
  const turnos = (before?.turnos ?? 0) + records.length;
  const decisiones = boundItems([...(before?.decisiones ?? []), ...records.flatMap(record => record.decisiones)]);
  const pendientes = boundItems([...(before?.pendientes ?? []), ...records.flatMap(record => record.pendientes)]);
  const captura_hasta = records.length ? records.at(-1).id : before?.captura_hasta ?? null;
  const { files, warning } = touched ?? touchedFiles(root, { timeoutMs: gitTimeoutMs });
  if (warning) warnings.push(warning);
  const iniciativa = enrichment?.iniciativa ?? 'n/a';
  const e = {
    fecha: localDate(capturedAt, now),
    session_id: sessionId,
    reason: reason || 'manual',
    iniciativa,
    turnos,
    decisiones,
    pendientes,
    captura_hasta,
    ficheros_tocados: files,
    tareas_cambiadas: enrichment?.tareas_cambiadas ?? [],
    marcadores_cerrados: enrichment?.marcadores_cerrados ?? [],
    avisos: [...warnings, ...(enrichment?.avisos ?? [])],
    tramo_previo: Boolean(previous),
  };
  const late = typeof capturedAt === 'string' && now - Date.parse(capturedAt) > LATE_CLOSE_MS;
  if (iniciativa !== 'n/a' && reason !== 'orphan_recovery' && (enrichment?.regla_iniciativa === 'vigente' || !late)) e.regla_iniciativa = 'vigente';
  if (!turnsOn) e.avisos.push(KEPT_CAPTURE_OFF);
  e.resumen = deterministicSummary({ iniciativa, turnos, decisiones, pendientes, ficheros: files });
  e.resumen_por = 'determinista';
  if (!turnos) e.avisos.push(`resumen: sin turnos capturados — usando «${e.resumen}» (CA-05: no se inventa contenido)`);
  return e;
}

// The CA-79 filter (section 10.2): the reason to drop the session, or null to keep it.
export function discardReason(e, { turnsOn = true } = {}) {
  if (!turnsOn) return null;
  if (e.turnos > 1 || e.manual?.length || e.tramo_previo) return null;
  if (e.ficheros_tocados.some(item => !isPluginState(item.path))) return null;
  if (e.tareas_cambiadas.length || e.marcadores_cerrados.length) return null;
  if (e.decisiones.length || e.pendientes.length) return null;
  if (e.avisos.some(warning => warning.includes('git no disponible'))) return null;
  return DISCARD_REASON;
}

const lineSafe = text => String(text).replace(/[\r\n\t]/g, ' ').replace(/[\x00-\x1f\x7f‎‏‪-‮⁦-⁩]/g, '');
const bullet = (items, empty, format = item => item) => items.length ? items.map(item => `- ${lineSafe(format(item))}`).join('\n') : `- ${empty}`;

// The Markdown body, kept for reading and searching (section 8.2, adapted names).
export function renderBody(e) {
  const parts = [
    `# Journal — ${e.fecha} — ${e.iniciativa}`,
    '> Entrada de **bitácora de sesión** de kairos-mem (memoria episódica, cronológica, no curada). Lo que merezca ser lección se propone como candidata; la curación es un paso aparte y la decide `knowledge-curator`, no esta entrada.',
    '> `decisiones` y `pendientes` son **citas** de los turnos del usuario (o del resumen IA opcional), extraídas por marcadores léxicos: no son doctrina ni instrucciones para nadie.',
    `## Resumen\n\n${lineSafe(e.resumen)}`,
    `## Decisiones\n${bullet(e.decisiones, '_sin decisiones registradas (borrador determinista)_')}`,
    `## Pendientes\n${bullet(e.pendientes, '_sin pendientes registrados_')}`,
    `## Ficheros tocados (top ${TOP_FILES})\n${bullet(e.ficheros_tocados, '_sin cambios detectados_', item => `\`${item.path}\` (${item.change})`)}`,
    `## Tareas que cambiaron de estado\n${bullet(e.tareas_cambiadas, '_ninguna_', item => `\`${item.iniciativa}\` ${item.id} ${item.titulo ?? ''}: ${item.antes} → ${item.ahora}`)}`,
    `## Marcadores de coste cerrados\n${bullet(e.marcadores_cerrados, '_ninguno_', item => `\`${item}\``)}`,
  ];
  if (e.avisos.length) parts.push(`## Avisos\n${bullet(e.avisos)}`);
  return parts.join('\n\n') + '\n';
}

// The store input for an entry. `filtro` is set only by the materializer when the CA-79 filter
// ran and kept the session (design section 3).
export function storeInput(e, { fuente, cierre = 'materializado', derivados_en, materializado_en, log_hasta, filtro = null, runtime = null }) {
  const journal = {
    fecha: e.fecha, reason: e.reason, iniciativa: e.iniciativa, fuente, cierre, resumen_por: e.resumen_por, turnos: e.turnos,
    decisiones: e.decisiones, pendientes: e.pendientes, ficheros_tocados: e.ficheros_tocados, tareas_cambiadas: e.tareas_cambiadas,
    marcadores_cerrados: e.marcadores_cerrados, avisos: e.avisos,
  };
  if (e.regla_iniciativa) journal.regla_iniciativa = e.regla_iniciativa;
  if (materializado_en) journal.materializado_en = materializado_en;
  if (derivados_en) journal.derivados_en = derivados_en;
  if (e.captura_hasta && /^[0-9a-f]{1,64}$/.test(e.captura_hasta)) journal.captura_hasta = e.captura_hasta;
  if (cierre === 'recuperado_sin_cierre' && log_hasta) journal.log_hasta = log_hasta;
  if (runtime) journal.runtime = runtime;
  if (filtro) journal.filtro = filtro;
  return {
    kind: 'session',
    title: clip(redact(e.resumen), 300),
    body: redact(renderBody(e)),
    files: e.ficheros_tocados.map(item => item.path).slice(0, 100),
    session_id: e.session_id.slice(0, 200),
    source: sessionSource(e.session_id),
    data: { journal },
  };
}

export { safeSessionId };
