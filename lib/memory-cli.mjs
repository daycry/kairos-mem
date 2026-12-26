// `kairos-mem memory …`: the local memory for people. The contract operations (memory status,
// save, search, context, candidates with --json) arrive in L8; here the journal verbs:
//   memory journal status [--json] | replay [--max N] [--budget-ms N] [--retry-now] [--retry-dead-letter] [--no-ai]
//   | recover [--session-id S] [--dry-run] | latest [--n N] | select [--session-id S] [--initiative I] [--json] | purge --confirm
//   | import (one-time import of the custom-agents journal) | depurar [--legacy] [--apply] [--confirm CODE] [--json]
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { ContractError, usage } from './errors.mjs';
import { entriesText, t } from './lang.mjs';
import { cleanEntry } from './redact.mjs';

function parse(args, spec) {
  const options = {}, positional = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (!Object.hasOwn(spec, name)) throw usage(`does not take --${name}`);
    if (Object.hasOwn(options, name)) throw usage('--' + name + ' is repeated');
    if (spec[name] === 'flag') {
      if (inline !== undefined) throw usage('--' + name + ' takes no value');
      options[name] = true;
      continue;
    }
    const value = inline ?? args[++index];
    if (value === undefined || value === '') throw usage(`--${name} needs a value`);
    if (spec[name] === 'int') { if (!/^\d+$/.test(value)) throw usage(`--${name} must be a non-negative integer`); options[name] = Number(value); }
    else options[name] = value;
  }
  return { options, positional };
}

const SPECS = {
  status: { root: 'text', json: 'flag' },
  replay: { root: 'text', max: 'int', 'budget-ms': 'int', 'retry-now': 'flag', 'retry-dead-letter': 'flag', 'no-ai': 'flag' },
  recover: { root: 'text', 'session-id': 'text', 'dry-run': 'flag', 'window-min': 'int', max: 'int', 'budget-ms': 'int' },
  latest: { root: 'text', n: 'int' },
  select: { root: 'text', 'session-id': 'text', initiative: 'text', runtime: 'text', json: 'flag' },
  purge: { root: 'text', confirm: 'flag' },
  import: { root: 'text' },
  depurar: { root: 'text', legacy: 'flag', apply: 'flag', confirm: 'text', json: 'flag' },
};

function depurarText(result) {
  const lines = [];
  if (result.borradas.length) lines.push(t(`journal: garbage deleted, ${entriesText(result.borradas.length)}; ${result.conservadas} kept`, `journal: ${result.borradas.length} entrada(s) basura borradas; ${result.conservadas} conservadas`));
  else if (!result.candidatas.length) lines.push(t(`journal: nothing to clean up; ${entriesText(result.conservadas)} kept`, `journal: ninguna candidata a depurar; ${entriesText(result.conservadas)} conservadas`));
  else {
    lines.push(t(`journal: ${result.candidatas.length} candidate(s) to clean up (no changes, one turn at most)${result.legacy ? ', imported from custom-agents' : ''}; ${result.conservadas} stay`,
      `journal: ${result.candidatas.length} candidata(s) a depurar (sin cambios, a lo sumo un turno)${result.legacy ? ', importadas de custom-agents' : ''}; ${result.conservadas} se conservan`));
    for (const item of result.candidatas) lines.push(`- ${item.fecha} · ${item.session_id} · ${item.id}`);
    lines.push(result.legacy
      ? t(`Nothing has been deleted: check them and, if you agree, run \`kairos-mem memory journal depurar --legacy --apply --confirm ${result.confirmacion}\`.`, `No se ha borrado nada: revísalas y, si estás de acuerdo, ejecuta \`kairos-mem memory journal depurar --legacy --apply --confirm ${result.confirmacion}\`.`)
      : t('Nothing has been deleted: run `kairos-mem memory journal depurar --apply` to delete them.', 'No se ha borrado nada: ejecuta `kairos-mem memory journal depurar --apply` para borrarlas.'));
    if (result.motivo) lines.push(result.motivo);
  }
  return lines.join('\n') + '\n';
}

// Reads the one JSON object a contract operation takes on stdin. Empty stdin is {} where the
// operation allows it (status, context, candidates).
async function readInput(stdin, { optional = false } = {}) {
  const chunks = [];
  let size = 0;
  if (!stdin.isTTY) for await (const chunk of stdin) { size += chunk.length; if (size > 262144) throw usage('stdin is larger than 256 KiB'); chunks.push(chunk); }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) { if (optional) return {}; throw usage('this operation reads one JSON object from stdin'); }
  let value;
  try { value = JSON.parse(text); } catch { throw usage('stdin must be one JSON object'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw usage('stdin must be one JSON object');
  return value;
}

const LOCAL_SPECS = {
  status: { root: 'text', json: 'flag' },
  save: { root: 'text', json: 'flag' },
  context: { root: 'text', json: 'flag' },
  search: { root: 'text', area: 'text', file: 'text', kind: 'text', limit: 'int', scope: 'text', since: 'text', 'include-superseded': 'flag', json: 'flag' },
  show: { root: 'text', 'max-chars': 'int', json: 'flag' },
  timeline: { root: 'text', before: 'int', after: 'int', json: 'flag' },
  validate: { root: 'text', status: 'text', json: 'flag' },
  correct: { root: 'text', title: 'text', body: 'text', json: 'flag' },
  promote: { root: 'text', as: 'text', json: 'flag' },
  supersede: { root: 'text', by: 'text', json: 'flag' },
  forget: { root: 'text', confirm: 'flag', json: 'flag' },
  dedupe: { root: 'text', apply: 'flag', json: 'flag' },
  candidates: { root: 'text', min: 'int', json: 'flag' },
  review: { root: 'text', status: 'text', limit: 'int', cursor: 'text', days: 'int', json: 'flag' },
  export: { root: 'text', out: 'text', json: 'flag' },
  import: { root: 'text', json: 'flag' },
  view: { root: 'text', 'no-browser': 'flag' },
};
const CURATION = new Set(['validate', 'correct', 'promote', 'supersede', 'forget', 'dedupe', 'candidates']);

async function runCuration(verb, options, positional, store, { root, env, stderr }) {
  const curation = await import('./memory/curation.mjs');
  const { dropTexts } = await import('./journal/texts.mjs');
  const { journalDirs } = await import('./journal/paths.mjs');
  const { safeSessionId } = await import('./journal/prompt.mjs');
  const one = () => { if (positional.length !== 1) throw usage(`memory ${verb} takes one entry id`); return positional[0]; };
  const done = entry => ({ stdout: cleanEntry(entry), text: `${entry.id} · ${entry.validation_status}${entry.promoted ? ` · ${entry.promoted}` : ''}${entry.superseded_by ? ` · ${t('superseded by', 'sustituida por')} ${entry.superseded_by}` : ''}\n` });
  if (verb === 'validate') return done(curation.validate(store, one(), options.status ?? 'validated'));
  if (verb === 'correct') return done(curation.correct(store, one(), { title: options.title, body: options.body }));
  if (verb === 'promote') { if (!options.as) throw usage('promote needs --as rule|workflow'); return done(curation.promote(store, one(), options.as)); }
  if (verb === 'supersede') { if (!options.by) throw usage('supersede needs --by <newer entry id>'); return done(curation.supersede(store, one(), options.by)); }
  if (verb === 'forget') {
    const id = one();
    if (!options.confirm) throw usage(`forget removes ${id} for good, its text included: add --confirm`);
    const { teamMemory } = await import('./memory/team.mjs'), team = Boolean(teamMemory(store, id));
    const { kind, session_id: sessionId } = store.get(id) ?? {};
    const warn = error => stderr.write(t(`The entry is deleted, but not its counts of use, which have no text and are not sent: ${error.message}\n`,
      `La entrada se borra, pero no sus cuentas de uso, que no tienen texto y no se envían: ${error.message}\n`));
    const forgotten = curation.forget(store, id, { warn });
    // Nor does the text that waited for the AI summary stay.
    if (forgotten && kind === 'session' && sessionId) dropTexts(journalDirs(root, env), safeSessionId(sessionId));
    return { stdout: { id, forgotten }, text: team ? t(`${id} forgotten on this computer. It is still in Kairos\n`, `${id} olvidada en este equipo. Sigue en Kairos\n`) : t(`${id} forgotten\n`, `${id} olvidada\n`) };
  }
  if (verb === 'dedupe') {
    const result = curation.dedupe(store, { apply: Boolean(options.apply) });
    const lines = result.groups.map(group => `- ${t('keeps', 'se queda')} ${group.keep}; ${result.apply ? t('superseded', 'sustituidas') : t('duplicates', 'duplicadas')}: ${group.superseded.join(', ')}`);
    if (result.groups.length && !result.apply) lines.push(t('Nothing has changed: `kairos-mem memory dedupe --apply` marks the duplicates as superseded.', 'No se ha cambiado nada: `kairos-mem memory dedupe --apply` marca las duplicadas como sustituidas.'));
    return { stdout: result, text: (lines.length ? lines.join('\n') : t('no duplicates', 'sin duplicadas')) + '\n' };
  }
  const result = curation.candidates(store, { minSessions: options.min ?? 2, limit: 100 });
  const lines = result.items.map(item => `- [${item.category}] «${item.title}» · ${item.occurrences} ${t('sessions', 'sesiones')} · ${item.fingerprint}`);
  return { stdout: result, text: lines.length
    ? t(`Candidates for a lesson (patterns repeated in different sessions; knowledge-curator decides, this list approves nothing):\n${lines.join('\n')}\n`, `Candidatas a lección (patrones repetidos en sesiones distintas; las decide knowledge-curator, esta lista no aprueba nada):\n${lines.join('\n')}\n`) : t('no candidates\n', 'sin candidatas\n') };
}

const hitLine = item => `- ${item.created_at?.slice(0, 10) ?? '—'} · ${item.kind} · ${item.title} · ${item.id}${item.origin === 'server' ? ' · Kairos' : ''}\n  ${item.excerpt}`;

async function runLocal(verb, rest, context) {
  const { options, positional } = parse(rest, LOCAL_SPECS[verb]);
  const root = resolve(options.root ?? context.cwd);
  const { openStore } = await import('./store.mjs');
  let store;
  try {
    if (!statSync(root).isDirectory()) throw usage('the project root must be a directory');
    store = openStore(root, { env: context.env });
  } catch (error) {
    throw new ContractError('resource_mismatch', error instanceof ContractError ? error.message : 'cannot open the project root; check --root');
  }
  const provider = await import('./memory/provider.mjs');
  // Contract operations (contracts/memory/v1): --json, input on stdin, one JSON object out.
  if (verb === 'status') {
    if (!options.json) throw usage('memory status is a contract operation: pass --json');
    return { stdout: provider.providerStatus(store, root, context.env) };
  }
  if (verb === 'save') {
    if (!options.json) throw usage('memory save is a contract operation: pass --json');
    return { stdout: provider.save(store, await readInput(context.stdin)) };
  }
  if (verb === 'context') {
    if (!options.json) throw usage('memory context is a contract operation: pass --json');
    return { stdout: provider.providerContext(store, await readInput(context.stdin, { optional: true })) };
  }
  if (verb === 'search' && options.json && !positional.length) {
    const input = await readInput(context.stdin);
    if (options['include-superseded']) input.include_superseded = true;
    const { serverFor } = await import('./memory/server.mjs');
    const server = (input.scope ?? 'local') === 'local' ? null : serverFor(root, { env: context.env, fetcher: context.fetcher });
    return { stdout: await provider.providerSearch(store, input, server) };
  }
  if (verb === 'candidates' && options.json) {
    if (positional[0] === 'ack' && positional.length === 1) return { stdout: provider.providerAck(store, await readInput(context.stdin)) };
    if (positional.length) throw usage('memory candidates takes only ack');
    return { stdout: provider.providerCandidates(store, await readInput(context.stdin, { optional: true })) };
  }
  if (verb === 'review') {
    const review = await import('./memory/review.mjs'), [action, id, ...others] = positional;
    const { projectSettings } = await import('./settings.mjs');
    const project = projectSettings(root).project_root ?? root;
    if (action === undefined) {
      if (options.days !== undefined) throw usage('--days only goes with snooze');
      const result = await review.reviewList(store, project, { status: options.status, limit: options.limit, cursor: options.cursor }, context);
      return options.json ? { stdout: result } : { text: review.listText(result, options.status) };
    }
    if (!review.ACTIONS.includes(action) || others.length) throw usage('use memory review, or memory review accept|snooze|reject PROPOSAL');
    for (const name of ['status', 'limit', 'cursor']) if (options[name] !== undefined) throw usage(`--${name} only goes with the list`);
    const result = await review.reviewDecide(project, { action, id, days: options.days }, context);
    return options.json ? { stdout: result } : { text: review.decisionText(result) };
  }
  if (verb === 'export' || verb === 'import') {
    const transfer = await import('./memory/transfer.mjs');
    if (verb === 'import') {
      if (positional.length !== 1) throw usage('memory import takes one file made by memory export');
      const result = transfer.importFile(store, resolve(context.cwd, positional[0]));
      return options.json ? { stdout: result } : { text: t(`${entriesText(result.added)} imported; ${result.already} were already here${result.deleted_in_kairos ? `; ${result.deleted_in_kairos} were deleted in Kairos and are not brought back` : ''}\n`,
        `${result.added} entrada(s) importada(s); ${result.already} ya estaban${result.deleted_in_kairos ? `; ${result.deleted_in_kairos} se borraron en Kairos y no se traen` : ''}\n`) };
    }
    if (positional.length) throw usage('memory export takes no arguments: use --out FILE');
    if (!options.out) return { text: transfer.exportText(store).text };
    const result = transfer.exportFile(store, resolve(context.cwd, options.out));
    return options.json ? { stdout: result } : { text: `${entriesText(result.entries)} ${t('in', 'en')} ${result.file}\n` };
  }
  if (verb === 'view') {
    if (positional.length) throw usage('memory view takes no arguments');
    const { IDLE_MS, startView } = await import('./memory/view.mjs');
    const view = await startView(() => openStore(root, { env: context.env }));
    context.stderr.write(t(`The memory of this project, only to read (the link works once):\n${view.url}\nPress Ctrl+C to close it; it closes by itself after ${IDLE_MS / 60000} minutes without use.\n`,
      `La memoria de este proyecto, solo para leer (el enlace sirve una vez):\n${view.url}\nPulsa Ctrl+C para cerrarla; se cierra sola tras ${IDLE_MS / 60000} minutos sin uso.\n`));
    if (!options['no-browser']) { const { openBrowser } = await import('./auth/login.mjs'); openBrowser(view.url); }
    await view.closed;
    return { text: '' };
  }
  if (CURATION.has(verb)) {
    const out = await runCuration(verb, options, positional, store, { root, env: context.env, stderr: context.stderr });
    return options.json ? { stdout: out.stdout } : { text: out.text };
  }
  const search = await import('./memory/search.mjs');
  if (verb === 'search') {
    if (positional.length > 1) throw usage('memory search takes one query text');
    const input = { limit: options.limit ?? 10, scope: options.scope ?? 'local' };
    if (options['include-superseded']) input.include_superseded = true;
    for (const [name, value] of [['query', positional[0]], ['area', options.area], ['file', options.file], ['since', options.since]]) if (value) input[name] = value;
    if (options.kind) input.kind = options.kind.split(',');
    const { serverFor } = await import('./memory/server.mjs');
    const result = await search.search(store, input, { server: input.scope === 'local' ? null : serverFor(root, { env: context.env, fetcher: context.fetcher }) });
    if (options.json) return { stdout: result };
    const lines = result.items.map(hitLine);
    if (result.partial) lines.push(t(`(local memory only: Kairos ${result.server === 'not_logged_in' ? 'not logged in' : 'not available'})`,
      `(solo memoria local: Kairos ${result.server === 'not_logged_in' ? 'sin sesión' : 'no disponible'})`));
    if (!result.items.length) lines.unshift(t('no results', 'sin resultados'));
    if (!result.items.length && !store.stats().entries) {
      const { discardedSessions } = await import('./journal/status.mjs');
      const { journalDirs } = await import('./journal/paths.mjs');
      const { total } = discardedSessions(journalDirs(root, context.env).queue, { last: 0 });
      if (total) lines.push(t(`The memory of this project is empty and there are ${total} discarded session(s): see the reason with \`kairos-mem memory journal status\`.`, `La memoria de este proyecto está vacía y hay ${total} sesión(es) descartada(s): mira el motivo con \`kairos-mem memory journal status\`.`));
    }
    return { text: lines.join('\n') + '\n' };
  }
  if (positional.length !== 1) throw usage(`memory ${verb} takes one entry id`);
  if (verb === 'show') {
    const { teamMemory } = await import('./memory/team.mjs'), theirs = teamMemory(store, positional[0]);
    if (theirs) {
      (await import('./memory/usage.mjs')).noteOpened(store, theirs.id);
      const { id, kind, title, date, text: excerpt } = theirs;
      return options.json ? { stdout: { id, kind, title, date, excerpt, validation_status: 'validated', origin: 'server' } }
        : { text: `${title}\n${kind} · ${date} · validated · ${t('team', 'equipo')}\n\n${excerpt}\n\n${t('This is its beginning. All of it: the Kairos tool `get_observations`, with this id.', 'Es el principio. Entera: la herramienta de Kairos `get_observations`, con este id.')}\n` };
    }
    const result = search.searchLocal(store, { id: positional[0], maxChars: options['max-chars'] ?? 4000 });
    if (!result.items.length) throw new ContractError('usage', `there is no entry ${positional[0]} in this project`);
    const [item] = result.items;
    const { projectSettings } = await import('./settings.mjs');
    if (projectSettings(root).journal.on) (await import('./memory/usage.mjs')).noteOpened(store, item.id);
    return options.json ? { stdout: item } : { text: `${item.title}\n${item.kind} · ${item.created_at} · ${item.validation_status}\n\n${item.body}\n` };
  }
  const result = search.timeline(store, positional[0], { before: options.before ?? 3, after: options.after ?? 3 });
  if (!result.anchor) throw new ContractError('usage', `there is no entry ${positional[0]} in this project`);
  return options.json ? { stdout: result } : { text: result.items.map(item => (item.anchor ? '>' : ' ') + hitLine(item).slice(1)).join('\n') + '\n' };
}

export async function runMemory(args, context) {
  const [area, verb, ...rest] = args;
  if (Object.hasOwn(LOCAL_SPECS, area ?? '')) return runLocal(area, [verb, ...rest].filter(item => item !== undefined), context);
  if (area !== 'journal') throw usage(area ? `memory ${area} is not available yet in this build` : 'memory needs a subcommand, such as journal status or search');
  if (!Object.hasOwn(SPECS, verb ?? '')) throw usage(`memory journal needs one of: ${Object.keys(SPECS).join(', ')}`);
  const { options, positional } = parse(rest, SPECS[verb]);
  if (positional.length) throw usage(`memory journal ${verb} takes no arguments`);
  const root = resolve(options.root ?? context.cwd);
  const env = context.env;
  if (verb === 'status') {
    const { journalStatus, renderStatus } = await import('./journal/status.mjs');
    const status = await journalStatus(root, { env });
    return options.json ? { stdout: status } : { text: renderStatus(status) + '\n' };
  }
  if (verb === 'replay') {
    const { replay } = await import('./journal/materialize.mjs');
    const result = await replay(root, { env, max: options.max ?? null, budgetMs: options['budget-ms'] ?? null, retryNow: Boolean(options['retry-now']),
      retryDeadLetter: Boolean(options['retry-dead-letter']) });
    const { summariesWaiting, summarise } = await import('./journal/ai.mjs');
    if (options['no-ai'] || options['budget-ms'] !== undefined || !summariesWaiting(root, { env })) return { stdout: result };
    const { resumidas, error } = await summarise(root, { env });
    return { stdout: { ...result, resumidas_ia: resumidas, ...(error ? { error_ia: error } : {}) } };
  }
  if (verb === 'recover') {
    const { recover } = await import('./journal/materialize.mjs');
    return { stdout: await recover(root, { env, sessionId: options['session-id'] ?? null, dryRun: Boolean(options['dry-run']),
      ventanaMin: options['window-min'] ?? null, max: options.max ?? 0, budgetMs: options['budget-ms'] ?? 0 }) };
  }
  const { openStore } = await import('./store.mjs');
  const { latestEntries, publicEntry, selectEntries, selectedText } = await import('./journal/select.mjs');
  if (verb === 'latest') {
    const entries = latestEntries(openStore(root, { env }), options.n ?? 2);
    return { text: entries.length ? selectedText({ status: 'ok', entries: entries.map(publicEntry) }) + '\n' : '' };
  }
  if (verb === 'select') {
    const result = selectEntries(openStore(root, { env }), { sessionId: options['session-id'], initiative: options.initiative, runtime: options.runtime });
    return options.json ? { stdout: result } : { text: selectedText(result) + '\n' };
  }
  if (verb === 'import') {
    const { importJournal } = await import('./journal/legacy.mjs');
    return { stdout: importJournal(openStore(root, { env }), root) };
  }
  if (verb === 'depurar') {
    if (options.confirm && !options.legacy) throw usage('--confirm only goes with --legacy');
    const { depurar } = await import('./journal/legacy.mjs');
    const result = depurar(openStore(root, { env }), { legacy: Boolean(options.legacy), apply: Boolean(options.apply), confirm: options.confirm ?? null });
    return options.json ? { stdout: result } : { text: depurarText(result) };
  }
  if (verb === 'purge') {
    if (!options.confirm) throw new ContractError('usage', 'purge needs --confirm (it removes the whole journal queue: outbox, processing, done and dead-letter)');
    const { journalDirs } = await import('./journal/paths.mjs');
    const { purge } = await import('./journal/outbox.mjs');
    const { queue } = journalDirs(root, env);
    purge(queue, true);
    return { stdout: { purgado: queue } };
  }
  throw usage('unknown verb');
}
