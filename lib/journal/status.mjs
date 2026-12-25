// Diagnosis of the journal queue (port-journal-spec.md section 13.1): read-only, deterministic,
// no git and no lock. It is the Journal section of `kairos-mem doctor`.
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { projectSettings } from '../settings.mjs';
import { journalDirs } from './paths.mjs';
import { recover, validateEnvelope } from './materialize.mjs';
import { DISCARD_REASON, safeSessionId } from './entry.mjs';
import { aiState } from './ai.mjs';
import { waitingTexts } from './texts.mjs';
import * as outbox from './outbox.mjs';
import { t } from '../lang.mjs';

const CMD = 'kairos-mem memory journal';
const list = dir => { try { return readdirSync(dir); } catch { return []; } };

function lastDeadLetter(dir) {
  let best = null;
  for (const name of list(join(dir, 'dead-letter')).filter(name => name.endsWith('.causa.json'))) {
    try {
      const mtime = statSync(join(dir, 'dead-letter', name)).mtimeMs;
      if (!best || mtime > best.mtime) best = { mtime, name };
    } catch { /* gone */ }
  }
  if (!best) return null;
  try {
    const data = JSON.parse(readFileSync(join(dir, 'dead-letter', best.name), 'utf8'));
    return { clave: best.name.slice(0, -'.causa.json'.length), causa: data.causa, intentos: data.intentos, en: data.en };
  } catch { return null; }
}

function classifyPending(dir, now) {
  let stuck = 0, invalid = 0, quarantined = 0;
  for (const name of list(dir)) {
    if (/\.json\.invalido(-\d+)?$/.test(name)) { quarantined++; continue; }
    if (!/^[0-9a-f]{16}\.json$/.test(name)) continue;
    let valid = false, recent = false;
    try {
      const info = lstatSync(join(dir, name));
      recent = now - info.mtimeMs < 5000;
      const envelope = info.isFile() && info.nlink === 1 ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null;
      valid = Boolean(envelope) && envelope.event_id === name.slice(0, 16) && !validateEnvelope(envelope);
    } catch { valid = false; }
    if (valid || recent) stuck++; else invalid++;
  }
  return { stuck, invalid, quarantined };
}

// The sessions the CA-79 filter discarded and are still in done/ (30 days): without this, someone
// who opens and closes a session sees an empty memory and takes it for a failed capture. Only the
// manifests are read, never the envelope or anything of the session, and a session counts once:
// not at all if another of its closes did leave an entry.
const MAX_MANIFESTS = 500;
const discardLabel = ({ motivo, turnos }) => motivo !== DISCARD_REASON ? t('discarded by the filter', 'descartada por el filtro')
  : turnos === 0 ? t('no message that can be kept arrived (closed without writing, or the text was <private>)', 'no llegó ningún mensaje que se pueda guardar (se cerró sin escribir, o el texto era <private>)')
  : t(`${turnos === 1 ? 'a single turn' : 'one turn at most'}, with no changes in the repository and no decisions or pending items found`,
    `${turnos === 1 ? 'un solo turno' : 'a lo sumo un turno'}, sin cambios en el repositorio ni decisiones o pendientes detectados`);

export function discardedSessions(queue, { last = 3 } = {}) {
  const dir = join(queue, 'done'), sessions = new Map();
  const newest = list(dir).filter(name => name.endsWith('.manifest.json'))
    .map(name => { try { return { name, at: statSync(join(dir, name)).mtimeMs }; } catch { return null; } })
    .filter(Boolean).sort((x, y) => y.at - x.at).slice(0, MAX_MANIFESTS);
  for (const { name } of newest) {
    let data;
    try { data = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (typeof data?.session_id !== 'string') continue;
    const at = Date.parse(data.completado_en), known = sessions.get(data.session_id);
    if (data.cierre !== 'descartado') { sessions.set(data.session_id, null); continue; }
    if (known === null || (known && known.at >= at)) continue;
    sessions.set(data.session_id, { at, item: { session_id: safeSessionId(data.session_id), en: Number.isNaN(at) ? null : new Date(at).toISOString(), motivo: discardLabel(data) } });
  }
  const found = [...sessions.values()].filter(Boolean).sort((x, y) => (y.at || 0) - (x.at || 0));
  return { total: found.length, last: found.slice(0, last).map(({ item }) => item) };
}

export async function journalStatus(root, { env = process.env, now = Date.now() } = {}) {
  const settings = projectSettings(root);
  if (!settings.project_root) return { activo: false, motivo: t('outside a git repository and without .kairos/project.json', 'fuera de un repositorio git y sin .kairos/project.json') };
  const dirs = journalDirs(root, env);
  const state = outbox.state(dirs.queue, { now });
  const backoff = outbox.inBackoff(dirs.queue, { now });
  const dead = lastDeadLetter(dirs.queue);
  const orphans = (await recover(root, { env, dryRun: true })).recuperadas;
  const pending = classifyPending(dirs.pending, now);
  const avisos = [];
  if (state.durabilidad !== 'ok') avisos.push(t('fsync degraded (durability): check the permissions and the disk of the queue', 'fsync degradado (durabilidad): revisa permisos/disco de la cola'));
  if (state.reclamacion !== 'ok') avisos.push(t('os.utime degraded on claim: check the file system (SMB/FUSE)', 'os.utime degradado al reclamar (reclamacion): revisa el sistema de ficheros (SMB/FUSE)'));
  if (backoff.count) avisos.push(t(`${backoff.count} item(s) in backoff until ${backoff.next} — remedy: \`${CMD} replay --retry-now\``, `${backoff.count} item(s) en backoff hasta ${backoff.next} — remedio: \`${CMD} replay --retry-now\``));
  if (state['dead-letter']) avisos.push(`${state['dead-letter']} ${t('in', 'en')} dead-letter${dead ? ` (${t('last', 'último')}: ${dead.causa})` : ''} — ${t('remedy', 'remedio')}: \`${CMD} replay --retry-dead-letter\``);
  if (orphans) avisos.push(t(`${orphans} orphan session(s) — remedy: \`${CMD} recover\``, `${orphans} sesión(es) huérfana(s) — remedio: \`${CMD} recover\``));
  if (pending.stuck) avisos.push(t(`${pending.stuck} close(s) not captured because of slow I/O — remedy: \`${CMD} replay\``, `${pending.stuck} cierre(s) sin capturar por atasco de E/S — remedio: \`${CMD} replay\``));
  if (pending.invalid) avisos.push(t(`${pending.invalid} invalid pending capture(s) — remedy: \`${CMD} replay\` (it puts them in quarantine)`, `${pending.invalid} pendiente(s) inválido(s) de captura — remedio: \`${CMD} replay\` (los pone en cuarentena)`));
  if (pending.quarantined) avisos.push(t(`${pending.quarantined} pending capture(s) in quarantine — remedy: check them and delete them by hand; they are never adopted`, `${pending.quarantined} pendiente(s) en cuarentena — remedio: revísalos y bórralos a mano; nunca se adoptan`));
  if (state.processing) avisos.push(t(`${state.processing} in processing/ (claimed, not finished yet) — if it stays, remedy: \`${CMD} replay\``, `${state.processing} en processing/ (reclamado, sin completar todavía) — si persiste, remedio: \`${CMD} replay\``));
  const discarded = discardedSessions(dirs.queue);
  const { resumidas = 0, coste_usd: cost = 0, en = null, error = null } = settings.journal.ai_summary ? aiState(dirs) : {};
  const ai = settings.journal.ai_summary ? { resumen_ia: { modelo: settings.journal.ai_summary, esperan: waitingTexts(dirs).length, resumidas, coste_usd: cost, en, error } } : {};
  return { activo: settings.journal.on, ...state, descartadas: discarded.total, ultimas_descartadas: discarded.last, proxima_backoff: backoff.next, ultimo_dead_letter: dead, huerfanas: orphans, ...ai, avisos };
}

export function renderStatus(status) {
  if (status.activo === false && status.motivo) return `journal: ${t('inactive', 'inactivo')} (${status.motivo})`;
  const lines = [
    `outbox: ${status.outbox} · processing: ${status.processing} · done: ${status.done} · dead-letter: ${status['dead-letter']}`,
    `${t('durability', 'durabilidad')}: ${status.durabilidad} · ${t('permissions', 'permisos')}: ${status.permisos} · ${t('claim', 'reclamacion')}: ${status.reclamacion}`,
    `${t('in backoff', 'en_backoff')}: ${status.en_backoff} · ${t('orphans', 'huerfanas')}: ${status.huerfanas} · ${t('recovered claims', 'recuperados_claiming')}: ${status.recuperados_claiming}`,
  ];
  if (status.ultimo_dead_letter) lines.push(`${t('last', 'último')} dead-letter: ${status.ultimo_dead_letter.clave} — ${status.ultimo_dead_letter.causa} (${t('attempts', 'intentos')}: ${status.ultimo_dead_letter.intentos})`);
  if (status.descartadas) {
    lines.push(t(`discarded (they leave no entry): ${status.descartadas}; the last ones:`, `descartadas (no dejan entrada): ${status.descartadas}; las últimas:`));
    for (const item of status.ultimas_descartadas) lines.push(`  · ${item.en?.slice(0, 16).replace('T', ' ') ?? t('no date', 'sin fecha')} · ${item.session_id} · ${item.motivo}`);
  }
  if (status.resumen_ia) {
    const { modelo, esperan, resumidas, coste_usd: cost } = status.resumen_ia;
    lines.push(t(`AI summary: ${modelo} · ${resumidas} done · ${esperan} waiting · ${cost.toFixed(4)} USD according to Claude Code`, `resumen con IA: ${modelo} · ${resumidas} hechos · ${esperan} esperan · ${cost.toFixed(4)} USD según Claude Code`));
  }
  for (const warning of status.avisos) lines.push(`- ${warning}`);
  return lines.join('\n');
}
