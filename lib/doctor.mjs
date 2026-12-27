// T-32: `kairos-mem doctor [--online] [--json]`. Read-only diagnosis with a remedy for every
// warning: installation, project, session (CA-47: warn 14 days before expiry), local memory,
// journal queue, enrichers and, with --online, the server (/v1/auth/me and the MCP). It never
// prints a token.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { VERSION } from './version.mjs';
import { RENEWED_LEASE_MS, isStale, readLock } from './lockfile.mjs';
import { journalDirs } from './journal/paths.mjs';
import { kairosFetch } from './net.mjs';
import { kairosHome, plainHttp, stateHome } from './paths.mjs';
import { scrubValue } from './secrets.mjs';
import { readBinding } from './binding.mjs';
import { projectSettings } from './settings.mjs';
import { credentialFor, isExpired } from './tokens.mjs';
import { fetchAuthMe, observationSupport, readCache, serverFields } from './authme.mjs';
import { openStore, localPartitionDir } from './store.mjs';
import { journalStatus } from './journal/status.mjs';
import { listEnrichers } from './journal/enrich.mjs';
import { providerStatus } from './memory/provider.mjs';
import { usageSummary } from './memory/usage.mjs';
import { teamList } from './memory/team.mjs';
import { MCPClient } from './mcp.mjs';
import { compareVersions, findKairosMem, readInstallations } from './discover.mjs';
import { clientsWithoutMcp } from './register.mjs';
import { entriesText, t } from './lang.mjs';

export const EXPIRY_WARNING_DAYS = 14;
const DAY = 86400000;

export async function doctor(root, { env = process.env, online = false, fetcher = kairosFetch, now = Date.now() } = {}) {
  const warnings = [], report = { version: VERSION };
  const syncedRoots = Object.entries(env).filter(([key, value]) => /^OneDrive/i.test(key) && value)
    .map(([, value]) => resolve(value).toLowerCase() + sep);
  for (const path of [join(kairosHome(), 'tokens'), stateHome(env)]) {
    if (/OneDrive|Dropbox|Google Drive|iCloud/i.test(path) || syncedRoots.some(prefix => (resolve(path).toLowerCase() + sep).startsWith(prefix))) {
      warnings.push(t(`key_file_synced: ${path} is in a synchronised folder. Move the private data to a local folder and exclude it from the synchronisation.`, `key_file_synced: ${path} está en una carpeta sincronizada. Mueve los datos privados a una carpeta local y exclúyela de la sincronización.`));
    }
  }
  // Installation and discovery.
  const install = readInstallations();
  report.installation = install ? { installed_via: install.installed_via, version: install.version } : null;
  if (!install && !findKairosMem({ env })) warnings.push(t('other plugins cannot find kairos-mem: open a session with the plugin installed (it writes ~/.kairos/install.json) or install the CLI from the GitHub release', 'kairos-mem no se encuentra para otros plugins: abre una sesión con el plugin instalado (escribe ~/.kairos/install.json) o instala la CLI desde la release de GitHub'));
  else if (install && !findKairosMem({ env })) warnings.push(t('~/.kairos/install.json points to installations that no longer exist: open a session with the plugin installed to update it, or install the CLI from the GitHub release', '~/.kairos/install.json apunta a instalaciones que ya no existen: abre una sesión con el plugin instalado para actualizarlo, o instala la CLI desde la release de GitHub'));
  else if (install && compareVersions(install.version, VERSION) < 0) warnings.push(t(`~/.kairos/install.json is from version ${install.version}: the next session will update it`, `~/.kairos/install.json es de la versión ${install.version}: se actualizará en la próxima sesión`));

  // Project and settings.
  const settings = projectSettings(root);
  let binding = null;
  try { binding = readBinding(settings.project_root ?? root); }
  catch (error) { warnings.push(t(`.kairos/project.json is not valid (${error.message}): correct it or run \`kairos-mem setup\` again`, `.kairos/project.json no es válido (${error.message}): corrígelo o vuelve a ejecutar \`kairos-mem setup\``)); }
  report.project = { root: settings.project_root, capture: settings.capture, context: settings.context, project_id: binding?.project_id ?? null, resource: binding?.resource ?? null };
  if (binding && plainHttp(binding.resource)) warnings.push(t(`the address of Kairos is http (${binding.resource}): the session and the memory travel without encryption. If the server has https, link the project with it`, `la dirección de Kairos es http (${binding.resource}): la sesión y la memoria viajan sin cifrar. Si el servidor tiene https, enlaza el proyecto con ella`));
  if (settings.capture_problem) warnings.push(t(`${settings.capture_problem}: correct the value`, `${settings.capture_problem}: corrige el valor`));
  if (binding && settings.project_root) {
    const hidden = localPartitionDir(settings.project_root, env);
    // Any search or session creates the file; its first line is only a header.
    let lines = [];
    try { lines = readFileSync(join(hidden, 'entries.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { /* none */ }
    // Nor is a session closed before the binding that is still in the queue.
    const queue = localPartitionDir(settings.project_root, env, 'journal');
    const waiting = ['pending', join('queue', 'outbox'), 'prompts'].some(name => { try { return readdirSync(join(queue, name)).some(file => /\.(json|log)$/.test(file)); } catch { return false; } });
    if (lines.length > 1 || waiting) warnings.push(t(`there is local memory from before the project was linked, which is neither shown nor uploaded: ${hidden}. Bring it into the project with \`kairos-mem setup --join\` (preview) and \`--yes\``, `hay memoria local de antes de enlazar el proyecto que no se ve ni se sube: ${hidden}. Pásala al proyecto con \`kairos-mem setup --join\` (vista previa) y \`--yes\``));
  }
  if (!settings.project_root) warnings.push(t('outside a git repository and without .kairos/project.json: nothing is captured here', 'fuera de un repositorio git y sin .kairos/project.json: no se captura nada aquí'));

  // Not a warning: the memory and its sync work without it.
  if (binding && settings.project_root) {
    const clients = clientsWithoutMcp(settings.project_root, binding.resource, env);
    if (clients.length) report.info = [t(`the MCP of ${binding.resource} is not seen in: ${clients.join(', ')}. The memory works without it, but the agent does not have the Kairos tools. To register it: \`kairos-mem setup --client ${clients.length > 1 ? `"${clients.join(',')}"` : clients[0]} --yes\`, and follow \`next_steps\``,
      `no se ve el MCP de ${binding.resource} en: ${clients.join(', ')}. La memoria funciona sin él, pero el agente no tiene las herramientas de Kairos. Para registrarlo: \`kairos-mem setup --client ${clients.length > 1 ? `"${clients.join(',')}"` : clients[0]} --yes\`, y sigue \`next_steps\``)];
  }

  // Session.
  let credential = null;
  if (binding) {
    try { credential = credentialFor(binding.resource, env); } catch (error) { warnings.push(error.message); }
    if (!credential) warnings.push(t(`not logged in to ${binding.resource}: the memory works locally; to synchronise, \`kairos-mem login\``, `sin sesión con ${binding.resource}: la memoria funciona en local; para sincronizar, \`kairos-mem login\``));
    else if (isExpired(credential, now)) warnings.push(t('the token has expired: run `kairos-mem login`', 'token caducado: ejecuta `kairos-mem login`'));
    else if (credential.expires_at && Date.parse(credential.expires_at) - now <= EXPIRY_WARNING_DAYS * DAY) {
      warnings.push(t(`the token expires on ${credential.expires_at.slice(0, 10)}: renew it with \`kairos-mem login\` before that date`, `el token caduca el ${credential.expires_at.slice(0, 10)}: renueva con \`kairos-mem login\` antes de esa fecha`));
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
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile() === false) { warnings.push(t(`Damaged lock: ${file} is not a file. Delete it by hand.`, `Cerrojo dañado: ${file} no es un fichero. Bórralo a mano.`)); continue; }
      const owner = readLock(file);
      if (owner && isStale(owner, now, file === syncLock ? RENEWED_LEASE_MS : undefined)) warnings.push(t(`Old lock in ${file}. Check the process and repeat the operation to recover it.`, `Cerrojo antiguo en ${file}. Comprueba el proceso y repite la operación para recuperarlo.`));
    }
    const team = teamList(store);
    if (team.items.length) {
      report.team = { memories: team.items.length, updated_at: team.updated_at };
      (report.info ??= []).push(t(`${team.items.length} validated memories of this project are a copy of the ones in Kairos, and other people can have written them. Each sync replaces it, and \`kairos-mem logout\` deletes it`,
        `${team.items.length} memoria(s) validada(s) de este proyecto son una copia de las de Kairos y pueden ser de otras personas. Cada sincronización la sustituye y \`kairos-mem logout\` la borra`));
    }
    if (!existsSync(store.file) && !existsSync(join(store.dir, 'forgotten.jsonl'))) { report.memory = { entries: 0, last_entry_at: null }; throw Object.assign(new Error('empty'), { code: 'EMPTY' }); }
    const provider = providerStatus(store, settings.project_root, env);
    report.memory = provider.store;
    const { cleaned, unreadable, damaged } = store.scrubState(), recent = Object.keys(cleaned).filter(id => now - Date.parse(cleaned[id]) < 30 * 86400000);
    const some = ids => ids.slice(0, 5).join(', ') + (ids.length > 5 ? t('… All of them: doctor --json', '… Todas: doctor --json') : '');
    if (Object.keys(cleaned).length) report.memory = { ...report.memory, cleaned };
    if (unreadable.length) report.memory = { ...report.memory, unreadable };
    if (recent.length) (report.info ??= []).push(t(`An earlier version kept something that looks like a secret in ${recent.length} entries. It is no longer in this store, but Kairos and your backups can keep it in their history: change those secrets (${some(recent)})`,
      `Una versión anterior guardó algo que parece un secreto en ${recent.length} entrada(s). Ya no está en este almacén, pero Kairos y tus copias de seguridad pueden conservarlo en su historial: cambia esos secretos (${some(recent)})`));
    if (unreadable.length) (report.info ??= []).push(t(`The secret filter cannot analyse the text of ${unreadable.length} entries: kairos-mem hides it, but it is still in the store. Correct or forget them (${some(unreadable)})`,
      `El filtro de secretos no puede analizar el texto de ${unreadable.length} entrada(s): kairos-mem lo oculta, pero sigue en el almacén. Corrígelas u olvídalas (${some(unreadable)})`));
    if (damaged) warnings.push(t(`entries.jsonl has a damaged line, so what is kept is not cleaned with the current secret filter: ${store.file}. Repair that line or delete it, and run \`kairos-mem sync\``,
      `entries.jsonl tiene una línea dañada, así que lo guardado no se limpia con el filtro de secretos actual: ${store.file}. Repara esa línea o bórrala, y ejecuta \`kairos-mem sync\``));
    warnings.push(...provider.warnings);
    if (provider.sync) {
      const { syncStatus } = await import('./memory/sync.mjs');
      const state = syncStatus(store);
      readRejected = state.readRejected;
      report.sync = { ...provider.sync, last_error: state.last_error, retry_until: state.retry_until };
      if (state.conflicts) warnings.push(`${state.conflicts} ${t('sync conflict(s)', 'conflicto(s) de sincronización')} (${state.conflict_ids.join(', ')}${state.conflicts > state.conflict_ids.length ? '…' : ''}): kairos-mem memory sync --resolve <id> keep-local|take-remote`);
      if (state.remote_secrets.length) (report.info ??= []).push(t(`${state.remote_secrets.length} entries were cleaned here, but the current text in Kairos can still have the secret: Kairos did not accept the clean one, or someone changed it there. With more permissions, run \`kairos-mem sync --retry-rejected\`; otherwise edit or delete them in the portal. Change those secrets (${some(state.remote_secrets)})`,
        `${state.remote_secrets.length} entrada(s) se limpiaron aquí, pero el texto actual en Kairos puede tener aún el secreto: Kairos no aceptó el limpio, o alguien lo cambió allí. Con más permisos, ejecuta \`kairos-mem sync --retry-rejected\`; si no, edítalas o bórralas en el portal. Cambia esos secretos (${some(state.remote_secrets)})`));
      if (state.remote_secrets.length) report.memory = { ...report.memory, remote_secrets: state.remote_secrets };
      if (state.unknown) warnings.push(t(`${state.unknown} edit(s) in state unknown. Check the access to the item and the read permission of the project, run kairos-mem login and synchronise again. If the entry never went up, another computer or another person already uses its source: save it with another one.`, `${state.unknown} edición(es) con estado unknown. Comprueba el acceso al ítem y el permiso read del proyecto, ejecuta kairos-mem login y vuelve a sincronizar. Si la entrada nunca llegó a subir, otro equipo u otra persona ya usa su source: guárdala con otro.`));
      if (state.last_error) {
        const { code } = state.last_error;
        const remedy = code === 'insufficient_scope' ? t('Kairos does not let this session write in the project, so the memory waits here. Run `kairos-mem login` and give it writing on this project', 'Kairos no deja escribir a esta sesión en el proyecto, así que la memoria espera aquí. Ejecuta `kairos-mem login` y dale escritura en este proyecto')
          : ['expired', 'not_logged_in'].includes(code) ? t('run `kairos-mem login`', 'ejecuta `kairos-mem login`') : t('it will be retried on its own; `kairos-mem sync` forces it', 'se reintentará sola; `kairos-mem sync` para forzarla');
        warnings.push(t(`the last synchronisation stopped (${code}): ${remedy}`, `la última sincronización se detuvo (${code}): ${remedy}`));
      }
    }
    let use = null;
    try { use = usageSummary(store, { now }); } catch { /* the file is busy: the diagnosis goes on */ }
    if (use) report.usage = use;
    if (use?.dropped_batches) (report.info ??= []).push(t(`Kairos refused ${use.dropped_batches} batch(es) of counts of use, which are not sent again. The memory is not affected`,
      `Kairos rechazó ${use.dropped_batches} lote(s) de cuentas de uso, que no se vuelven a enviar. A la memoria no le afecta`));
    const journal = await journalStatus(settings.project_root, { env, now });
    report.journal = journal;
    if (settings.journal.ai_problem) (report.info ??= []).push(settings.journal.ai_problem);
    if (journal.resumen_ia?.error) warnings.push(t(`the last AI summary failed (${journal.resumen_ia.error}). The sessions keep their normal summary. After correcting it, the next ones will have it`,
      `el último resumen con IA falló (${journal.resumen_ia.error}). Las sesiones conservan su resumen normal. Cuando lo corrijas, las próximas lo tendrán`));
    warnings.push(...(journal.avisos ?? []));
  } catch (error) {
    // A read-only diagnosis never fails nor creates anything: an empty store or a broken binding is a finding.
    if (error.code !== 'EMPTY') warnings.push(t(`the local memory could not be read (${error.message})`, `no se pudo leer la memoria local (${error.message})`));
  }
  report.enrichers = listEnrichers().map(item => item.name);

  // Server, on demand.
  if (online && binding && credential && !isExpired(credential, now)) {
    report.online = {};
    try {
      await fetchAuthMe(credential, { env, fetcher });
      const fields = serverFields(readCache(binding.resource, env), binding.project_id);
      report.online.auth_me = { kind: fields.kind, permissions: fields.permissions };
      if (Array.isArray(fields.permissions) && !fields.permissions.length) warnings.push(t(`the token does not reach the project ${binding.project_id}: share it again on the consent page with \`kairos-mem login\``, `el token no llega al proyecto ${binding.project_id}: vuelve a compartirlo en el consentimiento con \`kairos-mem login\``));
    } catch (error) {
      report.online.auth_me = { error: error.code };
      if (error.addressRefused) warnings.push(error.message);
      else warnings.push(error.code === 'expired' ? t('Kairos rejects the token (expired or revoked): run `kairos-mem login`', 'Kairos rechaza el token (caducado o revocado): ejecuta `kairos-mem login`') : t(`/v1/auth/me could not be read (${error.code})`, `no se pudo consultar /v1/auth/me (${error.code})`));
    }
    try {
      const client = new MCPClient(credential, { fetcher, deadline: Date.now() + 10000 });
      await client.initialize();
      report.online.mcp = 'ok';
      // Off is the default of a new Kairos project, and nothing says so until the first upload is refused.
      const policy = scrubValue(await client.callTool('capture_policy', { project_id: binding.project_id }).catch(() => null), [credential.token]);
      const { capture_mode: mode, capture_allowed: allowed } = policy?.structuredContent ?? {};
      if (typeof mode === 'string') report.online.capture_mode = mode;
      if (mode === 'off') warnings.push(t(`the capture of the project ${binding.project_id} is off in Kairos and it accepts no entries: its administrator turns it on in the Kairos portal`, `el proyecto ${binding.project_id} tiene la captura apagada en Kairos y no admite entradas: quien lo administra la activa en el portal de Kairos`));
      else if (allowed === false) warnings.push(t(`you have no write permission in ${binding.project_id}: the memory stays on this machine`, `no tienes permiso de escritura en ${binding.project_id}: la memoria se queda en este equipo`));
    } catch (error) { report.online.mcp = error.code ?? 'error'; const why = error.addressRefused ? error.message : t(`the Kairos MCP does not answer (${error.code ?? 'error'})`, `el MCP de Kairos no responde (${error.code ?? 'error'})`); if (!warnings.includes(why)) warnings.push(why); }
  }
  if (binding && report.session.logged_in) {
    const cache = readCache(binding.resource, env);
    const support = observationSupport(cache, binding.project_id, readRejected);
    if (report.sync) {
      delete report.sync.state_reason;
      Object.assign(report.sync, support);
    }
    if (support.state_reason === 'read_rejected') {
      warnings.push(t('The project or the token lacks the read permission. Run `kairos-mem login` again asking for `read`. Edits of what is already uploaded do not synchronise until then.', 'Falta permiso de lectura en el proyecto o en el token. Vuelve a hacer `kairos-mem login` pidiendo `read`. Las ediciones ya subidas no se sincronizan hasta entonces.'));
    } else if (!support.state_supported) (report.info ??= []).push(t('The server does not return the curation state: what is curated in the portal does not come back to the local memory (it needs a Kairos with T-108)', 'El servidor no devuelve el estado de curación: lo curado en el portal no vuelve a la memoria local (se necesita Kairos con T-108)'));
  }
  report.status = warnings.length ? 'warnings' : 'ok';
  report.warnings = warnings;
  return report;
}

export function renderDoctor(report) {
  const lines = [`kairos-mem ${report.version} · ${report.status === 'ok' ? t('all in order', 'todo en orden') : t(`${report.warnings.length} warning(s)`, `${report.warnings.length} aviso(s)`)}`];
  lines.push(`${t('project', 'proyecto')}: ${report.project.root ?? '—'} · ${t('capture', 'captura')} ${report.project.capture} · ${t('context', 'contexto')} ${report.project.context}${report.project.project_id
    ? ` · ${report.project.project_id} ${t('at', 'en')} ${report.project.resource}` : t(' · local only', ' · solo local')}`);
  lines.push(`${t('login', 'sesión')}: ${report.session.logged_in ? `${t('active until', 'activa hasta')} ${report.session.expires_at ?? '—'}` : t('none', 'ninguna')}`);
  if (report.memory) lines.push(`${t('memory', 'memoria')}: ${entriesText(report.memory.entries)}${report.memory.last_entry_at ? `, ${t('the last one of', 'la última del')} ${report.memory.last_entry_at.slice(0, 10)}` : ''}`);
  if (report.sync) lines.push(`${t('sync', 'sincronización')}: ${report.sync.pending} ${t('pending', 'pendiente(s)')} · ${t('last', 'última')} ${report.sync.last_sync_at ?? t('never', 'nunca')}`);
  if (report.usage) {
    const { days, injected, cited, opened, rate } = report.usage;
    lines.push(rate === null ? t(`use: not measured yet, ${opened} opened`, `uso: aún sin medir, ${opened} abierta(s)`)
      : t(`use in ${days} days: ${injected} given, ${cited} named in an answer (${Math.round(rate * 100)} %), ${opened} opened. Named is a minimum: an answer can use a memory without naming it`,
        `uso en ${days} días: ${injected} entregada(s), ${cited} nombrada(s) en una respuesta (${Math.round(rate * 100)} %), ${opened} abierta(s). Lo nombrado es un mínimo: una respuesta puede usar una memoria sin nombrarla`));
  }
  if (report.enrichers.length) lines.push(`${t('enrichers', 'enriquecedores')}: ${report.enrichers.join(', ')}`);
  if (report.online) lines.push(`${t('server', 'servidor')}: /v1/auth/me ${report.online.auth_me?.error ?? 'ok'} · MCP ${report.online.mcp}`);
  for (const info of report.info ?? []) lines.push(`info: ${info}`);
  for (const warning of report.warnings) lines.push(`- ${warning}`);
  return lines.join('\n') + '\n';
}
