// Diagnosis of the journal queue (port-journal-spec.md section 13.1): read-only, deterministic,
// no git and no lock. It is the Journal section of `kairos-mem doctor`.
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { projectSettings } from '../settings.mjs';
import { journalDirs } from './paths.mjs';
import { recover, validateEnvelope } from './materialize.mjs';
import * as outbox from './outbox.mjs';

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

export async function journalStatus(root, { env = process.env, now = Date.now() } = {}) {
  const settings = projectSettings(root);
  if (!settings.project_root) return { activo: false, motivo: 'fuera de un repositorio git y sin .kairos/project.json' };
  const dirs = journalDirs(root, env);
  const state = outbox.state(dirs.queue, { now });
  const backoff = outbox.inBackoff(dirs.queue, { now });
  const dead = lastDeadLetter(dirs.queue);
  const orphans = (await recover(root, { env, dryRun: true })).recuperadas;
  const pending = classifyPending(dirs.pending, now);
  const avisos = [];
  if (state.durabilidad !== 'ok') avisos.push('fsync degradado (durabilidad): revisa permisos/disco de la cola');
  if (state.reclamacion !== 'ok') avisos.push('os.utime degradado al reclamar (reclamacion): revisa el sistema de ficheros (SMB/FUSE)');
  if (backoff.count) avisos.push(`${backoff.count} item(s) en backoff hasta ${backoff.next} — remedio: \`${CMD} replay --retry-now\``);
  if (state['dead-letter']) avisos.push(`${state['dead-letter']} en dead-letter${dead ? ` (último: ${dead.causa})` : ''} — remedio: \`${CMD} replay --retry-dead-letter\``);
  if (orphans) avisos.push(`${orphans} sesión(es) huérfana(s) — remedio: \`${CMD} recover\``);
  if (pending.stuck) avisos.push(`${pending.stuck} cierre(s) sin capturar por atasco de E/S — remedio: \`${CMD} replay\``);
  if (pending.invalid) avisos.push(`${pending.invalid} pendiente(s) inválido(s) de captura — remedio: \`${CMD} replay\` (los pone en cuarentena)`);
  if (pending.quarantined) avisos.push(`${pending.quarantined} pendiente(s) en cuarentena — remedio: revísalos y bórralos a mano; nunca se adoptan`);
  if (state.processing) avisos.push(`${state.processing} en processing/ (reclamado, sin completar todavía) — si persiste, remedio: \`${CMD} replay\``);
  return { activo: settings.journal.on, ...state, proxima_backoff: backoff.next, ultimo_dead_letter: dead, huerfanas: orphans, avisos };
}

export function renderStatus(status) {
  if (status.activo === false && status.motivo) return `journal: inactivo (${status.motivo})`;
  const lines = [
    `outbox: ${status.outbox} · processing: ${status.processing} · done: ${status.done} · dead-letter: ${status['dead-letter']}`,
    `durabilidad: ${status.durabilidad} · permisos: ${status.permisos} · reclamacion: ${status.reclamacion}`,
    `en_backoff: ${status.en_backoff} · huerfanas: ${status.huerfanas} · recuperados_claiming: ${status.recuperados_claiming}`,
  ];
  if (status.ultimo_dead_letter) lines.push(`último dead-letter: ${status.ultimo_dead_letter.clave} — ${status.ultimo_dead_letter.causa} (intentos: ${status.ultimo_dead_letter.intentos})`);
  for (const warning of status.avisos) lines.push(`- ${warning}`);
  return lines.join('\n');
}
