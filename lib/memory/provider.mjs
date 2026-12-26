// L8: the memory provider contract v1 (contracts/memory/v1/), served natively by kairos-mem.
// Five operations, all local first: status, save, search, context, candidates (and ack).
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { usage } from '../errors.mjs';
import { VERSION } from '../version.mjs';
import { projectSettings } from '../settings.mjs';
import { memoryContext, PURPOSES } from './context.mjs';
import { search } from './search.mjs';
import { ackCandidate, candidates } from './curation.mjs';
import { syncStatus, tombstoneStatus } from './sync.mjs';
import { readBinding } from '../binding.mjs';
import { observationSupport, readCache } from '../authme.mjs';
import { credentialFor, isExpired } from '../tokens.mjs';
import { entriesText, t } from '../lang.mjs';

export const CAPABILITIES = ['save', 'search', 'context', 'candidates'];
const DAY = 86400000;

// custom-agents captures with its own hooks when it does not delegate to kairos-mem (plan §5.4):
// recent capture logs of its journal in the project mean two plugins are capturing.
function doubleCaptureWarning(root) {
  const dir = join(root, '.claude');
  let names;
  try { names = readdirSync(dir).filter(name => /^session-prompts-.*\.log$/.test(name)); } catch { return null; }
  const recent = names.some(name => { try { return Date.now() - statSync(join(dir, name)).mtimeMs < DAY; } catch { return false; } });
  return recent ? t('custom-agents is also capturing sessions in this project: put "sesion": {"journal": false, "captura": false} in .claude/dev.json (if you have just installed kairos-mem, this warning can last 24 h)', 'custom-agents también está capturando sesiones en este proyecto: pon "sesion": {"journal": false, "captura": false} en .claude/dev.json (si acabas de instalar kairos-mem, este aviso puede durar 24 h)') : null;
}

export function providerStatus(store, root, env = process.env) {
  const settings = projectSettings(root);
  const warnings = [];
  const twice = settings.project_root ? doubleCaptureWarning(settings.project_root) : null;
  if (twice && settings.capture !== 'off') warnings.push(twice);
  // sync is null for a project without a Kairos binding: its memory is only local.
  let sync = null;
  let binding = null;
  try { binding = readBinding(settings.project_root ?? root); } catch { binding = null; }
  const tombstones = tombstoneStatus(store);
  if (tombstones.unreadable) warnings.push('forgotten.jsonl: ' + tombstones.unreadable + t(' unreadable line(s), kept for repair', ' línea(s) ilegible(s), conservadas para reparación'));
  if (binding) {
    let credential = null;
    try { credential = credentialFor(binding.resource, env); } catch { credential = null; }
    const state = syncStatus(store, tombstones);
    const cache = readCache(binding.resource, env);
    sync = { enabled: true, logged_in: Boolean(credential && !isExpired(credential)), pending: state.pending, last_sync_at: state.last_sync_at,
      rejected: state.rejected, last_rejection: state.last_rejection,
      conflicts: state.conflicts, unknown: state.unknown, omitted: state.omitted, ...observationSupport(cache, binding.project_id, state.readRejected) };
    if (state.captureDisabled) warnings.push(t(`Kairos: ${state.captureDisabled.reason}. Turn on the capture of the project in Kairos. The next synchronisation will try again.`, `Kairos: ${state.captureDisabled.reason}. Activa la captura del proyecto en Kairos. La próxima sincronización volverá a intentarlo.`));
    if (state.rejected) {
      const { reason, server_code } = state.latestRejected;
      const remedy = /capture is disabled/i.test(reason) ? t('Turn on the capture of the project in Kairos', 'Activa la captura del proyecto en Kairos') 
        : server_code === 'forbidden' ? t('A memory marked as validated needs the validate permission in the project: get it', 'Una memoria marcada como validada necesita el permiso validate en el proyecto: consíguelo')
        : t('Correct the cause', 'Corrige la causa');
      warnings.push(t(`${entriesText(state.rejected)} rejected by Kairos: ${reason}. ${remedy} and run kairos-mem sync --retry-rejected.`, `${state.rejected} entrada(s) rechazada(s) por Kairos: ${reason}. ${remedy} y ejecuta kairos-mem sync --retry-rejected.`));
    }
    if (state.omitted) warnings.push(t(`${state.omitted} pending edit(s). Kairos cannot return their state: update the server (T-108 fix3) or resolve them in the portal.`, `${state.omitted} edición(es) pendiente(s). Kairos no puede devolver su estado: actualiza el servidor (T-108 fix3) o resuelve en el portal.`));
  }
  return { provider: 'kairos-mem', provider_version: VERSION, contract: '1', capabilities: CAPABILITIES, capture: settings.capture !== 'off',
    store: store.stats(), sync, warnings };
}

export function save(store, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('save reads one JSON object');
  if (input.body !== undefined && typeof input.body !== 'string') throw usage('body must be a string');
  if (input.relations !== undefined && (!Array.isArray(input.relations) ||
      input.relations.some(item => !item || typeof item !== 'object' || Array.isArray(item)))) throw usage('relations must be a list of objects');
  const { entry: stored, created, replaced } = store.put(input);
  return { id: stored.id, created, replaced, synced: stored.sync?.state === 'synced' };
}

export async function providerSearch(store, input, server) { return search(store, input, { server }); }

export function providerContext(store, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('context reads one JSON object');
  const { purpose = 'session_start', max_chars: maxChars = 6000, initiative } = input;
  if (!PURPOSES.includes(purpose)) throw usage(`purpose must be one of ${PURPOSES.join(', ')}`);
  if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 20000) throw usage('max_chars must be an integer from 200 to 20000');
  if (initiative !== undefined && (typeof initiative !== 'string' || !initiative)) throw usage('initiative must be a non-empty text');
  return memoryContext(store, { purpose, maxChars, initiative });
}

export function providerCandidates(store, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('candidates reads one JSON object');
  return candidates(store, { minSessions: input.min_sessions ?? 2, cursor: input.cursor ?? null, limit: input.limit ?? 20 });
}

export const providerAck = (store, input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('candidates ack reads one JSON object');
  return ackCandidate(store, input);
};

