// L8: the memory provider contract v1 (contracts/memory/v1/), served natively by kairos-mem.
// Five operations, all local first: status, save, search, context, candidates (and ack).
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { usage } from '../errors.mjs';
import { VERSION } from '../version.mjs';
import { opensPrivate, redact, stripPrivate } from '../redact.mjs';
import { projectSettings } from '../settings.mjs';
import { memoryContext, PURPOSES } from './context.mjs';
import { search } from './search.mjs';
import { ackCandidate, candidates } from './curation.mjs';
import { syncStatus } from './sync.mjs';
import { readBinding } from '../binding.mjs';
import { credentialFor, isExpired } from '../tokens.mjs';

export const CAPABILITIES = ['save', 'search', 'context', 'candidates'];
const DAY = 86400000;

// custom-agents 4.x still captures with its own hooks until 5.0.0 (plan §5.4): recent capture
// logs of its journal in the project mean two plugins are capturing.
function doubleCaptureWarning(root) {
  const dir = join(root, '.claude');
  let names;
  try { names = readdirSync(dir).filter(name => /^session-prompts-.*\.log$/.test(name)); } catch { return null; }
  const recent = names.some(name => { try { return Date.now() - statSync(join(dir, name)).mtimeMs < DAY; } catch { return false; } });
  return recent ? 'custom-agents 4.x también está capturando sesiones en este proyecto: pon "sesion": {"journal": false, "captura": false} en .claude/dev.json' : null;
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
  if (binding) {
    let credential = null;
    try { credential = credentialFor(binding.resource, env); } catch { credential = null; }
    const state = syncStatus(store);
    sync = { enabled: true, logged_in: Boolean(credential && !isExpired(credential)), pending: state.pending, last_sync_at: state.last_sync_at };
  }
  return { provider: 'kairos-mem', provider_version: VERSION, contract: '1', capabilities: CAPABILITIES, capture: settings.capture !== 'off',
    store: store.stats(), sync, warnings };
}

const cleanText = value => typeof value === 'string' ? redact(stripPrivate(value)) : value;

export function save(store, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw usage('save reads one JSON object');
  const entry = { ...input, title: cleanText(input.title), body: cleanText(input.body ?? '') };
  // An unclosed <private> in the title hides what follows it: the body, its relations and tags.
  if (opensPrivate(input.title)) Object.assign(entry, { body: '', relations: [], tags: [] });
  if (typeof entry.title === 'string' && !entry.title.trim()) throw usage('title is empty once <private> blocks are dropped');
  // Relations quote the body: a quote that redaction or <private> removed cannot be kept.
  if (Array.isArray(entry.relations)) entry.relations = entry.relations.filter(item => typeof item?.evidence_quote !== 'string' || entry.body.includes(item.evidence_quote));
  const { entry: stored, created, replaced } = store.put(entry);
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

