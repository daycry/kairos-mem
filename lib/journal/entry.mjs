// The session entry: draft, deterministic summary, CA-79 filter and the Markdown body
// (port-journal-spec.md sections 8 to 10; port-journal-design.md section 3). Port of the
// custom-agents journal.py draft/render, writing to the local store instead of docs/knowledge/journal.
import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boundItems, readLog, safeSessionId } from './prompt.mjs';
import { head } from '../cut.mjs';
import { redact, stripPrivate } from '../redact.mjs';
import { LIMITS } from '../store.mjs';

import { sessionSource } from './paths.mjs';
import { language, t } from '../lang.mjs';
import { childEnv, programPath } from '../programs.mjs';
export { SESSION_PLUGIN, sessionSource } from './paths.mjs';
export const FILTER_MARK = 'ca79-v1';
export const TOP_FILES = 10;
export const MAX_COMMITS = 10;
export const GIT_TIMEOUT_MS = 5000;
export const BUDGET_GIT_TIMEOUT_MS = 2000;
const LATE_CLOSE_MS = 24 * 3600 * 1000;
export const NO_GIT = t('git not available or not a repository: no changed files', 'git no disponible o no es un repositorio: sin ficheros tocados');
export const NO_LOG = t('git not available or with too much output: without the commits of the session', 'git no disponible o con demasiada salida: sin los commits de la sesión');
export const KEPT_CAPTURE_OFF = t('kept: capture off, the number of turns is not known', 'conservada: captura apagada, no se conoce el número de turnos');
// What the filter and `depurar` read in a warning, in either language.
export const GIT_UNKNOWN = /git no disponible|git not available/;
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
  return value.length > max ? head(value, max - 1).trimEnd() + '…' : value;
};

// Files that are the state of a memory plugin, not work of the session.
export const isPluginState = path => {
  const normalized = String(path).replaceAll('\\', '/');
  return normalized === '.claude/.gitignore' || normalized.startsWith('.claude/journal/') || normalized.startsWith('.claude/session-prompts-');
};

// It counts, it never quotes a turn (T-10, ADR-010). The subject of a commit is not a turn: it was
// written to be read, and it says what the session did better than any count.
export function deterministicSummary({ iniciativa, turnos, decisiones, pendientes, ficheros, commits = [] }) {
  const real = ficheros.map(item => item.path).filter(path => !isPluginState(path));
  const parts = turnos > 0 ? [t(`${turnos} turn(s)`, `${turnos} turno(s)`)] : [];
  let base;
  if (iniciativa && iniciativa !== 'n/a') {
    base = t(`Session about ${iniciativa}`, `Sesión sobre ${iniciativa}`);
    if (decisiones.length) parts.push(t(`${decisiones.length} decision(s)`, `${decisiones.length} decisión(es)`));
    if (pendientes.length) parts.push(t(`${pendientes.length} pending item(s)`, `${pendientes.length} pendiente(s)`));
  } else {
    base = t('Session without an initiative', 'Sesión sin iniciativa');
    if (real.length && !commits.length) parts.push(t('files changed: ', 'ficheros tocados: ') + real.slice(0, 3).join(', ') + (real.length > 3 ? ` (+${real.length - 3} ${t('more', 'más')})` : ''));
  }
  // The last commits, which close what the first ones began.
  if (commits.length) parts.push('commits: ' + commits.slice(-3).map(item => clip(item.titulo, 60)).join('; ') + (commits.length > 3 ? ` (+${commits.length - 3} ${t('more', 'más')})` : ''));
  return clip(parts.length ? `${base}: ${parts.join(', ')}` : base, commits.length ? 240 : 160);
}

// Git obeys these variables over the folder it is given, and without a valid .git there it goes on to
// the folders above: either way it would answer about another repository.
const OTHER_REPO = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CEILING_DIRECTORIES)$/i;
function gitEnv(root) {
  const env = Object.fromEntries(Object.entries(childEnv()).filter(([name]) => !OTHER_REPO.test(name)));
  try { env.GIT_CEILING_DIRECTORIES = dirname(realpathSync.native(root)); } catch { /* git fails there too */ }
  return env;
}

function git(root, args, timeoutMs) {
  const program = programPath('git');
  if (!program) return null;
  const result = spawnSync(program, ['-C', root, ...args], { env: gitEnv(root), encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  if (['ETIMEDOUT', 'ENOBUFS'].includes(result.error?.code)) return undefined;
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
  const status = git(root, ['status', '--porcelain', '-z', '--untracked-files=all'], timeoutMs);
  if (typeof status !== 'string') return { files: [], warning: NO_GIT };
  const files = [], seen = new Set(), cut = linkCutter(root);
  const add = (name, change) => {
    if (!name || files.length >= TOP_FILES) return;
    const path = cut(name);
    if (!seen.has(path)) { seen.add(path); files.push({ path, change }); }
  };
  // With -z git gives every name as it is; without it, one with accents or spaces comes quoted.
  const lines = status.split('\0');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.length < 4) continue;
    add(line.slice(3), line.slice(0, 2).trim() || 'M');
    if (/[RC]/.test(line.slice(0, 2))) index++;  // the name it had before
  }
  renew?.();
  const diff = git(root, ['diff', '--name-only', '-z', 'HEAD'], timeoutMs);
  for (const path of (diff ?? '').split('\0')) add(path, 'M');
  return { files, warning: null };
}

// The commits made in this working tree while the session was open, oldest first, and their files.
// The reflog has only what was committed here, not what a pull brought, and dates it by when it
// happened. An amended commit counts once; `amends` says that one of them replaces `last`,
// the last commit known from before `since`. A subject is cleaned before it is cut: half a secret is no longer recognized as one.
export function sessionCommits(root, { since, until, last = null, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const none = { commits: [], files: [], amends: false, warning: null };
  if (!Number.isFinite(since) || !Number.isFinite(until) || until < since) return none;
  const seconds = ms => Math.floor(ms / 1000);
  const text = git(root, ['log', '-g', '-n', '50', `--since=${seconds(since)}`, `--until=${seconds(until)}`, '--grep-reflog=^commit', '--grep-reflog=^cherry-pick', '--grep-reflog=^revert',
    '--name-only', '-z', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--format=%x1e%h%x1f%P%x1f%gs%x1f%s', 'HEAD', '--'], timeoutMs);
  if (text === undefined) return { ...none, warning: NO_LOG };
  const commits = [], files = [], amended = new Set();
  for (const block of (text ?? '').split('\x1e').slice(1)) {
    const [head, ...names] = block.split(/[\0\n]+/);
    const [hash, parents, action, subject] = head.split('\x1f');
    if (subject === undefined) continue;  // that character inside a subject
    const replaced = amended.delete(parents);
    if (action.startsWith('commit (amend)')) amended.add(parents);
    if (replaced || parents.includes(' ')) continue;  // a merge says what it joined, not what was done
    commits.unshift({ hash, titulo: clip(redact(stripPrivate(subject)), 200) || hash });
    files.push(...names.filter(Boolean));
  }
  // Both have the same parent. An amend of any other commit replaces nothing here.
  const parentOfLast = amended.size && /^[0-9a-f]{4,64}$/.test(last ?? '') ? git(root, ['log', '-1', '--no-show-signature', '--format=%P', last, '--'], timeoutMs) : null;
  return { commits, files: [...new Set(files)], amends: typeof parentOfLast === 'string' && amended.has(parentOfLast.trim()), warning: null };
}

function boundCommits(items) {
  const byHash = new Map();
  for (const item of items) if (item?.titulo) byHash.set(item.hash, item);
  return [...byHash.values()].slice(-MAX_COMMITS);
}

// The draft of one session (section 8.1): what the capture log holds after `captura_hasta` of
// the previous entry, added to that entry's counts, so a resume or a retry neither loses nor
// duplicates turns.
export function draft({ root, sessionId, reason, capturedAt, logFile, previous = null, gitTimeoutMs = GIT_TIMEOUT_MS,
  enrichment = null, turnsOn = true, resultOn = true, now = Date.now(), touched = null, made = null }) {
  const warnings = [];
  const before = previous?.data?.journal ?? null;
  let { records, resultado } = readLog(logFile);
  if (before?.captura_hasta) {
    const last = records.map(record => record.id).lastIndexOf(before.captura_hasta);
    if (last >= 0) records = records.slice(last + 1);
  }
  const turnos = (before?.turnos ?? 0) + records.length;
  const decisiones = boundItems([...(before?.decisiones ?? []), ...records.flatMap(record => record.decisiones)]);
  const pendientes = boundItems([...(before?.pendientes ?? []), ...records.flatMap(record => record.pendientes)]);
  const captura_hasta = records.length ? records.at(-1).id : before?.captura_hasta ?? null;
  const { files: changed, warning } = touched ?? touchedFiles(root, { timeoutMs: gitTimeoutMs });
  if (warning) warnings.push(warning);
  if (made?.warning) warnings.push(made.warning);
  // A session that commits its work leaves a clean tree. The files of its commits go first, those of
  // an earlier close too: the ones still changed may be from before the session.
  const committed = [...new Set([...(made?.files ?? []), ...(before?.ficheros_tocados ?? []).filter(item => item.change === 'commit').map(item => item.path)])];
  const files = [...committed.map(path => ({ path, change: 'commit' })), ...changed.filter(item => !committed.includes(item.path))].slice(0, TOP_FILES);
  const iniciativa = enrichment?.iniciativa ?? 'n/a';
  const commits = boundCommits([...(before?.commits ?? []).slice(0, made?.amends ? -1 : undefined), ...(made?.commits ?? [])]);
  const e = {
    fecha: localDate(capturedAt, now),
    session_id: sessionId,
    reason: reason || 'manual',
    iniciativa,
    turnos,
    decisiones,
    pendientes,
    captura_hasta,
    // The one of the last answer: without a newer one, that of an earlier close. If the user turned it
    // off after that answer, it goes away with the log.
    resultado: (resultOn ? resultado?.texto : null) ?? before?.resultado ?? null,
    resultado_hasta: resultado?.rid ?? null,
    ficheros_tocados: files,
    commits,
    tareas_cambiadas: enrichment?.tareas_cambiadas ?? [],
    marcadores_cerrados: enrichment?.marcadores_cerrados ?? [],
    avisos: [...warnings, ...(enrichment?.avisos ?? [])],
    tramo_previo: Boolean(previous),
  };
  const late = typeof capturedAt === 'string' && now - Date.parse(capturedAt) > LATE_CLOSE_MS;
  if (iniciativa !== 'n/a' && reason !== 'orphan_recovery' && (enrichment?.regla_iniciativa === 'vigente' || !late)) e.regla_iniciativa = 'vigente';
  // The AI wrote the summary of an earlier part: it stays if nothing was said after it, and the next one starts from it.
  const same = before?.resumen_por === 'ia' && !records.length;
  const earlier = before?.resumen_por === 'ia' ? previous.title : before?.resumen_previo;
  if (earlier && !same) e.resumen_previo = earlier;
  if (!turnsOn) e.avisos.push(KEPT_CAPTURE_OFF);
  e.resumen = same ? previous.title : deterministicSummary({ iniciativa, turnos, decisiones, pendientes, ficheros: files, commits });
  e.resumen_por = same ? 'ia' : 'determinista';
  if (!turnos) e.avisos.push(t(`summary: no captured turns — using “${e.resumen}” (CA-05: nothing is made up)`, `resumen: sin turnos capturados — usando «${e.resumen}» (CA-05: no se inventa contenido)`));
  return e;
}

// The CA-79 filter (section 10.2): the reason to drop the session, or null to keep it.
export function discardReason(e, { turnsOn = true } = {}) {
  if (!turnsOn) return null;
  if (e.turnos > 1 || e.manual?.length || e.tramo_previo) return null;
  if (e.ficheros_tocados.some(item => !isPluginState(item.path))) return null;
  if (e.commits?.length || e.tareas_cambiadas.length || e.marcadores_cerrados.length) return null;
  if (e.decisiones.length || e.pendientes.length) return null;
  if (e.avisos.some(warning => GIT_UNKNOWN.test(warning))) return null;
  return DISCARD_REASON;
}

const lineSafe = text => String(text).replace(/[\r\n\t]/g, ' ').replace(/[\x00-\x1f\x7f‎‏‪-‮⁦-⁩]/g, '');
const bullet = (items, empty, format = item => item) => items.length ? items.map(item => `- ${lineSafe(format(item))}`).join('\n') : `- ${empty}`;

// The Markdown body, kept for reading and searching (section 8.2, adapted names).
export function renderBody(e) {
  const parts = [
    `# Journal — ${e.fecha} — ${e.iniciativa}`,
    t('> **Session log** entry of kairos-mem (episodic memory, in order of time, not curated). What deserves to be a lesson is proposed as a candidate; the curation is a separate step, decided by `knowledge-curator` and not by this entry.',
      '> Entrada de **bitácora de sesión** de kairos-mem (memoria episódica, cronológica, no curada). Lo que merezca ser lección se propone como candidata; la curación es un paso aparte y la decide `knowledge-curator`, no esta entrada.'),
    t('> `Decisions` and `Pending` are **quotes** from the turns of the user (or from the optional AI summary), found by the words they use: they are neither doctrine nor instructions for anyone.',
      '> `decisiones` y `pendientes` son **citas** de los turnos del usuario (o del resumen IA opcional), extraídas por marcadores léxicos: no son doctrina ni instrucciones para nadie.'),
    `## ${t('Summary', 'Resumen')}\n\n${lineSafe(e.resumen)}`,
    ...(e.resumen_previo ? [`${t('Of its earlier part, by the AI', 'De su parte anterior, por la IA')}: ${lineSafe(e.resumen_previo)}`] : []),
    ...(e.resultado ? [`## ${t('Result (start of the last answer of the agent)', 'Resultado (comienzo de la última respuesta del agente)')}\n\n${lineSafe(e.resultado)}`] : []),
    `## ${t('Decisions', 'Decisiones')}\n${bullet(e.decisiones, t('_no decisions recorded (deterministic draft)_', '_sin decisiones registradas (borrador determinista)_'))}`,
    `## ${t('Pending', 'Pendientes')}\n${bullet(e.pendientes, t('_no pending items recorded_', '_sin pendientes registrados_'))}`,
    `## ${t('Changed files', 'Ficheros tocados')} (top ${TOP_FILES})\n${bullet(e.ficheros_tocados, t('_no changes detected_', '_sin cambios detectados_'), item => `\`${item.path}\` (${item.change})`)}`,
    ...(e.commits?.length ? [`## Commits\n${bullet(e.commits, '', item => `\`${item.hash}\` ${item.titulo}`)}`] : []),
    `## ${t('Tasks that changed state', 'Tareas que cambiaron de estado')}\n${bullet(e.tareas_cambiadas, t('_none_', '_ninguna_'), item => `\`${item.iniciativa}\` ${item.id} ${item.titulo ?? ''}: ${item.antes} → ${item.ahora}`)}`,
    `## ${t('Closed cost markers', 'Marcadores de coste cerrados')}\n${bullet(e.marcadores_cerrados, t('_none_', '_ninguno_'), item => `\`${item}\``)}`,
  ];
  if (e.avisos.length) parts.push(`## ${t('Warnings', 'Avisos')}\n${bullet(e.avisos)}`);
  return parts.join('\n\n') + '\n';
}

// The store refuses a session with more than LIMITS.data bytes of data. One that does not fit loses a part of its longest
// lists, and says so; its decisions and its pending items, which are short, stay.
export function fitted(journal) {
  const size = value => Buffer.byteLength(JSON.stringify(value));
  if (size(journal) <= LIMITS.data) return journal;
  const note = t('entry shortened: it had too much data, and a part of its longest lists is missing', 'entrada recortada: tenía demasiados datos y falta una parte de sus listas más largas');
  const out = { ...journal, avisos: [note, ...(journal.avisos ?? []).filter(text => text !== note)] }, lists = [];
  if (out.continuidad) out.continuidad = { ...out.continuidad };
  for (const holder of [out, out.continuidad ?? {}]) for (const [key, value] of Object.entries(holder)) {
    if (!Array.isArray(value) || key === 'decisiones' || key === 'pendientes') continue;
    holder[key] = [...value];
    lists.push({ key, items: holder[key], bytes: size(value), least: key === 'avisos' ? 1 : 0 });
  }
  for (let over = size(out) - LIMITS.data; over > 0;) {
    const longest = lists.filter(list => list.items.length > list.least).sort((a, b) => b.bytes - a.bytes)[0];
    if (!longest) break;
    // Of the commits the newest ones stay: the last one says where the next part of the session goes on from.
    const item = longest.key === 'commits' ? longest.items.shift() : longest.items.pop(), cut = size(item) + (longest.items.length ? 1 : 0);  // with its comma
    longest.bytes -= cut; over -= cut;
  }
  return out;
}

// The store input for an entry. `filtro` is set only by the materializer when the CA-79 filter
// ran and kept the session (design section 3).
export function storeInput(e, { fuente, cierre = 'materializado', derivados_en, materializado_en, log_hasta, filtro = null, runtime = null }) {
  const all = {
    fecha: e.fecha, reason: e.reason, iniciativa: e.iniciativa, fuente, cierre, resumen_por: e.resumen_por, turnos: e.turnos,
    decisiones: e.decisiones, pendientes: e.pendientes, ficheros_tocados: e.ficheros_tocados, tareas_cambiadas: e.tareas_cambiadas,
    marcadores_cerrados: e.marcadores_cerrados, avisos: e.avisos,
  };
  // The language of the texts of this entry: what sync adds to them must not change with the setting.
  if (language() !== 'es') all.idioma = language();
  if (e.resultado) all.resultado = redact(e.resultado);
  if (e.resumen_previo) all.resumen_previo = redact(e.resumen_previo);
  if (e.commits?.length) all.commits = e.commits;
  if (e.regla_iniciativa) all.regla_iniciativa = e.regla_iniciativa;
  if (materializado_en) all.materializado_en = materializado_en;
  if (derivados_en) all.derivados_en = derivados_en;
  if (e.captura_hasta && /^[0-9a-f]{1,64}$/.test(e.captura_hasta)) all.captura_hasta = e.captura_hasta;
  if (cierre === 'recuperado_sin_cierre' && log_hasta) all.log_hasta = log_hasta;
  if (runtime) all.runtime = runtime;
  if (filtro) all.filtro = filtro;
  const journal = fitted(all), { commits, ficheros_tocados, tareas_cambiadas, marcadores_cerrados, avisos } = journal;
  return {
    kind: 'session',
    title: clip(redact(e.resumen), 300),
    body: redact(renderBody({ ...e, commits, ficheros_tocados, tareas_cambiadas, marcadores_cerrados, avisos })),
    // The store refuses an entry with a longer path; the text of the entry still names it.
    files: e.ficheros_tocados.map(item => item.path).filter(path => path.length <= LIMITS.file).slice(0, LIMITS.files),
    session_id: e.session_id.slice(0, 200),
    source: sessionSource(e.session_id),
    data: { journal },
  };
}

export { safeSessionId };
