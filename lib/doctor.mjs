// T-32: `kairos-mem doctor [--online] [--json]`. Read-only diagnosis with a remedy for every
// warning: installation, project, session (CA-47: warn 14 days before expiry), local memory,
// journal queue, enrichers and, with --online, the server (/v1/auth/me and the MCP). It never
// prints a token.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { VERSION } from './version.mjs';
import { RENEWED_LEASE_MS, isStale, readLock } from './lockfile.mjs';
import { journalDirs } from './journal/paths.mjs';
import { kairosHome, stateHome } from './paths.mjs';
import { readBinding } from './binding.mjs';
import { projectSettings } from './settings.mjs';
import { credentialFor, isExpired } from './tokens.mjs';
import { fetchAuthMe, observationSupport, readCache, serverFields } from './authme.mjs';
import { openStore, localPartitionDir } from './store.mjs';
import { journalStatus } from './journal/status.mjs';
import { listEnrichers } from './journal/enrich.mjs';
import { providerStatus } from './memory/provider.mjs';
import { MCPClient } from './mcp.mjs';
import { compareVersions, findKairosMem, readInstallations } from './discover.mjs';

export const EXPIRY_WARNING_DAYS = 14;
const DAY = 86400000;

export async function doctor(root, { env = process.env, online = false, fetcher = globalThis.fetch, now = Date.now() } = {}) {
  const warnings = [], report = { version: VERSION };
  const syncedRoots = Object.entries(env).filter(([key, value]) => /^OneDrive/i.test(key) && value)
    .map(([, value]) => resolve(value).toLowerCase() + sep);
  for (const path of [join(kairosHome(), 'tokens'), stateHome(env)]) {
    if (/OneDrive|Dropbox|Google Drive|iCloud/i.test(path) || syncedRoots.some(prefix => (resolve(path).toLowerCase() + sep).startsWith(prefix))) {
      warnings.push(`key_file_synced: ${path} está en una carpeta sincronizada. Mueve los datos privados a una carpeta local y exclúyela de la sincronización.`);
    }
  }
  // Installation and discovery.
  const install = readInstallations();
  report.installation = install ? { installed_via: install.installed_via, version: install.version } : null;
  if (!install && !findKairosMem({ env })) warnings.push('kairos-mem no se encuentra para otros plugins: abre una sesión con el plugin instalado (escribe ~/.kairos/install.json) o instala la CLI desde la release de GitHub');
  else if (install && !findKairosMem({ env })) warnings.push('~/.kairos/install.json apunta a instalaciones que ya no existen: abre una sesión con el plugin instalado para actualizarlo, o instala la CLI desde la release de GitHub');
  else if (install && compareVersions(install.version, VERSION) < 0) warnings.push(`~/.kairos/install.json es de la versión ${install.version}: se actualizará en la próxima sesión`);

  // Project and settings.
  const settings = projectSettings(root);
  let binding = null;
  try { binding = readBinding(settings.project_root ?? root); }
  catch (error) { warnings.push(`.kairos/project.json no es válido (${error.message}): corrígelo o vuelve a ejecutar \`kairos-mem setup\``); }
  report.project = { root: settings.project_root, capture: settings.capture, context: settings.context, project_id: binding?.project_id ?? null, resource: binding?.resource ?? null };
  if (settings.capture_problem) warnings.push(`${settings.capture_problem}: corrige el valor`);
  if (binding && settings.project_root) {
    const hidden = localPartitionDir(settings.project_root, env);
    // Any search or session creates the file; its first line is only a header.
    let lines = [];
    try { lines = readFileSync(join(hidden, 'entries.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { /* none */ }
    // Nor is a session closed before the binding that is still in the queue.
    const queue = localPartitionDir(settings.project_root, env, 'journal');
    const waiting = ['pending', join('queue', 'outbox'), 'prompts'].some(name => { try { return readdirSync(join(queue, name)).some(file => /\.(json|log)$/.test(file)); } catch { return false; } });
    if (lines.length > 1 || waiting) warnings.push(`hay memoria local de antes de enlazar el proyecto que no se ve ni se sube: ${hidden}. Pásala al proyecto con \`kairos-mem setup --join\` (vista previa) y \`--yes\``);
  }
  if (!settings.project_root) warnings.push('fuera de un repositorio git y sin .kairos/project.json: no se captura nada aquí');

  // Session.
  let credential = null;
  if (binding) {
    try { credential = credentialFor(binding.resource, env); } catch (error) { warnings.push(error.message); }
    if (!credential) warnings.push(`sin sesión con ${binding.resource}: la memoria funciona en local; para sincronizar, \`kairos-mem login\``);
    else if (isExpired(credential, now)) warnings.push('token caducado: ejecuta `kairos-mem login`');
    else if (credential.expires_at && Date.parse(credential.expires_at) - now <= EXPIRY_WARNING_DAYS * DAY) {
      warnings.push(`el token caduca el ${credential.expires_at.slice(0, 10)}: renueva con \`kairos-mem login\` antes de esa fecha`);
    }
  }
  report.session = credential ? { logged_in: !isExpired(credential, now), source: credential.source, expires_at: credential.expires_at, scopes: credential.scopes } : { logged_in: false };

  let readRejected = false;
  // Local memory, journal and enrichers.
  if (settings.project_root) try {
    const store = openStore(settings.project_root, { env });
    const queue = journalDirs(settings.project_root, env).queue;
    const syncLock = join(store.dir, 'sync.lock');
    for (const file of [store.lockFile, syncLock, join(queue, '.replay.lock')]) {
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile() === false) { warnings.push(`Cerrojo dañado: ${file} no es un fichero. Bórralo a mano.`); continue; }
      const owner = readLock(file);
      if (owner && isStale(owner, now, file === syncLock ? RENEWED_LEASE_MS : undefined)) warnings.push(`Cerrojo antiguo en ${file}. Comprueba el proceso y repite la operación para recuperarlo.`);
    }
    if (!existsSync(store.file) && !existsSync(join(store.dir, 'forgotten.jsonl'))) { report.memory = { entries: 0, last_entry_at: null }; throw Object.assign(new Error('empty'), { code: 'EMPTY' }); }
    const provider = providerStatus(store, settings.project_root, env);
    report.memory = provider.store;
    warnings.push(...provider.warnings);
    if (provider.sync) {
      const { syncStatus } = await import('./memory/sync.mjs');
      const state = syncStatus(store);
      readRejected = state.readRejected;
      report.sync = { ...provider.sync, last_error: state.last_error, retry_until: state.retry_until };
      if (state.conflicts) warnings.push(`${state.conflicts} conflicto(s) de sincronización (${state.conflict_ids.join(', ')}${state.conflicts > state.conflict_ids.length ? '…' : ''}): kairos-mem memory sync --resolve <id> keep-local|take-remote`);
      if (state.unknown) warnings.push(`${state.unknown} edición(es) con estado unknown. Comprueba el acceso al ítem y el permiso read del proyecto, ejecuta kairos-mem login y vuelve a sincronizar.`);
      if (state.last_error) {
        const { code } = state.last_error;
        const remedy = ['expired', 'not_logged_in'].includes(code) ? 'ejecuta `kairos-mem login`' : 'se reintentará sola; `kairos-mem sync` para forzarla';
        warnings.push(`la última sincronización se detuvo (${code}): ${remedy}`);
      }
    }
    const journal = await journalStatus(settings.project_root, { env, now });
    report.journal = journal;
    warnings.push(...(journal.avisos ?? []));
  } catch (error) {
    // A read-only diagnosis never fails nor creates anything: an empty store or a broken binding is a finding.
    if (error.code !== 'EMPTY') warnings.push(`no se pudo leer la memoria local (${error.message})`);
  }
  report.enrichers = listEnrichers().map(item => item.name);

  // Server, on demand.
  if (online && binding && credential && !isExpired(credential, now)) {
    report.online = {};
    try {
      await fetchAuthMe(credential, { env, fetcher });
      const fields = serverFields(readCache(binding.resource, env), binding.project_id);
      report.online.auth_me = { kind: fields.kind, permissions: fields.permissions };
      if (Array.isArray(fields.permissions) && !fields.permissions.length) warnings.push(`el token no llega al proyecto ${binding.project_id}: vuelve a compartirlo en el consentimiento con \`kairos-mem login\``);
    } catch (error) {
      report.online.auth_me = { error: error.code };
      warnings.push(error.code === 'expired' ? 'Kairos rechaza el token (caducado o revocado): ejecuta `kairos-mem login`' : `no se pudo consultar /v1/auth/me (${error.code})`);
    }
    try {
      const client = new MCPClient(credential, { fetcher, deadline: Date.now() + 10000 });
      await client.initialize();
      report.online.mcp = 'ok';
      // Off is the default of a new Kairos project, and nothing says so until the first upload is refused.
      const policy = await client.callTool('capture_policy', { project_id: binding.project_id }).catch(() => null);
      const { capture_mode: mode, capture_allowed: allowed } = policy?.structuredContent ?? {};
      if (typeof mode === 'string') report.online.capture_mode = mode;
      if (mode === 'off') warnings.push(`el proyecto ${binding.project_id} tiene la captura apagada en Kairos y no admite entradas: quien lo administra la activa en el portal de Kairos`);
      else if (allowed === false) warnings.push(`no tienes permiso de escritura en ${binding.project_id}: la memoria se queda en este equipo`);
    } catch (error) { report.online.mcp = error.code ?? 'error'; warnings.push(`el MCP de Kairos no responde (${error.code ?? 'error'})`); }
  }
  if (binding && report.session.logged_in) {
    const cache = readCache(binding.resource, env);
    const support = observationSupport(cache, binding.project_id, readRejected);
    if (report.sync) {
      delete report.sync.state_reason;
      Object.assign(report.sync, support);
    }
    if (support.state_reason === 'read_rejected') {
      warnings.push('Falta permiso de lectura en el proyecto o en el token. Vuelve a hacer `kairos-mem login` pidiendo `read`. Las ediciones ya subidas no se sincronizan hasta entonces.');
    } else if (!support.state_supported) report.info = ['El servidor no devuelve el estado de curación: lo curado en el portal no vuelve a la memoria local (se necesita Kairos con T-108)'];
  }
  report.status = warnings.length ? 'warnings' : 'ok';
  report.warnings = warnings;
  return report;
}

export function renderDoctor(report) {
  const lines = [`kairos-mem ${report.version} · ${report.status === 'ok' ? 'todo en orden' : `${report.warnings.length} aviso(s)`}`];
  lines.push(`proyecto: ${report.project.root ?? '—'} · captura ${report.project.capture} · contexto ${report.project.context}${report.project.project_id ? ` · ${report.project.project_id} en ${report.project.resource}` : ' · solo local'}`);
  lines.push(`sesión: ${report.session.logged_in ? `activa hasta ${report.session.expires_at ?? '—'}` : 'ninguna'}`);
  if (report.memory) lines.push(`memoria: ${report.memory.entries} entrada(s)${report.memory.last_entry_at ? `, la última del ${report.memory.last_entry_at.slice(0, 10)}` : ''}`);
  if (report.sync) lines.push(`sincronización: ${report.sync.pending} pendiente(s) · última ${report.sync.last_sync_at ?? 'nunca'}`);
  if (report.enrichers.length) lines.push(`enriquecedores: ${report.enrichers.join(', ')}`);
  if (report.online) lines.push(`servidor: /v1/auth/me ${report.online.auth_me?.error ?? 'ok'} · MCP ${report.online.mcp}`);
  for (const info of report.info ?? []) lines.push(`info: ${info}`);
  for (const warning of report.warnings) lines.push(`- ${warning}`);
  return lines.join('\n') + '\n';
}
