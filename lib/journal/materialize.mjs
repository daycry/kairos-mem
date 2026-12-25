// Materialization: replay and recover (port-journal-spec.md sections 6 and 7). They turn the
// queued envelopes and the orphan capture logs into session entries of the local store. They
// run at SessionStart within a budget, or on demand, and never block a session.
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, fstatSync,
  writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { acquire } from '../lockfile.mjs';

const lockOrDamage = (path, options) => { try { return { release: acquire(path, options) }; } catch (error) { if (error.code === 'ELOCKDAMAGED') return { damaged: true }; throw error; } };
import { localKey, openStore } from '../store.mjs';
import { projectSettings } from '../settings.mjs';
import { isRealDir, journalDirs, sessionTree } from './paths.mjs';
import { LOG_RETENTION_DAYS, purgeLogs, readRecords, recoverableLog, safeSessionId, safeTranscript } from './prompt.mjs';
import * as outbox from './outbox.mjs';
import { BUDGET_GIT_TIMEOUT_MS, FILTER_MARK, GIT_TIMEOUT_MS, TOP_FILES, discardReason, draft, sessionCommits, sessionSource, storeInput, touchedFiles } from './entry.mjs';
import { enrich } from './enrich.mjs';
import { dropTexts, purgeTexts } from './texts.mjs';
import { t } from '../lang.mjs';

export const SCHEMA_ACCEPTED = [1];
const PENDING_IN_PROGRESS_MS = 5000;
const DAY = 86400000;
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// Any system error (disk, permissions, a file held open on Windows) is transient; a bug is not.
const isTransient = error => typeof error?.code === 'string' && (/^E[A-Z]+$/.test(error.code) || error.code === 'transient');
const safeMessage = error => {
  const type = error?.code ?? error?.name ?? 'Error';
  const text = String(error?.message ?? '').slice(0, 200).replace(/[^\w .:/\-]/g, '').slice(0, 80);
  return text ? `${type}: ${text}` : type;
};

const notRetired = error => t(`capture state not removed (${safeMessage(error)}); it will be retried`, `estado de la captura sin retirar (${safeMessage(error)}); se reintentará`);

// Section 6.6: the cause of a dead letter, or null when the envelope is valid.
export function validateEnvelope(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return t('poisonous envelope: invalid or empty JSON', 'envelope venenoso: JSON inválido o vacío');
  const sid = payload.session_id;
  if (typeof sid !== 'string' || !sid || sid.length > 200 || sid.includes('\n')) return t('envelope without a valid session_id', 'envelope sin session_id válido');
  const schema = payload.schema_version;
  if (!(Number.isInteger(schema) || typeof schema === 'string') || !SCHEMA_ACCEPTED.includes(Number(schema))) {
    return `schema_version ${JSON.stringify(schema)} ${t('not supported (accepts', 'no soportado (acepta')} [${SCHEMA_ACCEPTED.join(', ')}])`;
  }
  if (typeof payload.reason !== 'string' || !/^[a-z_]{1,40}$/.test(payload.reason)) return `reason ${JSON.stringify(payload.reason)} ${t('does not match', 'no casa')} ^[a-z_]{1,40}$`;
  if (typeof payload.captured_at !== 'string' || !ISO.test(payload.captured_at)) return `captured_at ${JSON.stringify(payload.captured_at)} ${t('is not YYYY-MM-DDTHH:MM:SSZ', 'no es AAAA-MM-DDTHH:MM:SSZ')}`;
  for (const field of ['cwd', 'transcript_path']) {
    const value = payload[field];
    if (typeof value !== 'string' || value.includes('\n') || value.length > 2000) return t(`${field} not valid`, `${field} inválido`);
  }
  if (!Number.isInteger(payload.sequence) || payload.sequence < 0) return t('sequence not valid', 'sequence inválido');
  if (payload.hook_event_name !== 'SessionEnd') return `hook_event_name ${JSON.stringify(payload.hook_event_name)} != SessionEnd`;
  return null;
}

// Drops the records already in an entry (up to the last `capturaHasta`, inclusive) and keeps the
// turns that arrived meanwhile. An empty log is removed. A failure leaves the log as it was:
// `captura_hasta` keeps the next write from counting those turns twice. The results up to
// `resultadoHasta` go too: only the last one counts, and it is in the entry.
export function retireState(logFile, capturaHasta, resultadoHasta = null) {
  if (!capturaHasta && !resultadoHasta) return;
  const release = acquire(`${logFile}.lock`, { timeoutMs: 3000, retryMs: 20 });
  if (!release) return;
  try {
    let text;
    try { text = readFileSync(logFile, 'utf8'); } catch { return; }
    const lines = text.split('\n').filter(Boolean);
    let last = -1, seen = -1;
    const results = new Set();
    lines.forEach((line, index) => {
      try {
        const { id, rid } = JSON.parse(line);
        if (id && id === capturaHasta) last = index;
        if (rid) { results.add(index); if (rid === resultadoHasta) seen = index; }
      } catch { /* not a record */ }
    });
    if ((last < 0 && seen < 0) || !release.owns()) return;
    const rest = lines.filter((_, index) => index > last && !(results.has(index) && index <= seen));
    if (!rest.length) { rmSync(logFile, { force: true }); return; }
    const temporary = `${logFile}.tmp-${randomBytes(6).toString('hex')}`;
    writeFileSync(temporary, rest.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    if (release.owns()) renameSync(temporary, logFile);
    else rmSync(temporary, { force: true });
  } finally { release?.(); }
}

// Section 6.4: pending write-ahead files left by a SessionEnd that ran out of time.
function adoptPending(dirs, result, { now, deadline, max }) {
  if (!isRealDir(dirs.pending)) return;  // a redirected folder is not followed (spec 6.4)
  let names;
  try { names = readdirSync(dirs.pending).filter(name => /^[0-9a-f]{16}\.json$/.test(name)).sort(); } catch { return; }
  let adopted = 0, left = 0, already = 0, quarantined = [];
  for (const name of names) {
    if ((max !== null && adopted >= max) || (deadline !== null && Date.now() >= deadline)) { left++; continue; }
    const path = join(dirs.pending, name);
    let info;
    try { info = lstatSync(path); } catch { continue; }
    if (info.isFile() && now - info.mtimeMs < PENDING_IN_PROGRESS_MS) continue;  // a SessionEnd may still be publishing
    let envelope = null;
    try { if (info.isFile() && info.nlink === 1 && info.size <= 65536) envelope = JSON.parse(readFileSync(path, 'utf8')); } catch { envelope = null; }
    if (!envelope || envelope.event_id !== name.slice(0, 16) || validateEnvelope(envelope)) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const target = `${path}.invalido${attempt ? `-${attempt}` : ''}`;
        if (existsSync(target)) continue;
        try { renameSync(path, target); quarantined.push(name); } catch { /* leave it */ }
        break;
      }
      continue;
    }
    try {
      if (outbox.exists(dirs.queue, envelope.event_id)) already++;
      else { outbox.write(dirs.queue, envelope.event_id, envelope); adopted++; }
      rmSync(path, { force: true });
    } catch { /* kept for the next start */ }
  }
  if (adopted) result.avisos.push(t(`${adopted} close(s) not captured because of slow I/O: back in the queue`, `${adopted} cierre(s) sin capturar por atasco de E/S: de vuelta en la cola`));
  // `already`: the envelope was published after all; the pending file is just removed, silently.
  if (left) result.avisos.push(t(`${left} pending close(s) of SessionEnd do not fit in the budget: left for the next start`, `${left} cierre(s) pendiente(s) de SessionEnd no caben en el presupuesto: quedan para el próximo arranque`));
  if (quarantined.length) result.avisos.push(t(`${quarantined.length} invalid pending capture(s) in quarantine, not adopted — check them and delete them`, `${quarantined.length} pendiente(s) de captura inválido(s) en cuarentena, no se adoptan — revísalos y bórralos`));
}

// It keeps «git not available» (GIT_UNKNOWN), which tells the filter that nothing is known of its changes.
const ELSEWHERE = t('git not available here: the session belongs to another copy of the repository', 'git no disponible aquí: la sesión es de otra copia del repositorio');

function workedElsewhere(logFile, settings) {
  const tree = readRecords(logFile).at(-1)?.raiz;
  return tree !== undefined && tree !== localKey(settings.project_root);
}

async function materializeSession({ root, env, store, dirs, sessionId, reason, capturedAt, gitTimeoutMs, settings, home, runtime, now, renew, graceMs = 0, ownTree = true, elsewhere = false }) {
  const logFile = join(dirs.prompts, `${safeSessionId(sessionId)}.log`);
  const previous = store.findBySource(sessionSource(sessionId).plugin, sessionSource(sessionId).id);
  const touched = elsewhere ? { files: [], warning: ELSEWHERE } : touchedFiles(root, { timeoutMs: gitTimeoutMs, renew });
  renew?.();
  // Only of the tree the session worked in; and if git did not answer, it is not waited for twice.
  const made = ownTree && !touched.warning ? sessionCommits(root, { ...sessionWindow(logFile, previous, capturedAt, graceMs, now), last: previous?.data?.journal?.commits?.at(-1)?.hash, timeoutMs: gitTimeoutMs }) : null;
  const enrichment = await enrich({ root, session_id: sessionId, captured_at: capturedAt, ficheros_tocados: [...new Set([...(made?.files ?? []), ...touched.files.map(item => item.path)])].slice(0, TOP_FILES) }, { home });
  const e = draft({ root, sessionId, reason, capturedAt, logFile, previous, touched, made, enrichment, turnsOn: settings.journal.turns, resultOn: settings.journal.turns && settings.journal.result, now });
  return { e, logFile, previous, runtime };
}

// From the first turn not yet consumed to the close. A session recovered without a close goes on from
// its last known turn, and has a while more: its last commits come after its last turn.
function sessionWindow(logFile, previous, capturedAt, graceMs, now) {
  const before = previous?.data?.journal, records = readRecords(logFile);
  const last = before?.captura_hasta ? records.map(record => record.id).lastIndexOf(before.captura_hasta) : -1;
  const starts = [records[last + 1]?.ts, before?.log_hasta].map(value => Date.parse(value ?? '')).filter(Number.isFinite);
  const end = Date.parse(capturedAt ?? '');
  // Those times have no milliseconds: what was committed in that same second was there before.
  return { since: starts.length ? Math.min(...starts) + 1000 : NaN, until: Math.min(now, (Number.isFinite(end) ? end : now) + graceMs) };
}

function renewalFor(release) {
  return () => {
    if (!release.renew()) throw Object.assign(new Error('replay lock lost'), { code: 'ELOCKLOST' });
  };
}

function baseResult() {
  return { materializados: 0, dead_letter: 0, reintentados: 0, errores: [], restantes: 0, restantes_processing: 0, en_backoff: 0, avisos: [], bloqueado: false };
}

// Section 6: claims envelopes and writes their entries, then (with conRecover) recovers
// orphans, under one lock and one budget. Never throws.
export async function replay(root, { env = process.env, budgetMs = null, max = null, conRecover = false, currentSessionId = null,
  source = null, retryDeadLetter = false, retryNow = false, ventanaMin = null, home, now = () => Date.now() } = {}) {
  const result = baseResult();
  if (conRecover) { result.recuperadas = 0; result.candidatas = 0; }
  try {
    const settings = projectSettings(root);
    if (!settings.project_root) return result;
    const dirs = journalDirs(root, env);
    try {
      const doubt = Boolean(settings.capture_problem), { on, turns, ai_summary: ai, ai_off_everywhere: everywhere } = settings.journal;
      purgeTexts(dirs, { env, on: doubt || Boolean(on && turns && ai), everywhere: !doubt && everywhere, now: now() });
    } catch { /* the next time */ }
    if (!settings.journal.on) {
      if (conRecover && !settings.capture_problem) dropCapture(dirs);  // off is not a pause; a mistake in the settings is not off
      return result;
    }
    outbox.init(dirs.queue);
    const tight = budgetMs !== null && budgetMs < 5000;
    const gitTimeoutMs = tight ? BUDGET_GIT_TIMEOUT_MS : GIT_TIMEOUT_MS;
    const start = Date.now();
    const deadline = budgetMs === null ? null : start + budgetMs;
    const lock = lockOrDamage(join(dirs.queue, '.replay.lock'), { timeoutMs: budgetMs ?? 600000, retryMs: 20 });
    if (lock.damaged) {
      result.errores.push({ event_id: null, causa: t('damaged replay lock: .replay.lock', 'cerrojo de replay dañado: .replay.lock') });
      result.avisos.push(t('damaged queue: .replay.lock is not a file; delete it by hand', 'cola dañada: .replay.lock no es un fichero; bórralo a mano'));
      return fill(result, dirs, now());
    }
    const release = lock.release;
    if (!release) {
      result.bloqueado = true;
      result.avisos.push(t('replay: the lock could not be taken within the budget (another replay is running)', 'replay: no se pudo tomar el cerrojo dentro del presupuesto (otro replay está en curso)'));
      return fill(result, dirs, now());
    }
    const renew = renewalFor(release);
    try {
      if (retryDeadLetter) result.recuperados_dead_letter = outbox.retryDeadLetter(dirs.queue);
      if (retryNow) result.liberados_backoff = outbox.retryNow(dirs.queue, { now: now() });
      adoptPending(dirs, result, { now: now(), deadline, max });
      const store = openStore(root, { env, now });
      let processed = 0;
      while ((max === null || processed < max) && (deadline === null || Date.now() < deadline)) {
        renew();
        let item;
        try { item = outbox.claim(dirs.queue, result.errores, { now: now() }); }
        catch (error) { result.errores.push({ event_id: null, causa: `${t('claim', 'reclamar')}: ${safeMessage(error)}` }); break; }
        if (!item) break;
        processed++;
        await processItem(item, { root, env, store, dirs, settings, gitTimeoutMs, home, result, now, renew });
      }
      if (conRecover) {
        const recovered = await recoverImpl(root, { renew, env, store, dirs, settings, currentSessionId, source, ventanaMin, home, now,
          deadline: deadline === null ? null : deadline, max: max === null ? null : Math.max(0, max - processed), gitTimeoutMs });
        result.recuperadas = recovered.recuperadas; result.candidatas = recovered.candidatas;
        result.avisos.push(...recovered.avisos);
        if (recovered.descartadas) addDiscards(result, recovered.motivos_descartadas);
      }
      // Logs first, then done/: if an envelope of a dropped session went first, recover would
      // take its log for an orphan and write it with another session's working tree.
      purgeLogs(dirs, { store, olderThanDays: LOG_RETENTION_DAYS, now: now() });
      outbox.purgeDone(dirs.queue, LOG_RETENTION_DAYS, { now: now() });
      outbox.cleanOrphanTemps(dirs.queue, { now: now() });
      // With a binding, the sync does it.
      if ((result.materializados || result.recuperadas) && !store.partition.project_id) { try { store.compactIfWasted(); } catch { /* busy: the next one */ } }
    } finally { release(); }
    return fill(result, dirs, now());
  } catch (error) {
    result.errores.push({ event_id: null, causa: safeMessage(error) });
    return result;
  }
}

function dropCapture(dirs) {
  for (const dir of [dirs.prompts, dirs.texts]) rmSync(dir, { recursive: true, force: true });
}

function addDiscards(result, reasons) {
  result.descartadas = (result.descartadas ?? 0) + reasons.length;
  result.motivos_descartadas = [...(result.motivos_descartadas ?? []), ...reasons];
}

function fill(result, dirs, now) {
  try {
    const state = outbox.state(dirs.queue, { now });
    result.restantes = state.outbox; result.restantes_processing = state.processing;
    const backoff = outbox.inBackoff(dirs.queue, { now });
    result.en_backoff = backoff.count;
    if (backoff.count) result.avisos.push(t(`${backoff.count} item(s) in backoff until ${backoff.next}`, `${backoff.count} item(s) en backoff hasta ${backoff.next}`));
  } catch { /* counters stay at 0 */ }
  return result;
}

async function processItem(item, context) {
  const { root, env, store, dirs, settings, gitTimeoutMs, home, result, now, renew } = context;
  const cause = validateEnvelope(item.payload);
  if (cause) {
    try { outbox.deadLetter(item, cause); result.dead_letter++; } catch { outbox.requeueOrDeadLetter(item, cause); }
    result.errores.push({ event_id: item.key, causa: cause });
    return;
  }
  const envelope = item.payload;
  try {
    const worktree = sessionTree(envelope.cwd, root, env);
    // Its worktree may be gone since: then the changes of this folder are not its own.
    const elsewhere = !worktree && workedElsewhere(join(dirs.prompts, `${safeSessionId(envelope.session_id)}.log`), settings);
    const { e, logFile, previous } = await materializeSession({ root: worktree ?? settings.project_root, env, store, dirs, sessionId: envelope.session_id, reason: envelope.reason,
      capturedAt: envelope.captured_at, gitTimeoutMs, settings, home, runtime: envelope.runtime, now: now(), renew, ownTree: Boolean(worktree), elsewhere });
    const motive = discardReason(e, { turnsOn: settings.journal.turns });
    if (motive) {
      outbox.complete(item, { cierre: 'descartado', session_id: envelope.session_id, motivo: motive, turnos: e.turnos });
      addDiscards(result, [{ session_id: safeSessionId(envelope.session_id), motivo: motive }]);
      dropTexts(dirs, safeSessionId(envelope.session_id));
      return;  // the capture state is kept: a later segment adds to it
    }
    const options = { fuente: 'hook', derivados_en: 'replay', materializado_en: iso(now()), filtro: FILTER_MARK,
      runtime: typeof envelope.runtime === 'string' ? envelope.runtime : previous?.data?.journal?.runtime ?? null };
    const { entry } = store.put(storeInput(e, options));
    // The entry is written: a failure to retire the consumed state is only a warning, because
    // captura_hasta keeps the next write from counting those turns twice.
    try { retireState(logFile, e.captura_hasta, e.resultado_hasta); }
    catch (error) { result.avisos.push(notRetired(error)); }
    try { outbox.complete(item, { cierre: 'materializado', session_id: envelope.session_id, entry_id: entry.id }); result.materializados++; }
    catch (error) {
      result.avisos.push(t(`entry written but manifest pending for ${item.key}; it will be retried`, `entrada escrita pero manifiesto pendiente para ${item.key}; se reintentará`));
      if (outbox.requeueOrDeadLetter(item, `${t('manifest', 'manifiesto')}: ${safeMessage(error)}`) === 'dead_letter') result.dead_letter++; else result.reintentados++;
    }
  } catch (error) {
    if (error.code === 'ELOCKLOST') throw error;
    const transient = isTransient(error);
    const outcome = transient ? outbox.requeueOrDeadLetter(item, `${t('transient error while writing', 'error transitorio materializando')}: ${safeMessage(error)}`) : null;
    if (outcome === 'reencolado') result.reintentados++;
    else if (outcome === 'dead_letter') result.dead_letter++;
    else if (outcome === 'error') result.avisos.push(t(`${item.key}: it could neither be queued again nor sent to dead-letter`, `${item.key}: no se pudo reencolar ni mandar a dead-letter`));
    else {
      try { outbox.deadLetter(item, `${t('error while writing', 'error materializando')}: ${safeMessage(error)}`); result.dead_letter++; }
      catch { outbox.requeueOrDeadLetter(item, `${t('error while writing', 'error materializando')}: ${safeMessage(error)}`); }
    }
    result.errores.push({ event_id: item.key, causa: transient ? `${t('transient error while writing', 'error transitorio materializando')}: ${safeMessage(error)}` : `${t('error while writing', 'error materializando')}: ${safeMessage(error)}` });
  }
}

// mtime in ISO UTC only within [now - 60 days, now + 300 s] (section 7.4).
function saneMtime(path, now) {
  try {
    const mtime = statSync(path).mtimeMs;
    return mtime >= now - 2 * LOG_RETENTION_DAYS * DAY && mtime <= now + 300000 ? iso(mtime) : null;
  } catch { return null; }
}

function lastTranscript(logFile) {
  let fd;
  try {
    fd = openSync(logFile, 'r');
    const size = fstatSync(fd).size, take = Math.min(size, 32 * 1024);
    const buffer = Buffer.alloc(take);
    readSync(fd, buffer, 0, take, size - take);
    let lines = buffer.toString('utf8').split('\n');
    if (size > take) lines = lines.slice(1);
    for (const line of lines.reverse()) {
      if (!line.includes('"transcript"')) continue;
      try { const value = JSON.parse(line).transcript; return typeof value === 'string' ? value : null; } catch { return null; }
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// Section 7: logs of sessions that never closed (no envelope, no entry) and have been idle long
// enough become entries with cierre "recuperado_sin_cierre".
async function recoverImpl(root, { renew, env, store, dirs, settings, currentSessionId = null, sessionId = null, source = null, ventanaMin = null,
  dryRun = false, home, now, deadline = null, max = null, gitTimeoutMs = GIT_TIMEOUT_MS }) {
  const out = { recuperadas: 0, candidatas: 0, avisos: [], descartadas: 0, motivos_descartadas: [] };
  if (source === 'compact') return out;
  if (currentSessionId === '') { out.avisos.push(t('recover: empty --current-session-id, skipped (guard of the live session)', 'recover: --current-session-id vacío, se omite (guarda de sesión viva)')); return out; }
  const orphanMin = ventanaMin ?? settings.journal.orphan_window_min, idleMin = settings.journal.inactivity_window_min;
  const captured = outbox.capturedSessionIds(dirs.queue);
  if (!isRealDir(dirs.prompts)) return out;
  let names;
  try { names = readdirSync(dirs.prompts).filter(name => name.endsWith('.log')).sort(); } catch { return out; }
  let skipped = 0;
  for (const name of names) {
    const logFile = join(dirs.prompts, name);
    let info;
    try { info = lstatSync(logFile); } catch { continue; }
    if (!info.isFile() || info.nlink !== 1) continue;
    const sid = name.slice(0, -4);
    if (sessionId !== null && sid !== safeSessionId(sessionId)) continue;
    if (sessionId === null) {
      if (currentSessionId !== null && sid === safeSessionId(currentSessionId)) continue;
      const idleMs = now() - info.mtimeMs;
      let ripe = idleMs > orphanMin * 60000;
      if (!ripe && idleMs >= idleMin * 60000) {
        const transcript = safeTranscript(lastTranscript(logFile), sid, env);
        try { ripe = Boolean(transcript) && now() - statSync(transcript).mtimeMs >= idleMin * 60000; } catch { ripe = false; }
      }
      if (!ripe) continue;
    }
    out.candidatas++;
    const realSid = sessionId ?? sid;
    let previous;
    try { previous = store.findBySource(sessionSource(realSid).plugin, sessionSource(realSid).id); }
    catch (error) { out.avisos.push(`${safeSessionId(realSid)}: ${safeMessage(error)}`); continue; }  // one session fails, the pass goes on
    const before = previous?.data?.journal;
    if (sessionId !== null && before?.cierre === 'materializado') { out.avisos.push(t(`${safeSessionId(realSid)}: already written; use \`replay\` if there is a pending envelope`, `${safeSessionId(realSid)}: ya materializada; usa \`replay\` si hay envelope pendiente`)); continue; }
    if (sessionId === null && !recoverableLog(previous, captured.has(realSid), info.mtimeMs)) continue;
    if (dryRun) { out.recuperadas++; continue; }
    if ((max !== null && out.recuperadas + out.descartadas >= max) || (deadline !== null && Date.now() >= deadline)) { skipped++; continue; }
    try {
      let capturedAt = saneMtime(logFile, now());
      if (!capturedAt) { out.avisos.push(t(`${safeSessionId(realSid)}: the mtime of the log makes no sense; using the date of today`, `${safeSessionId(realSid)}: mtime del log fuera de rango de cordura; usando la fecha de hoy`)); capturedAt = iso(now()); }
      const { e } = await materializeSession({ root: settings.project_root, env, store, dirs, sessionId: realSid, renew, reason: 'orphan_recovery', capturedAt,
        gitTimeoutMs: deadline === null ? GIT_TIMEOUT_MS : BUDGET_GIT_TIMEOUT_MS, settings, home, now: now(), graceMs: idleMin * 60000,
        ownTree: readRecords(logFile).at(-1)?.raiz === localKey(settings.project_root), elsewhere: workedElsewhere(logFile, settings) });
      const motive = discardReason(e, { turnsOn: settings.journal.turns });
      if (motive) {
        out.descartadas++; out.motivos_descartadas.push({ session_id: safeSessionId(realSid), motivo: motive });
        try { outbox.recordDiscard(dirs.queue, realSid, { cierre: 'descartado', motivo: motive, turnos: e.turnos }, { now: now() }); } catch { /* only for `status` */ }
        try { retireState(logFile, e.captura_hasta, e.resultado_hasta); dropTexts(dirs, safeSessionId(realSid)); } catch { /* retried next pass */ }
        continue;
      }
      store.put(storeInput(e, { fuente: 'recover', cierre: 'recuperado_sin_cierre', derivados_en: 'replay', log_hasta: capturedAt, filtro: FILTER_MARK,
        runtime: before?.runtime ?? null }));
      try { outbox.clearDiscard(dirs.queue, realSid); } catch { /* only for `status` */ }
      out.recuperadas++;
      try { retireState(logFile, e.captura_hasta, e.resultado_hasta); } catch (error) { out.avisos.push(`${safeSessionId(realSid)}: ${notRetired(error)}`); }
    } catch (error) {
      if (error.code === 'ELOCKLOST') throw error;
      out.avisos.push(`${safeSessionId(realSid)}: ${safeMessage(error)}`);
    }
  }
  if (skipped) out.avisos.push(t(`${skipped} candidate(s) not recovered in this pass; repeat \`recover\` or raise \`--max\``, `${skipped} candidata(s) sin recuperar en esta pasada; repite \`recover\` o sube \`--max\``));
  return out;
}

// On demand (section 7.2): budget and max 0 mean no limit; the lock always has a ceiling.
export async function recover(root, { env = process.env, ventanaMin = null, currentSessionId = null, sessionId = null, dryRun = false,
  source = null, budgetMs = 0, max = 0, home, now = () => Date.now() } = {}) {
  const empty = { recuperadas: 0, avisos: [], candidatas: 0, bloqueado: false };
  try {
    const settings = projectSettings(root);
    if (!settings.project_root) return empty;
    const dirs = journalDirs(root, env);
    if (!settings.journal.on) { if (!dryRun && !settings.capture_problem) dropCapture(dirs); return empty; }
    if (!dryRun) outbox.init(dirs.queue);  // a dry run (status) never creates anything
    const store = openStore(root, { env, now });
    const deadline = budgetMs > 0 ? Date.now() + budgetMs : null;
    const run = renew => recoverImpl(root, { renew, env, store, dirs, settings, currentSessionId, sessionId, source, ventanaMin, dryRun, home, now,
      deadline, max: max > 0 ? max : null });
    if (dryRun) { const out = await run(); return { recuperadas: out.recuperadas, avisos: out.avisos, candidatas: out.candidatas, bloqueado: false }; }
    const lock = lockOrDamage(join(dirs.queue, '.replay.lock'), { timeoutMs: budgetMs > 0 ? budgetMs : 2000, retryMs: 20 });
    if (lock.damaged) return { ...empty, avisos: [t('recover: damaged queue (.replay.lock is not a file)', 'recover: cola dañada (.replay.lock no es un fichero)')] };
    const release = lock.release;
    if (!release) return { ...empty, bloqueado: true, avisos: [t('recover: the lock could not be taken within the budget (another replay/recover is running)', 'recover: no se pudo tomar el cerrojo dentro del presupuesto (otro replay/recover en curso)')] };
    try {
      const out = await run(renewalFor(release));
      const result = { recuperadas: out.recuperadas, avisos: out.avisos, candidatas: out.candidatas, bloqueado: false };
      if (out.descartadas) { result.descartadas = out.descartadas; result.motivos_descartadas = out.motivos_descartadas; }
      return result;
    } finally { release(); }
  } catch (error) { return { ...empty, avisos: [safeMessage(error)] }; }
}
